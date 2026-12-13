import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CommandGate,
  FakeProvider,
  PreviewServerManager,
  SecurityError,
  SubagentRegistry,
  WorkspaceTools,
  runAgentLoop,
  type AgentLoopEvent,
  type ProviderResponse,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hintloop-cp18-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("SubagentRegistry & scoped delegation", () => {
  it("loads .hintloop/agents/*.md, enforces read-only researcher scope, and blocks nested recursion", async () => {
    const ws = makeTempWorkspace();
    fs.writeFileSync(path.join(ws, "app.ts"), "export const x = 1;\n", "utf-8");

    const agentsDir = path.join(ws, ".hintloop", "agents");
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(
      path.join(agentsDir, "custom_auditor.md"),
      [
        "---",
        "name: custom_auditor",
        "description: Custom read-only auditor",
        "tools: read_file, search_text",
        "---",
        "Audit files carefully.",
      ].join("\n"),
      "utf-8"
    );

    const registry = new SubagentRegistry(ws);
    expect(registry.get("custom_auditor")?.allowedTools).toEqual([
      "read_file",
      "search_text",
    ]);

    const scripted: ProviderResponse[] = [
      // Parent calls invoke_subagent(researcher)
      {
        content: "",
        model: "fake-model",
        tool_calls: [
          {
            id: "call_1",
            name: "invoke_subagent",
            arguments: { profile: "researcher", task: "Inspect app.ts" },
          },
        ],
      },
      // Child (researcher) attempts edit_file (should be refused) and nested invoke_subagent (should be refused)
      {
        content: "",
        model: "fake-model",
        tool_calls: [
          {
            id: "child_edit",
            name: "edit_file",
            arguments: { path: "app.ts", old_text: "1", new_text: "2" },
          },
          {
            id: "child_nest",
            name: "invoke_subagent",
            arguments: { profile: "reviewer", task: "Nested call" },
          },
        ],
      },
      // Child finishes after reading
      {
        content: "app.ts defines x = 1.",
        model: "fake-model",
        tool_calls: [],
      },
      // Parent finishes
      {
        content: "Researcher summary received.",
        model: "fake-model",
        tool_calls: [],
      },
    ];

    const events: AgentLoopEvent[] = [];
    const result = await runAgentLoop({
      workspaceRoot: ws,
      task: "Research app.ts",
      provider: new FakeProvider(scripted),
      subagentRegistry: registry,
      tools: new WorkspaceTools(ws, { approvalCallback: async () => true }),
      onEvent: (evt) => events.push(evt),
    });

    expect(result.status).toBe("completed");
    expect(result.final_response).toBe("Researcher summary received.");
    expect(fs.readFileSync(path.join(ws, "app.ts"), "utf-8")).toBe(
      "export const x = 1;\n"
    );

    const toolResults = events.filter((e) => e.type === "tool_result");
    const editRefusal = toolResults.find((e) => e.name === "edit_file");
    const nestRefusal = toolResults.find(
      (e) => e.name === "invoke_subagent" && e.error !== null
    );
    expect(editRefusal?.error).toContain("not permitted in this agent scope");
    expect(nestRefusal?.error).toContain("not permitted in this agent scope");

    expect(events.some((e) => e.type === "subagent_start" && e.profile === "researcher")).toBe(true);
    expect(events.some((e) => e.type === "subagent_end" && e.profile === "researcher")).toBe(true);
  });
});

describe("ask_question tool", () => {
  it("pauses the agent loop and feeds the user's chosen option back to the model", async () => {
    const ws = makeTempWorkspace();
    let capturedQuestion = "";

    const scripted: ProviderResponse[] = [
      {
        content: "",
        model: "fake-model",
        tool_calls: [
          {
            id: "q_1",
            name: "ask_question",
            arguments: {
              question: "Which test runner should we use?",
              options: ["Vitest", "Jest"],
              allowCustomInput: false,
            },
          },
        ],
      },
      {
        content: "Configured Vitest as requested.",
        model: "fake-model",
        tool_calls: [],
      },
    ];

    const events: AgentLoopEvent[] = [];
    const result = await runAgentLoop({
      workspaceRoot: ws,
      task: "Set up tests",
      provider: new FakeProvider(scripted),
      askQuestionCallback: async (req) => {
        capturedQuestion = req.question;
        return req.options[0];
      },
      onEvent: (evt) => events.push(evt),
    });

    expect(capturedQuestion).toBe("Which test runner should we use?");
    expect(result.status).toBe("completed");
    const qResult = events.find(
      (e) => e.type === "tool_result" && e.name === "ask_question"
    );
    expect(qResult?.type === "tool_result" && qResult.output).toContain('"answer":"Vitest"');
  });
});

describe("PreviewServerManager", () => {
  it("rejects 0.0.0.0 host bindings, starts a loopback node server, detects its port, and stops cleanly", async () => {
    const ws = makeTempWorkspace();
    const gate = new CommandGate(ws, async () => true);
    const manager = new PreviewServerManager(ws, gate);

    await expect(
      manager.startServer(["vite", "--host", "0.0.0.0"])
    ).rejects.toThrow(SecurityError);
    await expect(
      manager.startServer(["vite", "--host"])
    ).rejects.toThrow(SecurityError);
    await expect(
      manager.startServer(["python", "-m", "http.server", "--bind", "0.0.0.0"])
    ).rejects.toThrow(SecurityError);

    const serverScript = [
      "const http = require('node:http');",
      "const s = http.createServer((_req, res) => res.end('ok'));",
      "s.listen(0, '127.0.0.1', () => {",
      "  const addr = s.address();",
      "  console.log('Listening on http://127.0.0.1:' + addr.port);",
      "});",
    ].join(" ");

    const info = await manager.startServer(["node", "-e", serverScript], {
      startupTimeoutMs: 5000,
    });

    expect(info.port).toBeGreaterThan(0);
    expect(info.url).toBe(`http://127.0.0.1:${info.port}`);
    expect(manager.listServers()).toHaveLength(1);

    const res = await fetch(info.url);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");

    const stopped = await manager.stopServer(info.id);
    expect(stopped).toEqual([info.id]);
    expect(manager.listServers()).toHaveLength(0);
  });
});
