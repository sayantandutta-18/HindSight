import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  FakeProvider,
  OpenAICompatibleProvider,
  ProviderError,
  ProviderRegistry,
} from "../src/index.js";

const catalogPath = path.resolve(__dirname, "../../../shared/catalog.json");

describe("Providers & ProviderRegistry", () => {
  it("supports FakeProvider scripted replies and tool calls", async () => {
    const provider = new FakeProvider([
      {
        content: "",
        tool_calls: [{ id: "c1", name: "listFiles", arguments: { subpath: "." } }],
        model: "fake",
        prompt_tokens: 5,
        completion_tokens: 4,
        cost_usd: 0,
      },
      "ready",
    ]);

    const first = await provider.chat([{ role: "user", content: "List files" }]);
    expect(first.tool_calls).toHaveLength(1);
    expect(first.tool_calls[0].name).toBe("listFiles");

    const second = await provider.chat([{ role: "user", content: "Reply ready" }]);
    expect(second.content).toBe("ready");
    expect(provider.calls).toHaveLength(2);
  });

  it("parses OpenAI-compatible tool calls and handles missing keys/HTTP errors", async () => {
    const registry = new ProviderRegistry(catalogPath, {
      GEMINI_API_KEY: "dummy-key",
    });
    const flash = registry.getModel("gemini-3.5-flash");
    expect(flash).toBeDefined();
    expect(registry.isModelReady(flash!)).toBe(true);

    const groq = registry.getModel("qwen/qwen3.8-27b");
    expect(groq).toBeDefined();
    expect(registry.isModelReady(groq!)).toBe(false);

    const missingProvider = registry.createProvider("qwen/qwen3.8-27b");
    await expect(
      missingProvider.chat([{ role: "user", content: "hi" }])
    ).rejects.toThrow(ProviderError);

    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          model: "gemini-3.5-flash",
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "tc_1",
                    function: {
                      name: "readFile",
                      arguments: '{"filePath":"README.md"}',
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 6 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    const okProvider = new OpenAICompatibleProvider(flash!, {
      env: { GEMINI_API_KEY: "dummy-key" },
      fetchFn: fakeFetch,
    });
    const res = await okProvider.chat([{ role: "user", content: "read" }]);
    expect(res.tool_calls[0].name).toBe("readFile");
    expect(res.tool_calls[0].arguments).toEqual({ filePath: "README.md" });
    expect(res.prompt_tokens).toBe(10);
  });
});
