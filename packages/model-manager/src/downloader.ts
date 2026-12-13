import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { WeightManifestEntry } from "./manifest.js";

export class ChecksumMismatchError extends Error {
  readonly expected: string;
  readonly actual: string;

  constructor(expected: string, actual: string) {
    super(
      `SHA-256 checksum mismatch: expected ${expected}, got ${actual}. Corrupt file removed.`
    );
    this.name = "ChecksumMismatchError";
    this.expected = expected;
    this.actual = actual;
  }
}

export interface DownloadProgressEvent {
  bytesDownloaded: number;
  totalBytes: number;
  bytesPerSec: number;
  etaSeconds: number | null;
}

export interface DownloadOptions {
  url?: string;
  onProgress?: (event: DownloadProgressEvent) => void;
  signal?: AbortSignal;
  maxRetries?: number;
  retryDelayMs?: number;
  meteredConnection?: boolean;
  onMeteredConfirm?: (entry: WeightManifestEntry) => boolean | Promise<boolean>;
  fetchFn?: typeof fetch;
}

export function buildHuggingFaceUrl(entry: WeightManifestEntry): string {
  return `https://huggingface.co/${entry.repo}/resolve/${entry.revision}/${entry.filename}`;
}

export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function downloadModelWeight(
  entry: WeightManifestEntry,
  targetDir: string,
  options: DownloadOptions = {}
): Promise<string> {
  if (options.meteredConnection) {
    const ok = options.onMeteredConfirm
      ? await options.onMeteredConfirm(entry)
      : false;
    if (!ok) {
      throw new Error(
        `Download of '${entry.id}' cancelled on metered connection.`
      );
    }
  }

  fs.mkdirSync(targetDir, { recursive: true });
  const finalPath = path.join(targetDir, entry.filename);
  const partPath = path.join(targetDir, `${entry.filename}.part`);

  if (fs.existsSync(finalPath)) {
    const existingHash = await computeFileSha256(finalPath);
    if (existingHash.toLowerCase() === entry.sha256.toLowerCase()) {
      return finalPath;
    }
  }

  const url = options.url ?? buildHuggingFaceUrl(entry);
  const fetchFn = options.fetchFn ?? fetch;
  const maxRetries = options.maxRetries ?? 3;
  const retryDelayMs = options.retryDelayMs ?? 150;

  let lastError: unknown = null;
  let completed = false;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new Error("Download aborted");
    }

    const existingOffset = fs.existsSync(partPath)
      ? fs.statSync(partPath).size
      : 0;

    try {
      const headers: Record<string, string> = {};
      if (existingOffset > 0) {
        headers["Range"] = `bytes=${existingOffset}-`;
      }

      const response = await fetchFn(url, {
        headers,
        signal: options.signal,
      });

      if (!response.ok && response.status !== 206) {
        throw new Error(`HTTP ${response.status} downloading ${url}`);
      }

      const isResume = response.status === 206 && existingOffset > 0;
      let bytesDownloaded = isResume ? existingOffset : 0;

      const contentLengthHeader = response.headers.get("content-length");
      const contentLength = contentLengthHeader
        ? Number(contentLengthHeader)
        : 0;
      const totalBytes =
        entry.sizeBytes > 0
          ? entry.sizeBytes
          : isResume
            ? existingOffset + contentLength
            : contentLength;

      if (!response.body) {
        throw new Error("Response body stream is missing.");
      }

      const writeStream = fs.createWriteStream(partPath, {
        flags: isResume ? "a" : "w",
      });

      const startedAt = Date.now();
      const initialBytes = bytesDownloaded;
      const reader = response.body.getReader();

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }
          if (value && value.byteLength > 0) {
            await new Promise<void>((resolve, reject) => {
              writeStream.write(value, (err) => {
                if (err) reject(err);
                else resolve();
              });
            });
            bytesDownloaded += value.byteLength;
            const elapsedSec = Math.max(0.001, (Date.now() - startedAt) / 1000);
            const sessionBytes = bytesDownloaded - initialBytes;
            const bytesPerSec = sessionBytes / elapsedSec;
            const remaining = Math.max(0, totalBytes - bytesDownloaded);
            const etaSeconds =
              bytesPerSec > 0 && totalBytes > 0 ? remaining / bytesPerSec : null;

            options.onProgress?.({
              bytesDownloaded,
              totalBytes,
              bytesPerSec,
              etaSeconds,
            });
          }
        }
      } finally {
        await new Promise<void>((resolve) => writeStream.end(() => resolve()));
      }

      completed = true;
      break;
    } catch (err) {
      if (options.signal?.aborted) {
        throw err;
      }
      lastError = err;
      if (attempt < maxRetries) {
        await sleep(retryDelayMs * (attempt + 1));
      }
    }
  }

  if (!completed) {
    throw lastError instanceof Error
      ? lastError
      : new Error(String(lastError ?? "Download failed"));
  }

  const actualSha256 = await computeFileSha256(partPath);
  if (actualSha256.toLowerCase() !== entry.sha256.toLowerCase()) {
    fs.rmSync(partPath, { force: true });
    throw new ChecksumMismatchError(entry.sha256, actualSha256);
  }

  fs.renameSync(partPath, finalPath);
  return finalPath;
}
