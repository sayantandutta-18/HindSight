import { checkRamFit, type ModelSpec, type ModelTier } from "./index.js";

export interface RoutingSignal {
  name: string;
  weight: number;
  detail: string;
}

export interface RoutingInput {
  task: string;
  files?: string[];
  attempt?: number;
  previous_failed?: boolean;
  requires_tools?: boolean;
}

export interface RoutingDecision {
  tier: ModelTier;
  score: number;
  signals: RoutingSignal[];
  reason: string;
}

const FRONTIER_KEYWORDS = [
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
] as const;

const MID_KEYWORDS = [
  "bug",
  "fix",
  "test",
  "feature",
  "api",
  "endpoint",
  "schema",
  "parser",
] as const;

const LOCAL_KEYWORDS = [
  "typo",
  "docstring",
  "comment",
  "format",
  "lint",
  "readme",
  "rename",
  "spelling",
] as const;

const CORE_PATH_MARKERS = [
  "src/core/",
  "/core/",
  "engine-py/",
  "safety",
  "sandbox",
] as const;

const SYSTEMS_EXTENSIONS = [".rs", ".sql", ".proto"] as const;

function findMatchedKeyword(
  lowerTask: string,
  keywords: readonly string[]
): string | null {
  for (const kw of keywords) {
    if (lowerTask.includes(kw)) {
      return kw;
    }
  }
  return null;
}

function isCoreOrSystemsPath(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/").toLowerCase();
  for (const marker of CORE_PATH_MARKERS) {
    if (normalized.startsWith(marker) || normalized.includes(marker)) {
      return true;
    }
  }
  for (const ext of SYSTEMS_EXTENSIONS) {
    if (normalized.endsWith(ext)) {
      return true;
    }
  }
  return false;
}

function scoreToTier(score: number): ModelTier {
  if (score <= 0) {
    return "local";
  }
  if (score <= 2) {
    return "mid";
  }
  return "frontier";
}

function promoteTier(tier: ModelTier): ModelTier {
  if (tier === "local") {
    return "mid";
  }
  return "frontier";
}

export function classifyTask(input: RoutingInput): RoutingDecision {
  const files = input.files ?? [];
  const attempt = input.attempt ?? 1;
  const previousFailed = input.previous_failed ?? false;
  const lowerTask = input.task.toLowerCase();

  let score = 0;
  const signals: RoutingSignal[] = [];

  const frontierKw = findMatchedKeyword(lowerTask, FRONTIER_KEYWORDS);
  if (frontierKw !== null) {
    score += 3;
    signals.push({
      name: "keyword_frontier",
      weight: 3,
      detail: `Matched frontier keyword '${frontierKw}'`,
    });
  }

  const midKw = findMatchedKeyword(lowerTask, MID_KEYWORDS);
  if (midKw !== null) {
    score += 1;
    signals.push({
      name: "keyword_mid",
      weight: 1,
      detail: `Matched mid-tier keyword '${midKw}'`,
    });
  }

  const localKw = findMatchedKeyword(lowerTask, LOCAL_KEYWORDS);
  if (localKw !== null) {
    score -= 1;
    signals.push({
      name: "keyword_local",
      weight: -1,
      detail: `Matched local keyword '${localKw}'`,
    });
  }

  if (files.length >= 3) {
    score += 2;
    signals.push({
      name: "file_count_high",
      weight: 2,
      detail: `${files.length} target files (>= 3)`,
    });
  } else if (files.length === 2) {
    score += 1;
    signals.push({
      name: "file_count_medium",
      weight: 1,
      detail: "2 target files",
    });
  } else {
    signals.push({
      name: "file_count_low",
      weight: 0,
      detail: `${files.length} target file(s)`,
    });
  }

  const coreFiles = files.filter(isCoreOrSystemsPath);
  if (coreFiles.length > 0) {
    score += 1;
    signals.push({
      name: "file_pattern_core",
      weight: 1,
      detail: `Core/systems path matched (${coreFiles[0]})`,
    });
  }

  let tier = scoreToTier(score);

  if (previousFailed || attempt > 1) {
    score += 2;
    const prevTier = tier;
    tier = promoteTier(tier);
    signals.push({
      name: "failure_escalation",
      weight: 2,
      detail: `Escalated from ${prevTier} to ${tier} (attempt=${attempt}, previous_failed=${previousFailed})`,
    });
  }

  const reason = `Selected '${tier}' tier (score=${score}): ${signals
    .map((s) => `${s.name}(${s.weight >= 0 ? "+" : ""}${s.weight})`)
    .join(", ")}`;

  return {
    tier,
    score,
    signals,
    reason,
  };
}

const TIER_FALLBACK_ORDER: Record<ModelTier, readonly ModelTier[]> = {
  local: ["local", "mid", "frontier"],
  mid: ["mid", "frontier", "local"],
  frontier: ["frontier", "mid", "local"],
};

export function selectModelForTier(
  tier: ModelTier,
  catalog: ModelSpec[],
  availableRamGb: number,
  readyModelIds: Set<string>,
  requiresTools = true
): ModelSpec | null {
  for (const candidateTier of TIER_FALLBACK_ORDER[tier]) {
    for (const model of catalog) {
      if (model.tier !== candidateTier) {
        continue;
      }
      if (!readyModelIds.has(model.id)) {
        continue;
      }
      if (!checkRamFit(availableRamGb, model.ram_gb)) {
        continue;
      }
      if (requiresTools && !model.supports_tools) {
        continue;
      }
      return model;
    }
  }
  return null;
}
