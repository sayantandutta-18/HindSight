import { describe, expect, it } from "vitest";
import {
  CORE_VERSION,
  RAM_OVERHEAD_MULTIPLIER,
  checkRamFit,
  getCoreVersion,
  type ModelProvider,
  type ModelSpec,
  type ModelTier,
  type RoutingDecision,
  type RoutingSignal,
} from "../src/index.js";

describe("@hintloop/core", () => {
  it("returns the core version", () => {
    expect(CORE_VERSION).toBe("0.1.0");
    expect(getCoreVersion()).toBe("0.1.0");
  });

  it("supports shared routing types", () => {
    const tier: ModelTier = "local";
    const signal: RoutingSignal = {
      name: "keyword",
      weight: 1.0,
      reason: "Simple docstring update",
    };
    const decision: RoutingDecision = {
      tier,
      modelId: "qwen2.5-coder:7b",
      fallbackChain: ["gemini-2.5-flash"],
      signals: [signal],
    };

    expect(decision.tier).toBe("local");
    expect(decision.signals).toHaveLength(1);
    expect(decision.fallbackChain).toEqual(["gemini-2.5-flash"]);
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
});
