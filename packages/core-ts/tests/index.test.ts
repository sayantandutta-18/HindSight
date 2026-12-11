import { describe, expect, it } from "vitest";
import {
  CORE_VERSION,
  RAM_OVERHEAD_MULTIPLIER,
  checkRamFit,
  getCoreVersion,
  type AgentStepRecord,
  type AssumptionRecord,
  type AssumptionStatus,
  type ModelProvider,
  type ModelSpec,
  type ModelTier,
  type RoutingDecision,
  type RoutingSignal,
  type VerificationReport,
  type VerificationStatus,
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
});
