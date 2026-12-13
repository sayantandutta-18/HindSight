import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeProvider } from "@hintloop/harness";
import { LocalCompletionProvider } from "../src/completions.js";
import { ChatController, type ControllerEvent } from "../src/controller.js";
import { buildWebviewHtml } from "../src/webview.js";

const catalogPath = path.resolve(__dirname, "../../../shared/catalog.json");
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hintloop-vscode-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("VS Code Extension pure controllers", () => {
  it("runs ChatController with interactive assumption and diff approval round-trips", async () => {
    const ws = makeTempDir();
    fs.writeFileSync(path.join(ws, "app.ts"), "export const X = 1;\n", "utf-8");

    const events: ControllerEvent[] = [];
    let controller: ChatController;

    controller = new ChatController({
      workspaceRoot: ws,
      catalogPath,
      env: { GEMINI_API_KEY: "dummy-key" },
      providerFactory: () =>
        new FakeProvider([
          {
            content: "",
            tool_calls: [
              {
                id: "c1",
                name: "declare_assumptions",
                arguments: { assumptions: ["X is exported"] },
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
                  path: "app.ts",
                  old_text: "X = 1",
                  new_text: "X = 2",
                },
              },
            ],
            model: "fake",
            prompt_tokens: 0,
            completion_tokens: 0,
            cost_usd: 0,
          },
          "Updated X to 2.",
        ]),
      onEvent: (evt) => {
        events.push(evt);
        if (evt.type === "pending_approval") {
          controller.submitApproval(evt.request.approvalId, { approved: true });
        }
      },
    });

    const preview = controller.previewRoute("Fix typo in README.md", [
      "README.md",
    ]);
    expect(preview.decision.tier).toBe("local");

    const result = await controller.runTask("Update X to 2");
    expect(result.status).toBe("completed");
    expect(result.final_response).toBe("Updated X to 2.");
    expect(fs.readFileSync(path.join(ws, "app.ts"), "utf-8")).toBe(
      "export const X = 2;\n"
    );
    expect(events.some((e) => e.type === "pending_approval")).toBe(true);
  });

  it("restricts LocalCompletionProvider strictly to localhost endpoints", async () => {
    expect(
      () =>
        new LocalCompletionProvider({
          baseUrl: "https://api.groq.com/openai/v1",
        })
    ).toThrow(/non-local/i);

    expect(
      () =>
        new LocalCompletionProvider({
          baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        })
    ).toThrow(/non-local/i);

    const provider = new LocalCompletionProvider({
      baseUrl: "http://127.0.0.1:11434",
      modelId: "qwen2.5-coder:1.5b",
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            model: "qwen2.5-coder:1.5b",
            choices: [{ message: { content: "return a + b;" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        ),
    });

    const completion = await provider.provideCompletion(
      "function add(a: number, b: number) {\n  ",
      "\n}",
      "typescript"
    );
    expect(completion).not.toBeNull();
    expect(completion?.text).toBe("return a + b;");
    expect(completion?.model).toBe("qwen2.5-coder:1.5b");
  });

  it("builds CSP-locked, XSS-safe Webview HTML", () => {
    const html = buildWebviewHtml({
      nonce: 'abc"123<script>',
      workspaceName: '<img src=x onerror=alert(1)>',
    });

    expect(html).toContain("default-src 'none'");
    expect(html).toContain("script-src 'nonce-abc&quot;123&lt;script&gt;'");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("innerHTML");
  });
});
