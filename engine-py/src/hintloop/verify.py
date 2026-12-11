"""Auto-detected test verification, tampering audit, and tier escalation."""

from __future__ import annotations

import hashlib
import os
import shlex
from collections.abc import Callable
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from hintloop.agent import AgentRunner, AgentRunResult
from hintloop.assumptions import AssumptionGate
from hintloop.config import ModelTier
from hintloop.memory import FailureMemory
from hintloop.providers import ChatProvider
from hintloop.router import RoutingDecision, RoutingInput, classify_task
from hintloop.safety import CommandGate
from hintloop.tools import SecurityError, WorkspaceTools
from hintloop.worktree import ShadowWorktree

VerificationStatus = Literal["passed", "failed", "could_not_run"]

_SKIP_DIRS = frozenset({".git", ".venv", "node_modules", "__pycache__", ".pytest_cache"})
_SKIP_MARKERS = ("@pytest.mark.skip", "pytest.skip(", "it.skip(", "test.skip(")


class VerificationReport(BaseModel):
    """Structured verification outcome for a single agent attempt."""

    status: VerificationStatus
    commands: list[list[str]] = Field(default_factory=list)
    output: str = ""
    tampering_warnings: list[str] = Field(default_factory=list)
    tier_used: ModelTier | None = None
    model_used: str | None = None
    attempt: int = 1


class VerifiedRunResult(BaseModel):
    """Aggregated outcome across verification and escalation attempts."""

    agent_result: AgentRunResult
    verification: VerificationReport
    reports: list[VerificationReport] = Field(default_factory=list)
    worktree_diff: str = ""
    worktree_isolated: bool = False
    worktree_warning: str | None = None
    applied_to_main: bool = False


def detect_verify_commands(workspace_root: Path) -> list[list[str]]:
    """Auto-detect verification commands from root project configuration files."""
    commands: list[list[str]] = []

    pyproject = workspace_root / "pyproject.toml"
    pytest_ini = workspace_root / "pytest.ini"
    if pyproject.is_file() or pytest_ini.is_file():
        if pyproject.is_file():
            content = pyproject.read_text(encoding="utf-8", errors="replace")
            if "ruff" in content.lower():
                commands.append(["ruff", "check", "."])
        commands.append(["pytest", "-q"])
        return commands

    if (workspace_root / "package.json").is_file():
        return [["npm", "test"]]

    if (workspace_root / "Cargo.toml").is_file():
        return [["cargo", "test"]]

    return []


def _is_test_file(path: Path) -> bool:
    name = path.name.lower()
    return (name.startswith("test_") and name.endswith(".py")) or name.endswith(
        ("_test.py", ".test.ts", ".spec.ts")
    )


def snapshot_test_files(workspace_root: Path) -> dict[str, tuple[str, str]]:
    """Return `{rel_posix: (sha256_hex, text)}` for all test files under `workspace_root`."""
    snapshot: dict[str, tuple[str, str]] = {}
    root_resolved = workspace_root.resolve()
    for root, dirnames, filenames in os.walk(root_resolved, followlinks=False):
        dirnames[:] = sorted(d for d in dirnames if d not in _SKIP_DIRS)
        root_path = Path(root)
        for fname in sorted(filenames):
            fpath = root_path / fname
            if not _is_test_file(fpath):
                continue
            try:
                text = fpath.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
            rel = fpath.relative_to(root_resolved).as_posix()
            snapshot[rel] = (digest, text)
    return snapshot


def audit_test_tampering(
    before: dict[str, tuple[str, str]],
    after: dict[str, tuple[str, str]],
) -> list[str]:
    """Compare before/after test snapshots and flag deletions, edits, or skipped tests."""
    warnings: list[str] = []

    for rel in sorted(before):
        if rel not in after:
            warnings.append(f"Test tampering warning: test file '{rel}' was deleted.")
            continue
        old_hash, _ = before[rel]
        new_hash, new_text = after[rel]
        if old_hash != new_hash:
            warnings.append(f"Test tampering warning: test file '{rel}' was modified.")
            if any(marker in new_text for marker in _SKIP_MARKERS):
                warnings.append(
                    f"Test tampering warning: skip marker detected in '{rel}'."
                )

    for rel in sorted(after):
        if rel not in before:
            _, new_text = after[rel]
            if any(marker in new_text for marker in _SKIP_MARKERS):
                warnings.append(
                    f"Test tampering warning: skip marker detected in new test '{rel}'."
                )

    return warnings


def next_tier(current: ModelTier) -> ModelTier | None:
    """Return the next stronger model tier, or None if already at frontier."""
    if current == "local":
        return "mid"
    if current == "mid":
        return "frontier"
    return None


def build_failure_brief(previous_model: str, diff: str, output: str) -> str:
    """Build a concise structured failure brief using the last 50 lines of output."""
    tail_lines = output.splitlines()[-50:]
    tail_text = "\n".join(tail_lines)
    return (
        f"ESCALATION CONTEXT (previous model '{previous_model}' failed verification):\n"
        f"--- Attempted Diff ---\n{diff or '(no diff)'}\n"
        f"--- Last 50 Lines of Verification Output ---\n{tail_text}"
    )


class Verifier:
    """Runs workspace verification commands through `CommandGate` with strict status."""

    def __init__(self, command_gate: CommandGate) -> None:
        self.command_gate = command_gate

    def run_verification(
        self,
        workspace_root: Path,
        verify_spec: str,
        tier_used: ModelTier | None = None,
        model_used: str | None = None,
        attempt: int = 1,
    ) -> VerificationReport:
        """Execute verification commands and classify as passed, failed, or could_not_run."""
        if verify_spec.strip().lower() == "auto":
            commands = detect_verify_commands(workspace_root)
        else:
            parsed = shlex.split(verify_spec)
            commands = [parsed] if parsed else []

        if not commands:
            return VerificationReport(
                status="could_not_run",
                commands=[],
                output="No verification commands detected or provided.",
                tier_used=tier_used,
                model_used=model_used,
                attempt=attempt,
            )

        outputs: list[str] = []
        for cmd in commands:
            try:
                res = self.command_gate.run_command(cmd, cwd=workspace_root)
            except (FileNotFoundError, OSError, SecurityError) as exc:
                return VerificationReport(
                    status="could_not_run",
                    commands=commands,
                    output=f"Could not run verification command {cmd}: {exc}",
                    tier_used=tier_used,
                    model_used=model_used,
                    attempt=attempt,
                )

            if not res.approved:
                return VerificationReport(
                    status="could_not_run",
                    commands=commands,
                    output="Verification command was not approved by user.",
                    tier_used=tier_used,
                    model_used=model_used,
                    attempt=attempt,
                )

            if res.timed_out or res.returncode is None:
                return VerificationReport(
                    status="could_not_run",
                    commands=commands,
                    output=res.message or f"Verification command {cmd} timed out.",
                    tier_used=tier_used,
                    model_used=model_used,
                    attempt=attempt,
                )

            combined = "\n".join(part for part in (res.stdout, res.stderr) if part).strip()
            if combined:
                outputs.append(combined)

            if res.returncode != 0:
                return VerificationReport(
                    status="failed",
                    commands=commands,
                    output="\n".join(outputs),
                    tier_used=tier_used,
                    model_used=model_used,
                    attempt=attempt,
                )

        return VerificationReport(
            status="passed",
            commands=commands,
            output="\n".join(outputs),
            tier_used=tier_used,
            model_used=model_used,
            attempt=attempt,
        )


def run_verified_task(
    workspace_root: Path,
    task: str,
    verify_spec: str,
    provider_factory: Callable[[ModelTier], tuple[ChatProvider, str]],
    diff_approval_callback: Callable[[str, str], bool] | None = None,
    command_approval_callback: Callable[[list[str]], bool] | None = None,
    assumption_callback: Callable[[list[str]], tuple[bool, list[str] | None]] | None = None,
    yes_assumptions: bool = False,
    use_worktree: bool = True,
    initial_routing: RoutingDecision | None = None,
    apply_callback: Callable[[str], bool] | None = None,
) -> VerifiedRunResult:
    """Run an agent task with optional ShadowWorktree isolation, verification, and escalation."""
    routing = (
        initial_routing
        if initial_routing is not None
        else classify_task(RoutingInput(task=task))
    )

    def _execute_in_dir(
        active_dir: Path,
        worktree: ShadowWorktree | None,
    ) -> VerifiedRunResult:
        before_tests = snapshot_test_files(active_dir)
        reports: list[VerificationReport] = []
        current_tier: ModelTier | None = routing.tier
        attempt = 1
        current_prompt = task
        last_agent_result: AgentRunResult | None = None

        verify_gate = CommandGate(active_dir, approval_callback=command_approval_callback)
        verifier = Verifier(verify_gate)
        memory = FailureMemory(workspace_root)
        recorded_lesson_ids: list[str] = []

        while current_tier is not None:
            provider, model_id = provider_factory(current_tier)
            tools = WorkspaceTools(active_dir, approval_callback=diff_approval_callback)
            cmd_gate = CommandGate(active_dir, approval_callback=command_approval_callback)
            assumption_gate = AssumptionGate(
                assumption_callback=assumption_callback,
                yes_assumptions=yes_assumptions,
            )
            runner = AgentRunner(
                workspace_root=active_dir,
                provider=provider,
                tools=tools,
                command_gate=cmd_gate,
                assumption_gate=assumption_gate,
                routing_decision=routing.model_copy(update={"tier": current_tier}),
                memory=memory,
            )

            last_agent_result = runner.run(current_prompt)
            report = verifier.run_verification(
                active_dir,
                verify_spec,
                tier_used=current_tier,
                model_used=model_id,
                attempt=attempt,
            )
            after_tests = snapshot_test_files(active_dir)
            report.tampering_warnings = audit_test_tampering(before_tests, after_tests)
            reports.append(report)

            if report.status == "passed":
                for lesson_id in recorded_lesson_ids:
                    memory.update_fix_pattern(
                        lesson_id,
                        f"Resolved by {current_tier}/{model_id}: "
                        f"{last_agent_result.final_response[:200]}",
                    )
                break

            if report.status == "could_not_run":
                break

            files_touched = [
                str(step.arguments.get("path", ""))
                for step in last_agent_result.steps
                if step.tool_name in {"edit_file", "create_file"}
                and step.arguments.get("path")
            ]
            lesson = memory.record_failure(
                task=task,
                files_touched=files_touched,
                error_summary=report.output[-500:] if report.output else "Verification failed.",
                model_used=model_id,
            )
            recorded_lesson_ids.append(lesson.id)

            promoted = next_tier(current_tier)
            if promoted is None:
                break

            wt_diff = worktree.generate_worktree_diff() if worktree else ""
            brief = build_failure_brief(model_id, wt_diff, report.output)
            current_prompt = f"{task}\n\n{brief}"
            current_tier = promoted
            attempt += 1

        assert last_agent_result is not None
        final_report = reports[-1]
        wt_diff = worktree.generate_worktree_diff() if worktree else ""
        applied = False
        if (
            worktree is not None
            and worktree.isolated
            and final_report.status == "passed"
            and (apply_callback is None or apply_callback(wt_diff))
        ):
            applied = worktree.apply_to_main_workspace()

        return VerifiedRunResult(
            agent_result=last_agent_result,
            verification=final_report,
            reports=reports,
            worktree_diff=wt_diff,
            worktree_isolated=bool(worktree and worktree.isolated),
            worktree_warning=worktree.warning if worktree else None,
            applied_to_main=applied,
        )

    if use_worktree:
        with ShadowWorktree(workspace_root) as wt:
            return _execute_in_dir(wt.active_path, wt)
    return _execute_in_dir(workspace_root.resolve(), None)
