export type ModelTier = "local" | "mid" | "frontier";
export type ModelProvider = "ollama" | "gemini" | "groq" | "openrouter";

export interface ModelSpec {
  id: string;
  name: string;
  tier: ModelTier;
  provider: ModelProvider;
  base_url: string;
  api_key_env: string | null;
  ram_gb: number | null;
  supports_tools: boolean;
  license: string;
}

export {
  classifyTask,
  selectModelForTier,
  type RoutingDecision,
  type RoutingInput,
  type RoutingSignal,
} from "./router.js";
export {
  classifyCommandPolicy,
  detectPromptInjection,
  isBlockedSecretPath,
  normalizeRelativePath,
  type CommandPolicyResult,
  type CommandPolicyStatus,
} from "./safety.js";

export type AssumptionStatus =
  | "approved"
  | "corrected"
  | "unreviewed"
  | "rejected";

export interface AssumptionRecord {
  declared: string[];
  status: AssumptionStatus;
  corrected?: string[] | null;
}

export interface AgentStepRecord {
  step: number;
  tool_name: string | null;
  arguments: Record<string, unknown>;
  output: string;
  error?: string | null;
}

export type VerificationStatus = "passed" | "failed" | "could_not_run";

export interface VerificationReport {
  status: VerificationStatus;
  commands: string[][];
  output: string;
  tampering_warnings: string[];
  tier_used?: ModelTier | null;
  model_used?: string | null;
  attempt: number;
}

export interface MemoryEntry {
  id: string;
  timestamp: string;
  task: string;
  files_touched: string[];
  error_summary: string;
  fix_pattern?: string | null;
  model_used: string;
}

export interface RepoMapFileSummary {
  path: string;
  language: "python" | "typescript" | "javascript";
  docstring?: string | null;
  imports: string[];
  symbols: string[];
}

export interface WebRunRequest {
  task: string;
  verify?: string | null;
  model?: string | null;
  yes_assumptions?: boolean;
}

export interface WebPendingApproval {
  approval_id: string;
  kind: "assumption" | "diff" | "command" | "worktree_apply";
  payload: Record<string, unknown>;
}

export interface WebRunEvent {
  event_type:
    | "routing"
    | "step"
    | "pending_approval"
    | "verification"
    | "completed"
    | "error";
  data: Record<string, unknown>;
}

export interface ReplayModelStats {
  model_id: string;
  passed: number;
  tried: number;
  pass_rate: number;
  avg_time_s: number;
}

export interface ReplayReport {
  timestamp: string;
  verify_command: string;
  models: ReplayModelStats[];
  skipped_commits: Array<{ commit: string; subject: string; reason: string }>;
  small_sample_warning?: string | null;
  safety_notice: string;
}

export const CORE_VERSION = "0.1.0";
export const RAM_OVERHEAD_MULTIPLIER = 1.3;

export function getCoreVersion(): string {
  return CORE_VERSION;
}

export function checkRamFit(
  availableRamGb: number,
  modelRamGb: number | null
): boolean {
  if (modelRamGb === null) {
    return true;
  }
  return availableRamGb >= modelRamGb * RAM_OVERHEAD_MULTIPLIER;
}
