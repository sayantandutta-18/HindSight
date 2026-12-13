import {
  detectPromptInjection,
  isBlockedSecretPath,
  normalizeRelativePath,
} from "@hintloop/core";

export class AndroidSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AndroidSecurityError";
  }
}

export interface WorkspaceStorageAdapter {
  listPaths(): Promise<string[]>;
  readText(relPath: string): Promise<string>;
  writeText(relPath: string, content: string): Promise<void>;
  deleteFile(relPath: string): Promise<void>;
  exists(relPath: string): Promise<boolean>;
}

export class InMemoryStorageAdapter implements WorkspaceStorageAdapter {
  private readonly files = new Map<string, string>();

  constructor(initialFiles: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(initialFiles)) {
      this.files.set(k, v);
    }
  }

  async listPaths(): Promise<string[]> {
    return Array.from(this.files.keys()).sort();
  }

  async readText(relPath: string): Promise<string> {
    const val = this.files.get(relPath);
    if (val === undefined) {
      throw new Error(`File not found: '${relPath}'.`);
    }
    return val;
  }

  async writeText(relPath: string, content: string): Promise<void> {
    this.files.set(relPath, content);
  }

  async deleteFile(relPath: string): Promise<void> {
    this.files.delete(relPath);
  }

  async exists(relPath: string): Promise<boolean> {
    return this.files.has(relPath);
  }
}

export interface CapacitorFilesystemLike {
  readFile(opts: { path: string; encoding?: string }): Promise<{ data: string }>;
  writeFile(opts: {
    path: string;
    data: string;
    encoding?: string;
    recursive?: boolean;
  }): Promise<unknown>;
  deleteFile(opts: { path: string }): Promise<unknown>;
  readdir(opts: { path: string }): Promise<{ files: Array<{ name: string; type?: string }> }>;
}

export class CapacitorFilesystemAdapter implements WorkspaceStorageAdapter {
  private readonly fsPlugin: CapacitorFilesystemLike;
  private readonly baseDir: string;

  constructor(fsPlugin: CapacitorFilesystemLike, baseDir = "hintloop-workspace") {
    this.fsPlugin = fsPlugin;
    this.baseDir = baseDir.replace(/\/+$/, "");
  }

  private fullPath(relPath: string): string {
    return `${this.baseDir}/${relPath}`;
  }

  async listPaths(): Promise<string[]> {
    const res = await this.fsPlugin.readdir({ path: this.baseDir });
    return res.files.map((f) => f.name).sort();
  }

  async readText(relPath: string): Promise<string> {
    const res = await this.fsPlugin.readFile({
      path: this.fullPath(relPath),
      encoding: "utf8",
    });
    return res.data;
  }

  async writeText(relPath: string, content: string): Promise<void> {
    await this.fsPlugin.writeFile({
      path: this.fullPath(relPath),
      data: content,
      encoding: "utf8",
      recursive: true,
    });
  }

  async deleteFile(relPath: string): Promise<void> {
    await this.fsPlugin.deleteFile({ path: this.fullPath(relPath) });
  }

  async exists(relPath: string): Promise<boolean> {
    try {
      await this.readText(relPath);
      return true;
    } catch {
      return false;
    }
  }
}

export function isAndroidBlockedSecretPath(relPath: string): boolean {
  if (isBlockedSecretPath(relPath)) {
    return true;
  }
  const normalized = normalizeRelativePath(relPath);
  const parts = normalized.split("/").filter((p) => p && p !== ".");
  const filename = (parts[parts.length - 1] ?? "").toLowerCase();
  if (
    filename.startsWith("id_rsa") ||
    filename.startsWith("id_ed25519") ||
    filename.startsWith(".env") ||
    filename.endsWith(".pem") ||
    filename.endsWith(".key")
  ) {
    return true;
  }
  return parts.some((p) => p.toLowerCase() === ".kube");
}

export class DeviceWorkspaceStore {
  private readonly storage: WorkspaceStorageAdapter;

  constructor(storage: WorkspaceStorageAdapter = new InMemoryStorageAdapter()) {
    this.storage = storage;
  }

  sanitizePath(rawPath: string): string {
    const trimmed = rawPath.trim().replaceAll("\\", "/");
    if (!trimmed || trimmed.includes("\0")) {
      throw new AndroidSecurityError("Invalid empty or null-byte file path.");
    }
    if (trimmed.startsWith("/") || /^[a-zA-Z]:/.test(trimmed)) {
      throw new AndroidSecurityError(
        `Absolute paths are forbidden in device workspace: '${rawPath}'.`
      );
    }
    const rawSegments = trimmed.split("/");
    if (rawSegments.some((seg) => seg === "..")) {
      throw new AndroidSecurityError(
        `Path traversal ('..') is forbidden in device workspace: '${rawPath}'.`
      );
    }

    const normalized = normalizeRelativePath(trimmed);
    if (!normalized || normalized === "." || normalized.startsWith("..")) {
      throw new AndroidSecurityError(
        `Invalid workspace path: '${rawPath}'.`
      );
    }

    if (isAndroidBlockedSecretPath(normalized)) {
      throw new AndroidSecurityError(
        `Access to secret-shaped path '${normalized}' is blocked.`
      );
    }

    return normalized;
  }

  async listFiles(): Promise<string[]> {
    const all = await this.storage.listPaths();
    return all.filter((p) => {
      try {
        this.sanitizePath(p);
        return true;
      } catch {
        return false;
      }
    });
  }

  async readFile(rawPath: string): Promise<{
    path: string;
    content: string;
    hasInjectionWarning: boolean;
  }> {
    const clean = this.sanitizePath(rawPath);
    const content = await this.storage.readText(clean);
    return {
      path: clean,
      content,
      hasInjectionWarning: detectPromptInjection(content),
    };
  }

  async writeFile(rawPath: string, content: string): Promise<string> {
    const clean = this.sanitizePath(rawPath);
    await this.storage.writeText(clean, content);
    return clean;
  }

  async deleteFile(rawPath: string): Promise<string> {
    const clean = this.sanitizePath(rawPath);
    await this.storage.deleteFile(clean);
    return clean;
  }
}
