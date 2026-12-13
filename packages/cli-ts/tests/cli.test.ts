import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FailureMemory } from "@hintloop/harness";
import { runCli } from "../src/cli.js";

const catalogPath = path.resolve(__dirname, "../../../shared/catalog.json");
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hintloop-ts-cli-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createIo(
  cwd: string,
  env: Record<string, string | undefined> = {},
  fetchFn?: typeof fetch
) {
  let out = "";
  let err = "";
  return {
    get out() {
      return out;
    },
    get err() {
      return err;
    },
    ctx: {
      cwd,
      catalogPath,
      env,
      stdout: (t: string) => {
        out += t;
      },
      stderr: (t: string) => {
        err += t;
      },
      fetchFn:
        fetchFn ??
        (async () => {
          throw new Error("Offline in unit test");
        }),
    },
  };
}

describe("@hintloop/cli", () => {
  it("runs doctor --json offline", async () => {
    const ws = makeTempDir();
    const io = createIo(ws, { GEMINI_API_KEY: "dummy-key" });
    const code = await runCli(["doctor", "--json"], io.ctx);

    expect(code).toBe(0);
    const parsed = JSON.parse(io.out) as {
      checks: Array<{ name: string; ok: boolean }>;
      provider_keys: Record<string, boolean>;
    };
    const nodeCheck = parsed.checks.find((c) => c.name === "Node.js");
    const ollamaCheck = parsed.checks.find((c) => c.name === "Ollama");
    expect(nodeCheck?.ok).toBe(true);
    expect(ollamaCheck?.ok).toBe(false);
    expect(parsed.provider_keys.GEMINI_API_KEY).toBe(true);
    expect(parsed.provider_keys.GROQ_API_KEY).toBe(false);
  });

  it("runs models list --json", async () => {
    const ws = makeTempDir();
    const io = createIo(ws, { GEMINI_API_KEY: "dummy-key" });
    const code = await runCli(["models", "list", "--json"], io.ctx);

    expect(code).toBe(0);
    const parsed = JSON.parse(io.out) as {
      free_ram_gb: number;
      models: Array<{ id: string; ready: boolean; ram_fit: boolean }>;
    };
    expect(parsed.models.length).toBeGreaterThanOrEqual(20);
    const flash = parsed.models.find((m) => m.id === "gemini-3.5-flash");
    expect(flash?.ready).toBe(true);
    expect(flash?.ram_fit).toBe(true);
  });

  it("runs route with exact Python parity", async () => {
    const ws = makeTempDir();
    const io = createIo(ws, { GEMINI_API_KEY: "dummy-key" });
    const code = await runCli(
      ["route", "Fix typo in README.md", "--files", "README.md", "--json"],
      io.ctx
    );

    expect(code).toBe(0);
    const parsed = JSON.parse(io.out) as {
      tier: string;
      score: number;
      signals: Array<{ name: string; weight: number }>;
      selected_model: string | null;
    };
    expect(parsed.tier).toBe("local");
    expect(parsed.score).toBe(0);
    expect(parsed.signals.some((s) => s.name === "keyword_local")).toBe(true);
    expect(parsed.selected_model).toBe("qwen2.5-coder:0.5b");
  });

  it("runs ask --json with mocked fetch", async () => {
    const ws = makeTempDir();
    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          model: "gemini-3.5-flash",
          choices: [{ message: { content: "ready", tool_calls: [] } }],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    const io = createIo(ws, { GEMINI_API_KEY: "dummy-key" }, fakeFetch);
    const code = await runCli(
      ["ask", "Reply ready", "--model", "gemini-3.5-flash", "--json"],
      io.ctx
    );

    expect(code).toBe(0);
    const parsed = JSON.parse(io.out) as { content: string; model: string };
    expect(parsed.content).toBe("ready");
  });

  it("runs map and memory list/show/forget in a temporary workspace", async () => {
    const ws = makeTempDir();
    fs.writeFileSync(
      path.join(ws, "calc.ts"),
      "export function add(a: number, b: number): number { return a + b; }\n",
      "utf-8"
    );

    const ioMap = createIo(ws);
    expect(await runCli(["map", "--workspace", ws], ioMap.ctx)).toBe(0);
    expect(ioMap.out).toContain("calc.ts");
    expect(ioMap.out).toContain("function add");

    const mem = new FailureMemory(ws);
    const entry = mem.recordFailure(
      "Fix add",
      ["calc.ts"],
      "AssertionError",
      "fake"
    );

    const ioList = createIo(ws);
    expect(await runCli(["memory", "list", "--workspace", ws], ioList.ctx)).toBe(
      0
    );
    expect(ioList.out).toContain(entry.id);

    const ioShow = createIo(ws);
    expect(
      await runCli(["memory", "show", entry.id, "--workspace", ws], ioShow.ctx)
    ).toBe(0);
    expect(ioShow.out).toContain("AssertionError");

    const ioForget = createIo(ws);
    expect(
      await runCli(
        ["memory", "forget", entry.id, "--workspace", ws],
        ioForget.ctx
      )
    ).toBe(0);
    expect(mem.getEntry(entry.id)).toBeUndefined();
  });
});
