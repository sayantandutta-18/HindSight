import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  CommandGate,
  classifyHarnessCommandPolicy,
  sanitizeEnv,
} from "./safety.js";
import { SecurityError } from "./tools.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const NON_LOOPBACK_HOSTS = new Set(["0.0.0.0", "::", "[::]", "*"]);
const HOST_FLAGS = new Set(["--host", "-h", "--hostname", "--bind", "-b"]);

const ALLOWED_DEV_BINARIES = new Set([
  "npm",
  "pnpm",
  "yarn",
  "npx",
  "vite",
  "next",
  "python",
  "python3",
  "node",
]);

export const HOST_APP_SCHEMA: Record<string, unknown> = {
  type: "function",
  function: {
    name: "host_app",
    description:
      "Start a loopback-only local dev/preview server (e.g. ['npm', 'run', 'dev'], ['vite'], ['python', '-m', 'http.server', '0']) via CommandGate.",
    parameters: {
      type: "object",
      properties: {
        args: {
          type: "array",
          items: { type: "string" },
          description: "Command and arguments as an array of strings.",
        },
        port: {
          type: "integer",
          description: "Optional expected listening port if known.",
        },
        startup_timeout_ms: {
          type: "integer",
          default: 5000,
          description: "Milliseconds to wait for a listening port before failing.",
        },
      },
      required: ["args"],
    },
  },
};

export const STOP_SERVER_SCHEMA: Record<string, unknown> = {
  type: "function",
  function: {
    name: "stop_server",
    description: "Stop an active preview server started with host_app.",
    parameters: {
      type: "object",
      properties: {
        server_id: {
          type: "string",
          description: "Optional server ID to stop; omits to stop all active preview servers.",
        },
      },
    },
  },
};

export interface PreviewServerInfo {
  id: string;
  args: string[];
  port: number;
  url: string;
  pid: number | null;
  startedAt: string;
}

interface ActivePreviewServer extends PreviewServerInfo {
  process: ChildProcess;
}

function normalizeBinaryStem(executable: string): string {
  const base = path.basename(executable.trim()).toLowerCase();
  return base.endsWith(".exe") ? base.slice(0, -4) : base;
}

export function validatePreviewCommand(args: string[]): void {
  if (!Array.isArray(args) || args.length === 0 || !args.every((a) => typeof a === "string")) {
    throw new SecurityError("Preview command arguments must be a non-empty string[].");
  }

  const policy = classifyHarnessCommandPolicy(args);
  if (policy.status === "invalid" || policy.status === "blocked") {
    throw new SecurityError(policy.reason);
  }

  const stem = normalizeBinaryStem(args[0]);
  if (!ALLOWED_DEV_BINARIES.has(stem)) {
    throw new SecurityError(
      `Executable '${args[0]}' is not in the allowlisted preview server commands (${Array.from(ALLOWED_DEV_BINARIES).join(", ")}).`
    );
  }

  if (stem === "python" || stem === "python3") {
    if (args[1] !== "-m" || args[2] !== "http.server") {
      throw new SecurityError(
        "Python preview servers are restricted to 'python -m http.server'."
      );
    }
  }

  if (stem === "npm") {
    const sub = args[1] ?? "";
    if (sub !== "start" && !(sub === "run" && (args[2] === "dev" || args[2] === "preview"))) {
      throw new SecurityError(
        "npm preview commands are restricted to 'npm start', 'npm run dev', or 'npm run preview'."
      );
    }
  }

  for (let i = 0; i < args.length; i++) {
    const arg = args[i].trim();
    const lower = arg.toLowerCase();

    if (NON_LOOPBACK_HOSTS.has(lower)) {
      throw new SecurityError(
        `Non-loopback host binding '${arg}' is forbidden for preview servers; bind to 127.0.0.1 or localhost.`
      );
    }

    // Check --host=0.0.0.0 or --hostname=0.0.0.0 or --bind=0.0.0.0
    if (lower.includes("=")) {
      const [flag, val] = lower.split("=", 2);
      if (HOST_FLAGS.has(flag) && val && !LOOPBACK_HOSTS.has(val)) {
        throw new SecurityError(
          `Non-loopback host binding '${arg}' is forbidden for preview servers; bind to 127.0.0.1 or localhost.`
        );
      }
    }

    // Check `--host 0.0.0.0` or `--host` (Vite exposes LAN when bare --host is used without value!)
    if (HOST_FLAGS.has(lower)) {
      const next = args[i + 1]?.trim().toLowerCase();
      if (!next || next.startsWith("-") || !LOOPBACK_HOSTS.has(next)) {
        throw new SecurityError(
          `Flag '${arg}' must explicitly target a loopback host (127.0.0.1 or localhost).`
        );
      }
    }

    // Check `0.0.0.0:PORT` or `*:PORT`
    if (lower.startsWith("0.0.0.0:") || lower.startsWith("*:")) {
      throw new SecurityError(
        `Non-loopback host binding '${arg}' is forbidden for preview servers; bind to 127.0.0.1 or localhost.`
      );
    }
  }
}

function detectPortFromOutput(text: string): number | null {
  const urlMatch = text.match(
    /https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d{2,5})/i
  );
  if (urlMatch) {
    return Number(urlMatch[1]);
  }
  const listenMatch = text.match(
    /listening\s+(?:on\s+)?(?:(?:127\.0\.0\.1|localhost):|port\s+)?(\d{2,5})/i
  );
  if (listenMatch) {
    return Number(listenMatch[1]);
  }
  const servingMatch = text.match(/port\s+(\d{2,5})/i);
  if (servingMatch) {
    return Number(servingMatch[1]);
  }
  return null;
}

export class PreviewServerManager {
  readonly workspaceRoot: string;
  private readonly commandGate: CommandGate;
  private readonly servers = new Map<string, ActivePreviewServer>();

  constructor(workspaceRoot: string, commandGate: CommandGate) {
    this.workspaceRoot = fs.realpathSync(path.resolve(workspaceRoot));
    this.commandGate = commandGate;
  }

  listServers(): PreviewServerInfo[] {
    return Array.from(this.servers.values()).map(({ process: _p, ...info }) => info);
  }

  async startServer(
    args: string[],
    options: { port?: number; startupTimeoutMs?: number } = {}
  ): Promise<PreviewServerInfo> {
    validatePreviewCommand(args);

    const approved = await this.commandGate.requestApproval(args);
    if (!approved) {
      throw new SecurityError("Preview server command execution was not approved.");
    }

    const startupTimeoutMs = options.startupTimeoutMs ?? 5000;
    const id = crypto.randomBytes(4).toString("hex");

    const child = spawn(args[0], args.slice(1), {
      cwd: this.workspaceRoot,
      env: sanitizeEnv(),
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const detectedPort = await new Promise<number>((resolve, reject) => {
      let settled = false;
      let outputBuffer = "";

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (options.port && options.port > 0) {
          resolve(options.port);
          return;
        }
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        reject(
          new Error(
            `Preview server did not report a listening port within ${startupTimeoutMs}ms. Output: ${outputBuffer.slice(0, 500)}`
          )
        );
      }, startupTimeoutMs);

      const onData = (chunk: Buffer) => {
        if (settled) return;
        const text = chunk.toString("utf-8");
        outputBuffer += text;
        const found = detectPortFromOutput(outputBuffer);
        if (found !== null && found > 0 && found <= 65535) {
          settled = true;
          clearTimeout(timer);
          resolve(found);
        }
      };

      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);

      child.once("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });

      child.once("exit", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(
          new Error(
            `Preview server exited prematurely with code ${code ?? "null"}. Output: ${outputBuffer.slice(0, 500)}`
          )
        );
      });
    });

    const info: ActivePreviewServer = {
      id,
      args: [...args],
      port: detectedPort,
      url: `http://127.0.0.1:${detectedPort}`,
      pid: child.pid ?? null,
      startedAt: new Date().toISOString(),
      process: child,
    };

    this.servers.set(id, info);
    child.once("exit", () => {
      this.servers.delete(id);
    });

    const { process: _proc, ...publicInfo } = info;
    return publicInfo;
  }

  async stopServer(serverId?: string): Promise<string[]> {
    const targets = serverId
      ? [this.servers.get(serverId)].filter((s): s is ActivePreviewServer => Boolean(s))
      : Array.from(this.servers.values());

    const stoppedIds: string[] = [];
    for (const server of targets) {
      await new Promise<void>((resolve) => {
        const proc = server.process;
        if (proc.exitCode !== null || proc.killed) {
          this.servers.delete(server.id);
          stoppedIds.push(server.id);
          resolve();
          return;
        }

        const forceTimer = setTimeout(() => {
          try {
            proc.kill("SIGKILL");
          } catch {
            // ignore
          }
          this.servers.delete(server.id);
          stoppedIds.push(server.id);
          resolve();
        }, 1500);

        proc.once("exit", () => {
          clearTimeout(forceTimer);
          this.servers.delete(server.id);
          stoppedIds.push(server.id);
          resolve();
        });

        try {
          proc.kill("SIGTERM");
        } catch {
          clearTimeout(forceTimer);
          this.servers.delete(server.id);
          stoppedIds.push(server.id);
          resolve();
        }
      });
    }

    return stoppedIds;
  }

  async stopAll(): Promise<string[]> {
    return this.stopServer(undefined);
  }
}
