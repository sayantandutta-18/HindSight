import fs from "node:fs";
import path from "node:path";

export const DEFAULT_MAX_SUBAGENT_DEPTH = 1;

export interface SubagentProfile {
  name: string;
  description: string;
  allowedTools: string[];
  systemPrompt: string;
  maxSteps?: number;
}

export const BUILTIN_SUBAGENTS: Record<string, SubagentProfile> = {
  researcher: {
    name: "researcher",
    description:
      "Read-only codebase researcher that lists, reads, and searches files without editing or running commands.",
    allowedTools: ["list_files", "read_file", "search_text"],
    systemPrompt:
      "You are a read-only codebase researcher subagent. Inspect files using list_files, read_file, and search_text, then return a concise, accurate summary with exact file paths and symbol names.",
    maxSteps: 8,
  },
  reviewer: {
    name: "reviewer",
    description:
      "Read-only code and diff reviewer that inspects files for bugs, security risks, and regressions.",
    allowedTools: ["list_files", "read_file", "search_text"],
    systemPrompt:
      "You are a read-only code and diff reviewer subagent. Inspect the requested files or diffs using list_files, read_file, and search_text, and report concrete bugs, security gaps, or edge cases.",
    maxSteps: 8,
  },
};

export const INVOKE_SUBAGENT_SCHEMA: Record<string, unknown> = {
  type: "function",
  function: {
    name: "invoke_subagent",
    description:
      "Delegate a focused subtask to a scoped subagent profile (e.g. 'researcher', 'reviewer', or a custom defined profile).",
    parameters: {
      type: "object",
      properties: {
        profile: {
          type: "string",
          description: "Subagent profile name to invoke.",
        },
        task: {
          type: "string",
          description: "Clear subtask description for the subagent.",
        },
        files: {
          type: "array",
          items: { type: "string" },
          description: "Optional relevant file paths for context.",
        },
      },
      required: ["profile", "task"],
    },
  },
};

export const DEFINE_SUBAGENT_SCHEMA: Record<string, unknown> = {
  type: "function",
  function: {
    name: "define_subagent",
    description:
      "Register a custom subagent profile for the current session. Allowed tools are strictly bounded by the parent agent's permissions.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Unique subagent profile name." },
        description: { type: "string", description: "What this subagent does." },
        allowed_tools: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional list of allowed tool names (defaults to read-only list_files, read_file, search_text).",
        },
        system_prompt: {
          type: "string",
          description: "System prompt instructions for this subagent.",
        },
      },
      required: ["name", "description", "system_prompt"],
    },
  },
};

function parseMarkdownSubagent(
  filePath: string,
  content: string
): SubagentProfile {
  const stem = path.basename(filePath, path.extname(filePath));
  const normalized = content.replace(/\r\n/g, "\n");

  if (normalized.startsWith("---\n")) {
    const endIdx = normalized.indexOf("\n---\n", 4);
    if (endIdx !== -1) {
      const frontmatter = normalized.slice(4, endIdx);
      const body = normalized.slice(endIdx + 5).trim();
      let name = stem;
      let description = `Custom subagent '${stem}'.`;
      let allowedTools = ["list_files", "read_file", "search_text"];

      for (const line of frontmatter.split("\n")) {
        const colon = line.indexOf(":");
        if (colon === -1) continue;
        const key = line.slice(0, colon).trim().toLowerCase();
        const val = line.slice(colon + 1).trim();
        if (key === "name" && val) {
          name = val;
        } else if (key === "description" && val) {
          description = val;
        } else if (key === "tools" || key === "allowed_tools") {
          const parsed = val
            .replace(/^\[|\]$/g, "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          if (parsed.length > 0) {
            allowedTools = parsed;
          }
        }
      }

      return {
        name,
        description,
        allowedTools,
        systemPrompt: body || `You are custom subagent '${name}'.`,
        maxSteps: 8,
      };
    }
  }

  return {
    name: stem,
    description: `Custom subagent '${stem}'.`,
    allowedTools: ["list_files", "read_file", "search_text"],
    systemPrompt: normalized.trim() || `You are custom subagent '${stem}'.`,
    maxSteps: 8,
  };
}

export class SubagentRegistry {
  private readonly profiles = new Map<string, SubagentProfile>();

  constructor(workspaceRoot?: string) {
    for (const profile of Object.values(BUILTIN_SUBAGENTS)) {
      this.profiles.set(profile.name, {
        ...profile,
        allowedTools: [...profile.allowedTools],
      });
    }
    if (workspaceRoot) {
      this.loadFromWorkspace(workspaceRoot);
    }
  }

  loadFromWorkspace(workspaceRoot: string): number {
    const agentsDir = path.join(workspaceRoot, ".hintloop", "agents");
    if (!fs.existsSync(agentsDir) || !fs.statSync(agentsDir).isDirectory()) {
      return 0;
    }

    let loaded = 0;
    for (const entry of fs.readdirSync(agentsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) {
        continue;
      }
      const fullPath = path.join(agentsDir, entry.name);
      const raw = fs.readFileSync(fullPath, "utf-8");
      const profile = parseMarkdownSubagent(fullPath, raw);
      this.register(profile);
      loaded += 1;
    }
    return loaded;
  }

  register(profile: SubagentProfile): SubagentProfile {
    const name = profile.name.trim();
    if (!name) {
      throw new Error("Subagent profile name must be non-empty.");
    }
    const stored: SubagentProfile = {
      ...profile,
      name,
      allowedTools: [...new Set(profile.allowedTools)],
    };
    this.profiles.set(name, stored);
    return stored;
  }

  get(name: string): SubagentProfile | undefined {
    return this.profiles.get(name.trim());
  }

  list(): SubagentProfile[] {
    return Array.from(this.profiles.values());
  }
}

export function scopeSubagentTools(
  requestedTools: string[],
  parentAllowedTools: Set<string>,
  depth: number,
  maxDepth: number
): string[] {
  const nextDepth = depth + 1;
  return requestedTools.filter((tool) => {
    if (!parentAllowedTools.has(tool)) {
      return false;
    }
    // Never allow a subagent at or beyond maxDepth to spawn further subagents.
    if (nextDepth >= maxDepth && (tool === "invoke_subagent" || tool === "define_subagent")) {
      return false;
    }
    return true;
  });
}
