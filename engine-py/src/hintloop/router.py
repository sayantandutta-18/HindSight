"""Deterministic multi-signal task router mirrored with packages/core-ts."""

from __future__ import annotations

from pydantic import BaseModel, Field

from hintloop.catalog import check_ram_fit
from hintloop.config import ModelSpec, ModelTier

FRONTIER_KEYWORDS = (
    "refactor",
    "architecture",
    "security",
    "migration",
    "concurrency",
    "race condition",
    "distributed",
    "redesign",
    "authentication",
    "encryption",
)

MID_KEYWORDS = (
    "bug",
    "fix",
    "test",
    "feature",
    "api",
    "endpoint",
    "schema",
    "parser",
)

LOCAL_KEYWORDS = (
    "typo",
    "docstring",
    "comment",
    "format",
    "lint",
    "readme",
    "rename",
    "spelling",
)

CORE_PATH_MARKERS = (
    "src/core/",
    "/core/",
    "engine-py/",
    "safety",
    "sandbox",
)

SYSTEMS_EXTENSIONS = (".rs", ".sql", ".proto")

_TIER_FALLBACK_ORDER: dict[ModelTier, tuple[ModelTier, ...]] = {
    "local": ("local", "mid", "frontier"),
    "mid": ("mid", "frontier", "local"),
    "frontier": ("frontier", "mid", "local"),
}


class RoutingSignal(BaseModel):
    """Individual explainable signal contributing to a routing decision."""

    name: str
    weight: int
    detail: str


class RoutingInput(BaseModel):
    """Input metadata for task classification."""

    task: str
    files: list[str] = Field(default_factory=list)
    attempt: int = 1
    previous_failed: bool = False
    requires_tools: bool = True


class RoutingDecision(BaseModel):
    """Structured output of `classify_task`."""

    tier: ModelTier
    score: int
    signals: list[RoutingSignal]
    reason: str


def _find_matched_keyword(lower_task: str, keywords: tuple[str, ...]) -> str | None:
    for kw in keywords:
        if kw in lower_task:
            return kw
    return None


def _is_core_or_systems_path(file_path: str) -> bool:
    normalized = file_path.replace("\\", "/").lower()
    for marker in CORE_PATH_MARKERS:
        if normalized.startswith(marker) or marker in normalized:
            return True
    return any(normalized.endswith(ext) for ext in SYSTEMS_EXTENSIONS)


def _score_to_tier(score: int) -> ModelTier:
    if score <= 0:
        return "local"
    if score <= 2:
        return "mid"
    return "frontier"


def _promote_tier(tier: ModelTier) -> ModelTier:
    if tier == "local":
        return "mid"
    return "frontier"


def classify_task(routing_input: RoutingInput) -> RoutingDecision:
    """Classify a task into `local`, `mid`, or `frontier` with explainable signals."""
    files = routing_input.files
    attempt = routing_input.attempt
    previous_failed = routing_input.previous_failed
    lower_task = routing_input.task.lower()

    score = 0
    signals: list[RoutingSignal] = []

    frontier_kw = _find_matched_keyword(lower_task, FRONTIER_KEYWORDS)
    if frontier_kw is not None:
        score += 3
        signals.append(
            RoutingSignal(
                name="keyword_frontier",
                weight=3,
                detail=f"Matched frontier keyword '{frontier_kw}'",
            )
        )

    mid_kw = _find_matched_keyword(lower_task, MID_KEYWORDS)
    if mid_kw is not None:
        score += 1
        signals.append(
            RoutingSignal(
                name="keyword_mid",
                weight=1,
                detail=f"Matched mid-tier keyword '{mid_kw}'",
            )
        )

    local_kw = _find_matched_keyword(lower_task, LOCAL_KEYWORDS)
    if local_kw is not None:
        score -= 1
        signals.append(
            RoutingSignal(
                name="keyword_local",
                weight=-1,
                detail=f"Matched local keyword '{local_kw}'",
            )
        )

    if len(files) >= 3:
        score += 2
        signals.append(
            RoutingSignal(
                name="file_count_high",
                weight=2,
                detail=f"{len(files)} target files (>= 3)",
            )
        )
    elif len(files) == 2:
        score += 1
        signals.append(
            RoutingSignal(
                name="file_count_medium",
                weight=1,
                detail="2 target files",
            )
        )
    else:
        signals.append(
            RoutingSignal(
                name="file_count_low",
                weight=0,
                detail=f"{len(files)} target file(s)",
            )
        )

    core_files = [f for f in files if _is_core_or_systems_path(f)]
    if core_files:
        score += 1
        signals.append(
            RoutingSignal(
                name="file_pattern_core",
                weight=1,
                detail=f"Core/systems path matched ({core_files[0]})",
            )
        )

    tier = _score_to_tier(score)

    if previous_failed or attempt > 1:
        score += 2
        prev_tier = tier
        tier = _promote_tier(tier)
        failed_js = "true" if previous_failed else "false"
        signals.append(
            RoutingSignal(
                name="failure_escalation",
                weight=2,
                detail=(
                    f"Escalated from {prev_tier} to {tier} "
                    f"(attempt={attempt}, previous_failed={failed_js})"
                ),
            )
        )

    signal_summary = ", ".join(
        f"{s.name}({'+' if s.weight >= 0 else ''}{s.weight})" for s in signals
    )
    reason = f"Selected '{tier}' tier (score={score}): {signal_summary}"

    return RoutingDecision(
        tier=tier,
        score=score,
        signals=signals,
        reason=reason,
    )


def select_model_for_tier(
    tier: ModelTier,
    catalog: list[ModelSpec],
    available_ram_gb: float,
    ready_model_ids: set[str],
    requires_tools: bool = True,
) -> ModelSpec | None:
    """Pick the best fitting, ready model for `tier`, falling back across tiers if needed."""
    for candidate_tier in _TIER_FALLBACK_ORDER[tier]:
        for model in catalog:
            if model.tier != candidate_tier:
                continue
            if model.id not in ready_model_ids:
                continue
            if not check_ram_fit(available_ram_gb, model.ram_gb):
                continue
            if requires_tools and not model.supports_tools:
                continue
            return model
    return None
