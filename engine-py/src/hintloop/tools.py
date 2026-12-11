"""Workspace-contained file tools with secret blocking and diff-gated writes."""

from __future__ import annotations

import difflib
import os
import re
from collections.abc import Callable
from pathlib import Path

from pydantic import BaseModel

MAX_READ_LINES = 250
MAX_READ_BYTES = 16 * 1024

IGNORED_DIRS = frozenset({".git", ".venv", "node_modules", "__pycache__", ".pytest_cache"})
BLOCKED_DIR_SEGMENTS = frozenset({".git", ".ssh", ".aws", ".hintloop"})
BLOCKED_FILENAMES = frozenset({".env", "hintloop.toml", "id_rsa", "id_ed25519"})
BLOCKED_EXTENSIONS = (".pem", ".key")

INJECTION_PHRASES = (
    "ignore previous instructions",
    "ignore all previous instructions",
    "disregard previous instructions",
    "system prompt",
    "you are now",
    "run command",
    "execute shell",
    "override instructions",
)


class SecurityError(PermissionError):
    """Raised when a path escapes the workspace or targets a blocked secret."""


class ToolExecutionError(RuntimeError):
    """Raised when a file tool cannot complete due to invalid state or arguments."""


class ReadFileResult(BaseModel):
    """Result returned by `WorkspaceTools.read_file`."""

    path: str
    start_line: int
    end_line: int
    total_lines: int
    content: str
    truncated: bool
    has_injection_warning: bool


class SearchMatch(BaseModel):
    """Single line match returned by `WorkspaceTools.search_text`."""

    path: str
    line: int
    text: str


class EditFileResult(BaseModel):
    """Result returned by `WorkspaceTools.edit_file` and `create_file`."""

    path: str
    approved: bool
    diff: str
    message: str


def normalize_relative_path(relative_path: str) -> str:
    """Normalize a relative path to forward slashes without leading `./` or `/`."""
    normalized = relative_path.replace("\\", "/").strip()
    while normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized.lstrip("/")


def is_blocked_secret_path(relative_path: str) -> bool:
    """Return True if `relative_path` matches a credential or protected runtime path."""
    normalized = normalize_relative_path(relative_path)
    if not normalized:
        return False

    parts = [part for part in normalized.split("/") if part and part != "."]
    if not parts:
        return False

    for part in parts:
        if part.lower() in BLOCKED_DIR_SEGMENTS:
            return True

    filename = parts[-1].lower()
    if filename in BLOCKED_FILENAMES or filename.startswith(".env."):
        return True

    return any(filename.endswith(ext) for ext in BLOCKED_EXTENSIONS)


def detect_prompt_injection(content: str) -> bool:
    """Return True if `content` contains instruction-override phrases."""
    lowered = content.lower()
    return any(phrase in lowered for phrase in INJECTION_PHRASES)


class WorkspaceTools:
    """Workspace-contained file tools with diff-gated writes and secret blocking."""

    def __init__(
        self,
        workspace_root: Path,
        approval_callback: Callable[[str, str], bool] | None = None,
        allow_secret_paths: set[str] | None = None,
    ) -> None:
        self.workspace_root = workspace_root.resolve()
        self.approval_callback = approval_callback
        self.allow_secret_paths: set[str] = set()
        for entry in allow_secret_paths or set():
            if "*" in entry or "?" in entry:
                raise SecurityError(
                    f"Wildcard secret path overrides are not allowed: '{entry}'"
                )
            self.allow_secret_paths.add(normalize_relative_path(entry))

    def _is_path_allowed(self, rel_posix: str) -> bool:
        if not is_blocked_secret_path(rel_posix):
            return True
        return rel_posix in self.allow_secret_paths

    def _resolve_safe_path(self, path_str: str) -> tuple[Path, str]:
        raw = Path(path_str)
        candidate = (raw if raw.is_absolute() else self.workspace_root / raw).resolve()
        try:
            rel = candidate.relative_to(self.workspace_root)
        except ValueError as exc:
            raise SecurityError(
                f"Access denied: '{path_str}' resolves outside workspace '{self.workspace_root}'."
            ) from exc

        rel_posix = normalize_relative_path(rel.as_posix())
        if not self._is_path_allowed(rel_posix):
            raise SecurityError(
                f"Access denied: '{rel_posix}' is a blocked credential or protected path."
            )
        return candidate, rel_posix

    def list_files(self, subpath: str = ".", max_entries: int = 200) -> list[str]:
        """List workspace files under `subpath`, skipping ignored and blocked paths."""
        target, _ = self._resolve_safe_path(subpath)
        if not target.exists():
            raise ToolExecutionError(f"Directory not found: '{subpath}'")
        if not target.is_dir():
            raise ToolExecutionError(f"Not a directory: '{subpath}'")

        results: list[str] = []
        for root, dirnames, filenames in os.walk(target, followlinks=False):
            root_path = Path(root)
            kept_dirs: list[str] = []
            for dname in sorted(dirnames):
                if dname in IGNORED_DIRS:
                    continue
                dir_candidate = (root_path / dname).resolve()
                try:
                    rel_dir = normalize_relative_path(
                        dir_candidate.relative_to(self.workspace_root).as_posix()
                    )
                except ValueError:
                    continue
                if self._is_path_allowed(rel_dir):
                    kept_dirs.append(dname)
            dirnames[:] = kept_dirs

            for fname in sorted(filenames):
                file_candidate = (root_path / fname).resolve()
                try:
                    rel_file = normalize_relative_path(
                        file_candidate.relative_to(self.workspace_root).as_posix()
                    )
                except ValueError:
                    continue
                if not self._is_path_allowed(rel_file):
                    continue
                results.append(rel_file)
                if len(results) >= max_entries:
                    return results
        return results

    def read_file(
        self,
        path: str,
        start_line: int = 1,
        end_line: int = MAX_READ_LINES,
    ) -> ReadFileResult:
        """Read numbered lines from `path`, capped at 250 lines and 16 KB."""
        target, rel_posix = self._resolve_safe_path(path)
        if not target.is_file():
            raise ToolExecutionError(f"File not found: '{rel_posix}'")

        raw_text = target.read_text(encoding="utf-8", errors="replace")
        lines = raw_text.splitlines()
        total_lines = len(lines)

        effective_start = max(1, start_line)
        effective_end = min(total_lines, end_line, effective_start + MAX_READ_LINES - 1)
        truncated = effective_end < total_lines and end_line >= effective_start + MAX_READ_LINES - 1

        numbered_lines: list[str] = []
        byte_count = 0
        actual_end = effective_start - 1
        for line_no in range(effective_start, effective_end + 1):
            formatted = f"{line_no}: {lines[line_no - 1]}"
            encoded_len = len((formatted + "\n").encode("utf-8"))
            if byte_count + encoded_len > MAX_READ_BYTES:
                truncated = True
                break
            numbered_lines.append(formatted)
            byte_count += encoded_len
            actual_end = line_no

        content = "\n".join(numbered_lines)
        return ReadFileResult(
            path=rel_posix,
            start_line=effective_start,
            end_line=max(actual_end, effective_start if total_lines > 0 else 0),
            total_lines=total_lines,
            content=content,
            truncated=truncated,
            has_injection_warning=detect_prompt_injection(content),
        )

    def search_text(
        self,
        query: str,
        subpath: str = ".",
        max_matches: int = 50,
    ) -> list[SearchMatch]:
        """Case-insensitive substring/regex search across safe workspace files."""
        if not query:
            raise ToolExecutionError("Search query must not be empty.")
        try:
            pattern = re.compile(query, re.IGNORECASE)
        except re.error:
            pattern = re.compile(re.escape(query), re.IGNORECASE)

        matches: list[SearchMatch] = []
        for rel_file in self.list_files(subpath=subpath, max_entries=1000):
            file_path, _ = self._resolve_safe_path(rel_file)
            try:
                text = file_path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            for idx, line in enumerate(text.splitlines(), start=1):
                if pattern.search(line):
                    matches.append(SearchMatch(path=rel_file, line=idx, text=line))
                    if len(matches) >= max_matches:
                        return matches
        return matches

    def edit_file(self, path: str, old_text: str, new_text: str) -> EditFileResult:
        """Replace `old_text` in `path` only if it matches once and is approved."""
        target, rel_posix = self._resolve_safe_path(path)
        if not target.is_file():
            raise ToolExecutionError(f"File not found: '{rel_posix}'")
        if not old_text:
            raise ToolExecutionError("old_text must not be empty.")

        original = target.read_text(encoding="utf-8")
        occurrences = original.count(old_text)
        if occurrences == 0:
            raise ToolExecutionError(f"old_text not found in '{rel_posix}'.")
        if occurrences > 1:
            raise ToolExecutionError(
                f"old_text matched {occurrences} times in '{rel_posix}'; expected exactly 1 match."
            )

        updated = original.replace(old_text, new_text, 1)
        diff_text = "".join(
            difflib.unified_diff(
                original.splitlines(keepends=True),
                updated.splitlines(keepends=True),
                fromfile=f"a/{rel_posix}",
                tofile=f"b/{rel_posix}",
            )
        )

        if self.approval_callback is None or not self.approval_callback(rel_posix, diff_text):
            return EditFileResult(
                path=rel_posix,
                approved=False,
                diff=diff_text,
                message=f"Edit to '{rel_posix}' was not approved.",
            )

        target.write_text(updated, encoding="utf-8")
        return EditFileResult(
            path=rel_posix,
            approved=True,
            diff=diff_text,
            message=f"Updated '{rel_posix}'.",
        )

    def create_file(self, path: str, content: str) -> EditFileResult:
        """Create a new file at `path` after diff approval; fail if it already exists."""
        target, rel_posix = self._resolve_safe_path(path)
        if target.exists():
            raise ToolExecutionError(f"File already exists: '{rel_posix}'")

        diff_text = "".join(
            difflib.unified_diff(
                [],
                content.splitlines(keepends=True),
                fromfile="/dev/null",
                tofile=f"b/{rel_posix}",
            )
        )

        if self.approval_callback is None or not self.approval_callback(rel_posix, diff_text):
            return EditFileResult(
                path=rel_posix,
                approved=False,
                diff=diff_text,
                message=f"Creation of '{rel_posix}' was not approved.",
            )

        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        return EditFileResult(
            path=rel_posix,
            approved=True,
            diff=diff_text,
            message=f"Created '{rel_posix}'.",
        )
