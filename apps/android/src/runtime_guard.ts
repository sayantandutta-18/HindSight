import type { ModelSpec } from "@hintloop/core";

export type AndroidTransportMode = "cloud" | "lan_bridge";

export interface AndroidRuntimeCapabilities {
  readonly supportsLocalWeights: false;
  readonly supportsShellTerminal: false;
  readonly supportsBuildMode: false;
  readonly supportedTransports: readonly AndroidTransportMode[];
  readonly bannerMessage: string;
}

export const ANDROID_RUNTIME_CAPABILITIES: AndroidRuntimeCapabilities = {
  supportsLocalWeights: false,
  supportsShellTerminal: false,
  supportsBuildMode: false,
  supportedTransports: ["cloud", "lan_bridge"],
  bannerMessage:
    "Android Companion runs in Ask Mode (Cloud HTTPS or Desktop LAN Bridge). Local GGUF weights and shell terminals require the Desktop or CLI runtime.",
};

export class AndroidCapabilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AndroidCapabilityError";
  }
}

export function getCatalogBadge(model: ModelSpec): {
  available: boolean;
  badge: string;
} {
  if (model.tier === "local" || model.provider === "ollama") {
    return {
      available: false,
      badge: "Requires Desktop/CLI runtime",
    };
  }
  return {
    available: true,
    badge: `${model.provider} (${model.tier})`,
  };
}

export function assertModelSupportedOnAndroid(model: ModelSpec): void {
  if (model.tier === "local" || model.provider === "ollama") {
    throw new AndroidCapabilityError(
      `Local model '${model.id}' requires Desktop/CLI runtime. Use a cloud model or Desktop LAN Bridge.`
    );
  }
}

export function assertTerminalBlockedOnAndroid(): never {
  throw new AndroidCapabilityError(
    "Shell terminal and build execution are disabled on Android Companion (supportsShellTerminal=false, supportsBuildMode=false)."
  );
}

export function validateLanBridgeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AndroidCapabilityError(`Invalid LAN Bridge URL: '${rawUrl}'.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AndroidCapabilityError(
      `Unsupported LAN Bridge protocol '${parsed.protocol}'. Use http:// or https://.`
    );
  }
  return trimmed;
}
