"""Offline unit tests for AssumptionGate, AgentRunner, and run trace persistence."""

from __future__ import annotations

import json
from pathlib import Path

from hintloop.agent import AgentRunner, redact_secrets
from hintloop.assumptions import AssumptionGate
from hintloop.providers import FakeProvider, ProviderResponse, ToolCall
from hintloop.tools import WorkspaceTools


def _tc(call_id: str, name: str, arguments: dict) -> ToolCall:
    return ToolCall(id=call_id, name=name, arguments=arguments)


def test_refuses_edit_before_declare_assumptions_then_succeeds(tmp_path: Path) -> None:
    (tmp_path / "app.py").write_text("VALUE = 1\n", encoding="utf-8")

    provider = FakeProvider(
        [
            # Step 1: model tries edit_file before declare_assumptions -> refused
            ProviderResponse(
                content="",
                tool_calls=[
                    _tc(
                        "c1",
                        "edit_file",
                        {"path": "app.py", "old_text": "VALUE = 1", "new_text": "VALUE = 2"},
                    )
                ],
                model="fake",
            ),
            # Step 2: model declares assumptions -> approved
            ProviderResponse(
                content="",
                tool_calls=[
                    _tc("c2", "declare_assumptions", {"assumptions": ["VALUE is an int"]})
                ],
                model="fake",
            ),
            # Step 3: model edits app.py -> succeeds
            ProviderResponse(
                content="",
                tool_calls=[
                    _tc(
                        "c3",
                        "edit_file",
                        {"path": "app.py", "old_text": "VALUE = 1", "new_text": "VALUE = 2"},
                    )
                ],
                model="fake",
            ),
            # Step 4: final answer
            ProviderResponse(content="Updated VALUE to 2.", model="fake"),
        ]
    )

    tools = WorkspaceTools(tmp_path, approval_callback=lambda _p, _d: True)
    gate = AssumptionGate(assumption_callback=lambda _a: (True, None))
    runner = AgentRunner(tmp_path, provider=provider, tools=tools, assumption_gate=gate)

    res = runner.run("Update VALUE to 2")
    assert res.status == "completed"
    assert res.final_response == "Updated VALUE to 2."
    assert (tmp_path / "app.py").read_text(encoding="utf-8") == "VALUE = 2\n"
    assert res.steps[0].error is not None
    assert "declare_assumptions" in res.steps[0].error
    assert res.assumptions[0].status == "approved"


def test_human_correction_feeds_back_into_next_turn(tmp_path: Path) -> None:
    (tmp_path / "date.py").write_text("FMT = 'US'\n", encoding="utf-8")

    provider = FakeProvider(
        [
            ProviderResponse(
                content="",
                tool_calls=[_tc("c1", "declare_assumptions", {"assumptions": ["Use MM/DD/YYYY"]})],
                model="fake",
            ),
            ProviderResponse(
                content="",
                tool_calls=[
                    _tc(
                        "c2",
                        "edit_file",
                        {"path": "date.py", "old_text": "FMT = 'US'", "new_text": "FMT = 'ISO'"},
                    )
                ],
                model="fake",
            ),
            ProviderResponse(content="Applied ISO format.", model="fake"),
        ]
    )

    tools = WorkspaceTools(tmp_path, approval_callback=lambda _p, _d: True)
    gate = AssumptionGate(assumption_callback=lambda _a: (True, ["Use ISO-8601 YYYY-MM-DD"]))
    runner = AgentRunner(tmp_path, provider=provider, tools=tools, assumption_gate=gate)

    res = runner.run("Set date format")
    assert res.status == "completed"
    assert res.assumptions[0].status == "corrected"
    assert res.assumptions[0].corrected == ["Use ISO-8601 YYYY-MM-DD"]

    # Verify the corrected assumption was injected into the provider's second call messages
    second_call_msgs = provider.calls[1]["messages"]
    tool_msgs = [m["content"] for m in second_call_msgs if m.get("role") == "tool"]
    assert any("Use ISO-8601 YYYY-MM-DD" in msg for msg in tool_msgs)


def test_yes_assumptions_still_enforces_diff_approval(tmp_path: Path) -> None:
    (tmp_path / "mod.py").write_text("X = 1\n", encoding="utf-8")

    provider = FakeProvider(
        [
            ProviderResponse(
                content="",
                tool_calls=[_tc("c1", "declare_assumptions", {"assumptions": ["X is numeric"]})],
                model="fake",
            ),
            ProviderResponse(
                content="",
                tool_calls=[
                    _tc(
                        "c2",
                        "edit_file",
                        {"path": "mod.py", "old_text": "X = 1", "new_text": "X = 99"},
                    )
                ],
                model="fake",
            ),
            ProviderResponse(content="Edit was rejected by user.", model="fake"),
        ]
    )

    # Diff approval rejects the write even though yes_assumptions=True
    tools = WorkspaceTools(tmp_path, approval_callback=lambda _p, _d: False)
    gate = AssumptionGate(assumption_callback=None, yes_assumptions=True)
    runner = AgentRunner(tmp_path, provider=provider, tools=tools, assumption_gate=gate)

    res = runner.run("Change X")
    assert res.status == "completed"
    assert res.assumptions[0].status == "unreviewed"
    assert (tmp_path / "mod.py").read_text(encoding="utf-8") == "X = 1\n"


def test_repeat_call_loop_and_max_steps_safeguards(tmp_path: Path) -> None:
    identical_call = ProviderResponse(
        content="",
        tool_calls=[_tc("c", "list_files", {"subpath": "."})],
        model="fake",
    )
    loop_provider = FakeProvider([identical_call, identical_call, identical_call, identical_call])
    runner_loop = AgentRunner(tmp_path, provider=loop_provider)
    res_loop = runner_loop.run("Loop forever")
    assert res_loop.status == "loop_detected"
    assert "repeated 3 times" in res_loop.final_response

    # Max 15 steps with distinct tool calls
    distinct_responses = [
        ProviderResponse(
            content="",
            tool_calls=[_tc(f"c{i}", "list_files", {"subpath": ".", "max_entries": i + 1})],
            model="fake",
        )
        for i in range(16)
    ]
    max_provider = FakeProvider(distinct_responses)
    runner_max = AgentRunner(tmp_path, provider=max_provider, max_steps=15)
    res_max = runner_max.run("Never finishes")
    assert res_max.status == "max_steps"
    assert "15 steps" in res_max.final_response


def test_malformed_tool_recovery_and_trace_secret_redaction(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            ProviderResponse(
                content="",
                tool_calls=[_tc("c1", "nonexistent_tool", {"foo": "bar"})],
                model="fake",
            ),
            ProviderResponse(
                content="Done. Found token sk-1234567890abcdef1234 and api_key=supersecretvalue.",
                model="fake",
            ),
        ]
    )

    runner = AgentRunner(tmp_path, provider=provider)
    res = runner.run("Recover from bad tool")
    assert res.status == "completed"
    assert res.steps[0].error is not None
    assert "Unknown tool" in res.steps[0].error

    assert res.trace_path is not None
    assert res.trace_path.is_file()
    trace_text = res.trace_path.read_text(encoding="utf-8")
    assert "sk-1234567890abcdef1234" not in trace_text
    assert "supersecretvalue" not in trace_text
    assert "[REDACTED]" in trace_text

    parsed = json.loads(trace_text)
    assert parsed["status"] == "completed"
    assert redact_secrets("Bearer my_secret_token_12345") == "Bearer [REDACTED]"
