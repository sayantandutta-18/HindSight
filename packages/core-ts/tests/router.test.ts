import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { classifyTask, type ModelTier } from "../src/index.js";

interface RoutingFixture {
  name: string;
  task: string;
  files: string[];
  attempt: number;
  previous_failed: boolean;
  requires_tools: boolean;
  expected_tier: ModelTier;
}

const fixturesPath = resolve(__dirname, "../../../shared/routing_fixtures.json");
const fixtures: RoutingFixture[] = JSON.parse(
  readFileSync(fixturesPath, "utf-8")
);

describe("classifyTask parity fixtures", () => {
  it("loads at least 12 routing fixtures", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(12);
  });

  for (const fixture of fixtures) {
    it(`routes '${fixture.name}' to '${fixture.expected_tier}'`, () => {
      const decision = classifyTask({
        task: fixture.task,
        files: fixture.files,
        attempt: fixture.attempt,
        previous_failed: fixture.previous_failed,
        requires_tools: fixture.requires_tools,
      });

      expect(decision.tier).toBe(fixture.expected_tier);
      expect(typeof decision.score).toBe("number");
      expect(decision.signals.length).toBeGreaterThan(0);
      expect(decision.reason).toContain(fixture.expected_tier);
    });
  }
});
