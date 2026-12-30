"""Controller-owned acceptance plans and feedback for the coding role."""
from __future__ import annotations

import copy
import hashlib
import json

from .demo import LIBRARY_TASK, benchmark_cases, library_checks
from .models import WorkflowState, timestamp


def fingerprint(value) -> str:
    body = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(body.encode()).hexdigest()


def freeze_suite(state: WorkflowState) -> list[dict]:
    if not state.suite:
        cases = copy.deepcopy(state.confirmed_specification["acceptance"])
        extra = []
        if state.mode == "demo" and state.task == LIBRARY_TASK:
            extra = library_checks()
        elif state.example_id == "todo" or state.mode == "demo":
            extra = benchmark_cases()
        used = {case["id"] for case in cases}
        for case in extra:
            if state.mode != "demo":
                case["requirement_ids"] = []
            while case["id"] in used:
                case["id"] = "fixed_" + case["id"]
            used.add(case["id"])
        state.suite = cases + extra
    return copy.deepcopy(state.suite)


def register_review(state: WorkflowState, review: dict) -> None:
    if not isinstance(review, dict) or not state.iterations or len(state.iterations) > state.max_repairs:
        raise ValueError("没有可返工的版本。")
    previous = state.iterations[-1]
    revision = review.get("revision")
    if type(revision) is not int or revision != previous["revision"]:
        raise ValueError("验收版本已更新，请刷新后重试。")
    failed = {c["id"] for c in previous["validation"]["cases"] if not c["passed"]}
    blocking_review = [
        issue
        for issue in previous["validation"].get("code_review", {}).get("issues", [])
        if issue.get("severity") == "高"
    ]
    selected = review.get("case_ids", [])
    note = review.get("note", "")
    if (
        not isinstance(selected, list)
        or not all(isinstance(i, str) and i in failed for i in selected)
        or len(set(selected)) != len(selected)
        or (failed and not selected and not blocking_review)
    ):
        raise ValueError("请选择当前版本中未通过的验收项。")
    if not isinstance(note, str) or len(note) > 1200:
        raise ValueError("返工意见不得超过 1200 字。")
    state.reviews.append({"revision": revision, "case_ids": selected, "note": note.strip(), "time": timestamp()})
    state.messages.append({"sender": "用户", "receiver": "编码 Agent", "artifact": "review",
                           "summary": "重点复核 " + (", ".join(selected) or "代码输出") + "  " + note.strip()})


def repair_feedback(state: WorkflowState) -> dict | None:
    if not state.iterations:
        return None
    last = state.iterations[-1]
    report = last["validation"]
    review = next((r for r in state.reviews if r["revision"] == last["revision"]), None)
    priority = review["case_ids"] if review else []
    # Retain full evidence on disk. Send failures first, without repeated success logs.
    result = {key: report[key] for key in ("passed", "passed_count", "total", "error") if key in report}
    result["review"] = review
    result["source_checks"] = [c for c in report.get("source_checks", []) if not c["passed"]]
    failures = [c for c in report["cases"] if not c["passed"]]
    result["cases"] = []
    for case in sorted(failures, key=lambda c: c["id"] not in priority):
        steps = []
        for step in case["steps"]:
            if step["passed"]:
                steps.append({"input": step["input"], "passed": True})
            else:
                steps.append({k: v for k, v in step.items() if k not in {"stdout", "duration_ms"}})
                if step.get("actual") is None:
                    steps[-1]["stdout"] = step.get("stdout", "")[:1000]
        result["cases"].append(dict(case, steps=steps))
    refs = {key for case in failures for key in case.get("requirement_ids", [])}
    related = [f["path"] for f in state.design.get("files", [])
               if refs.intersection(f["requirement_ids"])]
    code_review = report.get("code_review")
    if isinstance(code_review, dict) and code_review.get("issues"):
        blocking_issues = [i for i in code_review["issues"] if i.get("severity") == "高"]
        advisory_issues = [i for i in code_review["issues"] if i.get("severity") != "高"]
        result["code_review_issues"] = (blocking_issues + advisory_issues)[:12]
        for issue in blocking_issues:
            if issue["path"] not in related:
                related.append(issue["path"])
    result["related_files"] = related
    return result
