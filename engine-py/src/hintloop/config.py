"""Configuration and model specification schemas for HintLoop."""

from __future__ import annotations

import tomllib
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

ModelTier = Literal["local", "mid", "frontier"]
ModelProvider = Literal["ollama", "gemini", "groq", "openrouter"]


class ModelSpec(BaseModel):
    """Declarative specification for a local or hosted free-tier model."""

    id: str
    name: str
    tier: ModelTier
    provider: ModelProvider
    base_url: str
    api_key_env: str | None = None
    ram_gb: float | None = None
    supports_tools: bool = True
    license: str


class HintLoopConfig(BaseModel):
    """Runtime configuration loaded from `hintloop.toml` in the current directory."""

    default_model: str | None = None
    model_order: list[str] = Field(default_factory=list)
    ollama_base_url: str = "http://localhost:11434/v1"
    timeout_seconds: float = 60.0


def load_config(cwd: Path | None = None) -> HintLoopConfig:
    """Load `hintloop.toml` from `cwd` (defaults to current working directory).

    Never reads configuration from an untrusted target workspace automatically.
    """
    base_dir = cwd if cwd is not None else Path.cwd()
    config_path = base_dir / "hintloop.toml"
    if not config_path.is_file():
        return HintLoopConfig()

    with config_path.open("rb") as fh:
        raw = tomllib.load(fh)
    return HintLoopConfig.model_validate(raw)
