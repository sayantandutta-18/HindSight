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
