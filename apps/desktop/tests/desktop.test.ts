import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeProvider } from "@hintloop/harness";
import { AirGapError, AirGapGuard } from "../src/airgap.js";
import { DesktopBridge, type DesktopEvent } from "../src/bridge.js";
import { createElectronWindowOptions } from "../src/main.js";
import { buildDesktopHtml } from "../src/renderer.js";
import { SessionTracker } from "../src/session.js";
import { SecretVault, type SafeStorageAdapter } from "../src/vault.js";

const catalogPath = path.resolve(__dirname, "../../../shared/catalog.json");
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hintloop-desktop-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("@hintloop/desktop", () => {
  it("encrypts secrets on disk and falls back to memory-only when unavailable", () => {
    const dir = makeTempDir();
    const vaultPath = path.join(dir, "vault.json");

    // Mock OS safeStorage XOR cipher
    const mockSafeStorage: SafeStorageAdapter = {
      isEncryptionAvailable: () => true,
      encryptString: (plain) =>
        Buffer.from(plain, "utf-8").map((b) => b ^ 0x5a),
      decryptString: (buf) =>
        Buffer.from(buf.map((b) => b ^ 0x5a)).toString("utf-8"),
    };

    const vault = new SecretVault(vaultPath, mockSafeStorage);
    expect(vault.isOsEncryptionActive()).toBe(true);
    vault.setSecret("GEMINI_API_KEY", "AIzaSySecretKey1234567890");
    expect(vault.getSecret("GEMINI_API_KEY")).toBe("AIzaSySecretKey1234567890");

    const diskContent = fs.readFileSync(vaultPath, "utf-8");
    expect(diskContent).not.toContain("AIzaSySecretKey1234567890");

    // In-memory fallback when OS encryption is unavailable
    const memVaultPath = path.join(dir, "mem-vault.json");
    const memVault = new SecretVault(memVaultPath, {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.alloc(0),
      decryptString: () => "",
    });
    expect(memVault.isOsEncryptionActive()).toBe(false);
    memVault.setSecret("GROQ_API_KEY", "gsk_memory_only_123456");
    expect(memVault.getSecret("GROQ_API_KEY")).toBe("gsk_memory_only_123456");
    expect(fs.existsSync(memVaultPath)).toBe(false);
  });

  it("enforces AirGapGuard on cloud URLs and allows loopback", () => {
    const guard = new AirGapGuard(true);
    expect(guard.isAllowedUrl("http://127.0.0.1:11434/v1/chat/completions")).toBe(
      true
    );
    expect(guard.isAllowedUrl("http://localhost:8080/health")).toBe(true);

    for (const cloudUrl of [
      "https://generativelanguage.googleapis.com/v1beta/openai/",
      "https://api.groq.com/openai/v1/chat/completions",
      "https://openrouter.ai/api/v1/chat/completions",
    ]) {
      expect(guard.isAllowedUrl(cloudUrl)).toBe(false);
      expect(() => guard.assertUrlAllowed(cloudUrl)).toThrow(AirGapError);
    }

    expect(() =>
      guard.assertModelAllowed({
        id: "gemini-3.5-flash",
        name: "Gemini",
        tier: "mid",
        provider: "gemini",
        base_url: "https://generativelanguage.googleapis.com/v1beta/openai/",
        api_key_env: "GEMINI_API_KEY",
        ram_gb: null,
        supports_tools: true,
        license: "Proprietary",
      })
    ).toThrow(AirGapError);
  });

  it("tracks tokens/savings and exports secret-redacted Markdown", () => {
    const tracker = new SessionTracker();
    tracker.recordUsage(100_000, 20_000, 0);
    tracker.addEntry("user", "Fix auth with sk-1234567890abcdef1234");
    tracker.addEntry("assistant", "Done.", "qwen2.5-coder:3b");

    const summary = tracker.getSummary();
    expect(summary.inputTokens).toBe(100_000);
    expect(summary.outputTokens).toBe(20_000);
    expect(summary.actualSpendUsd).toBe(0);
    expect(summary.estimatedSavingsUsd).toBe(0.6);

    const md = tracker.exportMarkdown("Test Session");
    expect(md).toContain("# Test Session");
    expect(md).not.toContain("sk-1234567890abcdef1234");
    expect(md).toContain("[REDACTED]");
  });

  it("runs DesktopBridge IPC round-trip and enforces Electron security prefs", async () => {
    const ws = makeTempDir();
    fs.writeFileSync(path.join(ws, "app.ts"), "export const X = 1;\n", "utf-8");

    const vault = new SecretVault(path.join(ws, "vault.json"), null);
    const events: DesktopEvent[] = [];
    let bridge: DesktopBridge;

    bridge = new DesktopBridge({
      workspaceRoot: ws,
      catalogPath,
      vault,
      providerFactory: () =>
        new FakeProvider([
          {
            content: "",
            tool_calls: [
              {
                id: "c1",
                name: "declare_assumptions",
                arguments: { assumptions: ["X is int"] },
              },
            ],
            model: "qwen2.5-coder:3b",
            prompt_tokens: 500,
            completion_tokens: 100,
            cost_usd: 0,
          },
          {
            content: "",
            tool_calls: [
              {
                id: "c2",
                name: "edit_file",
                arguments: { path: "app.ts", old_text: "X = 1", new_text: "X = 2" },
              },
            ],
            model: "qwen2.5-coder:3b",
            prompt_tokens: 600,
            completion_tokens: 120,
            cost_usd: 0,
          },
          {
            content: "Updated X.",
            tool_calls: [],
            model: "qwen2.5-coder:3b",
            prompt_tokens: 700,
            completion_tokens: 50,
            cost_usd: 0,
          },
        ]),
      onEvent: (evt) => {
        events.push(evt);
        if (evt.type === "pending_approval") {
          bridge.submitApproval(evt.approvalId, { approved: true });
        }
      },
    });

    bridge.setOfflineMode(true);
    expect(bridge.getStatus().offlineMode).toBe(true);

    const res = await bridge.runTask("Update X");
    expect(res.status).toBe("completed");
    expect(fs.readFileSync(path.join(ws, "app.ts"), "utf-8")).toBe(
      "export const X = 2;\n"
    );
    expect(bridge.session.getSummary().inputTokens).toBe(1800);
    expect(bridge.exportTranscript()).toContain("Updated X.");

    const winOpts = createElectronWindowOptions();
    expect(winOpts.webPreferences.contextIsolation).toBe(true);
    expect(winOpts.webPreferences.nodeIntegration).toBe(false);
    expect(winOpts.webPreferences.sandbox).toBe(true);

    const html = buildDesktopHtml("nonce123", "MyRepo");
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain("innerHTML");
  });

  it("surfaces subagent activity, interactive question prompts, and preview state updates", async () => {
    const ws = makeTempDir();
    fs.writeFileSync(path.join(ws, "index.ts"), "export const ok = true;\n", "utf-8");

    const vault = new SecretVault(path.join(ws, "vault.json"), null);
    const events: DesktopEvent[] = [];
    const serverScript = [
      "const http = require('node:http');",
      "const s = http.createServer((_req, res) => res.end('preview-ok'));",
      "s.listen(0, '127.0.0.1', () => {",
      "  console.log('Listening on http://127.0.0.1:' + s.address().port);",
      "});",
    ].join(" ");

    const bridge = new DesktopBridge({
      workspaceRoot: ws,
      catalogPath,
      vault,
      providerFactory: () =>
        new FakeProvider([
          {
            content: "",
            tool_calls: [
              {
                id: "q1",
                name: "ask_question",
                arguments: {
                  question: "Run researcher and preview?",
                  options: ["Yes", "No"],
                },
              },
            ],
          },
          {
            content: "",
            tool_calls: [
              {
                id: "sub1",
                name: "invoke_subagent",
                arguments: { profile: "researcher", task: "Check index.ts" },
              },
            ],
          },
          {
            content: "index.ts exports ok = true.",
            tool_calls: [],
          },
          {
            content: "",
            tool_calls: [
              {
                id: "srv1",
                name: "host_app",
                arguments: { args: ["node", "-e", serverScript] },
              },
            ],
          },
          {
            content: "Preview is live.",
            tool_calls: [],
          },
        ]),
      onEvent: (evt) => {
        events.push(evt);
        if (evt.type === "pending_approval") {
          bridge.submitApproval(evt.approvalId, {
            approved: true,
            answer: evt.kind === "question" ? "Yes" : undefined,
          });
        }
      },
    });

    const result = await bridge.runTask("Check and preview");
    expect(result.status).toBe("completed");
    expect(
      events.some(
        (e) =>
          e.type === "subagent_activity" &&
          e.profile === "researcher" &&
          e.status === "running"
      )
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "subagent_activity" &&
          e.profile === "researcher" &&
          e.status === "completed"
      )
    ).toBe(true);

    const previewEvent = events.find(
      (e) => e.type === "preview_state" && e.activeUrl !== null
    );
    expect(previewEvent?.type === "preview_state" && previewEvent.activeUrl).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+$/
    );
    expect(bridge.getPreviewServers()).toHaveLength(1);

    await bridge.stopPreviewServers();
    expect(bridge.getPreviewServers()).toHaveLength(0);
  });
});
