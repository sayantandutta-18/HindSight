"""Offline parity and unit tests for the Python mirror router."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from typer.testing import CliRunner

from hintloop.catalog import load_catalog
from hintloop.cli import app
from hintloop.router import RoutingInput, classify_task, select_model_for_tier

runner = CliRunner()

FIXTURES_PATH = Path(__file__).resolve().parents[2] / "shared" / "routing_fixtures.json"
ROUTING_FIXTURES = json.loads(FIXTURES_PATH.read_text(encoding="utf-8"))


def test_routing_fixtures_count() -> None:
    assert len(ROUTING_FIXTURES) >= 12


@pytest.mark.parametrize(
    "fixture",
    ROUTING_FIXTURES,
    ids=[item["name"] for item in ROUTING_FIXTURES],
)
def test_classify_task_parity(fixture: dict) -> None:
    decision = classify_task(
        RoutingInput(
            task=fixture["task"],
            files=fixture["files"],
            attempt=fixture["attempt"],
            previous_failed=fixture["previous_failed"],
            requires_tools=fixture["requires_tools"],
        )
    )
    assert decision.tier == fixture["expected_tier"]
    assert len(decision.signals) > 0
    assert fixture["expected_tier"] in decision.reason


def test_select_model_for_tier_respects_tools_ram_and_fallback() -> None:
    catalog = load_catalog()

    # deepseek-r1-distill-qwen:7b has supports_tools=False, so it must be skipped when tools=True
    selected_tools = select_model_for_tier(
        tier="local",
        catalog=catalog,
        available_ram_gb=16.0,
        ready_model_ids={"deepseek-r1-distill-qwen:7b", "qwen2.5-coder:3b"},
        requires_tools=True,
    )
    assert selected_tools is not None
    assert selected_tools.id == "qwen2.5-coder:3b"

    # When requires_tools=False, deepseek-r1-distill-qwen:7b can be selected
    selected_no_tools = select_model_for_tier(
        tier="local",
        catalog=catalog,
        available_ram_gb=16.0,
        ready_model_ids={"deepseek-r1-distill-qwen:7b"},
        requires_tools=False,
    )
    assert selected_no_tools is not None
    assert selected_no_tools.id == "deepseek-r1-distill-qwen:7b"

    # RAM too small for qwen2.5-coder:7b (5.5 * 1.3 = 7.15 GB), falls back to mid cloud model
    selected_fallback = select_model_for_tier(
        tier="local",
        catalog=catalog,
        available_ram_gb=4.0,
        ready_model_ids={"qwen2.5-coder:7b", "gemini-3.5-flash"},
        requires_tools=True,
    )
    assert selected_fallback is not None
    assert selected_fallback.id == "gemini-3.5-flash"

    # Nothing ready -> returns None
    assert (
        select_model_for_tier(
            tier="frontier",
            catalog=catalog,
            available_ram_gb=16.0,
            ready_model_ids=set(),
            requires_tools=True,
        )
        is None
    )


def test_cli_route_json_and_panel(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        httpx,
        "get",
        lambda *args, **kwargs: (_ for _ in ()).throw(httpx.ConnectError("offline")),
    )
    monkeypatch.setenv("GEMINI_API_KEY", "dummy-test-key")

    res_json = runner.invoke(
        app,
        [
            "route",
            "--task",
            "Refactor authentication architecture",
            "--files",
            "auth.py,session.py",
            "--json",
        ],
    )
    assert res_json.exit_code == 0
    payload = json.loads(res_json.stdout)
    assert payload["tier"] == "frontier"
    assert payload["selected_model"] == "gemini-3.8-flash"
    assert any(sig["name"] == "keyword_frontier" for sig in payload["signals"])

    res_panel = runner.invoke(
        app,
        [
            "route",
            "--task",
            "Fix typo in README.md",
            "--files",
            "README.md",
            "--attempt",
            "2",
            "--failed",
        ],
    )
    assert res_panel.exit_code == 0
    assert "mid" in res_panel.stdout
    assert "failure_escalation" in res_panel.stdout
