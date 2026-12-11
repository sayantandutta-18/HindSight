import { describe, expect, it } from "vitest";
import {
  CORE_VERSION,
  RAM_OVERHEAD_MULTIPLIER,
  checkRamFit,
  getCoreVersion,
  type AgentStepRecord,
  type AssumptionRecord,
  type AssumptionStatus,
  type MemoryEntry,
  type ModelProvider,
  type ModelSpec,
  type ModelTier,
  type RepoMapFileSummary,
  type ReplayModelStats,
  type ReplayReport,
  type RoutingDecision,
  type RoutingSignal,
  type VerificationReport,
  type VerificationStatus,
  type WebPendingApproval,
  type WebRunEvent,
  type WebRunRequest,
} from "../src/index.js";

describe("@hintloop/core", () => {
  it("returns the core version", () => {
    expect(CORE_VERSION).toBe("0.1.0");
    expect(getCoreVersion()).toBe("0.1.0");
  });

  it("supports shared routing types", () => {
    const tier: ModelTier = "local";
    const signal: RoutingSignal = {
      name: "keyword_local",
      weight: -1,
      detail: "Matched local keyword 'docstring'",
    };
    const decision: RoutingDecision = {
      tier,
      score: -1,
      signals: [signal],
      reason: "Selected 'local' tier (score=-1): keyword_local(-1)",
    };

    expect(decision.tier).toBe("local");
    expect(decision.signals).toHaveLength(1);
    expect(decision.score).toBe(-1);
  });

  it("enforces the 1.3x RAM fit rule and ModelSpec types", () => {
    expect(RAM_OVERHEAD_MULTIPLIER).toBe(1.3);
    expect(checkRamFit(1.0, null)).toBe(true);
    expect(checkRamFit(3.25, 2.5)).toBe(true);
    expect(checkRamFit(3.24, 2.5)).toBe(false);

    const provider: ModelProvider = "ollama";
    const spec: ModelSpec = {
      id: "qwen2.5-coder:3b",
      name: "Qwen 2.5 Coder 3B",
      tier: "local",
      provider,
      base_url: "http://localhost:11434/v1",
      api_key_env: null,
      ram_gb: 2.5,
      supports_tools: true,
      license: "Apache-2.0",
    };

    expect(checkRamFit(4.0, spec.ram_gb)).toBe(true);
  });

  it("supports AssumptionRecord and AgentStepRecord types", () => {
    const status: AssumptionStatus = "corrected";
    const assumption: AssumptionRecord = {
      declared: ["Use MM/DD/YYYY"],
      status,
      corrected: ["Use ISO-8601"],
    };
    const step: AgentStepRecord = {
      step: 1,
      tool_name: "declare_assumptions",
      arguments: { assumptions: ["Use MM/DD/YYYY"] },
      output: "approved",
      error: null,
    };

    expect(assumption.status).toBe("corrected");
    expect(step.step).toBe(1);
  });

  it("supports VerificationStatus and VerificationReport types", () => {
    const status: VerificationStatus = "passed";
    const report: VerificationReport = {
      status,
      commands: [["pytest", "-q"]],
      output: "3 passed",
      tampering_warnings: [],
      tier_used: "mid",
      model_used: "gemini-2.5-flash",
      attempt: 2,
    };

    expect(report.status).toBe("passed");
    expect(report.attempt).toBe(2);
  });

  it("supports MemoryEntry and RepoMapFileSummary types", () => {
    const entry: MemoryEntry = {
      id: "abc12345",
      timestamp: "2026-12-12T00:00:00Z",
      task: "Fix parser",
      files_touched: ["parser.py"],
      error_summary: "IndexError",
      fix_pattern: "Check bounds",
      model_used: "qwen2.5-coder:3b",
    };
    const summary: RepoMapFileSummary = {
      path: "src/math_ops.py",
      language: "python",
      docstring: "Math utilities.",
      imports: ["math"],
      symbols: ["def add(a: int, b: int) -> int [L1-2]"],
    };

    expect(entry.files_touched).toEqual(["parser.py"]);
    expect(summary.language).toBe("python");
  });

  it("supports Web API contract types", () => {
    const req: WebRunRequest = {
      task: "Fix typo",
      verify: "auto",
      yes_assumptions: false,
    };
    const pending: WebPendingApproval = {
      approval_id: "ab12cd34",
      kind: "diff",
      payload: { path: "app.py", diff: "+x=2" },
    };
    const evt: WebRunEvent = {
      event_type: "pending_approval",
      data: { approval_id: pending.approval_id },
    };

    expect(req.verify).toBe("auto");
    expect(pending.kind).toBe("diff");
    expect(evt.event_type).toBe("pending_approval");
  });

  it("supports ReplayModelStats and ReplayReport types", () => {
    const stats: ReplayModelStats = {
      model_id: "qwen2.5-coder:3b",
      passed: 4,
      tried: 5,
      pass_rate: 0.8,
      avg_time_s: 3.25,
    };
    const report: ReplayReport = {
      timestamp: "20261212T000000Z",
      verify_command: "pytest -q",
      models: [stats],
      skipped_commits: [{ commit: "abc1234", subject: "Docs", reason: "No tests" }],
      small_sample_warning: null,
      safety_notice: "Run only on trusted repos.",
    };

    expect(report.models[0].pass_rate).toBe(0.8);
    expect(report.skipped_commits).toHaveLength(1);
  });
});
