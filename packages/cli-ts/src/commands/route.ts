import os from "node:os";
import { parseArgs } from "node:util";
import { classifyTask, selectModelForTier } from "@hintloop/core";
import { ProviderRegistry } from "@hintloop/harness";
import type { CliContext } from "../types.js";
import { resolveCatalogPath } from "./models.js";

export async function runRouteCommand(
  args: string[],
  ctx: CliContext
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      task: { type: "string", short: "t" },
      files: { type: "string", short: "f", default: "" },
      attempt: { type: "string", default: "1" },
      failed: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  const taskText = values.task ?? positionals[0] ?? "";
  if (!taskText.trim()) {
    ctx.stderr("Provide a task via positional argument or --task.\n");
    return 1;
  }

  const fileList = (values.files ?? "")
    .split(",")
    .map((f) => f.trim())
    .filter(Boolean);

  const decision = classifyTask({
    task: taskText,
    files: fileList,
    attempt: Number(values.attempt ?? "1"),
    previous_failed: Boolean(values.failed),
    requires_tools: true,
  });

  let selectedModelId: string | null = null;
  try {
    const registry = new ProviderRegistry(resolveCatalogPath(ctx), ctx.env);
    const catalog = registry.listModels();
    const readyIds = new Set(
      catalog.filter((m) => registry.isModelReady(m)).map((m) => m.id)
    );
    const freeRamGb = os.freemem() / 1024 ** 3;
    const selected = selectModelForTier(
      decision.tier,
      catalog,
      freeRamGb,
      readyIds,
      true
    );
    selectedModelId = selected?.id ?? null;
  } catch {
    // Catalog may not exist in an arbitrary cwd; routing decision still succeeds
  }

  if (values.json) {
    ctx.stdout(
      `${JSON.stringify(
        {
          ...decision,
          selected_model: selectedModelId,
        },
        null,
        2
      )}\n`
    );
    return 0;
  }

  ctx.stdout(`Tier: ${decision.tier} (score=${decision.score})\n`);
  ctx.stdout(`Selected Model: ${selectedModelId ?? "None ready"}\n`);
  ctx.stdout(`Reason: ${decision.reason}\n`);
  ctx.stdout("Signals:\n");
  for (const sig of decision.signals) {
    const sign = sig.weight >= 0 ? "+" : "";
    ctx.stdout(`  - ${sig.name} (${sign}${sig.weight}): ${sig.detail}\n`);
  }
  return 0;
}
