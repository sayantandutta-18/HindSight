import type { FetchLike } from "@hintloop/harness";

export interface CliContext {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  env: Record<string, string | undefined>;
  cwd: string;
  catalogPath?: string;
  fetchFn: FetchLike;
  promptFn?: (question: string) => Promise<string>;
}
