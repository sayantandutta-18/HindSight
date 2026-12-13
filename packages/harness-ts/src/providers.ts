import fs from "node:fs";
import path from "node:path";
import type { ModelSpec } from "@hintloop/core";

export class ProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ProviderResponse {
  content: string;
  tool_calls: ToolCall[];
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  cost_usd: number;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
}

export interface ChatProvider {
  chat(
    messages: ChatMessage[],
    tools?: Array<Record<string, unknown>>
  ): Promise<ProviderResponse>;
}

interface RawToolCall {
  id?: string;
  function?: {
    name?: string;
    arguments?: string | Record<string, unknown>;
  };
}

function parseToolCalls(rawCalls?: RawToolCall[] | null): ToolCall[] {
  if (!rawCalls || rawCalls.length === 0) {
    return [];
  }

  return rawCalls.map((call) => {
    const fn = call.function ?? {};
    const rawArgs = fn.arguments;
    let args: Record<string, unknown> = {};

    if (typeof rawArgs === "string") {
      if (rawArgs.trim()) {
        try {
          args = JSON.parse(rawArgs) as Record<string, unknown>;
        } catch (err) {
          throw new ProviderError(
            `Model returned invalid JSON arguments for tool '${fn.name ?? ""}': ${String(err)}`
          );
        }
      }
    } else if (rawArgs && typeof rawArgs === "object") {
      args = rawArgs;
    }

    return {
      id: String(call.id ?? ""),
      name: String(fn.name ?? ""),
      arguments: args,
    };
  });
}

export type FetchLike = typeof fetch;

export interface OpenAIProviderOptions {
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  fetchFn?: FetchLike;
}

export class OpenAICompatibleProvider implements ChatProvider {
  readonly model: ModelSpec;
  private readonly timeoutMs: number;
  private readonly env: Record<string, string | undefined>;
  private readonly fetchFn: FetchLike;

  constructor(model: ModelSpec, options: OpenAIProviderOptions = {}) {
    this.model = model;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.env = options.env ?? process.env;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  private resolveHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.model.api_key_env) {
      const apiKey = (this.env[this.model.api_key_env] ?? "").trim();
      if (!apiKey) {
        throw new ProviderError(
          `Missing environment variable '${this.model.api_key_env}' for provider '${this.model.provider}'. Set it before using '${this.model.id}'.`
        );
      }
      headers["Authorization"] = `Bearer ${apiKey}`;
    }
    return headers;
  }

  async chat(
    messages: ChatMessage[],
    tools?: Array<Record<string, unknown>>
  ): Promise<ProviderResponse> {
    const headers = this.resolveHeaders();
    const endpoint = `${this.model.base_url.replace(/\/+$/, "")}/chat/completions`;
    const body: Record<string, unknown> = {
      model: this.model.id,
      messages,
    };
    if (tools !== undefined) {
      body.tools = tools;
    }

    let response: Response;
    try {
      response = await this.fetchFn(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ProviderError(
        `Network error talking to '${this.model.id}' (${this.model.provider}): ${msg}`
      );
    }

    if (!response.ok) {
      const text = await response.text();
      throw new ProviderError(
        `HTTP ${response.status} from ${this.model.provider} (${this.model.id}): ${text.slice(0, 200)}`
      );
    }

    const data = (await response.json()) as {
      model?: string;
      choices?: Array<{
        message?: { content?: string | null; tool_calls?: RawToolCall[] };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    const first = data.choices?.[0];
    if (!first) {
      throw new ProviderError(
        `Empty choices returned by ${this.model.provider} (${this.model.id}).`
      );
    }

    return {
      content: first.message?.content ?? "",
      tool_calls: parseToolCalls(first.message?.tool_calls),
      model: data.model ?? this.model.id,
      prompt_tokens: Number(data.usage?.prompt_tokens ?? 0),
      completion_tokens: Number(data.usage?.completion_tokens ?? 0),
      cost_usd: 0,
    };
  }
}

export class FakeProvider implements ChatProvider {
  private readonly responses: ProviderResponse[];
  private index = 0;
  readonly calls: Array<{
    messages: ChatMessage[];
    tools?: Array<Record<string, unknown>>;
  }> = [];

  constructor(responses: Array<ProviderResponse | string>) {
    this.responses = responses.map((item) =>
      typeof item === "string"
        ? {
            content: item,
            tool_calls: [],
            model: "fake-model",
            prompt_tokens: 0,
            completion_tokens: 0,
            cost_usd: 0,
          }
        : item
    );
  }

  async chat(
    messages: ChatMessage[],
    tools?: Array<Record<string, unknown>>
  ): Promise<ProviderResponse> {
    this.calls.push({ messages, tools });
    if (this.index >= this.responses.length) {
      throw new ProviderError("FakeProvider exhausted all scripted responses.");
    }
    const reply = this.responses[this.index];
    this.index += 1;
    return reply;
  }
}

export class ProviderRegistry {
  readonly models: ModelSpec[];
  private readonly env: Record<string, string | undefined>;

  constructor(
    catalogPath?: string,
    env: Record<string, string | undefined> = process.env
  ) {
    const resolvedPath =
      catalogPath ?? path.resolve(process.cwd(), "shared", "catalog.json");
    const raw = fs.readFileSync(resolvedPath, "utf-8");
    this.models = JSON.parse(raw) as ModelSpec[];
    this.env = env;
  }

  listModels(): ModelSpec[] {
    return [...this.models];
  }

  getModel(modelId: string): ModelSpec | undefined {
    return this.models.find((m) => m.id === modelId);
  }

  isModelReady(model: ModelSpec): boolean {
    if (!model.api_key_env) {
      return true;
    }
    return Boolean((this.env[model.api_key_env] ?? "").trim());
  }

  createProvider(
    modelId: string,
    options: OpenAIProviderOptions = {}
  ): OpenAICompatibleProvider {
    const spec = this.getModel(modelId);
    if (!spec) {
      throw new ProviderError(`Unknown model ID: '${modelId}'`);
    }
    return new OpenAICompatibleProvider(spec, {
      env: this.env,
      ...options,
    });
  }
}
