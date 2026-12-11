export type ModelTier = "local" | "mid" | "frontier";

export interface RoutingSignal {
  name: string;
  weight: number;
  reason: string;
}

export interface RoutingDecision {
  tier: ModelTier;
  modelId: string;
  fallbackChain: string[];
  signals: RoutingSignal[];
}

export const CORE_VERSION = "0.1.0";

export function getCoreVersion(): string {
  return CORE_VERSION;
}
