import { redactSecrets } from "@hintloop/harness";

const BASELINE_INPUT_USD_PER_M = 3.0;
const BASELINE_OUTPUT_USD_PER_M = 15.0;

export interface TranscriptEntry {
  timestamp: string;
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  model?: string;
}

export interface SessionSummary {
  inputTokens: number;
  outputTokens: number;
  actualSpendUsd: number;
  estimatedSavingsUsd: number;
}

export class SessionTracker {
  private inputTokens = 0;
  private outputTokens = 0;
  private actualSpendUsd = 0;
  private readonly entries: TranscriptEntry[] = [];

  recordUsage(
    promptTokens: number,
    completionTokens: number,
    actualCostUsd = 0
  ): void {
    this.inputTokens += Math.max(0, promptTokens);
    this.outputTokens += Math.max(0, completionTokens);
    this.actualSpendUsd += Math.max(0, actualCostUsd);
  }

  addEntry(
    role: TranscriptEntry["role"],
    content: string,
    model?: string
  ): void {
    this.entries.push({
      timestamp: new Date().toISOString(),
      role,
      content: redactSecrets(content),
      model,
    });
  }

  getSummary(): SessionSummary {
    const baseline =
      (this.inputTokens / 1_000_000) * BASELINE_INPUT_USD_PER_M +
      (this.outputTokens / 1_000_000) * BASELINE_OUTPUT_USD_PER_M;
    const savings = Math.max(0, baseline - this.actualSpendUsd);

    return {
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      actualSpendUsd: Number(this.actualSpendUsd.toFixed(4)),
      estimatedSavingsUsd: Number(savings.toFixed(4)),
    };
  }

  exportMarkdown(title = "HintLoop Desktop Session"): string {
    const summary = this.getSummary();
    const lines = [
      `# ${redactSecrets(title)}`,
      "",
      "## Token & Cost Summary",
      `- **Input Tokens:** ${summary.inputTokens}`,
      `- **Output Tokens:** ${summary.outputTokens}`,
      `- **Actual API Spend:** \$${summary.actualSpendUsd.toFixed(4)}`,
      `- **Estimated Frontier Savings:** \$${summary.estimatedSavingsUsd.toFixed(4)}`,
      "",
      "## Transcript",
      "",
    ];

    for (const entry of this.entries) {
      const modelTag = entry.model ? ` (${entry.model})` : "";
      lines.push(`### ${entry.role.toUpperCase()}${modelTag} — ${entry.timestamp}`);
      lines.push(redactSecrets(entry.content));
      lines.push("");
    }

    return lines.join("\n");
  }
}
