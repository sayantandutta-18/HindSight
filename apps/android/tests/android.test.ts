import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelSpec } from "@hintloop/core";
import { describe, expect, it } from "vitest";
import {
  ANDROID_RUNTIME_CAPABILITIES,
  AndroidCapabilityError,
  AndroidSecurityError,
  DeviceWorkspaceStore,
  InMemoryPreferencesAdapter,
  InMemoryStorageAdapter,
  MobileAgentController,
  assertModelSupportedOnAndroid,
  buildAndroidWebHtml,
  getCatalogBadge,
} from "../src/index.js";

const catalogPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "shared",
  "catalog.json"
);

function loadCatalog(): ModelSpec[] {
  return JSON.parse(fs.readFileSync(catalogPath, "utf-8")) as ModelSpec[];
}

describe("AndroidRuntimeCapabilities", () => {
  it("reports disabled local/shell/build modes and blocks local GGUF models and terminal calls", () => {
    expect(ANDROID_RUNTIME_CAPABILITIES.supportsLocalWeights).toBe(false);
    expect(ANDROID_RUNTIME_CAPABILITIES.supportsShellTerminal).toBe(false);
    expect(ANDROID_RUNTIME_CAPABILITIES.supportsBuildMode).toBe(false);
    expect(ANDROID_RUNTIME_CAPABILITIES.supportedTransports).toEqual([
      "cloud",
      "lan_bridge",
    ]);

    const catalog = loadCatalog();
    const localModel = catalog.find((m) => m.tier === "local")!;
    const cloudModel = catalog.find((m) => m.tier === "mid" && m.provider === "gemini")!;

    expect(getCatalogBadge(localModel)).toEqual({
      available: false,
      badge: "Requires Desktop/CLI runtime",
    });
    expect(getCatalogBadge(cloudModel).available).toBe(true);

    expect(() => assertModelSupportedOnAndroid(localModel)).toThrow(
      AndroidCapabilityError
    );

    const controller = new MobileAgentController({
      catalog,
      workspace: new DeviceWorkspaceStore(),
    });
    expect(() => controller.runTerminalCommand()).toThrow(AndroidCapabilityError);
  });
});

describe("DeviceWorkspaceStore", () => {
  it("enforces path containment and blocks secret filenames", async () => {
    const store = new DeviceWorkspaceStore(
      new InMemoryStorageAdapter({
        "src/app.ts": "export const hello = 'world';\n",
        ".env": "GEMINI_API_KEY=secret\n",
      })
    );

    expect(await store.listFiles()).toEqual(["src/app.ts"]);
    const read = await store.readFile("src/app.ts");
    expect(read.content).toContain("hello");
    expect(read.hasInjectionWarning).toBe(false);

    await expect(store.readFile("../secret.txt")).rejects.toThrow(
      AndroidSecurityError
    );
    await expect(store.readFile("/etc/passwd")).rejects.toThrow(
      AndroidSecurityError
    );
    await expect(store.readFile(".env")).rejects.toThrow(AndroidSecurityError);
    await expect(store.writeFile(".env.local", "x=1")).rejects.toThrow(
      AndroidSecurityError
    );
    await expect(store.writeFile(".ssh/id_rsa", "key")).rejects.toThrow(
      AndroidSecurityError
    );
    await expect(store.writeFile("certs/private.pem", "pem")).rejects.toThrow(
      AndroidSecurityError
    );
  });
});

describe("MobileAgentController", () => {
  it("routes tasks with @hintloop/core and executes mocked cloud and lan_bridge requests", async () => {
    const catalog = loadCatalog();
    const workspace = new DeviceWorkspaceStore(
      new InMemoryStorageAdapter({
        "README.md": "# HintLoop\n",
      })
    );
    const prefs = new InMemoryPreferencesAdapter();
    await prefs.set("GEMINI_API_KEY", "test-gemini-key");

    const requests: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = String(init?.body ?? "");
      requests.push({ url, headers, body });

      if (url.includes("/chat/completions")) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "Cloud Ask reply ok." } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({ run_id: "run123", final_response: "LAN Bridge reply ok." }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const controller = new MobileAgentController({
      catalog,
      workspace,
      preferences: prefs,
      fetchFn: mockFetch,
    });

    const cloudRes = await controller.sendAsk({
      task: "Fix typo in README.md",
      transport: "cloud",
      contextFiles: ["README.md"],
    });
    expect(cloudRes.transport).toBe("cloud");
    expect(cloudRes.routing.tier).toBe("local");
    expect(cloudRes.replyText).toBe("Cloud Ask reply ok.");
    expect(requests[0].headers.Authorization).toBe("Bearer test-gemini-key");

    const lanRes = await controller.sendAsk({
      task: "Refactor architecture",
      transport: "lan_bridge",
      lanBridgeUrl: "http://192.168.1.42:8765",
      lanBridgeToken: "lan-secret-token",
    });
    expect(lanRes.transport).toBe("lan_bridge");
    expect(lanRes.replyText).toBe("LAN Bridge reply ok.");
    expect(requests[1].url).toBe("http://192.168.1.42:8765/api/run");
    expect(requests[1].headers.Authorization).toBe("Bearer lan-secret-token");
    expect(requests[1].headers["X-HintLoop-Token"]).toBe("lan-secret-token");
  });
});

describe("buildAndroidWebHtml", () => {
  it("includes strict CSP headers and escapes untrusted file names", () => {
    const html = buildAndroidWebHtml({
      nonce: "abc123",
      workspaceFiles: ["src/index.ts", "<script>alert(1)</script>.ts"],
    });

    expect(html).toContain("default-src 'none'");
    expect(html).toContain("script-src 'nonce-abc123'");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("\\u003cscript\\u003ealert(1)\\u003c/script\\u003e.ts");
    expect(html).not.toContain("innerHTML");
  });
});
