import io
import json
import tempfile
import threading
import time
import unittest
import urllib.request
from contextlib import redirect_stdout

from mini_se_workflow.cli import main as cli_main
from mini_se_workflow.demo import DEMO_TASK, DemoClient, LIBRARY_TASK
from mini_se_workflow.pipeline import StageRegistry
from mini_se_workflow.reporting import delivery_report
from mini_se_workflow.reviewer import CodeReviewAgent, inspect_python_source, verify_grounded_issues
from mini_se_workflow.store import RunStore
from mini_se_workflow.web import create_server
from mini_se_workflow.workflow import MiniSEWorkflow


class CustomDocGate:
    name = "doc_quality"
    label = "文档完整性检查"

    def __init__(self, *, should_pass: bool = True) -> None:
        self.should_pass = should_pass
        self.calls = 0

    def evaluate(self, files, spec, design, *, should_cancel=None):
        self.calls += 1
        has_readme = bool(files.get("README.md", "").strip())
        return {
            "gate": self.name,
            "label": self.label,
            "passed": self.should_pass and has_readme,
            "files_checked": ["README.md"],
            "duration_ms": 1,
        }


class PipelineAndReviewTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = RunStore(self.temp.name)

    def test_parallel_code_review_catches_real_library_storage_defects_and_passes_after_repair(self) -> None:
        workflow = MiniSEWorkflow(DemoClient(), self.store, mode="demo", enable_review=True)
        state = workflow.run(LIBRARY_TASK, example_id="library")
        self.assertEqual(state.status, "approved")
        self.assertTrue(state.enable_review)
        self.assertEqual(len(state.iterations), 2)

        first_review = state.iterations[0]["validation"]["code_review"]
        self.assertFalse(first_review["passed"])
        first_rules = {issue["rule"] for issue in first_review["issues"]}
        self.assertIn("SE002", first_rules)
        self.assertIn("SE003", first_rules)
        self.assertEqual(state.iterations[0]["validation"]["parallel_branches"], ["acceptance", "code_review"])

        second_review = state.iterations[1]["validation"]["code_review"]
        self.assertTrue(second_review["passed"])
        self.assertEqual(second_review["blocking_count"], 0)

        report_md = delivery_report(state.to_dict())
        self.assertIn("并行代码审查", report_md)
        self.assertIn("SE002", report_md)

    def test_high_severity_review_blocks_even_when_tests_pass_and_triggers_repair(self) -> None:
        class ReviewBlockingDemoClient(DemoClient):
            def __init__(self) -> None:
                self.coding_calls = 0
                self.last_feedback = None

            def complete_json(self, **kwargs):
                if kwargs["agent_name"] == "coding":
                    self.coding_calls += 1
                    data = json.loads(kwargs["user_prompt"])
                    self.last_feedback = data.get("feedback")
                    res = super().complete_json(**kwargs)
                    if self.coding_calls == 1:
                        # Passes all dynamic tests, but has a high-severity hardcoded secret in service.py
                        fixed = super().complete_json(
                            agent_name="coding",
                            system_prompt=kwargs["system_prompt"],
                            user_prompt=json.dumps({**data, "feedback": {"passed": False}}),
                        )
                        fixed["files"]["service.py"] = (
                            "API_KEY = 'sk-live-9876543210abcdef'\n" + fixed["files"]["service.py"]
                        )
                        return fixed
                    return super().complete_json(
                        agent_name="coding",
                        system_prompt=kwargs["system_prompt"],
                        user_prompt=json.dumps({**data, "feedback": {"passed": False}}),
                    )
                return super().complete_json(**kwargs)

        client = ReviewBlockingDemoClient()
        workflow = MiniSEWorkflow(client, self.store, mode="demo", enable_review=True)
        state = workflow.run(DEMO_TASK, example_id="todo")
        self.assertEqual(state.status, "approved")
        self.assertEqual(len(state.iterations), 2)
        first_val = state.iterations[0]["validation"]
        # Dynamic tests all passed (9/9), yet Code Review Gate blocked approval!
        self.assertEqual(first_val["passed_count"], 9)
        self.assertFalse(first_val["passed"])
        self.assertFalse(first_val["code_review"]["passed"])
        self.assertIn("PY009", [i["rule"] for i in first_val["code_review"]["issues"]])
        # Feedback to CodingAgent carried the grounded review issue
        self.assertIsNotNone(client.last_feedback)
        self.assertTrue(client.last_feedback.get("code_review_issues"))
        self.assertEqual(client.last_feedback["code_review_issues"][0]["path"], "service.py")

    def test_stage_registry_allows_adding_custom_parallel_gate(self) -> None:
        gate = CustomDocGate(should_pass=True)
        registry = StageRegistry([gate])
        workflow = MiniSEWorkflow(DemoClient(), self.store, mode="demo", registry=registry)
        state = workflow.run(DEMO_TASK, example_id="todo")
        self.assertEqual(state.status, "approved")
        self.assertEqual(gate.calls, 2)
        self.assertIn("doc_quality", state.iterations[-1]["validation"]["gates"])
        self.assertTrue(state.iterations[-1]["validation"]["gates"]["doc_quality"]["passed"])

    def test_verify_grounded_issues_rejects_fabricated_lines(self) -> None:
        files = {"main.py": "def run():\n    return 1\n"}
        verified, rejected = verify_grounded_issues(
            [
                {
                    "path": "main.py",
                    "line": 2,
                    "quote": "return 1",
                    "severity": "低",
                    "title": "有效定位",
                    "impact": "测试",
                    "suggestion": "测试",
                },
                {
                    "path": "main.py",
                    "line": 99,
                    "quote": "eval(x)",
                    "severity": "高",
                    "title": "编造定位",
                    "impact": "测试",
                    "suggestion": "测试",
                },
            ],
            files,
        )
        self.assertEqual(len(verified), 1)
        self.assertEqual(verified[0]["quote"], "    return 1")
        self.assertEqual(len(rejected), 1)
        self.assertEqual(inspect_python_source("safe.py", "def f(a, b):\n    if b != 0:\n        return a / b\n"), [])

    def test_cli_supports_manual_repair_and_with_reviewer(self) -> None:
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = cli_main([
                "--demo", "--example", "todo", "--with-reviewer",
                "--repair-policy", "manual", "--output", self.temp.name,
            ])
        self.assertEqual(code, 2)
        out = buf.getvalue()
        self.assertIn("最终状态：awaiting_repair", out)
        run_id = [line.split("：", 1)[1].strip() for line in out.splitlines() if line.startswith("运行编号：")][0]

        buf2 = io.StringIO()
        with redirect_stdout(buf2):
            code2 = cli_main([
                "--demo", "--resume", run_id, "--action", "repair",
                "--cases", "B2", "--note", "检查非文本标题", "--output", self.temp.name,
            ])
        self.assertEqual(code2, 0)
        self.assertIn("最终状态：approved", buf2.getvalue())

    def test_web_api_accepts_enable_review_and_max_repairs(self) -> None:
        workflow = MiniSEWorkflow(DemoClient(), self.store, mode="demo")
        server = create_server(workflow, port=0)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{server.server_address[1]}"
        try:
            req = urllib.request.Request(
                base + "/api/run",
                data=json.dumps({
                    "task": DEMO_TASK,
                    "example_id": "todo",
                    "repair_policy": "auto",
                    "enable_review": True,
                    "max_repairs": 1,
                }).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                self.assertEqual(resp.status, 202)
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                with urllib.request.urlopen(base + "/api/status", timeout=5) as resp:
                    status = json.loads(resp.read().decode("utf-8"))
                if not status["busy"]:
                    break
                time.sleep(0.05)
            self.assertEqual(status["state"]["status"], "awaiting_confirmation")
            self.assertTrue(status["state"]["enable_review"])
            self.assertEqual(status["state"]["max_repairs"], 1)

            confirm_req = urllib.request.Request(
                base + "/api/actions/" + status["state"]["run_id"],
                data=json.dumps({"action": "confirm"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(confirm_req, timeout=5) as resp:
                self.assertEqual(resp.status, 202)
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                with urllib.request.urlopen(base + "/api/status", timeout=5) as resp:
                    status = json.loads(resp.read().decode("utf-8"))
                if not status["busy"]:
                    break
                time.sleep(0.05)
            self.assertEqual(status["state"]["status"], "approved")
            self.assertIn("code_review", status["state"]["iterations"][-1]["validation"])
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)


if __name__ == "__main__":
    unittest.main()
