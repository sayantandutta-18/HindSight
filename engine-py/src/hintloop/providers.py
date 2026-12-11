"""Unified OpenAI-compatible provider client and offline FakeProvider."""

from __future__ import annotations

import json
import os
from collections.abc import Sequence
from typing import Any, Protocol

import httpx
from pydantic import BaseModel, Field

from hintloop.config import ModelSpec


class ProviderError(RuntimeError):
    """Actionable error raised when an LLM provider request fails or is misconfigured."""


class ToolCall(BaseModel):
    """Parsed tool invocation returned by a chat completion model."""

    id: str
    name: str
    arguments: dict[str, Any] = Field(default_factory=dict)


class ProviderResponse(BaseModel):
    """Normalized response from any chat completion provider."""

    content: str = ""
    tool_calls: list[ToolCall] = Field(default_factory=list)
    model: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cost_usd: float = 0.0


class ChatProvider(Protocol):
    """Protocol implemented by live and fake LLM providers."""

    def chat(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
    ) -> ProviderResponse:
        """Send a chat completion request and return a normalized response."""


def _parse_tool_calls(raw_calls: list[dict[str, Any]] | None) -> list[ToolCall]:
    if not raw_calls:
        return []

    parsed: list[ToolCall] = []
    for call in raw_calls:
        func = call.get("function", {})
        raw_args = func.get("arguments", {})
        if isinstance(raw_args, str):
            try:
                args = json.loads(raw_args) if raw_args.strip() else {}
            except json.JSONDecodeError as exc:
                raise ProviderError(
                    f"Model returned invalid JSON arguments for tool '{func.get('name', '')}': "
                    f"{exc}"
                ) from exc
        elif isinstance(raw_args, dict):
            args = raw_args
        else:
            args = {}

        parsed.append(
            ToolCall(
                id=str(call.get("id", "")),
                name=str(func.get("name", "")),
                arguments=args,
            )
        )
    return parsed


def _extract_http_error_detail(response: httpx.Response) -> str:
    try:
        payload = response.json()
        if isinstance(payload, dict):
            err = payload.get("error")
            if isinstance(err, dict) and err.get("message"):
                return str(err["message"])
            if err:
                return str(err)
            if payload.get("message"):
                return str(payload["message"])
    except ValueError:
        pass
    text = response.text.strip()
    return text[:200] if text else response.reason_phrase


class OpenAICompatibleProvider:
    """Unified `/chat/completions` client for Ollama, Gemini, Groq, and OpenRouter."""

    def __init__(
        self,
        model: ModelSpec,
        timeout: float = 60.0,
        client: httpx.Client | None = None,
    ) -> None:
        self.model = model
        self.timeout = timeout
        self._client = client

    def _resolve_headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.model.api_key_env:
            api_key = os.environ.get(self.model.api_key_env, "").strip()
            if not api_key:
                raise ProviderError(
                    f"Missing environment variable '{self.model.api_key_env}' for provider "
                    f"'{self.model.provider}'. Set it before using '{self.model.id}'."
                )
            headers["Authorization"] = f"Bearer {api_key}"
        return headers

    def chat(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
    ) -> ProviderResponse:
        """Send a `/chat/completions` request and normalize text + tool calls."""
        headers = self._resolve_headers()
        endpoint = f"{self.model.base_url.rstrip('/')}/chat/completions"

        payload: dict[str, Any] = {
            "model": self.model.id,
            "messages": messages,
        }
        if tools is not None:
            payload["tools"] = tools

        try:
            if self._client is not None:
                response = self._client.post(
                    endpoint,
                    headers=headers,
                    json=payload,
                    timeout=self.timeout,
                )
            else:
                with httpx.Client(timeout=self.timeout) as client:
                    response = client.post(endpoint, headers=headers, json=payload)
        except httpx.ConnectError as exc:
            raise ProviderError(
                f"Connection refused by {self.model.base_url} for '{self.model.id}'. "
                f"Ensure {self.model.provider} is running and reachable."
            ) from exc
        except httpx.TimeoutException as exc:
            raise ProviderError(
                f"Request to '{self.model.id}' ({self.model.provider}) timed out after "
                f"{self.timeout}s."
            ) from exc
        except httpx.HTTPError as exc:
            raise ProviderError(
                f"Network error talking to '{self.model.id}' ({self.model.provider}): {exc}"
            ) from exc

        if response.status_code >= 400:
            detail = _extract_http_error_detail(response)
            raise ProviderError(
                f"HTTP {response.status_code} from {self.model.provider} "
                f"({self.model.id}): {detail}"
            )

        try:
            data = response.json()
        except ValueError as exc:
            raise ProviderError(
                f"Invalid JSON response from {self.model.provider} ({self.model.id})."
            ) from exc

        choices = data.get("choices") or []
        if not choices:
            raise ProviderError(
                f"Empty choices returned by {self.model.provider} ({self.model.id})."
            )

        message = choices[0].get("message", {})
        content = message.get("content") or ""
        tool_calls = _parse_tool_calls(message.get("tool_calls"))
        usage = data.get("usage") or {}

        return ProviderResponse(
            content=str(content),
            tool_calls=tool_calls,
            model=str(data.get("model", self.model.id)),
            prompt_tokens=int(usage.get("prompt_tokens", 0) or 0),
            completion_tokens=int(usage.get("completion_tokens", 0) or 0),
            cost_usd=0.0,
        )


class FakeProvider:
    """Deterministic offline provider returning scripted responses for unit tests."""

    def __init__(self, responses: Sequence[ProviderResponse | str]) -> None:
        self._responses: list[ProviderResponse] = [
            item
            if isinstance(item, ProviderResponse)
            else ProviderResponse(content=item, model="fake-model")
            for item in responses
        ]
        self._index = 0
        self.calls: list[dict[str, Any]] = []

    def chat(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
    ) -> ProviderResponse:
        """Record the call and return the next scripted response."""
        self.calls.append({"messages": messages, "tools": tools})
        if self._index >= len(self._responses):
            raise ProviderError("FakeProvider exhausted all scripted responses.")
        reply = self._responses[self._index]
        self._index += 1
        return reply
