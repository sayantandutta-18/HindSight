"""Offline unit tests for CommandGate, environment sanitization, and safety CLI."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest
from typer.testing import CliRunner

from hintloop.cli import app
from hintloop.safety import (
    MAX_OUTPUT_BYTES,
    CommandGate,
    classify_command_policy,
    run_command,
    sanitize_env,
)
from hintloop.tools import SecurityError

runner = CliRunner()


def test_blocked_binaries_rejected_regardless_of_approval(tmp_path: Path) -> None:
    gate = CommandGate(tmp_path, approval_callback=lambda _args: True)

    for blocked in (
        ["rm", "-rf", "."],
        ["/usr/bin/rm", "file.txt"],
        ["bash", "-c", "echo hi"],
        ["powershell.exe", "-Command", "Get-ChildItem"],
        ["cmd", "/c", "dir"],
        ["pwsh", "-NoProfile"],
        ["del", "file.txt"],
    ):
        with pytest.raises(SecurityError, match="permanently blocked"):
            gate.run_command(blocked)

    # Raw string instead of list[str] is rejected
    with pytest.raises(SecurityError, match="list\\[str\\]"):
        gate.run_command("echo hi")  # type: ignore[arg-type]


def test_approval_gate_refuses_when_missing_or_rejected(tmp_path: Path) -> None:
    gate_none = CommandGate(tmp_path, approval_callback=None)
    res_none = gate_none.run_command([sys.executable, "-c", "print('hello')"])
    assert res_none.approved is False
    assert res_none.returncode is None

    seen_args: list[list[str]] = []

    def reject(args: list[str]) -> bool:
        seen_args.append(args)
        return False

    gate_reject = CommandGate(tmp_path, approval_callback=reject)
    cmd = [sys.executable, "-c", "print('hello')"]
    res_reject = gate_reject.run_command(cmd)
    assert res_reject.approved is False
    assert seen_args == [cmd]


def test_approved_command_executes_with_sanitized_env(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "dummy-gemini")
    monkeypatch.setenv("OPENAI_API_KEY", "dummy-openai")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "dummy-aws")
    monkeypatch.setenv("GITHUB_TOKEN", "dummy-gh")
    monkeypatch.setenv("SAFE_HINTLOOP_VAR", "keep-me")

    sanitized = sanitize_env()
    assert "GEMINI_API_KEY" not in sanitized
    assert "OPENAI_API_KEY" not in sanitized
    assert "AWS_SECRET_ACCESS_KEY" not in sanitized
    assert "GITHUB_TOKEN" not in sanitized
    assert sanitized["SAFE_HINTLOOP_VAR"] == "keep-me"

    script = (
        "import os; "
        "print('GEMINI_API_KEY' in os.environ, "
        "'OPENAI_API_KEY' in os.environ, "
        "os.environ.get('SAFE_HINTLOOP_VAR'))"
    )
    res = run_command(
        [sys.executable, "-c", script],
        cwd=tmp_path,
        approval_callback=lambda _args: True,
    )
    assert res.approved is True
    assert res.returncode == 0
    assert res.stdout.strip() == "False False keep-me"


def test_command_timeout_and_output_cap(tmp_path: Path) -> None:
    gate = CommandGate(tmp_path, approval_callback=lambda _args: True)

    timeout_res = gate.run_command(
        [sys.executable, "-c", "import time; time.sleep(2)"],
        timeout=1,
    )
    assert timeout_res.approved is True
    assert timeout_res.timed_out is True
    assert "timed out" in timeout_res.message

    cap_res = gate.run_command(
        [sys.executable, "-c", "print('A' * 30000)"],
        timeout=10,
    )
    assert cap_res.approved is True
    assert cap_res.truncated is True
    combined_bytes = len(cap_res.stdout.encode("utf-8")) + len(cap_res.stderr.encode("utf-8"))
    assert combined_bytes <= MAX_OUTPUT_BYTES


def test_cwd_escape_rejected(tmp_path: Path) -> None:
    ws = tmp_path / "ws"
    ws.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()

    gate = CommandGate(ws, approval_callback=lambda _args: True)
    with pytest.raises(SecurityError, match="escapes workspace"):
        gate.run_command([sys.executable, "--version"], cwd=outside)


def test_cli_safety_check() -> None:
    assert classify_command_policy([]).status == "invalid"

    res_blocked = runner.invoke(app, ["safety", "check", "--", "rm", "-rf", "/"])
    assert res_blocked.exit_code == 0
    assert "blocked" in res_blocked.stdout

    res_ok = runner.invoke(app, ["safety", "check", "pytest", "-q"])
    assert res_ok.exit_code == 0
    assert "requires_approval" in res_ok.stdout

    res_empty = runner.invoke(app, ["safety", "check"])
    assert res_empty.exit_code == 0
    assert "invalid" in res_empty.stdout
