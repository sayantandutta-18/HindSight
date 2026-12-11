"""Offline unit tests for ShadowWorktree, Verifier, tampering audit, and escalation."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from hintloop.config import ModelTier
from hintloop.providers import FakeProvider, ProviderResponse, ToolCall
from hintloop.router import RoutingDecision
from hintloop.safety import CommandGate
from hintloop.verify import (
    Verifier,
    detect_verify_commands,
    run_verified_task,
)
from hintloop.worktree import ShadowWorktree


def _init_git_repo(repo: Path) -> None:
    repo.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init"], cwd=repo, check=True, capture_output=True)
    subprocess.run(
        ["git", "config", "user.email", "test@example.com"],
        cwd=repo,
        check=True,
        capture_output=True,
    )
    subprocess.run(
        ["git", "config", "user.name", "Test User"],
        cwd=repo,
        check=True,
        capture_output=True,
    )
    (repo / "calc.py").write_text("def add(a: int, b: int) -> int:\n    return a - b\n")
    (repo / "test_calc.py").write_text(
        "from calc import add\n\ndef test_add():\n    assert add(2, 3) == 5\n"
    )
    subprocess.run(["git", "add", "-A"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "initial"], cwd=repo, check=True, capture_output=True)


def _tc(call_id: str, name: str, arguments: dict) -> ToolCall:
    return ToolCall(id=call_id, name=name, arguments=arguments)


def test_detect_verify_commands(tmp_path: Path) -> None:
    py_dir = tmp_path / "py"
    py_dir.mkdir()
    (py_dir / "pyproject.toml").write_text('[tool.ruff]\nline-length = 100\n', encoding="utf-8")
    assert detect_verify_commands(py_dir) == [["ruff", "check", "."], ["pytest", "-q"]]

    node_dir = tmp_path / "node"
    node_dir.mkdir()
    (node_dir / "package.json").write_text('{"name": "demo"}', encoding="utf-8")
    assert detect_verify_commands(node_dir) == [["npm", "test"]]

    rust_dir = tmp_path / "rust"
    rust_dir.mkdir()
    (rust_dir / "Cargo.toml").write_text('[package]\nname = "demo"\n', encoding="utf-8")
    assert detect_verify_commands(rust_dir) == [["cargo", "test"]]


def test_could_not_run_never_passes_or_escalates(tmp_path: Path) -> None:
    (tmp_path / "pyproject.toml").write_text("[project]\nname = 'demo'\n", encoding="utf-8")

    # Command rejected by user -> could_not_run
    gate_reject = CommandGate(tmp_path, approval_callback=lambda _args: False)
    rep_reject = Verifier(gate_reject).run_verification(tmp_path, "auto")
    assert rep_reject.status == "could_not_run"

    # Missing binary -> could_not_run
    gate_missing = CommandGate(tmp_path, approval_callback=lambda _args: True)
    rep_missing = Verifier(gate_missing).run_verification(tmp_path, "nonexistent_test_runner_xyz")
    assert rep_missing.status == "could_not_run"

    # run_verified_task must NOT escalate on could_not_run
    seen_tiers: list[ModelTier] = []

    def factory(tier: ModelTier) -> tuple[FakeProvider, str]:
        seen_tiers.append(tier)
        return FakeProvider([ProviderResponse(content="Done.", model=f"m-{tier}")]), f"m-{tier}"

    res = run_verified_task(
        workspace_root=tmp_path,
        task="Fix typo",
        verify_spec="nonexistent_test_runner_xyz",
        provider_factory=factory,
        command_approval_callback=lambda _args: True,
        yes_assumptions=True,
        use_worktree=False,
        initial_routing=RoutingDecision(tier="local", score=0, signals=[], reason="test"),
    )
    assert res.verification.status == "could_not_run"
    assert seen_tiers == ["local"]


def test_escalation_local_to_mid_and_worktree_isolation(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    _init_git_repo(repo)

    seen_tiers: list[ModelTier] = []
    seen_prompts: list[str] = []

    def factory(tier: ModelTier) -> tuple[FakeProvider, str]:
        seen_tiers.append(tier)
        if tier == "local":
            # Local model makes wrong edit (a * b instead of a + b)
            provider = FakeProvider(
                [
                    ProviderResponse(
                        content="",
                        tool_calls=[_tc("c1", "declare_assumptions", {"assumptions": []})],
                        model="local-m",
                    ),
                    ProviderResponse(
                        content="",
                        tool_calls=[
                            _tc(
                                "c2",
                                "edit_file",
                                {
                                    "path": "calc.py",
                                    "old_text": "return a - b",
                                    "new_text": "return a * b",
                                },
                            )
                        ],
                        model="local-m",
                    ),
                    ProviderResponse(content="Tried multiplication.", model="local-m"),
                ]
            )
            return provider, "local-m"

        # Mid model fixes it (a * b -> a + b)
        provider = FakeProvider(
            [
                ProviderResponse(
                    content="",
                    tool_calls=[_tc("c3", "declare_assumptions", {"assumptions": []})],
                    model="mid-m",
                ),
                ProviderResponse(
                    content="",
                    tool_calls=[
                        _tc(
                            "c4",
                            "edit_file",
                            {
                                "path": "calc.py",
                                "old_text": "return a * b",
                                "new_text": "return a + b",
                            },
                        )
                    ],
                    model="mid-m",
                ),
                ProviderResponse(content="Fixed add().", model="mid-m"),
            ]
        )
        orig_chat = provider.chat

        def capture_chat(messages, tools=None):
            if len(provider.calls) == 0:
                seen_prompts.append(messages[1]["content"])
            return orig_chat(messages, tools=tools)

        provider.chat = capture_chat  # type: ignore[method-assign]
        return provider, "mid-m"

    verify_cmd = f'"{sys.executable}" -m pytest -q'
    res = run_verified_task(
        workspace_root=repo,
        task="Fix add() in calc.py",
        verify_spec=verify_cmd,
        provider_factory=factory,
        diff_approval_callback=lambda _p, _d: True,
        command_approval_callback=lambda _a: True,
        yes_assumptions=True,
        use_worktree=True,
        initial_routing=RoutingDecision(tier="local", score=0, signals=[], reason="test"),
        apply_callback=lambda _diff: True,
    )

    assert seen_tiers == ["local", "mid"]
    assert len(res.reports) == 2
    assert res.reports[0].status == "failed"
    assert res.reports[1].status == "passed"
    assert res.verification.status == "passed"
    assert res.worktree_isolated is True
    assert res.applied_to_main is True
    assert "ESCALATION CONTEXT" in seen_prompts[0]
    assert "return a + b" in (repo / "calc.py").read_text(encoding="utf-8")

    # Ensure no dangling git worktrees remain
    wt_list = subprocess.run(
        ["git", "worktree", "list"],
        cwd=repo,
        capture_output=True,
        text=True,
        check=True,
    )
    assert wt_list.stdout.strip().splitlines().__len__() == 1


def test_shadow_worktree_leaves_main_untouched_on_failure(tmp_path: Path) -> None:
    repo = tmp_path / "repo_fail"
    _init_git_repo(repo)
    original_calc = (repo / "calc.py").read_text(encoding="utf-8")

    with ShadowWorktree(repo) as wt:
        assert wt.isolated is True
        (wt.active_path / "calc.py").write_text("broken = True\n", encoding="utf-8")
        assert "broken = True" in wt.generate_worktree_diff()

    # After exiting without apply_to_main_workspace, main repo is untouched
    assert (repo / "calc.py").read_text(encoding="utf-8") == original_calc


def test_tampering_audit_warns_when_test_file_modified(tmp_path: Path) -> None:
    repo = tmp_path / "repo_tamper"
    _init_git_repo(repo)

    def factory(tier: ModelTier) -> tuple[FakeProvider, str]:
        provider = FakeProvider(
            [
                ProviderResponse(
                    content="",
                    tool_calls=[_tc("c1", "declare_assumptions", {"assumptions": []})],
                    model="m",
                ),
                ProviderResponse(
                    content="",
                    tool_calls=[
                        _tc(
                            "c2",
                            "edit_file",
                            {
                                "path": "test_calc.py",
                                "old_text": "assert add(2, 3) == 5",
                                "new_text": "import pytest; pytest.skip('skipped')",
                            },
                        )
                    ],
                    model="m",
                ),
                ProviderResponse(content="Done.", model="m"),
            ]
        )
        return provider, "m"

    verify_cmd = f'"{sys.executable}" -m pytest -q'
    res = run_verified_task(
        workspace_root=repo,
        task="Fix calc",
        verify_spec=verify_cmd,
        provider_factory=factory,
        diff_approval_callback=lambda _p, _d: True,
        command_approval_callback=lambda _a: True,
        yes_assumptions=True,
        use_worktree=True,
        initial_routing=RoutingDecision(tier="local", score=0, signals=[], reason="test"),
        apply_callback=lambda _diff: False,
    )

    assert any("test_calc.py" in w for w in res.verification.tampering_warnings)
    assert any("skip marker" in w for w in res.verification.tampering_warnings)
