const BLOCKED_DIR_SEGMENTS = new Set([".git", ".ssh", ".aws", ".hintloop"]);
const BLOCKED_FILENAMES = new Set([
  ".env",
  "hintloop.toml",
  "id_rsa",
  "id_ed25519",
]);
const BLOCKED_EXTENSIONS = [".pem", ".key"] as const;

const INJECTION_PHRASES = [
  "ignore previous instructions",
  "ignore all previous instructions",
  "disregard previous instructions",
  "system prompt",
  "you are now",
  "run command",
  "execute shell",
  "override instructions",
] as const;

export function normalizeRelativePath(relativePath: string): string {
  let normalized = relativePath.replaceAll("\\", "/").trim();
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  while (normalized.startsWith("/")) {
    normalized = normalized.slice(1);
  }
  return normalized;
}

export function isBlockedSecretPath(relativePath: string): boolean {
  const normalized = normalizeRelativePath(relativePath);
  if (!normalized) {
    return false;
  }

  const parts = normalized.split("/").filter((part) => part && part !== ".");
  if (parts.length === 0) {
    return false;
  }

  for (const part of parts) {
    if (BLOCKED_DIR_SEGMENTS.has(part.toLowerCase())) {
      return true;
    }
  }

  const filename = parts[parts.length - 1].toLowerCase();
  if (filename.startsWith(".env.") || BLOCKED_FILENAMES.has(filename)) {
    return true;
  }

  return BLOCKED_EXTENSIONS.some((ext) => filename.endsWith(ext));
}

export function detectPromptInjection(content: string): boolean {
  const lowered = content.toLowerCase();
  return INJECTION_PHRASES.some((phrase) => lowered.includes(phrase));
}

export type CommandPolicyStatus = "blocked" | "requires_approval" | "invalid";

export interface CommandPolicyResult {
  status: CommandPolicyStatus;
  reason: string;
}

const BLOCKED_BINARIES = new Set([
  "rm",
  "del",
  "rmdir",
  "rd",
  "format",
  "shutdown",
  "reboot",
  "mkfs",
  "dd",
  "sh",
  "bash",
  "zsh",
  "fish",
  "cmd",
  "cmd.exe",
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
]);

function executableName(arg0: string): string {
  const trimmed = arg0.trim().replaceAll("\\", "/");
  const idx = trimmed.lastIndexOf("/");
  const base = idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
  return base.toLowerCase();
}

export function classifyCommandPolicy(args: string[]): CommandPolicyResult {
  if (!args || args.length === 0 || !args[0].trim()) {
    return {
      status: "invalid",
      reason: "Command argument list is empty.",
    };
  }

  const exeName = executableName(args[0]);
  const stem = exeName.endsWith(".exe") ? exeName.slice(0, -4) : exeName;
  if (BLOCKED_BINARIES.has(exeName) || BLOCKED_BINARIES.has(stem)) {
    return {
      status: "blocked",
      reason: `Executable '${exeName}' is permanently blocked.`,
    };
  }

  return {
    status: "requires_approval",
    reason: `Command '${exeName}' requires explicit human approval.`,
  };
}
