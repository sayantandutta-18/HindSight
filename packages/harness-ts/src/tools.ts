import fs from "node:fs";
import path from "node:path";
import {
  detectPromptInjection,
  isBlockedSecretPath,
  normalizeRelativePath,
} from "@hintloop/core";

export const MAX_READ_LINES = 250;
export const MAX_READ_BYTES = 16 * 1024;

const IGNORED_DIRS = new Set([
  ".git",
  ".venv",
  "node_modules",
  "__pycache__",
  ".pytest_cache",
]);

const EXTRA_BLOCKED_SEGMENTS = new Set([".kube"]);

export class SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecurityError";
  }
}

export class ToolExecutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolExecutionError";
  }
}

export interface ReadFileResult {
  path: string;
  start_line: number;
  end_line: number;
  total_lines: number;
  content: string;
  truncated: boolean;
  has_injection_warning: boolean;
}

export interface SearchMatch {
  path: string;
  line: number;
  text: string;
}

export interface EditFileResult {
  path: string;
  approved: boolean;
  diff: string;
  message: string;
}

export type DiffApprovalCallback = (
  filePath: string,
  diff: string
) => boolean | Promise<boolean>;

export function isHarnessBlockedSecretPath(relativePath: string): boolean {
  if (isBlockedSecretPath(relativePath)) {
    return true;
  }
  const normalized = normalizeRelativePath(relativePath);
  const parts = normalized.split("/").filter((p) => p && p !== ".");
  if (parts.some((p) => EXTRA_BLOCKED_SEGMENTS.has(p.toLowerCase()))) {
    return true;
  }
  const filename = (parts[parts.length - 1] ?? "").toLowerCase();
  return filename.startsWith("id_rsa") || filename.startsWith("id_ed25519");
}

function canonicalizeForContainment(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  if (fs.existsSync(resolved)) {
    return fs.realpathSync(resolved);
  }
  // Walk up until an existing ancestor directory is found so symlinked parents are resolved.
  const missingSegments: string[] = [];
  let cursor = resolved;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return resolved;
    }
    missingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }
  const realBase = fs.realpathSync(cursor);
  return path.join(realBase, ...missingSegments);
}

function isInsideRoot(realRoot: string, realTarget: string): boolean {
  const rel = path.relative(realRoot, realTarget);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function createUnifiedDiff(
  fromFile: string,
  toFile: string,
  oldLines: string[],
  newLines: string[]
): string {
  const header = [`--- ${fromFile}`, `+++ ${toFile}`, `@@ -1,${oldLines.length} +1,${newLines.length} @@`];
  const body: string[] = [];
  const maxLen = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < maxLen; i++) {
    const oldLine = oldLines[i];
    const newLine = newLines[i];
    if (oldLine === newLine) {
      if (oldLine !== undefined) {
        body.push(` ${oldLine}`);
      }
    } else {
      if (oldLine !== undefined) {
        body.push(`-${oldLine}`);
      }
      if (newLine !== undefined) {
        body.push(`+${newLine}`);
      }
    }
  }
  return [...header, ...body, ""].join("\n");
}

export interface WorkspaceToolsOptions {
  approvalCallback?: DiffApprovalCallback | null;
  allowSecretPaths?: Set<string>;
}

export class WorkspaceTools {
  readonly workspaceRoot: string;
  private readonly approvalCallback: DiffApprovalCallback | null;
  private readonly allowSecretPaths: Set<string>;

  constructor(workspaceRoot: string, options: WorkspaceToolsOptions = {}) {
    this.workspaceRoot = fs.realpathSync(path.resolve(workspaceRoot));
    this.approvalCallback = options.approvalCallback ?? null;
    this.allowSecretPaths = new Set<string>();

    for (const entry of options.allowSecretPaths ?? []) {
      if (entry.includes("*") || entry.includes("?")) {
        throw new SecurityError(
          `Wildcard secret path overrides are not allowed: '${entry}'`
        );
      }
      this.allowSecretPaths.add(normalizeRelativePath(entry));
    }
  }

  private isPathAllowed(relPosix: string): boolean {
    if (!isHarnessBlockedSecretPath(relPosix)) {
      return true;
    }
    return this.allowSecretPaths.has(relPosix);
  }

  private resolveSafePath(pathStr: string): { absPath: string; relPosix: string } {
    const raw = path.isAbsolute(pathStr)
      ? path.resolve(pathStr)
      : path.resolve(this.workspaceRoot, pathStr);
    const canonical = canonicalizeForContainment(raw);

    if (!isInsideRoot(this.workspaceRoot, canonical)) {
      throw new SecurityError(
        `Access denied: '${pathStr}' resolves outside workspace '${this.workspaceRoot}'.`
      );
    }

    const relPosix = normalizeRelativePath(
      path.relative(this.workspaceRoot, canonical)
    );
    if (!this.isPathAllowed(relPosix)) {
      throw new SecurityError(
        `Access denied: '${relPosix}' is a blocked credential or protected path.`
      );
    }

    return { absPath: canonical, relPosix };
  }

  listFiles(subpath = ".", maxEntries = 200): string[] {
    const { absPath } = this.resolveSafePath(subpath);
    if (!fs.existsSync(absPath)) {
      throw new ToolExecutionError(`Directory not found: '${subpath}'`);
    }
    if (!fs.statSync(absPath).isDirectory()) {
      throw new ToolExecutionError(`Not a directory: '${subpath}'`);
    }

    const results: string[] = [];
    const walk = (dir: string): void => {
      if (results.length >= maxEntries) {
        return;
      }
      const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name)
      );

      for (const entry of entries) {
        if (results.length >= maxEntries) {
          return;
        }
        if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) {
          continue;
        }

        const candidate = path.join(dir, entry.name);
        let resolved: string;
        try {
          resolved = fs.realpathSync(candidate);
        } catch {
          continue;
        }

        if (!isInsideRoot(this.workspaceRoot, resolved)) {
          continue;
        }

        const relPosix = normalizeRelativePath(
          path.relative(this.workspaceRoot, resolved)
        );
        if (!this.isPathAllowed(relPosix)) {
          continue;
        }

        const stat = fs.statSync(resolved);
        if (stat.isDirectory()) {
          walk(resolved);
        } else if (stat.isFile()) {
          results.push(relPosix);
        }
      }
    };

    walk(absPath);
    return results;
  }

  readFile(
    filePath: string,
    startLine = 1,
    endLine = MAX_READ_LINES
  ): ReadFileResult {
    const { absPath, relPosix } = this.resolveSafePath(filePath);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      throw new ToolExecutionError(`File not found: '${relPosix}'`);
    }

    const rawText = fs.readFileSync(absPath, "utf-8");
    const lines = rawText.split(/\r?\n/);
    const totalLines = lines.length;

    const effectiveStart = Math.max(1, startLine);
    const effectiveEnd = Math.min(
      totalLines,
      endLine,
      effectiveStart + MAX_READ_LINES - 1
    );
    let truncated =
      effectiveEnd < totalLines && endLine >= effectiveStart + MAX_READ_LINES - 1;

    const numberedLines: string[] = [];
    let byteCount = 0;
    let actualEnd = effectiveStart - 1;

    for (let lineNo = effectiveStart; lineNo <= effectiveEnd; lineNo++) {
      const formatted = `${lineNo}: ${lines[lineNo - 1]}`;
      const encodedLen = Buffer.byteLength(`${formatted}\n`, "utf-8");
      if (byteCount + encodedLen > MAX_READ_BYTES) {
        truncated = true;
        break;
      }
      numberedLines.push(formatted);
      byteCount += encodedLen;
      actualEnd = lineNo;
    }

    const body = numberedLines.join("\n");
    const wrapped = `<file_content path="${relPosix}">\n${body}\n</file_content>`;

    return {
      path: relPosix,
      start_line: effectiveStart,
      end_line: Math.max(actualEnd, totalLines > 0 ? effectiveStart : 0),
      total_lines: totalLines,
      content: wrapped,
      truncated,
      has_injection_warning: detectPromptInjection(body),
    };
  }

  searchText(query: string, subpath = ".", maxMatches = 50): SearchMatch[] {
    if (!query) {
      throw new ToolExecutionError("Search query must not be empty.");
    }

    let pattern: RegExp;
    try {
      pattern = new RegExp(query, "i");
    } catch {
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      pattern = new RegExp(escaped, "i");
    }

    const matches: SearchMatch[] = [];
    for (const relFile of this.listFiles(subpath, 1000)) {
      const { absPath } = this.resolveSafePath(relFile);
      let text: string;
      try {
        text = fs.readFileSync(absPath, "utf-8");
      } catch {
        continue;
      }

      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (pattern.test(lines[i])) {
          matches.push({ path: relFile, line: i + 1, text: lines[i] });
          if (matches.length >= maxMatches) {
            return matches;
          }
        }
      }
    }

    return matches;
  }

  async editFile(
    filePath: string,
    oldText: string,
    newText: string
  ): Promise<EditFileResult> {
    const { absPath, relPosix } = this.resolveSafePath(filePath);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      throw new ToolExecutionError(`File not found: '${relPosix}'`);
    }
    if (!oldText) {
      throw new ToolExecutionError("old_text must not be empty.");
    }

    const original = fs.readFileSync(absPath, "utf-8");
    const occurrences = original.split(oldText).length - 1;
    if (occurrences === 0) {
      throw new ToolExecutionError(`old_text not found in '${relPosix}'.`);
    }
    if (occurrences > 1) {
      throw new ToolExecutionError(
        `old_text matched ${occurrences} times in '${relPosix}'; expected exactly 1 match.`
      );
    }

    const updated = original.replace(oldText, newText);
    const diff = createUnifiedDiff(
      `a/${relPosix}`,
      `b/${relPosix}`,
      original.split(/\r?\n/),
      updated.split(/\r?\n/)
    );

    const approved =
      this.approvalCallback !== null &&
      (await this.approvalCallback(relPosix, diff));
    if (!approved) {
      return {
        path: relPosix,
        approved: false,
        diff,
        message: `Edit to '${relPosix}' was not approved.`,
      };
    }

    fs.writeFileSync(absPath, updated, "utf-8");
    return {
      path: relPosix,
      approved: true,
      diff,
      message: `Updated '${relPosix}'.`,
    };
  }

  async createFile(filePath: string, content: string): Promise<EditFileResult> {
    const { absPath, relPosix } = this.resolveSafePath(filePath);
    if (fs.existsSync(absPath)) {
      throw new ToolExecutionError(`File already exists: '${relPosix}'`);
    }

    const diff = createUnifiedDiff(
      "/dev/null",
      `b/${relPosix}`,
      [],
      content.split(/\r?\n/)
    );

    const approved =
      this.approvalCallback !== null &&
      (await this.approvalCallback(relPosix, diff));
    if (!approved) {
      return {
        path: relPosix,
        approved: false,
        diff,
        message: `Creation of '${relPosix}' was not approved.`,
      };
    }

    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf-8");
    return {
      path: relPosix,
      approved: true,
      diff,
      message: `Created '${relPosix}'.`,
    };
  }
}
