import { describe, expect, it } from "vitest";
import {
  CORE_VERSION,
  getCoreVersion,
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
});
