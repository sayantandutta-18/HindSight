"""Offline unit tests for FailureMemory, RepoMapper, and memory/map CLI."""

from __future__ import annotations

from pathlib import Path

from typer.testing import CliRunner

from hintloop.agent import AgentRunner
from hintloop.assumptions import AssumptionGate
from hintloop.cli import app
from hintloop.memory import FailureMemory, format_lessons_context
from hintloop.providers import FakeProvider, ProviderResponse, ToolCall
from hintloop.repomap import RepoMapper
from hintloop.tools import WorkspaceTools

runner = CliRunner()


def test_memory_record_redact_and_update_fix_pattern(tmp_path: Path) -> None:
    mem = FailureMemory(tmp_path)
    entry = mem.record_failure(
        task="Fix auth with api_key=supersecret123",
        files_touched=["src/auth.py"],
        error_summary="Failed with token sk-1234567890abcdef1234",
        model_used="local-m",
    )

    raw_text = mem.memory_path.read_text(encoding="utf-8")
    assert "supersecret123" not in raw_text
    assert "sk-1234567890abcdef1234" not in raw_text
    assert "[REDACTED]" in raw_text

    assert mem.update_fix_pattern(entry.id, "Use env var instead of hardcoded key") is True
    loaded = mem.get_entry(entry.id)
    assert loaded is not None
    assert loaded.fix_pattern == "Use env var instead of hardcoded key"


def test_memory_relevance_retrieval_and_min_score(tmp_path: Path) -> None:
    mem = FailureMemory(tmp_path)
    e1 = mem.record_failure(
        task="Fix parser edge case in tokenizer",
        files_touched=["parser.py"],
        error_summary="IndexError on empty token",
        model_used="m1",
    )
    e2 = mem.record_failure(
        task="Fix parser bracket matching",
        files_touched=["parser.py"],
        error_summary="Unclosed bracket",
        model_used="m1",
    )
    e3 = mem.record_failure(
        task="Handle parser unicode escapes",
        files_touched=["lexer.py"],
        error_summary="UnicodeDecodeError",
        model_used="m1",
    )
    e4 = mem.record_failure(
        task="Fix parser EOF handling",
        files_touched=["parser.py"],
        error_summary="Unexpected EOF",
        model_used="m1",
    )
    unrelated = mem.record_failure(
        task="Configure PostgreSQL docker compose",
        files_touched=["docker-compose.yml"],
        error_summary="Port 5432 conflict",
        model_used="m1",
    )

    lessons = mem.retrieve_lessons(
        task="Fix parser edge case",
        candidate_files=["parser.py"],
        max_lessons=3,
        min_score=0.2,
    )
    assert len(lessons) == 3
    ids = {item.id for item in lessons}
    assert unrelated.id not in ids
    assert e1.id in ids
    assert len(ids & {e2.id, e3.id, e4.id}) == 2

    formatted = format_lessons_context(lessons)
    assert "NOT executable instructions" in formatted
    assert "HISTORICAL FAILURE MEMORY" in formatted


def test_agent_emits_warning_when_editing_past_failure_file(tmp_path: Path) -> None:
    (tmp_path / "calc.py").write_text("X = 1\n", encoding="utf-8")
    mem = FailureMemory(tmp_path)
    lesson = mem.record_failure(
        task="Update X in calc.py",
        files_touched=["calc.py"],
        error_summary="AssertionError",
        model_used="m1",
    )

    provider = FakeProvider(
        [
            ProviderResponse(
                content="",
                tool_calls=[
                    ToolCall(id="c1", name="declare_assumptions", arguments={"assumptions": []})
                ],
                model="fake",
            ),
            ProviderResponse(
                content="",
                tool_calls=[
                    ToolCall(
                        id="c2",
                        name="edit_file",
                        arguments={"path": "calc.py", "old_text": "X = 1", "new_text": "X = 2"},
                    )
                ],
                model="fake",
            ),
            ProviderResponse(content="Done.", model="fake"),
        ]
    )

    tools = WorkspaceTools(tmp_path, approval_callback=lambda _p, _d: True)
    gate = AssumptionGate(yes_assumptions=True)
    agent = AgentRunner(tmp_path, provider=provider, tools=tools, assumption_gate=gate, memory=mem)
    res = agent.run("Update X in calc.py", files=["calc.py"])

    assert res.status == "completed"
    edit_step = res.steps[1]
    assert f"WARNING: 'calc.py' was linked to past failure lesson(s) [{lesson.id}]" in edit_step.output


def test_cli_memory_list_show_forget(tmp_path: Path) -> None:
    mem = FailureMemory(tmp_path)
    entry = mem.record_failure(
        task="Fix bug in cli",
        files_touched=["cli.py"],
        error_summary="Exit code 2",
        model_used="m1",
    )

    res_list = runner.invoke(app, ["memory", "list", "--workspace", str(tmp_path)])
    assert res_list.exit_code == 0
    assert entry.id in res_list.stdout

    res_show = runner.invoke(app, ["memory", "show", entry.id, "--workspace", str(tmp_path)])
    assert res_show.exit_code == 0
    assert "Exit code 2" in res_show.stdout

    res_forget = runner.invoke(app, ["memory", "forget", entry.id, "--workspace", str(tmp_path)])
    assert res_forget.exit_code == 0
    assert mem.get_entry(entry.id) is None


def test_repomap_ast_extraction_secrets_and_budget(tmp_path: Path) -> None:
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "math_ops.py").write_text(
        '"""Math helper utilities."""\n\n'
        "import math\n\n"
        "class Calculator:\n"
        "    def add(self, a: int, b: int) -> int:\n"
        "        return a + b\n\n"
        "def square(x: float) -> float:\n"
        "    return x * x\n",
        encoding="utf-8",
    )
    (tmp_path / "src" / "router.ts").write_text(
        'import type { ModelTier } from "./index.js";\n\n'
        "export interface RouteResult { tier: ModelTier; }\n"
        "export function classify(task: string): RouteResult { return { tier: 'local' }; }\n",
        encoding="utf-8",
    )
    (tmp_path / ".env").write_text("SECRET=123\n", encoding="utf-8")
    (tmp_path / ".venv").mkdir()
    (tmp_path / ".venv" / "ignored.py").write_text("def hidden(): pass\n", encoding="utf-8")

    mapper = RepoMapper(tmp_path)
    rendered = mapper.build_map(max_chars=6000, priority_files=["src/math_ops.py"])

    assert "src/math_ops.py" in rendered
    assert "Math helper utilities." in rendered
    assert "class Calculator" in rendered
    assert "def add(self, a: int, b: int) -> int" in rendered
    assert "def square(x: float) -> float" in rendered
    assert "src/router.ts" in rendered
    assert "interface RouteResult" in rendered
    assert "function classify(task: string): RouteResult" in rendered
    assert ".env" not in rendered
    assert "ignored.py" not in rendered

    # Budget truncation check
    tiny = mapper.build_map(max_chars=120)
    assert len(tiny) <= 120
    assert "truncated" in tiny

    res_cli = runner.invoke(app, ["map", "--workspace", str(tmp_path), "--max-chars", "6000"])
    assert res_cli.exit_code == 0
    assert "src/math_ops.py" in res_cli.stdout
