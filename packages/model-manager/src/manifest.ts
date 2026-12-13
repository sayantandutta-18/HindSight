import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RAM_OVERHEAD_MULTIPLIER, type ModelTier } from "@hintloop/core";

export interface WeightManifestEntry {
  id: string;
  repo: string;
  filename: string;
  revision: string;
  sha256: string;
  sizeBytes: number;
  license: string;
  tier: ModelTier;
  bundled: boolean;
  firstBoot: boolean;
}

export interface HardwareStats {
  totalMemBytes: number;
  freeMemBytes: number;
  diskFreeBytes: number;
}

export interface HardwareFitResult {
  fits: boolean;
  hardReject: boolean;
  advisoryWarning: boolean;
  reasons: string[];
}

export function getHardwareStats(modelsDir: string): HardwareStats {
  let probeDir = path.resolve(modelsDir);
  while (!fs.existsSync(probeDir)) {
    const parent = path.dirname(probeDir);
    if (parent === probeDir) {
      break;
    }
    probeDir = parent;
  }

  let diskFreeBytes = 0;
  try {
    const statfs = fs.statfsSync(probeDir);
    diskFreeBytes = statfs.bavail * statfs.bsize;
  } catch {
    diskFreeBytes = 0;
  }

  return {
    totalMemBytes: os.totalmem(),
    freeMemBytes: os.freemem(),
    diskFreeBytes,
  };
}

export function checkHardwareFit(
  entry: WeightManifestEntry,
  stats: HardwareStats
): HardwareFitResult {
  const reasons: string[] = [];
  let hardReject = false;
  let advisoryWarning = false;

  if (entry.sizeBytes >= stats.totalMemBytes) {
    hardReject = true;
    reasons.push(
      `Weight size (${(entry.sizeBytes / 1024 ** 3).toFixed(2)} GB) meets or exceeds total physical RAM (${(stats.totalMemBytes / 1024 ** 3).toFixed(2)} GB).`
    );
  }

  if (entry.sizeBytes > stats.diskFreeBytes) {
    hardReject = true;
    reasons.push(
      `Insufficient disk space: need ${(entry.sizeBytes / 1024 ** 3).toFixed(2)} GB, have ${(stats.diskFreeBytes / 1024 ** 3).toFixed(2)} GB free.`
    );
  }

  const requiredFreeMem = entry.sizeBytes * RAM_OVERHEAD_MULTIPLIER;
  if (stats.freeMemBytes < requiredFreeMem) {
    advisoryWarning = true;
    reasons.push(
      `Free RAM (${(stats.freeMemBytes / 1024 ** 3).toFixed(2)} GB) is below 1.3x KV-cache headroom (${(requiredFreeMem / 1024 ** 3).toFixed(2)} GB).`
    );
  }

  return {
    fits: !hardReject && !advisoryWarning,
    hardReject,
    advisoryWarning,
    reasons,
  };
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export function validateManifestPins(entries: WeightManifestEntry[]): string[] {
  const errors: string[] = [];
  for (const entry of entries) {
    if (!entry.revision || !entry.revision.trim()) {
      errors.push(`Entry '${entry.id}' is missing a pinned commit revision.`);
    }
    if (!SHA256_HEX_RE.test(entry.sha256)) {
      errors.push(
        `Entry '${entry.id}' has invalid sha256 '${entry.sha256}' (expected 64 hex chars).`
      );
    }
  }
  return errors;
}
