"""Offline unit tests for HintLoop CLI."""

from __future__ import annotations

import httpx
from typer.testing import CliRunner

from hintloop.cli import app

runner = CliRunner()


class _FakeResponse:
    def __init__(self, status_code: int, payload: dict) -> None:
        self.status_code = status_code
        self._payload = payload

    def json(self) -> dict:
        return self._payload


def test_version_flag() -> None:
    result = runner.invoke(app, ["--version"])
    assert result.exit_code == 0
    assert "HintLoop v0.1.0" in result.stdout


def test_doctor_ollama_online(monkeypatch) -> None:
    def fake_get(url: str, timeout: float = 2.0) -> _FakeResponse:
        assert url == "http://localhost:11434/api/tags"
        assert timeout == 2.0
        return _FakeResponse(200, {"models": [{"name": "qwen2.5-coder:7b"}]})

    monkeypatch.setattr(httpx, "get", fake_get)

    result = runner.invoke(app, ["doctor"])
    assert result.exit_code == 0
    assert "Python" in result.stdout
    assert "System RAM" in result.stdout
    assert "Ollama" in result.stdout
    assert "Online (1 local model(s))" in result.stdout


def test_doctor_ollama_offline(monkeypatch) -> None:
    def fake_get(url: str, timeout: float = 2.0) -> _FakeResponse:
        raise httpx.ConnectError("Connection refused")

    monkeypatch.setattr(httpx, "get", fake_get)

    result = runner.invoke(app, ["doctor"])
    assert result.exit_code == 0
    assert "Ollama" in result.stdout
    assert "Offline (ConnectError)" in result.stdout
