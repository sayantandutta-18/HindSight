export interface LocalCompletionOptions {
  baseUrl?: string;
  modelId?: string;
  enabled?: boolean;
  fetchFn?: typeof fetch;
}

export interface CompletionResult {
  text: string;
  model: string;
}

export function isLocalEndpoint(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (host === "127.0.0.1" || host === "localhost" || host === "::1")
    );
  } catch {
    return false;
  }
}

export class LocalCompletionProvider {
  readonly baseUrl: string;
  readonly modelId: string;
  enabled: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(options: LocalCompletionOptions = {}) {
    const candidate = (options.baseUrl ?? "http://127.0.0.1:11434").replace(
      /\/+$/,
      ""
    );
    if (!isLocalEndpoint(candidate)) {
      throw new Error(
        `Refusing non-local completion endpoint '${candidate}': inline completions are strictly restricted to local models.`
      );
    }
    this.baseUrl = candidate;
    this.modelId = options.modelId ?? "qwen2.5-coder:1.5b";
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async provideCompletion(
    prefix: string,
    suffix: string,
    languageId: string
  ): Promise<CompletionResult | null> {
    if (!this.enabled) {
      return null;
    }

    const prompt = [
      `Complete the ${languageId} code between <PRE> and <SUF>. Return only the missing code.`,
      `<PRE>${prefix.slice(-1000)}<SUF>${suffix.slice(0, 300)}`,
    ].join("\n");

    try {
      const res = await this.fetchFn(`${this.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.modelId,
          messages: [{ role: "user", content: prompt }],
          max_tokens: 64,
          temperature: 0.1,
        }),
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) {
        return null;
      }
      const data = (await res.json()) as {
        model?: string;
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = data.choices?.[0]?.message?.content ?? "";
      if (!text.trim()) {
        return null;
      }
      return {
        text,
        model: data.model ?? this.modelId,
      };
    } catch {
      return null;
    }
  }
}
