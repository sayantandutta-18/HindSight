import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { parseArgs } from "node:util";
import { classifyTask, selectModelForTier, type ModelTier } from "@hintloop/core";
import {
  AssumptionGate,
  CommandGate,
  ProviderRegistry,
  WorkspaceTools,
  runAgentLoop,
  type AssumptionApprovalDecision,
} from "@hintloop/harness";
import type { CliContext } from "../types.js";
import { resolveCatalogPath } from "./models.js";

async function defaultPrompt(question: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

export async function runAgentCommand(
  args: string[],
  ctx: CliContext
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      workspace: { type: "string", short: "w", default: "." },
      tier: { type: "string" },
      model: { type: "string", short: "m" },
      "yes-assumptions": { type: "boolean", default: false },
      "max-steps": { type: "string", default: "15" },
    },
    allowPositionals: true,
  });

  const task = positionals[0] ?? "";
  if (!task.trim()) {
    ctx.stderr("Provide a task: hintloop-ts run \"<task>\"\n");
    return 1;
  }

  const wsRoot = path.resolve(ctx.cwd, values.workspace ?? ".");
  const askUser = ctx.promptFn ?? defaultPrompt;

  const registry = new ProviderRegistry(resolveCatalogPath(ctx), ctx.env);
  const catalog = registry.listModels();
  const readyIds = new Set(
    catalog.filter((m) => registry.isModelReady(m)).map((m) => m.id)
  );
  const freeRamGb = os.freemem() / 1024 ** 3;

  let routing = classifyTask({ task });
  if (
    values.tier === "local" ||
    values.tier === "mid" ||
    values.tier === "frontier"
  ) {
    routing = { ...routing, tier: values.tier as ModelTier };
  }

  let selectedId = values.model;
  if (!selectedId) {
    const picked =
      selectModelForTier(routing.tier, catalog, freeRamGb, readyIds, true) ??
      catalog[0];
    selectedId = picked.id;
  }

  ctx.stdout(
    `HintLoop Run | Tier: ${routing.tier} | Model: ${selectedId} | Workspace: ${wsRoot}\n`
  );

  const assumptionGate = new AssumptionGate({
    yesAssumptions: Boolean(values["yes-assumptions"]),
    assumptionApprovalCallback: async (
      assumptions: string[]
    ): Promise<AssumptionApprovalDecision> => {
      ctx.stdout("\nPre-Edit Assumptions:\n");
      if (assumptions.length === 0) {
        ctx.stdout("  (No assumptions declared)\n");
      } else {
        assumptions.forEach((item, idx) =>
          ctx.stdout(`  ${idx + 1}. ${item}\n`)
        );
      }
      const choice = (
        await askUser("Action ([a]pprove / [c]orrect / [q]uit): ")
      )
        .trim()
        .toLowerCase();
      if (choice === "q" || choice === "quit" || choice === "n") {
        return { action: "abort" };
      }
      if (choice === "c" || choice === "correct") {
        const raw = await askUser(
          "Enter corrected assumptions (semicolon-separated): "
        );
        const corrections = raw
          .split(";")
          .map((s) => s.trim())
          .filter(Boolean);
        return { action: "correct", corrections };
      }
      return { action: "approve" };
    },
  });

  const tools = new WorkspaceTools(wsRoot, {
    approvalCallback: async (filePath: string, diff: string) => {
      ctx.stdout(`\nProposed Diff (${filePath}):\n${diff}\n`);
      const ans = (await askUser(`Apply changes to ${filePath}? [y/N] `))
        .trim()
        .toLowerCase();
      return ans === "y" || ans === "yes";
    },
  });

  const commandGate = new CommandGate(wsRoot, async (cmdArgs: string[]) => {
    ctx.stdout(`\nCommand Approval Required: ${JSON.stringify(cmdArgs)}\n`);
    const ans = (await askUser("Execute this command? [y/N] "))
      .trim()
      .toLowerCase();
    return ans === "y" || ans === "yes";
  });

  const provider = registry.createProvider(selectedId, {
    fetchFn: ctx.fetchFn,
  });

  const result = await runAgentLoop({
    workspaceRoot: wsRoot,
    task,
    provider,
    tools,
    commandGate,
    assumptionGate,
    maxSteps: Number(values["max-steps"] ?? "15"),
    routingDecision: routing,
  });

  ctx.stdout(`\nStatus: ${result.status}\n`);
  ctx.stdout(`Response: ${result.final_response}\n`);
  if (result.trace_path) {
    ctx.stdout(`Trace saved to ${result.trace_path}\n`);
  }
  return result.status === "aborted" ? 1 : 0;
}
