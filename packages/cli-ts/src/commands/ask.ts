import os from "node:os";
import { parseArgs } from "node:util";
import { selectModelForTier } from "@hintloop/core";
import { ProviderError, ProviderRegistry } from "@hintloop/harness";
import type { CliContext } from "../types.js";
import { resolveCatalogPath } from "./models.js";

export async function runAskCommand(
  args: string[],
  ctx: CliContext
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      model: { type: "string", short: "m" },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  const prompt = positionals[0] ?? "";
  if (!prompt.trim()) {
    ctx.stderr("Provide a prompt: hintloop-ts ask \"<prompt>\"\n");
    return 1;
  }

  const registry = new ProviderRegistry(resolveCatalogPath(ctx), ctx.env);
  let modelId = values.model;
  if (!modelId) {
    const catalog = registry.listModels();
    const readyIds = new Set(
      catalog.filter((m) => registry.isModelReady(m)).map((m) => m.id)
    );
    const freeRamGb = os.freemem() / 1024 ** 3;
    const selected =
      selectModelForTier("local", catalog, freeRamGb, readyIds, false) ??
      catalog[0];
    modelId = selected.id;
  }

  try {
    const provider = registry.createProvider(modelId, { fetchFn: ctx.fetchFn });
    const reply = await provider.chat([{ role: "user", content: prompt }]);
    if (values.json) {
      ctx.stdout(`${JSON.stringify(reply, null, 2)}\n`);
    } else {
      ctx.stdout(`${reply.content}\n`);
    }
    return 0;
  } catch (err) {
    const msg = err instanceof ProviderError || err instanceof Error ? err.message : String(err);
    ctx.stderr(`Provider error: ${msg}\n`);
    return 1;
  }
}
