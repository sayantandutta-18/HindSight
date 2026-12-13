import { execFile } from "node:child_process";
import os from "node:os";
import { parseArgs } from "node:util";
import type { CliContext } from "../types.js";

function checkGitVersion(): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolve) => {
    execFile("git", ["--version"], { timeout: 3000 }, (err, stdout) => {
      if (err) {
        resolve({ ok: false, detail: "Not found on PATH" });
        return;
      }
      resolve({ ok: true, detail: stdout.trim() || "available" });
    });
  });
}

async function checkOllama(
  fetchFn: CliContext["fetchFn"]
): Promise<{ ok: boolean; detail: string; models: string[] }> {
  const url = "http://127.0.0.1:11434/api/tags";
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) {
      return { ok: false, detail: `HTTP ${res.status}`, models: [] };
    }
    const payload = (await res.json()) as {
      models?: Array<{ name?: string }>;
    };
    const names = (payload.models ?? [])
      .map((m) => m.name ?? "")
      .filter(Boolean);
    return {
      ok: true,
      detail: `Online (${names.length} local model(s))`,
      models: names,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.name : "Offline";
    return { ok: false, detail: `Offline (${msg})`, models: [] };
  }
}

export async function runDoctorCommand(
  args: string[],
  ctx: CliContext
): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  const nodeMajor = Number(process.versions.node.split(".")[0] ?? 0);
  const nodeCheck = {
    name: "Node.js",
    ok: nodeMajor >= 20,
    detail: `v${process.versions.node}`,
  };

  const gitRes = await checkGitVersion();
  const gitCheck = { name: "git", ok: gitRes.ok, detail: gitRes.detail };

  const freeGb = os.freemem() / 1024 ** 3;
  const totalGb = os.totalmem() / 1024 ** 3;
  const ramCheck = {
    name: "System RAM",
    ok: freeGb > 0,
    detail: `${freeGb.toFixed(1)} GB free / ${totalGb.toFixed(1)} GB total`,
    free_gb: Number(freeGb.toFixed(2)),
    total_gb: Number(totalGb.toFixed(2)),
  };

  const ollamaRes = await checkOllama(ctx.fetchFn);
  const ollamaCheck = {
    name: "Ollama",
    ok: ollamaRes.ok,
    detail: ollamaRes.detail,
  };

  const keys = ["GEMINI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY"] as const;
  const providerKeys = Object.fromEntries(
    keys.map((k) => [k, Boolean((ctx.env[k] ?? "").trim())])
  );

  const report = {
    checks: [nodeCheck, gitCheck, ramCheck, ollamaCheck],
    provider_keys: providerKeys,
  };

  if (values.json) {
    ctx.stdout(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }

  ctx.stdout("HintLoop TS — Environment Doctor\n");
  for (const c of report.checks) {
    ctx.stdout(
      `  [${c.ok ? "OK" : "OFFLINE/MISSING"}] ${c.name}: ${c.detail}\n`
    );
  }
  ctx.stdout("  Provider API Keys:\n");
  for (const [key, present] of Object.entries(providerKeys)) {
    ctx.stdout(`    ${key}: ${present ? "Configured" : "Not set"}\n`);
  }
  return 0;
}
