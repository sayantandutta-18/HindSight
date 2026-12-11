"""Shared model catalog loader and hardware RAM fit filtering."""

from __future__ import annotations

import json
from pathlib import Path

import psutil

from hintloop.config import HintLoopConfig, ModelSpec

RAM_OVERHEAD_MULTIPLIER = 1.3


def find_default_catalog_path() -> Path:
    """Locate `shared/catalog.json` relative to the repository root."""
    repo_root = Path(__file__).resolve().parents[3]
    return repo_root / "shared" / "catalog.json"


def load_catalog(
    catalog_path: Path | None = None,
    config: HintLoopConfig | None = None,
) -> list[ModelSpec]:
    """Load and validate models from `shared/catalog.json`, applying config overrides."""
    path = catalog_path if catalog_path is not None else find_default_catalog_path()
    raw_items = json.loads(path.read_text(encoding="utf-8"))
    models = [ModelSpec.model_validate(item) for item in raw_items]

    if config is None:
        return models

    # Apply custom Ollama base URL if configured.
    updated: list[ModelSpec] = []
    for model in models:
        if model.provider == "ollama" and config.ollama_base_url:
            updated.append(model.model_copy(update={"base_url": config.ollama_base_url}))
        else:
            updated.append(model)

    if not config.model_order:
        return updated

    order_rank = {model_id: idx for idx, model_id in enumerate(config.model_order)}
    return sorted(updated, key=lambda m: (order_rank.get(m.id, len(order_rank)), 0))


def get_available_ram_gb() -> float:
    """Return currently available system RAM in GiB."""
    return psutil.virtual_memory().available / (1024**3)


def check_ram_fit(available_ram_gb: float, model_ram_gb: float | None) -> bool:
    """Return True if a model fits in RAM with a 1.3x KV-cache safety margin."""
    if model_ram_gb is None:
        return True
    return available_ram_gb >= model_ram_gb * RAM_OVERHEAD_MULTIPLIER


def filter_fitting_models(
    models: list[ModelSpec],
    available_ram_gb: float | None = None,
) -> list[ModelSpec]:
    """Return only models that fit in available system RAM (cloud models always fit)."""
    avail = available_ram_gb if available_ram_gb is not None else get_available_ram_gb()
    return [m for m in models if check_ram_fit(avail, m.ram_gb)]


def get_model_by_id(models: list[ModelSpec], model_id: str) -> ModelSpec | None:
    """Find a model in the catalog by exact ID."""
    for model in models:
        if model.id == model_id:
            return model
    return None
