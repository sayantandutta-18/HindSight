import { runAskCommand } from "./commands/ask.js";
import { runDoctorCommand } from "./commands/doctor.js";
import { runMapCommand, runMemoryCommand } from "./commands/map_memory.js";
import { runModelsCommand } from "./commands/models.js";
import { runRouteCommand } from "./commands/route.js";
import { runAgentCommand } from "./commands/run.js";
import type { CliContext } from "./types.js";

export const CLI_VERSION = "0.1.0";

const HELP_TEXT = `HintLoop TS CLI v${CLI_VERSION}

Usage: hintloop-ts <command> [options]

Commands:
  doctor                  Check Node.js, Git, RAM, Ollama, and API keys
  models list             List catalog models with 1.3x RAM fit and readiness
  route <task>            Classify task tier and select a model
  ask <prompt>            Single-turn chat with a ready model
  run <task>              Run the gated ReAct agent loop
  map                     Preview compressed structural repo map
  memory <list|show|forget> Manage cross-run failure memory
`;

export async function runCli(
  argv: string[],
  overrides: Partial<CliContext> = {}
): Promise<number> {
  const ctx: CliContext = {
    stdout: overrides.stdout ?? ((text) => process.stdout.write(text)),
    stderr: overrides.stderr ?? ((text) => process.stderr.write(text)),
    env: overrides.env ?? process.env,
    cwd: overrides.cwd ?? process.cwd(),
    catalogPath: overrides.catalogPath,
    fetchFn: overrides.fetchFn ?? fetch,
    promptFn: overrides.promptFn,
  };

  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    ctx.stdout(HELP_TEXT);
    return 0;
  }
  if (argv[0] === "--version" || argv[0] === "-v") {
    ctx.stdout(`HintLoop TS v${CLI_VERSION}\n`);
    return 0;
  }

  const [command, ...rest] = argv;
  switch (command) {
    case "doctor":
      return runDoctorCommand(rest, ctx);
    case "models":
      return runModelsCommand(rest, ctx);
    case "route":
      return runRouteCommand(rest, ctx);
    case "ask":
      return runAskCommand(rest, ctx);
    case "run":
      return runAgentCommand(rest, ctx);
    case "map":
      return runMapCommand(rest, ctx);
    case "memory":
      return runMemoryCommand(rest, ctx);
    default:
      ctx.stderr(`Unknown command '${command}'. Run 'hintloop-ts --help'.\n`);
      return 1;
  }
}

export type { CliContext } from "./types.js";
