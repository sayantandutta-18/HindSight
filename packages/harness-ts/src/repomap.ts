import fs from "node:fs";
import path from "node:path";
import {
  normalizeRelativePath,
  type RepoMapFileSummary,
} from "@hintloop/core";
import { isHarnessBlockedSecretPath } from "./tools.js";

const SKIP_DIRS = new Set([
  ".git",
  ".venv",
  "node_modules",
  "__pycache__",
  ".pytest_cache",
  ".hintloop",
  "dist",
  "build",
]);

const TS_IMPORT_RE = /^\s*import\s+.*?\s+from\s+['"]([^'"]+)['"]/;
const TS_SYMBOL_RE =
  /^\s*export\s+(?:default\s+)?(?:async\s+)?(function\s+\w+\s*\([^)]*\)(?:\s*:\s*[^{;]+)?|class\s+\w+(?:\s+extends\s+\w+)?|interface\s+\w+|type\s+\w+)/;

const PY_IMPORT_RE = /^\s*(?:from\s+([A-Za-z0-9_.]+)\s+import|import\s+([A-Za-z0-9_.]+))/;
const PY_CLASS_RE = /^\s*class\s+(\w+(?:\([^)]*\))?)\s*:/;
const PY_DEF_RE = /^(\s*)(async\s+def|def)\s+(\w+\s*\([^)]*\)(?:\s*->\s*[^:]+)?)\s*:/;

function extractTsJsSummary(
  absPath: string,
  relPosix: string,
  language: "typescript" | "javascript"
): RepoMapFileSummary {
  const text = fs.readFileSync(absPath, "utf-8");
  const imports = new Set<string>();
  const symbols: string[] = [];

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const imp = TS_IMPORT_RE.exec(line);
    if (imp) {
      imports.add(imp[1]);
      continue;
    }
    const sym = TS_SYMBOL_RE.exec(line);
    if (sym) {
      symbols.push(`${sym[1].trim()} [L${i + 1}]`);
    }
  }

  return {
    path: relPosix,
    language,
    docstring: null,
    imports: Array.from(imports).sort(),
    symbols,
  };
}

function extractPythonSummary(
  absPath: string,
  relPosix: string
): RepoMapFileSummary {
  const text = fs.readFileSync(absPath, "utf-8");
  const imports = new Set<string>();
  const symbols: string[] = [];

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const imp = PY_IMPORT_RE.exec(line);
    if (imp) {
      imports.add(imp[1] || imp[2]);
      continue;
    }
    const cls = PY_CLASS_RE.exec(line);
    if (cls) {
      symbols.push(`class ${cls[1]} [L${i + 1}]`);
      continue;
    }
    const fn = PY_DEF_RE.exec(line);
    if (fn) {
      const indent = fn[1].length > 0 ? "  " : "";
      symbols.push(`${indent}${fn[2]} ${fn[3]} [L${i + 1}]`);
    }
  }

  return {
    path: relPosix,
    language: "python",
    docstring: null,
    imports: Array.from(imports).sort(),
    symbols,
  };
}

export interface BuildRepoMapOptions {
  maxChars?: number;
  priorityFiles?: string[];
  taskHint?: string;
}

export function summarizeRepoFiles(
  workspaceRoot: string,
  options: Omit<BuildRepoMapOptions, "maxChars"> = {}
): RepoMapFileSummary[] {
  const realRoot = fs.realpathSync(path.resolve(workspaceRoot));
  const found: Array<{
    absPath: string;
    relPosix: string;
    lang: "python" | "typescript" | "javascript";
  }> = [];

  const walk = (dir: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) {
        continue;
      }
      const candidate = path.join(dir, entry.name);
      let resolved: string;
      try {
        resolved = fs.realpathSync(candidate);
      } catch {
        continue;
      }
      const rel = normalizeRelativePath(path.relative(realRoot, resolved));
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        continue;
      }
      if (isHarnessBlockedSecretPath(rel)) {
        continue;
      }

      const stat = fs.statSync(resolved);
      if (stat.isDirectory()) {
        walk(resolved);
      } else if (stat.isFile()) {
        const lower = entry.name.toLowerCase();
        if (lower.endsWith(".py")) {
          found.push({ absPath: resolved, relPosix: rel, lang: "python" });
        } else if (lower.endsWith(".ts") || lower.endsWith(".tsx")) {
          found.push({ absPath: resolved, relPosix: rel, lang: "typescript" });
        } else if (lower.endsWith(".js") || lower.endsWith(".jsx")) {
          found.push({ absPath: resolved, relPosix: rel, lang: "javascript" });
        }
      }
    }
  };

  walk(realRoot);

  const prioritySet = new Set(
    (options.priorityFiles ?? [])
      .filter((p) => p.trim().length > 0)
      .map((p) => normalizeRelativePath(p))
  );
  const hintLower = (options.taskHint ?? "").toLowerCase();

  const rank = (rel: string): number => {
    if (prioritySet.has(rel)) {
      return 0;
    }
    if (
      hintLower &&
      (hintLower.includes(rel.toLowerCase()) ||
        hintLower.includes(path.basename(rel).toLowerCase()))
    ) {
      return 1;
    }
    return 2;
  };

  found.sort((a, b) => {
    const r = rank(a.relPosix) - rank(b.relPosix);
    return r !== 0 ? r : a.relPosix.localeCompare(b.relPosix);
  });

  return found.map((item) =>
    item.lang === "python"
      ? extractPythonSummary(item.absPath, item.relPosix)
      : extractTsJsSummary(item.absPath, item.relPosix, item.lang)
  );
}

export function buildRepoMap(
  workspaceRoot: string,
  options: BuildRepoMapOptions = {}
): string {
  const maxChars = options.maxChars ?? 6000;
  const summaries = summarizeRepoFiles(workspaceRoot, options);
  if (summaries.length === 0) {
    return "(no source files indexed)";
  }

  const blocks: string[] = [];
  let used = 0;
  let truncated = false;

  for (const summary of summaries) {
    const lines = [`## ${summary.path}`];
    if (summary.imports.length > 0) {
      lines.push(`  imports: ${summary.imports.slice(0, 10).join(", ")}`);
    }
    for (const sym of summary.symbols) {
      lines.push(`  ${sym}`);
    }
    const block = `${lines.join("\n")}\n`;

    if (used + block.length > maxChars) {
      truncated = true;
      break;
    }
    blocks.push(block);
    used += block.length;
  }

  let rendered = blocks.join("\n").trim();
  if (truncated) {
    const suffix = `\n... (repo map truncated at ${maxChars} chars)`;
    if (rendered.length + suffix.length <= maxChars) {
      rendered += suffix;
    } else {
      rendered =
        rendered.slice(0, Math.max(0, maxChars - suffix.length)) + suffix;
    }
  }
  return rendered;
}
