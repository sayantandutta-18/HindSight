import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { classifyCommandPolicy, type CommandPolicyResult } from "@hintloop/core";
import { SecurityError } from "./tools.js";

export const MAX_OUTPUT_BYTES = 16 * 1024;

const EXTRA_BLOCKED_BINARIES = new Set(["sudo", "curl", "wget"]);
const NESTED_SHELL_FLAGS = new Set(["-c", "/c"]);
const SHELL_WRAPPERS = new Set(["env", "nohup", "xargs"]);

const SENSITIVE_SUBSTRINGS = [
  "KEY",
  "SECRET",
  "TOKEN",
  "PASSWORD",
  "CREDENTIAL",
] as const;
const SENSITIVE_PREFIXES = ["AWS_", "GITHUB_"] as const;

export type CommandApprovalCallback = (
  args: string[]
) => boolean | Promise<boolean>;

export interface CommandResult {
  args: string[];
  approved: boolean;
  returncode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timed_out: boolean;
  message: string;
}

export function classifyHarnessCommandPolicy(
  args: string[]
): CommandPolicyResult {
  const base = classifyCommandPolicy(args);
  if (base.status !== "requires_approval") {
    return base;
  }

  const exeName = path.basename(args[0].trim()).toLowerCase();
  const stem = exeName.endsWith(".exe") ? exeName.slice(0, -4) : exeName;
  if (EXTRA_BLOCKED_BINARIES.has(exeName) || EXTRA_BLOCKED_BINARIES.has(stem)) {
    return {
      status: "blocked",
      reason: `Executable '${exeName}' is permanently blocked.`,
    };
  }

  if (
    SHELL_WRAPPERS.has(stem) ||
    args.slice(1).some((arg) => NESTED_SHELL_FLAGS.has(arg.toLowerCase()))
  ) {
    if (SHELL_WRAPPERS.has(stem)) {
      return {
        status: "blocked",
        reason: `Wrapper executable '${exeName}' is permanently blocked.`,
      };
    }
    const flagged = args
      .slice(1)
      .find((arg) => NESTED_SHELL_FLAGS.has(arg.toLowerCase()));
    return {
      status: "blocked",
      reason: `Nested shell flag '${flagged}' is permanently blocked.`,
    };
  }

  return base;
}

export function sanitizeEnv(
  env: Record<string, string | undefined> = process.env
): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) {
      continue;
    }
    const upper = key.toUpperCase();
    if (SENSITIVE_SUBSTRINGS.some((sub) => upper.includes(sub))) {
      continue;
    }
    if (SENSITIVE_PREFIXES.some((prefix) => upper.startsWith(prefix))) {
      continue;
    }
    cleaned[key] = value;
  }
  return cleaned;
}

function capCombinedOutput(
  stdoutText: string,
  stderrText: string,
  maxBytes = MAX_OUTPUT_BYTES
): { stdout: string; stderr: string; truncated: boolean } {
  const stdoutBuf = Buffer.from(stdoutText, "utf-8");
  const stderrBuf = Buffer.from(stderrText, "utf-8");

  if (stdoutBuf.length + stderrBuf.length <= maxBytes) {
    return { stdout: stdoutText, stderr: stderrText, truncated: false };
  }

  const cappedStdout = stdoutBuf.subarray(0, maxBytes).toString("utf-8");
  const remaining = Math.max(0, maxBytes - Math.min(stdoutBuf.length, maxBytes));
  const cappedStderr = stderrBuf.subarray(0, remaining).toString("utf-8");
  return { stdout: cappedStdout, stderr: cappedStderr, truncated: true };
}

export class CommandGate {
  readonly workspaceRoot: string;
  private readonly approvalCallback: CommandApprovalCallback | null;

  constructor(
    workspaceRoot: string,
    approvalCallback: CommandApprovalCallback | null = null
  ) {
    this.workspaceRoot = fs.realpathSync(path.resolve(workspaceRoot));
    this.approvalCallback = approvalCallback;
  }

  async requestApproval(args: string[]): Promise<boolean> {
    if (!Array.isArray(args) || !args.every((item) => typeof item === "string")) {
      throw new SecurityError("Command arguments must be passed as string[].");
    }

    const policy = classifyHarnessCommandPolicy(args);
    if (policy.status === "invalid" || policy.status === "blocked") {
      throw new SecurityError(policy.reason);
    }

    return this.approvalCallback !== null && (await this.approvalCallback(args));
  }

  async runCommand(
    args: string[],
    cwd?: string,
    timeoutSeconds = 30
  ): Promise<CommandResult> {
    if (!Array.isArray(args) || !args.every((item) => typeof item === "string")) {
      throw new SecurityError("Command arguments must be passed as string[].");
    }

    const policy = classifyHarnessCommandPolicy(args);
    if (policy.status === "invalid" || policy.status === "blocked") {
      throw new SecurityError(policy.reason);
    }

    const targetCwd = fs.realpathSync(
      cwd ? path.resolve(cwd) : this.workspaceRoot
    );
    const rel = path.relative(this.workspaceRoot, targetCwd);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new SecurityError(
        `Working directory '${targetCwd}' escapes workspace '${this.workspaceRoot}'.`
      );
    }

    const approved =
      this.approvalCallback !== null && (await this.approvalCallback(args));
    if (!approved) {
      return {
        args,
        approved: false,
        returncode: null,
        stdout: "",
        stderr: "",
        truncated: false,
        timed_out: false,
        message: "Command execution was not approved.",
      };
    }

    return new Promise<CommandResult>((resolve) => {
      execFile(
        args[0],
        args.slice(1),
        {
          cwd: targetCwd,
          env: sanitizeEnv(),
          timeout: timeoutSeconds * 1000,
          maxBuffer: 1024 * 1024,
          shell: false,
        },
        (error, stdout, stderr) => {
          const capped = capCombinedOutput(stdout ?? "", stderr ?? "");
          if (error) {
            const errAny = error as NodeJS.ErrnoException & {
              killed?: boolean;
              signal?: string;
            };
            const timedOut = Boolean(
              errAny.killed || errAny.signal === "SIGTERM"
            );
            const code =
              typeof errAny.code === "number" ? errAny.code : null;
            resolve({
              args,
              approved: true,
              returncode: timedOut ? null : code ?? 1,
              stdout: capped.stdout,
              stderr: capped.stderr || error.message,
              truncated: capped.truncated,
              timed_out: timedOut,
              message: timedOut
                ? `Command timed out after ${timeoutSeconds}s.`
                : `Exited with code ${code ?? 1}.`,
            });
            return;
          }

          resolve({
            args,
            approved: true,
            returncode: 0,
            stdout: capped.stdout,
            stderr: capped.stderr,
            truncated: capped.truncated,
            timed_out: false,
            message: "Exited with code 0.",
          });
        }
      );
    });
  }
}
