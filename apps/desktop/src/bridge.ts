import crypto from "node:crypto";
import os from "node:os";
import {
  checkRamFit,
  classifyTask,
  selectModelForTier,
  type RoutingDecision,
} from "@hintloop/core";
import {
  AssumptionGate,
  CommandGate,
  PreviewServerManager,
  ProviderRegistry,
  WorkspaceTools,
  runAgentLoop,
  type AgentLoopEvent,
  type AgentRunResult,
  type AskQuestionRequest,
  type AssumptionApprovalDecision,
  type ChatMessage,
  type ChatProvider,
  type PreviewServerInfo,
  type ProviderResponse,
} from "@hintloop/harness";
import {
  checkHardwareFit,
  downloadModelWeight,
  getHardwareStats,
  type DownloadOptions,
  type HardwareFitResult,
  type WeightManifestEntry,
} from "@hintloop/model-manager";
import { AirGapGuard } from "./airgap.js";
import { SessionTracker, type SessionSummary } from "./session.js";
import { SecretVault } from "./vault.js";

export type DesktopEvent =
  | { type: "routing"; decision: RoutingDecision; selectedModel: string | null }
  | {
      type: "pending_approval";
      approvalId: string;
      kind: "assumption" | "diff" | "command" | "question";
      payload: Record<string, unknown>;
    }
  | {
      type: "subagent_activity";
      profile: string;
      status: "running" | "completed" | "aborted" | "max_steps" | "loop_detected";
      task?: string;
      summary?: string;
      depth?: number;
    }
  | {
      type: "preview_state";
      servers: PreviewServerInfo[];
      activeUrl: string | null;
    }
  | { type: "agent_event"; event: AgentLoopEvent }
  | { type: "session_summary"; summary: SessionSummary }
  | { type: "completed"; result: AgentRunResult }
  | { type: "error"; message: string };

export interface DesktopStatus {
  workspaceRoot: string;
  offlineMode: boolean;
  osEncryptionActive: boolean;
  freeRamGb: number;
  storedSecretKeys: string[];
  sessionSummary: SessionSummary;
  previewServers: PreviewServerInfo[];
  models: Array<{
    id: string;
    tier: string;
    provider: string;
    ramFit: boolean;
    ready: boolean;
  }>;
}

export interface DesktopBridgeOptions {
  workspaceRoot: string;
  catalogPath: string;
  vault: SecretVault;
  airgap?: AirGapGuard;
  session?: SessionTracker;
  providerFactory?: (decision: RoutingDecision) => ChatProvider;
  onEvent?: (event: DesktopEvent) => void;
}

export class DesktopBridge {
  readonly workspaceRoot: string;
  readonly catalogPath: string;
  readonly vault: SecretVault;
  readonly airgap: AirGapGuard;
  readonly session: SessionTracker;
  private readonly providerFactory?: (decision: RoutingDecision) => ChatProvider;
  private readonly onEvent: (event: DesktopEvent) => void;
  private readonly previewManager: PreviewServerManager;
  private readonly pending = new Map<
    string,
    (decision: { approved: boolean; corrections?: string[]; answer?: string }) => void
  >();

  constructor(options: DesktopBridgeOptions) {
    this.workspaceRoot = options.workspaceRoot;
    this.catalogPath = options.catalogPath;
    this.vault = options.vault;
    this.airgap = options.airgap ?? new AirGapGuard(false);
    this.session = options.session ?? new SessionTracker();
    this.providerFactory = options.providerFactory;
    this.onEvent = options.onEvent ?? (() => {});
    const sharedCommandGate = new CommandGate(
      this.workspaceRoot,
      async (args: string[]) => {
        const res = await this.requestApproval("command", { args });
        return res.approved;
      }
    );
    this.previewManager = new PreviewServerManager(
      this.workspaceRoot,
      sharedCommandGate
    );
  }

  private buildEnv(): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = { ...process.env };
    for (const key of this.vault.listSecretKeys()) {
      const val = this.vault.getSecret(key);
      if (val !== undefined) {
        env[key] = val;
      }
    }
    return env;
  }

  getStatus(): DesktopStatus {
    const env = this.buildEnv();
    const registry = new ProviderRegistry(this.catalogPath, env);
    const freeRamGb = os.freemem() / 1024 ** 3;

    return {
      workspaceRoot: this.workspaceRoot,
      offlineMode: this.airgap.offlineMode,
      osEncryptionActive: this.vault.isOsEncryptionActive(),
      freeRamGb: Number(freeRamGb.toFixed(2)),
      storedSecretKeys: this.vault.listSecretKeys(),
      sessionSummary: this.session.getSummary(),
      previewServers: this.previewManager.listServers(),
      models: registry.listModels().map((m) => ({
        id: m.id,
        tier: m.tier,
        provider: m.provider,
        ramFit: checkRamFit(freeRamGb, m.ram_gb),
        ready: registry.isModelReady(m),
      })),
    };
  }

  setOfflineMode(enabled: boolean): boolean {
    this.airgap.setOfflineMode(enabled);
    return this.airgap.offlineMode;
  }

  setSecret(key: string, value: string): string[] {
    this.vault.setSecret(key, value);
    return this.vault.listSecretKeys();
  }

  listSecretKeys(): string[] {
    return this.vault.listSecretKeys();
  }

  previewRoute(
    task: string,
    files: string[] = []
  ): { decision: RoutingDecision; selectedModel: string | null } {
    const rawDecision = classifyTask({ task, files });
    const decision: RoutingDecision = this.airgap.offlineMode
      ? { ...rawDecision, tier: "local" }
      : rawDecision;

    const env = this.buildEnv();
    const registry = new ProviderRegistry(this.catalogPath, env);
    const catalog = registry
      .listModels()
      .filter((m) => !this.airgap.offlineMode || m.tier === "local");
    const readyIds = new Set(
      catalog.filter((m) => registry.isModelReady(m)).map((m) => m.id)
    );
    const freeRamGb = os.freemem() / 1024 ** 3;
    const selected = selectModelForTier(
      decision.tier,
      catalog,
      freeRamGb,
      readyIds,
      true
    );

    return { decision, selectedModel: selected?.id ?? null };
  }

  private requestApproval(
    kind: "assumption" | "diff" | "command" | "question",
    payload: Record<string, unknown>
  ): Promise<{ approved: boolean; corrections?: string[]; answer?: string }> {
    const approvalId = crypto.randomBytes(4).toString("hex");
    return new Promise((resolve) => {
      this.pending.set(approvalId, resolve);
      this.onEvent({ type: "pending_approval", approvalId, kind, payload });
    });
  }

  submitApproval(
    approvalId: string,
    decision: { approved: boolean; corrections?: string[]; answer?: string }
  ): boolean {
    const resolver = this.pending.get(approvalId);
    if (!resolver) {
      return false;
    }
    this.pending.delete(approvalId);
    resolver(decision);
    return true;
  }

  getPreviewServers(): PreviewServerInfo[] {
    return this.previewManager.listServers();
  }

  async stopPreviewServers(serverId?: string): Promise<string[]> {
    const stopped = await this.previewManager.stopServer(serverId);
    const remaining = this.previewManager.listServers();
    this.onEvent({
      type: "preview_state",
      servers: remaining,
      activeUrl: remaining[0]?.url ?? null,
    });
    return stopped;
  }

  async runTask(
    task: string,
    options: { files?: string[]; yesAssumptions?: boolean } = {}
  ): Promise<AgentRunResult> {
    const preview = this.previewRoute(task, options.files ?? []);
    this.onEvent({
      type: "routing",
      decision: preview.decision,
      selectedModel: preview.selectedModel,
    });
    this.session.addEntry("user", task);

    const baseProvider = this.providerFactory
      ? this.providerFactory(preview.decision)
      : (() => {
          const env = this.buildEnv();
          const registry = new ProviderRegistry(this.catalogPath, env);
          const id = preview.selectedModel ?? registry.listModels()[0].id;
          const spec = registry.getModel(id)!;
          this.airgap.assertModelAllowed(spec);
          return registry.createProvider(id, {
            fetchFn: this.airgap.wrapFetch(),
          });
        })();

    const trackedProvider: ChatProvider = {
      chat: async (
        messages: ChatMessage[],
        tools?: Array<Record<string, unknown>>
      ): Promise<ProviderResponse> => {
        const reply = await baseProvider.chat(messages, tools);
        this.session.recordUsage(
          reply.prompt_tokens,
          reply.completion_tokens,
          reply.cost_usd
        );
        if (reply.content) {
          this.session.addEntry("assistant", reply.content, reply.model);
        }
        this.onEvent({
          type: "session_summary",
          summary: this.session.getSummary(),
        });
        return reply;
      },
    };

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
      provider: trackedProvider,
      tools,
      commandGate,
      assumptionGate,
      previewManager: this.previewManager,
      stopPreviewOnExit: false,
      askQuestionCallback: async (req: AskQuestionRequest) => {
        const res = await this.requestApproval("question", {
          question: req.question,
          options: req.options,
          allowCustomInput: req.allowCustomInput,
        });
        if (!res.approved) {
          return req.options[0];
        }
        return res.answer ?? res.corrections?.[0] ?? req.options[0];
      },
      routingDecision: preview.decision,
      onEvent: (event) => {
        this.onEvent({ type: "agent_event", event });
        if (event.type === "subagent_start") {
          this.onEvent({
            type: "subagent_activity",
            profile: event.profile,
            status: "running",
            task: event.task,
            depth: event.depth,
          });
        } else if (event.type === "subagent_end") {
          this.onEvent({
            type: "subagent_activity",
            profile: event.profile,
            status: event.status,
            summary: event.summary,
          });
        } else if (
          event.type === "preview_started" ||
          event.type === "preview_stopped"
        ) {
          const servers = this.previewManager.listServers();
          this.onEvent({
            type: "preview_state",
            servers,
            activeUrl: servers[0]?.url ?? null,
          });
        }
      },
    });

    this.onEvent({ type: "completed", result });
    return result;
  }

  exportTranscript(title?: string): string {
    return this.session.exportMarkdown(title);
  }

  checkWeightFit(
    entry: WeightManifestEntry,
    modelsDir: string
  ): HardwareFitResult {
    return checkHardwareFit(entry, getHardwareStats(modelsDir));
  }

  async downloadWeight(
    entry: WeightManifestEntry,
    modelsDir: string,
    options: DownloadOptions = {}
  ): Promise<string> {
    this.airgap.assertUrlAllowed(
      options.url ??
        `https://huggingface.co/${entry.repo}/resolve/${entry.revision}/${entry.filename}`
    );
    return downloadModelWeight(entry, modelsDir, {
      ...options,
      fetchFn: this.airgap.wrapFetch(options.fetchFn),
    });
  }
}
