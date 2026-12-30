import copy
import json
import tempfile
import threading
import unittest
from unittest.mock import patch

from mini_se_workflow.agents import CodingAgent, DesignAgent, RequirementsAgent
from mini_se_workflow.demo import DemoClient, DEMO_TASK, LIBRARY_TASK, todo_specification
from mini_se_workflow.models import WorkflowState
from mini_se_workflow.review import fingerprint, freeze_suite
from mini_se_workflow.runner import AcceptanceRunner
from mini_se_workflow.store import RunStore
from mini_se_workflow.workflow import AgentTeam, MiniSEWorkflow


class StudioTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = RunStore(folder.name)
        self.workflow = MiniSEWorkflow(DemoClient(), self.store, mode='demo')

    def test_manual_repair_after_restart(self):
        first = self.workflow.run(DEMO_TASK, repair_policy='manual')
        self.assertEqual(first.status, 'awaiting_repair')
        self.assertEqual(first.repair_count, 0)
        prior = self.store.load(first.run_id)
        for review in (None, {}, {'revision': 1, 'case_ids': ['B2']},
                       {'revision': 0, 'case_ids': ['A1']}, {'revision': 0, 'case_ids': []},
                       {'revision': 0, 'case_ids': ['B2'], 'note': 'x' * 1201}):
            with self.subTest(review=review), self.assertRaises(ValueError):
                self.workflow.resume(first.run_id, action='repair', review=review)
            self.assertEqual(self.store.load(first.run_id), prior)

        class CapturingClient(DemoClient):
            def complete_json(self, **kwargs):
                self.data = json.loads(kwargs['user_prompt'])
                return super().complete_json(**kwargs)

        client = CapturingClient()
        # Only replace the coding role, preserving the original checkpoint and budget.
        team = AgentTeam(RequirementsAgent(None), DesignAgent(None), CodingAgent(client))
        resumed = MiniSEWorkflow(None, self.store, mode='demo', team=team)
        note = {'revision': 0, 'case_ids': ['B2'], 'note': '拒绝非文本标题'}
        final = resumed.resume(first.run_id, action='repair', review=note)
        feedback = client.data['feedback']
        self.assertEqual(feedback['review']['note'], note['note'])
        self.assertEqual([c['id'] for c in feedback['cases']], ['B2', 'A4'])
        self.assertIn('service.py', feedback['related_files'])
        self.assertEqual(final.status, 'approved')
        self.assertEqual(final.iterations[0], prior['iterations'][0])
        self.assertEqual(final.iterations[-1]['validation']['passed_count'], 9)
        self.assertEqual(final.repair_count, 1)
        for revision in final.iterations:
            self.assertEqual(revision['validation']['suite_sha256'], fingerprint(first.suite))
            self.assertEqual(revision['validation']['files_sha256'], fingerprint(revision['files']))
        with self.assertRaises(ValueError):
            resumed.resume(first.run_id, action='repair', review=note)

    def test_policy_and_budget(self):
        with self.assertRaises(ValueError):
            self.workflow.run(DEMO_TASK, repair_policy='skip')
        self.workflow.max_repairs = 0
        state = self.workflow.run(DEMO_TASK, repair_policy='manual')
        self.assertEqual(state.status, 'failed_validation')
        self.assertFalse(state.reviews)
        self.assertFalse(any(m['artifact'] == 'validation' and m['receiver'] == '编码 Agent'
                             for m in state.messages))

    def test_library_replay_preserves_original_and_tests_storage_failure(self):
        state = self.workflow.run(LIBRARY_TASK, example_id='library')
        self.assertEqual(state.status, 'approved')
        reports = [v['validation'] for v in state.iterations]
        self.assertEqual([r['passed_count'] for r in reports], [8, 20])
        for index, validation in enumerate(reports):
            self.assertEqual(validation['total'], 20)
            self.assertTrue(all(c['passed'] for c in validation['cases'][:8]))
            check = next(c for c in validation['cases'] if c['id'] == 'S1')
            self.assertEqual(check['steps'][0]['file_checks'][0]['passed'], bool(index))
        self.assertIn('人工', state.iterations[1]['summary'])

    def test_fixed_suite_is_isolated_and_ids_do_not_collide(self):
        spec = copy.deepcopy(todo_specification())
        spec['acceptance'][0]['id'] = 'B1'
        state = WorkflowState('0' * 16, DEMO_TASK, 'deepseek',
                              example_id='todo', confirmed_specification=spec)
        cases = freeze_suite(state)
        self.assertEqual(len(set(c['id'] for c in cases)), 9)
        cases[0]['steps'].clear()
        self.assertTrue(freeze_suite(state)[0]['steps'])

    def test_concurrent_cases_ordered_report_serial_callback(self):
        coordinator = threading.get_ident()
        barrier = threading.Barrier(2, timeout=5)
        workers = set()
        def execute(root, request, *args):
            workers.add(threading.get_ident())
            barrier.wait()
            return {'actual': {'ok': True}, 'error': ''}
        calls = []
        cases = [{'id': key, 'description': key, 'steps': [{'input': {}, 'expected': {'ok': True}}]}
                 for key in ('A', 'B')]
        with patch('mini_se_workflow.runner.execute_request', side_effect=execute):
            result = AcceptanceRunner(workers=2).run({'main.py': 'pass'}, cases,
                lambda c: calls.append(threading.get_ident()))
        self.assertEqual(len(workers), 2)
        self.assertEqual(calls, [coordinator, coordinator])
        self.assertEqual([c['id'] for c in result['cases']], ['A', 'B'])
        self.assertTrue(result['passed'])


if __name__ == '__main__':
    unittest.main()
