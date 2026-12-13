import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { checkRamFit } from "@hintloop/core";
import { ProviderRegistry } from "@hintloop/harness";
import type { CliContext } from "../types.js";

export function resolveCatalogPath(ctx: CliContext): string {
  if (ctx.catalogPath) {
    return ctx.catalogPath;
  }
  return path.resolve(ctx.cwd, "shared", "catalog.json");
}

export async function runModelsCommand(
  args: string[],
  ctx: CliContext
): Promise<number> {
  const sub = args[0] ?? "list";
  const rest = args.slice(1);

  if (sub !== "list") {
    ctx.stderr(`Unknown models subcommand '${sub}'. Use 'models list'.\n`);
    return 1;
  }

  const { values } = parseArgs({
    args: rest,
    options: {
      "fit-only": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  const registry = new ProviderRegistry(resolveCatalogPath(ctx), ctx.env);
  const freeRamGb = os.freemem() / 1024 ** 3;
  const fitOnly = Boolean(values["fit-only"]);

  const items = registry
    .listModels()
    .map((m) => ({
      ...m,
      ram_fit: checkRamFit(freeRamGb, m.ram_gb),
      ready: registry.isModelReady(m),
    }))
    .filter((m) => (!fitOnly ? true : m.ram_fit));

  if (values.json) {
    ctx.stdout(
      `${JSON.stringify(
        {
          free_ram_gb: Number(freeRamGb.toFixed(2)),
          models: items,
        },
        null,
        2
      )}\n`
    );
    return 0;
  }

  ctx.stdout(`HintLoop Model Catalog (${freeRamGb.toFixed(1)} GB RAM free)\n`);
  for (const m of items) {
    const ramText =
      m.ram_gb === null
        ? "Cloud"
        : m.ram_fit
          ? `Fits (${m.ram_gb} GB)`
          : `Too Large (${m.ram_gb} GB)`;
    const readyText = m.ready ? "Ready" : `Missing ${m.api_key_env ?? ""}`;
    ctx.stdout(
      `  ${m.id} | ${m.tier} | ${m.provider} | ${ramText} | tools=${m.supports_tools} | ${readyText}\n`
    );
  }
  return 0;
}
