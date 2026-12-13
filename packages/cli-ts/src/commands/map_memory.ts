import path from "node:path";
import { parseArgs } from "node:util";
import { FailureMemory, buildRepoMap } from "@hintloop/harness";
import type { CliContext } from "../types.js";

export async function runMapCommand(
  args: string[],
  ctx: CliContext
): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      workspace: { type: "string", short: "w", default: "." },
      "max-chars": { type: "string", default: "6000" },
    },
    allowPositionals: true,
  });

  const wsRoot = path.resolve(ctx.cwd, values.workspace ?? ".");
  const maxChars = Number(values["max-chars"] ?? "6000");
  const rendered = buildRepoMap(wsRoot, { maxChars });
  ctx.stdout(`${rendered}\n`);
  return 0;
}

export async function runMemoryCommand(
  args: string[],
  ctx: CliContext
): Promise<number> {
  const sub = args[0] ?? "list";
  const rest = args.slice(1);

  const { values, positionals } = parseArgs({
    args: rest,
    options: {
      workspace: { type: "string", short: "w", default: "." },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  const wsRoot = path.resolve(ctx.cwd, values.workspace ?? ".");
  const memory = new FailureMemory(wsRoot);

  if (sub === "list") {
    const entries = memory.loadEntries();
    if (values.json) {
      ctx.stdout(`${JSON.stringify(entries, null, 2)}\n`);
      return 0;
    }
    if (entries.length === 0) {
      ctx.stdout("No failure lessons recorded.\n");
      return 0;
    }
    for (const e of entries) {
      ctx.stdout(
        `[${e.id}] ${e.timestamp} | ${e.model_used} | ${e.files_touched.join(", ") || "-"} | ${e.task}\n`
      );
    }
    return 0;
  }

  if (sub === "show") {
    const id = positionals[0];
    if (!id) {
      ctx.stderr("Provide a lesson ID: hintloop-ts memory show <id>\n");
      return 1;
    }
    const entry = memory.getEntry(id);
    if (!entry) {
      ctx.stderr(`Lesson not found: ${id}\n`);
      return 1;
    }
    if (values.json) {
      ctx.stdout(`${JSON.stringify(entry, null, 2)}\n`);
    } else {
      ctx.stdout(
        `ID: ${entry.id}\nTimestamp: ${entry.timestamp}\nModel: ${entry.model_used}\nTask: ${entry.task}\nFiles: ${entry.files_touched.join(", ") || "-"}\nError: ${entry.error_summary}\nFix: ${entry.fix_pattern ?? "(none)"}\n`
      );
    }
    return 0;
  }

  if (sub === "forget") {
    const id = positionals[0];
    if (!id) {
      ctx.stderr("Provide a lesson ID: hintloop-ts memory forget <id>\n");
      return 1;
    }
    if (memory.forgetEntry(id)) {
      ctx.stdout(`Forgot lesson ${id}.\n`);
      return 0;
    }
    ctx.stderr(`Lesson not found: ${id}\n`);
    return 1;
  }

  ctx.stderr(`Unknown memory subcommand '${sub}'. Use list, show, or forget.\n`);
  return 1;
}
