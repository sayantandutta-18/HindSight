import type { ModelSpec } from "@hintloop/core";

export class AirGapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AirGapError";
  }
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

export class AirGapGuard {
  offlineMode: boolean;

  constructor(offlineMode = false) {
    this.offlineMode = offlineMode;
  }

  setOfflineMode(enabled: boolean): void {
    this.offlineMode = enabled;
  }

  isAllowedUrl(url: string): boolean {
    if (!this.offlineMode) {
      return true;
    }
    try {
      const parsed = new URL(url);
      return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
    } catch {
      return false;
    }
  }

  assertUrlAllowed(url: string): void {
    if (!this.isAllowedUrl(url)) {
      throw new AirGapError(
        `Air-Gap Offline Mode blocked outbound request to '${url}'. Only loopback hosts (127.0.0.1, localhost) are permitted.`
      );
    }
  }

  assertModelAllowed(model: ModelSpec): void {
    if (this.offlineMode && model.tier !== "local") {
      throw new AirGapError(
        `Air-Gap Offline Mode blocked cloud model '${model.id}' (tier=${model.tier}). Only 'local' tier models are permitted.`
      );
    }
  }

  wrapFetch(fetchFn: typeof fetch = fetch): typeof fetch {
    return (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      this.assertUrlAllowed(url);
      return fetchFn(input, init);
    };
  }
}
