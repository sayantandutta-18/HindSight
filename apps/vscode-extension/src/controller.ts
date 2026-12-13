import crypto from "node:crypto";
import os from "node:os";
import {
  classifyTask,
  selectModelForTier,
  type ModelTier,
  type RoutingDecision,
} from "@hintloop/core";
import {
  AssumptionGate,
  CommandGate,
  ProviderRegistry,
  WorkspaceTools,
  runAgentLoop,
  type AgentLoopEvent,
  type AgentRunResult,
  type AssumptionApprovalDecision,
  type ChatProvider,
} from "@hintloop/harness";

export type PendingApprovalKind = "assumption" | "diff" | "command";

export interface PendingApprovalRequest {
  approvalId: string;
  kind: PendingApprovalKind;
  payload: Record<string, unknown>;
}

export type ControllerEvent =
  | { type: "routing"; decision: RoutingDecision; selectedModel: string | null }
  | { type: "pending_approval"; request: PendingApprovalRequest }
  | { type: "agent_event"; event: AgentLoopEvent }
  | { type: "completed"; result: AgentRunResult }
  | { type: "error"; message: string };

export interface ApprovalSubmission {
  approved: boolean;
  corrections?: string[];
}

export interface ChatControllerOptions {
  workspaceRoot: string;
  catalogPath?: string;
  env?: Record<string, string | undefined>;
  providerFactory?: (decision: RoutingDecision) => ChatProvider;
  onEvent?: (event: ControllerEvent) => void;
}

export class ChatController {
  readonly workspaceRoot: string;
  private readonly catalogPath?: string;
  private readonly env: Record<string, string | undefined>;
  private readonly providerFactory?: (decision: RoutingDecision) => ChatProvider;
  private readonly onEvent: (event: ControllerEvent) => void;
  private readonly pending = new Map<
    string,
    (decision: ApprovalSubmission) => void
  >();

  constructor(options: ChatControllerOptions) {
    this.workspaceRoot = options.workspaceRoot;
    this.catalogPath = options.catalogPath;
    this.env = options.env ?? process.env;
    this.providerFactory = options.providerFactory;
    this.onEvent = options.onEvent ?? (() => {});
  }

  previewRoute(
    task: string,
    files: string[] = []
  ): { decision: RoutingDecision; selectedModel: string | null } {
    const decision = classifyTask({ task, files });
    let selectedModel: string | null = null;
    if (this.catalogPath) {
      try {
        const registry = new ProviderRegistry(this.catalogPath, this.env);
        const catalog = registry.listModels();
        const readyIds = new Set(
          catalog.filter((m) => registry.isModelReady(m)).map((m) => m.id)
        );
        const freeRamGb = os.freemem() / 1024 ** 3;
        selectedModel =
          selectModelForTier(decision.tier, catalog, freeRamGb, readyIds, true)
            ?.id ?? null;
      } catch {
        selectedModel = null;
      }
    }
    return { decision, selectedModel };
  }

  private requestApproval(
    kind: PendingApprovalKind,
    payload: Record<string, unknown>
  ): Promise<ApprovalSubmission> {
    const approvalId = crypto.randomBytes(4).toString("hex");
    return new Promise<ApprovalSubmission>((resolve) => {
      this.pending.set(approvalId, resolve);
      this.onEvent({
        type: "pending_approval",
        request: { approvalId, kind, payload },
      });
    });
  }

  submitApproval(approvalId: string, submission: ApprovalSubmission): boolean {
    const resolver = this.pending.get(approvalId);
    if (!resolver) {
      return false;
    }
    this.pending.delete(approvalId);
    resolver(submission);
    return true;
  }

  async runTask(
    task: string,
    options: {
      files?: string[];
      tierOverride?: ModelTier;
      yesAssumptions?: boolean;
      maxSteps?: number;
    } = {}
  ): Promise<AgentRunResult> {
    const preview = this.previewRoute(task, options.files ?? []);
    const decision: RoutingDecision = options.tierOverride
      ? { ...preview.decision, tier: options.tierOverride }
      : preview.decision;

    this.onEvent({
      type: "routing",
      decision,
      selectedModel: preview.selectedModel,
    });

    const provider = this.providerFactory
      ? this.providerFactory(decision)
      : (() => {
          if (!this.catalogPath) {
            throw new Error(
              "No providerFactory or catalogPath configured for ChatController."
            );
          }
          const registry = new ProviderRegistry(this.catalogPath, this.env);
          const id = preview.selectedModel ?? registry.listModels()[0].id;
          return registry.createProvider(id);
        })();

    const assumptionGate = new AssumptionGate({
      yesAssumptions: options.yesAssumptions ?? false,
      assumptionApprovalCallback: async (
        assumptions: string[]
      ): Promise<AssumptionApprovalDecision> => {
        const res = await this.requestApproval("assumption", { assumptions });
        if (!res.approved) {
          return { action: "abort" };
        }
        if (res.corrections && res.corrections.length > 0) {
          return { action: "correct", corrections: res.corrections };
        }
        return { action: "approve" };
      },
    });

    const tools = new WorkspaceTools(this.workspaceRoot, {
      approvalCallback: async (filePath: string, diff: string) => {
        const res = await this.requestApproval("diff", {
          path: filePath,
          diff,
        });
        return res.approved;
      },
    });

    const commandGate = new CommandGate(
      this.workspaceRoot,
      async (args: string[]) => {
        const res = await this.requestApproval("command", { args });
        return res.approved;
      }
    );

    const result = await runAgentLoop({
      workspaceRoot: this.workspaceRoot,
      task,
      files: options.files,
      provider,
      tools,
      commandGate,
      assumptionGate,
      maxSteps: options.maxSteps,
      routingDecision: decision,
      onEvent: (event) => this.onEvent({ type: "agent_event", event }),
    });

    this.onEvent({ type: "completed", result });
    return result;
  }
}
