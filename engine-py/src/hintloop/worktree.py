"""Git shadow worktree isolation for safe trial edits and verification."""

from __future__ import annotations

import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path
from typing import Self

_DIFF_EXCLUDES = (
    ":(exclude).hintloop",
    ":(exclude)__pycache__",
    ":(exclude)*/__pycache__",
    ":(exclude).pytest_cache",
    ":(exclude)node_modules",
    ":(exclude).venv",
)


class ShadowWorktree:
    """Context manager isolating agent edits inside a detached Git worktree."""

    def __init__(self, workspace_root: Path, run_id: str | None = None) -> None:
        self.workspace_root = workspace_root.resolve()
        self.run_id = run_id or uuid.uuid4().hex[:8]
        self.isolated = False
        self.active_path = self.workspace_root
        self.warning: str | None = None
        self._temp_dir: Path | None = None

    def _run_git(self, args: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["git", *args],
            shell=False,
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )

    def _can_isolate(self) -> tuple[bool, str | None]:
        if shutil.which("git") is None:
            return False, "Git binary not found; running directly in target workspace."

        in_repo = self._run_git(["rev-parse", "--is-inside-work-tree"], self.workspace_root)
        if in_repo.returncode != 0 or in_repo.stdout.strip().lower() != "true":
            return False, "Workspace is not a Git repository; running directly in workspace."

        has_head = self._run_git(["rev-parse", "--verify", "HEAD"], self.workspace_root)
        if has_head.returncode != 0:
            return False, "Git repository has no commits yet; running directly in workspace."

        return True, None

    def __enter__(self) -> Self:
        ok, reason = self._can_isolate()
        if not ok:
            self.isolated = False
            self.active_path = self.workspace_root
            self.warning = reason
            return self

        temp_dir = Path(tempfile.mkdtemp(prefix=f"hintloop-wt-{self.run_id}-"))
        proc = self._run_git(
            ["worktree", "add", "--detach", str(temp_dir), "HEAD"],
            self.workspace_root,
        )
        if proc.returncode != 0:
            shutil.rmtree(temp_dir, ignore_errors=True)
            self.isolated = False
            self.active_path = self.workspace_root
            self.warning = f"Failed to create Git worktree: {proc.stderr.strip()}"
            return self

        self._temp_dir = temp_dir
        self.isolated = True
        self.active_path = temp_dir
        return self

    def generate_worktree_diff(self) -> str:
        """Return unified diff of all tracked and untracked source changes against HEAD."""
        if not self.isolated:
            return ""

        self._run_git(["add", "-N", "--", ".", *_DIFF_EXCLUDES], self.active_path)
        proc = self._run_git(["diff", "HEAD", "--", ".", *_DIFF_EXCLUDES], self.active_path)
        return proc.stdout

    def apply_to_main_workspace(self) -> bool:
        """Apply the shadow worktree diff back to `workspace_root`."""
        if not self.isolated:
            return True

        diff = self.generate_worktree_diff()
        if not diff.strip():
            return True

        proc = subprocess.run(
            ["git", "apply", "--whitespace=nowarn", "-"],
            input=diff,
            shell=False,
            cwd=self.workspace_root,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        return proc.returncode == 0

    def __exit__(self, exc_type: object, exc_val: object, exc_tb: object) -> None:
        if self._temp_dir is not None:
            try:
                self._run_git(
                    ["worktree", "remove", "--force", str(self._temp_dir)],
                    self.workspace_root,
                )
            finally:
                shutil.rmtree(self._temp_dir, ignore_errors=True)
                self._temp_dir = None
                self.isolated = False
