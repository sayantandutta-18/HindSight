"""Offline unit tests for catalog, config, providers, and models/ask CLI."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from typer.testing import CliRunner

from hintloop.catalog import (
    RAM_OVERHEAD_MULTIPLIER,
    check_ram_fit,
    filter_fitting_models,
    get_model_by_id,
    load_catalog,
)
from hintloop.cli import app
from hintloop.config import HintLoopConfig, ModelSpec, load_config
from hintloop.providers import (
    FakeProvider,
    OpenAICompatibleProvider,
    ProviderError,
    ProviderResponse,
    ToolCall,
)

runner = CliRunner()


def _local_model() -> ModelSpec:
    return ModelSpec(
        id="qwen2.5-coder:3b",
        name="Qwen 2.5 Coder 3B",
        tier="local",
        provider="ollama",
        base_url="http://localhost:11434/v1",
        api_key_env=None,
        ram_gb=2.5,
        supports_tools=True,
        license="Apache-2.0",
    )


def _cloud_model() -> ModelSpec:
    return ModelSpec(
        id="gemini-2.5-flash",
        name="Gemini 2.5 Flash",
        tier="mid",
        provider="gemini",
        base_url="https://generativelanguage.googleapis.com/v1beta/openai/",
        api_key_env="GEMINI_API_KEY",
        ram_gb=None,
        supports_tools=True,
        license="Proprietary-Free-Tier",
    )


def test_load_shared_catalog() -> None:
    models = load_catalog()
    assert len(models) >= 20
    tiers = {m.tier for m in models}
    assert tiers == {"local", "mid", "frontier"}

    deepseek = get_model_by_id(models, "deepseek-r1-distill-qwen:7b")
    assert deepseek is not None
    assert deepseek.supports_tools is False
    assert deepseek.ram_gb == 5.5

    openrouter_coder = get_model_by_id(models, "qwen/qwen3-coder:free")
    assert openrouter_coder is not None
    assert openrouter_coder.api_key_env == "OPENROUTER_API_KEY"
    assert openrouter_coder.ram_gb is None


def test_ram_fit_1_3x_boundary() -> None:
    assert RAM_OVERHEAD_MULTIPLIER == 1.3
    assert check_ram_fit(1.0, None) is True
    assert check_ram_fit(3.25, 2.5) is True  # 2.5 * 1.3 = 3.25 exact boundary
    assert check_ram_fit(3.24, 2.5) is False

    models = [_local_model(), _cloud_model()]
    fitting = filter_fitting_models(models, available_ram_gb=3.0)
    assert [m.id for m in fitting] == ["gemini-2.5-flash"]


def test_load_config_from_cwd_only(tmp_path: Path) -> None:
    cfg_file = tmp_path / "hintloop.toml"
    cfg_file.write_text(
        'default_model = "gemini-2.5-flash"\nmodel_order = ["gemini-2.5-flash"]\n',
        encoding="utf-8",
    )
    cfg = load_config(cwd=tmp_path)
    assert cfg.default_model == "gemini-2.5-flash"
    assert cfg.model_order == ["gemini-2.5-flash"]

    ordered = load_catalog(config=cfg)
    assert ordered[0].id == "gemini-2.5-flash"

    missing_cfg = load_config(cwd=tmp_path / "empty")
    assert missing_cfg == HintLoopConfig()


def test_fake_provider_scripted_replies_and_tool_calls() -> None:
    provider = FakeProvider(
        [
            ProviderResponse(
                content="",
                tool_calls=[
                    ToolCall(id="call_1", name="read_file", arguments={"path": "README.md"})
                ],
                model="fake-model",
            ),
            "ready",
        ]
    )

    first = provider.chat([{"role": "user", "content": "Inspect README"}])
    assert len(first.tool_calls) == 1
    assert first.tool_calls[0].name == "read_file"
    assert first.tool_calls[0].arguments == {"path": "README.md"}

    second = provider.chat([{"role": "user", "content": "Reply ready"}])
    assert second.content == "ready"
    assert len(provider.calls) == 2

    with pytest.raises(ProviderError, match="exhausted"):
        provider.chat([{"role": "user", "content": "extra"}])


def test_openai_compatible_provider_parses_tool_calls() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/chat/completions")
        body = json.loads(request.content.decode("utf-8"))
        assert body["model"] == "qwen2.5-coder:3b"
        assert "tools" in body
        return httpx.Response(
            200,
            json={
                "model": "qwen2.5-coder:3b",
                "choices": [
                    {
                        "message": {
                            "content": None,
                            "tool_calls": [
                                {
                                    "id": "tc_1",
                                    "type": "function",
                                    "function": {
                                        "name": "list_files",
                                        "arguments": '{"path": "."}',
                                    },
                                }
                            ],
                        }
                    }
                ],
                "usage": {"prompt_tokens": 12, "completion_tokens": 8},
            },
        )

    client = httpx.Client(transport=httpx.MockTransport(handler))
    provider = OpenAICompatibleProvider(_local_model(), client=client)
    res = provider.chat(
        [{"role": "user", "content": "list files"}],
        tools=[{"type": "function", "function": {"name": "list_files"}}],
    )
    assert res.content == ""
    assert res.prompt_tokens == 12
    assert res.completion_tokens == 8
    assert res.cost_usd == 0.0
    assert len(res.tool_calls) == 1
    assert res.tool_calls[0].name == "list_files"
    assert res.tool_calls[0].arguments == {"path": "."}


def test_openai_compatible_provider_missing_api_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    provider = OpenAICompatibleProvider(_cloud_model())
    with pytest.raises(ProviderError, match="GEMINI_API_KEY"):
        provider.chat([{"role": "user", "content": "hi"}])


def test_openai_compatible_provider_http_errors() -> None:
    def err_401(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": {"message": "Invalid API key"}})

    client_401 = httpx.Client(transport=httpx.MockTransport(err_401))
    provider = OpenAICompatibleProvider(_local_model(), client=client_401)
    with pytest.raises(ProviderError, match="HTTP 401.*Invalid API key"):
        provider.chat([{"role": "user", "content": "hi"}])

    def err_connect(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("Connection refused", request=request)

    client_conn = httpx.Client(transport=httpx.MockTransport(err_connect))
    provider_conn = OpenAICompatibleProvider(_local_model(), client=client_conn)
    with pytest.raises(ProviderError, match="Connection refused"):
        provider_conn.chat([{"role": "user", "content": "hi"}])

    def err_timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("Timed out", request=request)

    client_to = httpx.Client(transport=httpx.MockTransport(err_timeout))
    provider_to = OpenAICompatibleProvider(_local_model(), timeout=5.0, client=client_to)
    with pytest.raises(ProviderError, match="timed out after 5.0s"):
        provider_to.chat([{"role": "user", "content": "hi"}])


def test_cli_models_list_and_pull_cloud(monkeypatch: pytest.MonkeyPatch) -> None:
    class _FakeTagsResponse:
        status_code = 200

        def json(self) -> dict:
            return {"models": [{"name": "qwen2.5-coder:3b"}]}

    monkeypatch.setattr(httpx, "get", lambda *args, **kwargs: _FakeTagsResponse())
    monkeypatch.setenv("GEMINI_API_KEY", "dummy-test-value")

    res_list = runner.invoke(app, ["models", "list"], env={"COLUMNS": "140"})
    assert res_list.exit_code == 0
    assert "qwen2.5-coder:3b" in res_list.stdout
    assert "gemini-2.5-flash" in res_list.stdout
    assert "Ready" in res_list.stdout

    res_pull = runner.invoke(app, ["models", "pull", "gemini-2.5-flash"])
    assert res_pull.exit_code == 0
    assert "GEMINI_API_KEY" in res_pull.stdout


def test_cli_ask_mocked(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "dummy-test-value")

    def fake_chat(self, messages, tools=None) -> ProviderResponse:
        return ProviderResponse(content="ready", model=self.model.id)

    monkeypatch.setattr(OpenAICompatibleProvider, "chat", fake_chat)

    res = runner.invoke(app, ["ask", "Reply ready", "--model", "gemini-2.5-flash"])
    assert res.exit_code == 0
    assert "ready" in res.stdout
