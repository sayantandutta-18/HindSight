import type { AssumptionRecord } from "@hintloop/core";

export const MUTATING_TOOLS = new Set([
  "edit_file",
  "create_file",
  "run_command",
  "editFile",
  "createFile",
  "runCommand",
]);

export const DECLARE_ASSUMPTIONS_SCHEMA: Record<string, unknown> = {
  type: "function",
  function: {
    name: "declare_assumptions",
    description:
      "Declare technical assumptions (data formats, schemas, edge cases, file paths) before calling any file-editing or command-execution tool. Pass [] if nothing is ambiguous.",
    parameters: {
      type: "object",
      properties: {
        assumptions: {
          type: "array",
          items: { type: "string" },
          description: "List of concise technical assumptions for human review.",
        },
      },
      required: ["assumptions"],
    },
  },
};

export type AssumptionApprovalDecision =
  | { action: "approve" }
  | { action: "correct"; corrections: string[] }
  | { action: "abort" };

export type AssumptionApprovalCallback = (
  assumptions: string[]
) => AssumptionApprovalDecision | Promise<AssumptionApprovalDecision>;

export interface AssumptionGateOptions {
  assumptionApprovalCallback?: AssumptionApprovalCallback | null;
  yesAssumptions?: boolean;
}

export class AssumptionGate {
  private readonly callback: AssumptionApprovalCallback | null;
  private readonly yesAssumptions: boolean;
  unlocked = false;
  aborted = false;
  readonly records: AssumptionRecord[] = [];

  constructor(options: AssumptionGateOptions = {}) {
    this.callback = options.assumptionApprovalCallback ?? null;
    this.yesAssumptions = options.yesAssumptions ?? false;
  }

  canExecuteTool(toolName: string): boolean {
    if (!MUTATING_TOOLS.has(toolName)) {
      return true;
    }
    return this.unlocked;
  }

  refusalMessage(toolName: string): string {
    return `Refused '${toolName}': you must call declare_assumptions(assumptions=[...]) first before making any file edits or running commands.`;
  }

  async handleDeclaration(assumptions: string[]): Promise<{
    ok: boolean;
    message: string;
    record: AssumptionRecord;
  }> {
    const cleaned = assumptions.map((item) => String(item));

    if (this.yesAssumptions) {
      this.unlocked = true;
      const record: AssumptionRecord = {
        declared: cleaned,
        status: "unreviewed",
      };
      this.records.push(record);
      return {
        ok: true,
        message:
          "Assumptions logged as unreviewed (--yes-assumptions). You may proceed.",
        record,
      };
    }

    if (!this.callback) {
      this.aborted = true;
      const record: AssumptionRecord = {
        declared: cleaned,
        status: "rejected",
      };
      this.records.push(record);
      return {
        ok: false,
        message: "Assumption gate aborted: no approval callback provided.",
        record,
      };
    }

    const decision = await this.callback(cleaned);
    if (decision.action === "abort") {
      this.aborted = true;
      const record: AssumptionRecord = {
        declared: cleaned,
        status: "rejected",
      };
      this.records.push(record);
      return {
        ok: false,
        message: "User aborted the run at the assumption gate.",
        record,
      };
    }

    this.unlocked = true;
    if (decision.action === "correct") {
      const normalized = decision.corrections.map((item) => String(item));
      const record: AssumptionRecord = {
        declared: cleaned,
        status: "corrected",
        corrected: normalized,
      };
      this.records.push(record);
      return {
        ok: true,
        message: `Assumptions approved with human corrections. Follow these corrected assumptions strictly: ${JSON.stringify(normalized)}`,
        record,
      };
    }

    const record: AssumptionRecord = {
      declared: cleaned,
      status: "approved",
    };
    this.records.push(record);
    return {
      ok: true,
      message: "Assumptions approved. You may now proceed with edits.",
      record,
    };
  }
}
