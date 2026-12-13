import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AssumptionGate,
  FailureMemory,
  FakeProvider,
  WorkspaceTools,
  buildRepoMap,
  redactSecrets,
  runAgentLoop,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hintloop-ts-agent-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("TypeScript ReAct agent loop, assumption gate, memory, and repo-map", () => {
  it("refuses edit_file before declare_assumptions and succeeds after approval", async () => {
    const ws = makeTempDir();
    fs.writeFileSync(path.join(ws, "app.ts"), "export const V = 1;\n", "utf-8");

    const provider = new FakeProvider([
      {
        content: "",
        tool_calls: [
          {
            id: "c1",
            name: "edit_file",
            arguments: { path: "app.ts", old_text: "V = 1", new_text: "V = 2" },
          },
        ],
        model: "fake",
        prompt_tokens: 0,
        completion_tokens: 0,
        cost_usd: 0,
      },
      {
        content: "",
        tool_calls: [
          {
            id: "c2",
            name: "declare_assumptions",
            arguments: { assumptions: ["V is numeric"] },
          },
        ],
        model: "fake",
        prompt_tokens: 0,
        completion_tokens: 0,
        cost_usd: 0,
      },
      {
        content: "",
        tool_calls: [
          {
            id: "c3",
            name: "edit_file",
            arguments: { path: "app.ts", old_text: "V = 1", new_text: "V = 2" },
          },
        ],
        model: "fake",
        prompt_tokens: 0,
        completion_tokens: 0,
        cost_usd: 0,
      },
      "Updated V to 2.",
    ]);

    const res = await runAgentLoop({
      workspaceRoot: ws,
      task: "Update V to 2",
      provider,
      tools: new WorkspaceTools(ws, { approvalCallback: () => true }),
      assumptionGate: new AssumptionGate({
        assumptionApprovalCallback: () => ({ action: "approve" }),
      }),
    });

    expect(res.status).toBe("completed");
    expect(res.final_response).toBe("Updated V to 2.");
    expect(res.steps[0].error).toContain("declare_assumptions");
    expect(res.assumptions[0].status).toBe("approved");
    expect(fs.readFileSync(path.join(ws, "app.ts"), "utf-8")).toBe(
      "export const V = 2;\n"
    );
  });

  it("feeds human assumption corrections back into the next turn", async () => {
    const ws = makeTempDir();
    fs.writeFileSync(path.join(ws, "date.ts"), "const FMT = 'US';\n", "utf-8");

    const provider = new FakeProvider([
      {
        content: "",
        tool_calls: [
          {
            id: "c1",
            name: "declare_assumptions",
            arguments: { assumptions: ["Use MM/DD/YYYY"] },
          },
        ],
        model: "fake",
        prompt_tokens: 0,
        completion_tokens: 0,
        cost_usd: 0,
      },
      {
        content: "",
        tool_calls: [
          {
            id: "c2",
            name: "edit_file",
            arguments: {
              path: "date.ts",
              old_text: "FMT = 'US'",
              new_text: "FMT = 'ISO'",
            },
          },
        ],
        model: "fake",
        prompt_tokens: 0,
        completion_tokens: 0,
        cost_usd: 0,
      },
      "Applied ISO format.",
    ]);

    const res = await runAgentLoop({
      workspaceRoot: ws,
      task: "Set date format",
      provider,
      tools: new WorkspaceTools(ws, { approvalCallback: () => true }),
      assumptionGate: new AssumptionGate({
        assumptionApprovalCallback: () => ({
          action: "correct",
          corrections: ["Use ISO-8601 YYYY-MM-DD"],
        }),
      }),
    });

    expect(res.status).toBe("completed");
    expect(res.assumptions[0].status).toBe("corrected");
    expect(res.assumptions[0].corrected).toEqual(["Use ISO-8601 YYYY-MM-DD"]);

    const secondCallMsgs = provider.calls[1].messages;
    const toolMsgs = secondCallMsgs
      .filter((m) => m.role === "tool")
      .map((m) => m.content);
    expect(toolMsgs.some((c) => c.includes("Use ISO-8601 YYYY-MM-DD"))).toBe(
      true
    );
  });

  it("enforces diff approval even when yesAssumptions is true", async () => {
    const ws = makeTempDir();
    fs.writeFileSync(path.join(ws, "mod.ts"), "export const X = 1;\n", "utf-8");

    const provider = new FakeProvider([
      {
        content: "",
        tool_calls: [
          {
            id: "c1",
            name: "declare_assumptions",
            arguments: { assumptions: ["X is numeric"] },
          },
        ],
        model: "fake",
        prompt_tokens: 0,
        completion_tokens: 0,
        cost_usd: 0,
      },
      {
        content: "",
        tool_calls: [
          {
            id: "c2",
            name: "edit_file",
            arguments: { path: "mod.ts", old_text: "X = 1", new_text: "X = 99" },
          },
        ],
        model: "fake",
        prompt_tokens: 0,
        completion_tokens: 0,
        cost_usd: 0,
      },
      "Diff rejected.",
    ]);

    const res = await runAgentLoop({
      workspaceRoot: ws,
      task: "Change X",
      provider,
      tools: new WorkspaceTools(ws, { approvalCallback: () => false }),
      assumptionGate: new AssumptionGate({ yesAssumptions: true }),
    });

    expect(res.status).toBe("completed");
    expect(res.assumptions[0].status).toBe("unreviewed");
    expect(fs.readFileSync(path.join(ws, "mod.ts"), "utf-8")).toBe(
      "export const X = 1;\n"
    );
  });

  it("shares .hintloop/memory.jsonl, redacts secrets, and injects HINTLOOP.md", async () => {
    const ws = makeTempDir();
    fs.writeFileSync(path.join(ws, "calc.ts"), "export const X = 1;\n", "utf-8");
    fs.writeFileSync(
      path.join(ws, "HINTLOOP.md"),
      "Always keep functions pure.\n",
      "utf-8"
    );

    const memory = new FailureMemory(ws);
    const lesson = memory.recordFailure(
      "Fix calc with api_key=supersecret123",
      ["calc.ts"],
      "Failed with sk-1234567890abcdef1234",
      "fake-model"
    );

    const rawJsonl = fs.readFileSync(memory.memoryPath, "utf-8");
    expect(rawJsonl).not.toContain("supersecret123");
    expect(rawJsonl).not.toContain("sk-1234567890abcdef1234");
    expect(rawJsonl).toContain("[REDACTED]");
    expect(redactSecrets("Bearer my_secret_token_12345")).toBe(
      "Bearer [REDACTED]"
    );

    const retrieved = memory.retrieveLessons("Fix calc", ["calc.ts"]);
    expect(retrieved).toHaveLength(1);
    expect(retrieved[0].id).toBe(lesson.id);

    const provider = new FakeProvider([
      {
        content: "",
        tool_calls: [
          {
            id: "c1",
            name: "declare_assumptions",
            arguments: { assumptions: [] },
          },
          {
            id: "c2",
            name: "edit_file",
            arguments: { path: "calc.ts", old_text: "X = 1", new_text: "X = 2" },
          },
        ],
        model: "fake",
        prompt_tokens: 0,
        completion_tokens: 0,
        cost_usd: 0,
      },
      "Done.",
    ]);

    const res = await runAgentLoop({
      workspaceRoot: ws,
      task: "Fix calc",
      files: ["calc.ts"],
      provider,
      memory,
      tools: new WorkspaceTools(ws, { approvalCallback: () => true }),
      assumptionGate: new AssumptionGate({ yesAssumptions: true }),
    });

    expect(res.status).toBe("completed");
    expect(provider.calls[0].messages[0].content).toContain(
      "Always keep functions pure."
    );
    expect(provider.calls[0].messages[1].content).toContain(
      "HISTORICAL FAILURE MEMORY"
    );
    expect(res.steps[1].output).toContain(
      `WARNING: 'calc.ts' was linked to past failure lesson(s) [${lesson.id}]`
    );
    expect(res.trace_path && fs.existsSync(res.trace_path)).toBe(true);
  });

  it("buildRepoMap respects maxChars and skips secret files", () => {
    const ws = makeTempDir();
    fs.mkdirSync(path.join(ws, "src"));
    fs.writeFileSync(
      path.join(ws, "src", "router.ts"),
      'import type { ModelTier } from "@hintloop/core";\nexport function route(task: string): ModelTier { return "local"; }\n',
      "utf-8"
    );
    fs.writeFileSync(
      path.join(ws, "src", "helper.py"),
      "class Helper:\n    def run(self, x: int) -> int:\n        return x\n",
      "utf-8"
    );
    fs.writeFileSync(path.join(ws, ".env"), "SECRET=abc\n", "utf-8");

    const fullMap = buildRepoMap(ws, { maxChars: 6000 });
    expect(fullMap).toContain("src/router.ts");
    expect(fullMap).toContain("function route(task: string): ModelTier");
    expect(fullMap).toContain("src/helper.py");
    expect(fullMap).toContain("class Helper");
    expect(fullMap).not.toContain(".env");

    const tiny = buildRepoMap(ws, { maxChars: 90 });
    expect(tiny.length).toBeLessThanOrEqual(90);
    expect(tiny).toContain("truncated");
  });
});
