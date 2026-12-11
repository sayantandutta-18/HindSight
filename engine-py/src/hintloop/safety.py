"""Gated command execution and environment sanitization for HintLoop.

IMPORTANT: Command gating in HintLoop is an application-level safety layer,
NOT an OS-level sandbox. While file tools enforce workspace containment, an
approved command executed via subprocess can still read or modify files outside
the workspace.
"""

from __future__ import annotations

import os
import re
import subprocess
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Literal

from pydantic import BaseModel

from hintloop.tools import SecurityError

MAX_OUTPUT_BYTES = 16 * 1024

BLOCKED_BINARIES = frozenset(
    {
        "rm",
        "del",
        "rmdir",
        "rd",
        "format",
        "shutdown",
        "reboot",
        "mkfs",
        "dd",
        "sh",
        "bash",
        "zsh",
        "fish",
        "cmd",
        "cmd.exe",
        "powershell",
        "powershell.exe",
        "pwsh",
        "pwsh.exe",
    }
)

_SENSITIVE_SUBSTRINGS = ("KEY", "SECRET", "TOKEN", "PASSWORD", "CREDENTIAL")
_SENSITIVE_PREFIXES = ("AWS_", "GITHUB_")

_SECRET_PATTERNS = (
    re.compile(r"sk-[A-Za-z0-9_-]{12,}"),
    re.compile(r"AIza[A-Za-z0-9_-]{16,}"),
    re.compile(r"ghp_[A-Za-z0-9]{16,}"),
    re.compile(r"gsk_[A-Za-z0-9_-]{16,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"(?i)(Bearer\s+)[A-Za-z0-9._-]{10,}"),
    re.compile(
        r"(?i)((?:api_key|apikey|secret|token|password|credential)\s*[=:]\s*['\"]?)([^\s'\"]+)"
    ),
)


def redact_secrets(text: str) -> str:
    """Scrub secret-shaped tokens and key assignments from log or memory text."""
    redacted = text
    for pattern in _SECRET_PATTERNS:
        if pattern.groups in {1, 2}:
            redacted = pattern.sub(r"\1[REDACTED]", redacted)
        else:
            redacted = pattern.sub("[REDACTED]", redacted)
    return redacted


class CommandPolicyResult(BaseModel):
    """Classification of a command argument list without executing it."""

    status: Literal["blocked", "requires_approval", "invalid"]
    reason: str


class CommandResult(BaseModel):
    """Result returned by `CommandGate.run_command`."""

    args: list[str]
    approved: bool
    returncode: int | None = None
    stdout: str = ""
    stderr: str = ""
    truncated: bool = False
    timed_out: bool = False
    message: str = ""


def _executable_name(arg0: str) -> str:
    return Path(arg0.strip()).name.lower()


def _is_blocked_executable(exe_name: str) -> bool:
    return exe_name in BLOCKED_BINARIES or (
        exe_name.endswith(".exe") and exe_name[:-4] in BLOCKED_BINARIES
    )


def classify_command_policy(args: list[str]) -> CommandPolicyResult:
    """Classify `args` as `blocked`, `requires_approval`, or `invalid`."""
    if not args or not args[0].strip():
        return CommandPolicyResult(
            status="invalid",
            reason="Command argument list is empty.",
        )

    exe_name = _executable_name(args[0])
    if _is_blocked_executable(exe_name):
        return CommandPolicyResult(
            status="blocked",
            reason=f"Executable '{exe_name}' is permanently blocked.",
        )

    return CommandPolicyResult(
        status="requires_approval",
        reason=f"Command '{exe_name}' requires explicit human approval.",
    )


def sanitize_env(env: Mapping[str, str] | None = None) -> dict[str, str]:
    """Return a copy of `env` (or `os.environ`) with secret/credential vars stripped."""
    source = os.environ if env is None else env
    cleaned: dict[str, str] = {}
    for key, value in source.items():
        upper = key.upper()
        if any(sub in upper for sub in _SENSITIVE_SUBSTRINGS):
            continue
        if any(upper.startswith(prefix) for prefix in _SENSITIVE_PREFIXES):
            continue
        cleaned[key] = value
    return cleaned


def _cap_combined_output(
    stdout_text: str,
    stderr_text: str,
    max_bytes: int = MAX_OUTPUT_BYTES,
) -> tuple[str, str, bool]:
    stdout_bytes = stdout_text.encode("utf-8", errors="replace")
    stderr_bytes = stderr_text.encode("utf-8", errors="replace")

    if len(stdout_bytes) + len(stderr_bytes) <= max_bytes:
        return stdout_text, stderr_text, False

    capped_stdout = stdout_bytes[:max_bytes].decode("utf-8", errors="ignore")
    remaining = max(0, max_bytes - len(stdout_bytes[:max_bytes]))
    capped_stderr = stderr_bytes[:remaining].decode("utf-8", errors="ignore")
    return capped_stdout, capped_stderr, True


class CommandGate:
    """Application-level command gate (NOT an OS sandbox) with `shell=False`."""

    def __init__(
        self,
        workspace_root: Path,
        approval_callback: Callable[[list[str]], bool] | None = None,
    ) -> None:
        self.workspace_root = workspace_root.resolve()
        self.approval_callback = approval_callback

    def run_command(
        self,
        args: list[str],
        cwd: Path | None = None,
        timeout: int = 30,
    ) -> CommandResult:
        """Execute `args` with `shell=False` after policy check and human approval."""
        if not isinstance(args, list) or not all(isinstance(item, str) for item in args):
            raise SecurityError("Command arguments must be passed as a list[str].")

        policy = classify_command_policy(args)
        if policy.status == "invalid":
            raise SecurityError(policy.reason)
        if policy.status == "blocked":
            raise SecurityError(policy.reason)

        target_cwd = (cwd if cwd is not None else self.workspace_root).resolve()
        try:
            target_cwd.relative_to(self.workspace_root)
        except ValueError as exc:
            raise SecurityError(
                f"Working directory '{target_cwd}' escapes workspace '{self.workspace_root}'."
            ) from exc

        if self.approval_callback is None or not self.approval_callback(args):
            return CommandResult(
                args=args,
                approved=False,
                message="Command execution was not approved.",
            )

        try:
            proc = subprocess.run(
                args,
                shell=False,
                cwd=target_cwd,
                env=sanitize_env(),
                capture_output=True,
                text=True,
                timeout=timeout,
                check=False,
            )
            stdout, stderr, truncated = _cap_combined_output(proc.stdout or "", proc.stderr or "")
            return CommandResult(
                args=args,
                approved=True,
                returncode=proc.returncode,
                stdout=stdout,
                stderr=stderr,
                truncated=truncated,
                timed_out=False,
                message=f"Exited with code {proc.returncode}.",
            )
        except subprocess.TimeoutExpired as exc:
            raw_out = (
                exc.stdout.decode("utf-8", errors="replace")
                if isinstance(exc.stdout, bytes)
                else (exc.stdout or "")
            )
            raw_err = (
                exc.stderr.decode("utf-8", errors="replace")
                if isinstance(exc.stderr, bytes)
                else (exc.stderr or "")
            )
            stdout, stderr, truncated = _cap_combined_output(raw_out, raw_err)
            return CommandResult(
                args=args,
                approved=True,
                returncode=None,
                stdout=stdout,
                stderr=stderr,
                truncated=truncated,
                timed_out=True,
                message=f"Command timed out after {timeout}s.",
            )


def run_command(
    args: list[str],
    cwd: Path,
    timeout: int = 30,
    approval_callback: Callable[[list[str]], bool] | None = None,
) -> CommandResult:
    """Convenience wrapper executing `args` through `CommandGate` with `shell=False`."""
    return CommandGate(cwd, approval_callback=approval_callback).run_command(
        args,
        cwd=cwd,
        timeout=timeout,
    )
