"""Extensible workflow stage registry and parallel verification gate executor."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any, Callable, Protocol

from .models import WorkflowCancelled
from .reviewer import CodeReviewAgent
from .runner import AcceptanceRunner


class ValidationGate(Protocol):
    """Protocol for any pluggable verification/review node executed after Coding."""

    name: str
    label: str

    def evaluate(
        self,
        files: dict[str, str],
        spec: dict[str, Any],
        design: dict[str, Any],
        *,
        should_cancel: Callable[[], bool] | None = None,
    ) -> dict[str, Any]: ...


@dataclass(frozen=True)
class CodeReviewGate:
    """Adapter that plugs Homework 1's CodeReviewAgent into Mini SE's parallel gate."""

    reviewer: CodeReviewAgent
    name: str = "code_review"
    label: str = "代码审查 Agent"

    def evaluate(
        self,
        files: dict[str, str],
        spec: dict[str, Any],
        design: dict[str, Any],
        *,
        should_cancel: Callable[[], bool] | None = None,
    ) -> dict[str, Any]:
        if should_cancel and should_cancel():
            raise WorkflowCancelled("用户取消了代码审查。")
        return self.reviewer.run(files, spec, design)


class StageRegistry:
    """Registry for extensible post-coding verification gates (supports adding new Agents)."""

    def __init__(self, gates: list[ValidationGate] | None = None) -> None:
        self._gates: dict[str, ValidationGate] = {}
        for gate in gates or []:
            self.register_gate(gate)

    def register_gate(self, gate: ValidationGate) -> None:
        if not gate.name or not isinstance(gate.name, str):
            raise ValueError("阶段门禁名称不能为空。")
        self._gates[gate.name] = gate

    def unregister_gate(self, name: str) -> None:
        self._gates.pop(name, None)

    def gates(self) -> list[ValidationGate]:
        return list(self._gates.values())

    def has_gate(self, name: str) -> bool:
        return name in self._gates


class ParallelGateExecutor:
    """Runs AcceptanceRunner and registered Agent gates in parallel (fork-join)."""

    def __init__(self, runner: AcceptanceRunner, registry: StageRegistry) -> None:
        self.runner = runner
        self.registry = registry

    def run(
        self,
        files: dict[str, str],
        cases: list[dict[str, Any]],
        spec: dict[str, Any],
        design: dict[str, Any],
        *,
        extra_gates: list[ValidationGate] | None = None,
        on_case: Callable[[dict[str, Any]], None] | None = None,
        on_gate: Callable[[ValidationGate, dict[str, Any]], None] | None = None,
        should_cancel: Callable[[], bool] | None = None,
    ) -> dict[str, Any]:
        gates = list(extra_gates) if extra_gates is not None else self.registry.gates()
        if not gates:
            return self.runner.run(files, cases, on_case, should_cancel=should_cancel)

        gate_results: dict[str, dict[str, Any]] = {}
        with ThreadPoolExecutor(max_workers=len(gates) + 1) as pool:
            gate_futures = {
                gate: pool.submit(
                    gate.evaluate,
                    dict(files),
                    spec,
                    design,
                    should_cancel=should_cancel,
                )
                for gate in gates
            }
            # Run acceptance on the coordinator thread so on_case callbacks stay serialized.
            report = self.runner.run(files, cases, on_case, should_cancel=should_cancel)
            for gate, future in gate_futures.items():
                result = future.result()
                gate_results[gate.name] = result
                if on_gate:
                    on_gate(gate, result)

        report["gates"] = gate_results
        report["parallel_branches"] = ["acceptance", *[gate.name for gate in gates]]
        if "code_review" in gate_results:
            report["code_review"] = gate_results["code_review"]

        failed_gates = [gate for gate in gates if not gate_results[gate.name].get("passed", False)]
        if failed_gates:
            report["passed"] = False
            if not report.get("error"):
                summaries = []
                for gate in failed_gates:
                    res = gate_results[gate.name]
                    count = res.get("blocking_count")
                    if count:
                        summaries.append(f"{gate.label}发现 {count} 项高风险问题")
                    else:
                        summaries.append(f"{gate.label}未通过")
                report["error"] = "；".join(summaries) + "。"
        return report
