"""Historical Git commit replay benchmarking for model calibration."""

from __future__ import annotations

import io
import shutil
import subprocess
import tarfile
import tempfile
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

from pydantic import BaseModel, Field

from hintloop.agent import AgentRunner
from hintloop.assumptions import AssumptionGate
from hintloop.providers import ChatProvider
from hintloop.safety import CommandGate
from hintloop.tools import WorkspaceTools
from hintloop.verify import Verifier, _is_test_file

SAFETY_NOTICE = (
    "WARNING: 'hintloop replay' executes repository test code locally without an OS "
    "sandbox. Only run on trusted repositories (ideally inside a container)."
)

_SOURCE_EXTENSIONS = frozenset(
    {".py", ".ts", ".tsx", ".js", ".jsx", ".rs", ".go", ".java", ".c", ".cpp", ".h"}
)


class ReplayModelStats(BaseModel):
    """Benchmark scorecard for a single model across replayed commits."""

    model_id: str
    passed: int = 0
    tried: int = 0
    pass_rate: float = 0.0
    avg_time_s: float = 0.0


class ReplaySkippedCommit(BaseModel):
    """Commit skipped during replay discovery or pre-fix verification."""

    commit: str
    subject: str
    reason: str


class ReplayReport(BaseModel):
    """Full JSON-serializable report produced by `ReplayBenchmarker`."""

    timestamp: str
    verify_command: str
    models: list[ReplayModelStats] = Field(default_factory=list)
    skipped_commits: list[ReplaySkippedCommit] = Field(default_factory=list)
    small_sample_warning: str | None = None
    safety_notice: str = SAFETY_NOTICE
    report_path: Path | None = None


def _run_git(args: list[str], cwd: Path) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        ["git", *args],
        shell=False,
        cwd=cwd,
        capture_output=True,
        timeout=30,
        check=False,
    )


def _is_source_file(path: Path) -> bool:
    return not _is_test_file(path) and path.suffix.lower() in _SOURCE_EXTENSIONS


class ReplayBenchmarker:
    """Benchmarks configured models against historical Git bug-fix commits."""

    def __init__(
        self,
        workspace_root: Path,
        provider_factory: Callable[[str], ChatProvider],
    ) -> None:
        self.workspace_root = workspace_root.resolve()
        self.provider_factory = provider_factory

    def _discover_commits(
        self,
        limit: int,
    ) -> tuple[list[tuple[str, str, list[str]]], list[ReplaySkippedCommit]]:
        log_proc = _run_git(
            ["log", "--format=%H\t%s", "--no-merges", f"-n{max(limit * 5, 25)}"],
            self.workspace_root,
        )
        if log_proc.returncode != 0:
            return [], [
                ReplaySkippedCommit(
                    commit="HEAD",
                    subject="",
                    reason="Failed to read git log (is workspace a Git repository?).",
                )
            ]

        candidates: list[tuple[str, str, list[str]]] = []
        skipped: list[ReplaySkippedCommit] = []

        for line in log_proc.stdout.decode("utf-8", errors="replace").splitlines():
            if not line.strip() or "\t" not in line:
                continue
            commit_hash, subject = line.split("\t", 1)

            parent_check = _run_git(
                ["rev-parse", "--verify", f"{commit_hash}~1"],
                self.workspace_root,
            )
            if parent_check.returncode != 0:
                skipped.append(
                    ReplaySkippedCommit(
                        commit=commit_hash[:8],
                        subject=subject,
                        reason="Root commit has no parent.",
                    )
                )
                continue

            diff_proc = _run_git(
                ["diff-tree", "--no-commit-id", "--name-only", "-r", commit_hash],
                self.workspace_root,
            )
            changed = [
                f.strip()
                for f in diff_proc.stdout.decode("utf-8", errors="replace").splitlines()
                if f.strip()
            ]
            test_files = [f for f in changed if _is_test_file(Path(f))]
            source_files = [f for f in changed if _is_source_file(Path(f))]

            if not (test_files and source_files):
                skipped.append(
                    ReplaySkippedCommit(
                        commit=commit_hash[:8],
                        subject=subject,
                        reason="Did not modify both source and test files.",
                    )
                )
                continue

            candidates.append((commit_hash, subject, test_files))
            if len(candidates) >= limit:
                break

        return candidates, skipped

    def _export_prefixed_snapshot(
        self,
        commit_hash: str,
        test_files: list[str],
        dest_dir: Path,
    ) -> None:
        """Export `commit~1` without `.git`, then overlay test files from `commit`."""
        archive_proc = _run_git(["archive", f"{commit_hash}~1"], self.workspace_root)
        if archive_proc.returncode != 0:
            raise RuntimeError(
                f"git archive failed for {commit_hash[:8]}~1: "
                f"{archive_proc.stderr.decode('utf-8', errors='replace')}"
            )

        with tarfile.open(fileobj=io.BytesIO(archive_proc.stdout), mode="r|") as tf:
            tf.extractall(dest_dir, filter="data")

        for rel_test in test_files:
            show_proc = _run_git(["show", f"{commit_hash}:{rel_test}"], self.workspace_root)
            target = dest_dir / rel_test
            if show_proc.returncode == 0:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(show_proc.stdout)
            elif target.exists():
                target.unlink()

    def run(
        self,
        verify_command: str,
        model_ids: list[str],
        limit: int = 10,
    ) -> ReplayReport:
        """Run the replay benchmark across `model_ids` and save a JSON report."""
        candidates, skipped = self._discover_commits(limit=limit)
        stats_map: dict[str, dict[str, float]] = {
            mid: {"passed": 0, "tried": 0, "total_time": 0.0} for mid in model_ids
        }

        for commit_hash, subject, test_files in candidates:
            with tempfile.TemporaryDirectory(prefix="hintloop-replay-base-") as base_tmp:
                base_dir = Path(base_tmp)
                self._export_prefixed_snapshot(commit_hash, test_files, base_dir)

                pre_verifier = Verifier(
                    CommandGate(base_dir, approval_callback=lambda _args: True)
                )
                pre_report = pre_verifier.run_verification(base_dir, verify_command)
                if pre_report.status == "passed":
                    skipped.append(
                        ReplaySkippedCommit(
                            commit=commit_hash[:8],
                            subject=subject,
                            reason="Pre-fix tests already pass.",
                        )
                    )
                    continue
                if pre_report.status == "could_not_run":
                    skipped.append(
                        ReplaySkippedCommit(
                            commit=commit_hash[:8],
                            subject=subject,
                            reason=f"Pre-fix verification could not run: {pre_report.output[:120]}",
                        )
                    )
                    continue

                for model_id in model_ids:
                    with tempfile.TemporaryDirectory(prefix="hintloop-replay-run-") as run_tmp:
                        run_dir = Path(run_tmp) / "work"
                        shutil.copytree(base_dir, run_dir)

                        provider = self.provider_factory(model_id)
                        runner = AgentRunner(
                            workspace_root=run_dir,
                            provider=provider,
                            tools=WorkspaceTools(run_dir, approval_callback=lambda _p, _d: True),
                            command_gate=CommandGate(run_dir, approval_callback=lambda _a: True),
                            assumption_gate=AssumptionGate(yes_assumptions=True),
                        )

                        started = time.monotonic()
                        runner.run(
                            f"Fix the failing tests for commit '{subject}'.",
                            files=test_files,
                        )
                        elapsed = time.monotonic() - started

                        post_verifier = Verifier(
                            CommandGate(run_dir, approval_callback=lambda _a: True)
                        )
                        post_report = post_verifier.run_verification(run_dir, verify_command)

                        stats_map[model_id]["tried"] += 1
                        stats_map[model_id]["total_time"] += elapsed
                        if post_report.status == "passed":
                            stats_map[model_id]["passed"] += 1

        model_stats: list[ReplayModelStats] = []
        for mid in model_ids:
            tried = int(stats_map[mid]["tried"])
            passed = int(stats_map[mid]["passed"])
            total_time = float(stats_map[mid]["total_time"])
            model_stats.append(
                ReplayModelStats(
                    model_id=mid,
                    passed=passed,
                    tried=tried,
                    pass_rate=round(passed / tried, 4) if tried > 0 else 0.0,
                    avg_time_s=round(total_time / tried, 3) if tried > 0 else 0.0,
                )
            )

        max_tried = max((s.tried for s in model_stats), default=0)
        small_warning = (
            "Warning: Fewer than 5 commits tried; sample size is too small to generalize "
            "model rankings."
            if max_tried < 5
            else None
        )

        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
        out_dir = self.workspace_root / ".hintloop"
        out_dir.mkdir(parents=True, exist_ok=True)
        report_path = out_dir / f"replay_{stamp}.json"

        report = ReplayReport(
            timestamp=stamp,
            verify_command=verify_command,
            models=model_stats,
            skipped_commits=skipped,
            small_sample_warning=small_warning,
            safety_notice=SAFETY_NOTICE,
            report_path=report_path,
        )
        report_path.write_text(report.model_dump_json(indent=2), encoding="utf-8")
        return report
