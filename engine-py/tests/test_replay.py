"""Offline unit tests for Git commit replay benchmarking."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from hintloop.providers import FakeProvider, ProviderResponse, ToolCall
from hintloop.replay import SAFETY_NOTICE, ReplayBenchmarker


def _tc(call_id: str, name: str, arguments: dict) -> ToolCall:
    return ToolCall(id=call_id, name=name, arguments=arguments)


def _git(repo: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)


def _build_replay_repo(repo: Path) -> None:
    repo.mkdir(parents=True, exist_ok=True)
    _git(repo, "init")
    _git(repo, "config", "user.email", "test@example.com")
    _git(repo, "config", "user.name", "Test User")

    # Commit 1: initial buggy function + passing initial test
    (repo / "calc.py").write_text(
        "def add(a: int, b: int) -> int:\n    return a - b\n",
        encoding="utf-8",
    )
    (repo / "test_calc.py").write_text(
        "from calc import add\n\ndef test_initial():\n    assert add(5, 3) == 2\n",
        encoding="utf-8",
    )
    _git(repo, "add", "-A")
    _git(repo, "commit", "-m", "Initial calc")

    # Commit 2: bug fix in source file + regression test
    (repo / "calc.py").write_text(
        "def add(a: int, b: int) -> int:\n    return a + b\n",
        encoding="utf-8",
    )
    (repo / "test_calc.py").write_text(
        "from calc import add\n\ndef test_add():\n    assert add(2, 3) == 5\n",
        encoding="utf-8",
    )
    _git(repo, "add", "-A")
    _git(repo, "commit", "-m", "Fix add() addition bug")

    # Commit 3: docs-only commit (must be skipped)
    (repo / "README.md").write_text("# Calc Repo\n", encoding="utf-8")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-m", "Docs: add README")


def test_replay_benchmarker_isolation_and_scoring(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    _build_replay_repo(repo)
    original_calc = (repo / "calc.py").read_text(encoding="utf-8")

    saw_no_git_in_list_files = False

    def factory(model_id: str) -> FakeProvider:
        if model_id == "good-model":
            provider = FakeProvider(
                [
                    ProviderResponse(
                        content="",
                        tool_calls=[
                            _tc("c0", "list_files", {"subpath": "."}),
                            _tc("c1", "declare_assumptions", {"assumptions": []}),
                        ],
                        model=model_id,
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
                                    "new_text": "return a + b",
                                },
                            )
                        ],
                        model=model_id,
                    ),
                    ProviderResponse(content="Fixed add().", model=model_id),
                ]
            )
            orig_chat = provider.chat

            def inspect_chat(messages, tools=None):
                nonlocal saw_no_git_in_list_files
                for msg in messages:
                    if msg.get("role") == "tool" and "calc.py" in msg.get("content", ""):
                        assert ".git" not in msg["content"]
                        saw_no_git_in_list_files = True
                return orig_chat(messages, tools=tools)

            provider.chat = inspect_chat  # type: ignore[method-assign]
            return provider

        # broken-model writes wrong fix
        return FakeProvider(
            [
                ProviderResponse(
                    content="",
                    tool_calls=[_tc("b1", "declare_assumptions", {"assumptions": []})],
                    model=model_id,
                ),
                ProviderResponse(
                    content="",
                    tool_calls=[
                        _tc(
                            "b2",
                            "edit_file",
                            {
                                "path": "calc.py",
                                "old_text": "return a - b",
                                "new_text": "return a * b",
                            },
                        )
                    ],
                    model=model_id,
                ),
                ProviderResponse(content="Attempted fix.", model=model_id),
            ]
        )

    benchmarker = ReplayBenchmarker(repo, provider_factory=factory)
    verify_cmd = f'"{sys.executable}" -m pytest -q'
    report = benchmarker.run(
        verify_command=verify_cmd,
        model_ids=["broken-model", "good-model"],
        limit=10,
    )

    assert saw_no_git_in_list_files is True
    assert report.safety_notice == SAFETY_NOTICE
    assert report.small_sample_warning is not None
    assert "Fewer than 5" in report.small_sample_warning

    stats_by_id = {m.model_id: m for m in report.models}
    assert stats_by_id["broken-model"].tried == 1
    assert stats_by_id["broken-model"].passed == 0
    assert stats_by_id["broken-model"].pass_rate == 0.0
    assert stats_by_id["good-model"].tried == 1
    assert stats_by_id["good-model"].passed == 1
    assert stats_by_id["good-model"].pass_rate == 1.0
    assert stats_by_id["good-model"].avg_time_s >= 0.0

    # Docs-only commit and root commit were skipped cleanly
    skip_reasons = [s.reason for s in report.skipped_commits]
    assert any("both source and test" in r for r in skip_reasons)
    assert any("no parent" in r for r in skip_reasons)

    # Real workspace remains untouched
    assert (repo / "calc.py").read_text(encoding="utf-8") == original_calc

    # JSON report persisted in .hintloop/replay_*.json
    assert report.report_path is not None
    assert report.report_path.is_file()
    saved = json.loads(report.report_path.read_text(encoding="utf-8"))
    assert len(saved["models"]) == 2
