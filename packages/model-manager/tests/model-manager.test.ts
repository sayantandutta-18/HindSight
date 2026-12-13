import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ChecksumMismatchError,
  checkHardwareFit,
  downloadModelWeight,
  validateManifestPins,
  type DownloadProgressEvent,
  type WeightManifestEntry,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hintloop-mm-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function startRangeServer(
  payload: Buffer,
  options: { dropFirstRequestAt?: number } = {}
): Promise<{ url: string; rangesSeen: string[]; close: () => Promise<void> }> {
  let requestCount = 0;
  const rangesSeen: string[] = [];

  const server = http.createServer((req, res) => {
    requestCount += 1;
    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      rangesSeen.push(rangeHeader);
    }

    let start = 0;
    if (rangeHeader && rangeHeader.startsWith("bytes=")) {
      const parsed = Number(rangeHeader.replace("bytes=", "").split("-")[0]);
      if (!Number.isNaN(parsed) && parsed >= 0 && parsed < payload.length) {
        start = parsed;
      }
    }

    const slice = payload.subarray(start);
    const status = start > 0 ? 206 : 200;
    const headers: Record<string, string | number> = {
      "Content-Type": "application/octet-stream",
      "Content-Length": slice.length,
    };
    if (status === 206) {
      headers["Content-Range"] = `bytes ${start}-${payload.length - 1}/${payload.length}`;
    }

    res.writeHead(status, headers);

    if (
      options.dropFirstRequestAt !== undefined &&
      requestCount === 1 &&
      start === 0
    ) {
      const partial = slice.subarray(0, options.dropFirstRequestAt);
      res.write(partial, () => {
        setTimeout(() => req.socket.destroy(), 10);
      });
      return;
    }

    res.end(slice);
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        throw new Error("Failed to bind test HTTP server");
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}/model.gguf`,
        rangesSeen,
        close: () =>
          new Promise<void>((resClose) => server.close(() => resClose())),
      });
    });
  });
}

describe("@hintloop/model-manager", () => {
  it("downloads fresh weight, verifies SHA-256, and renames .part", async () => {
    const payload = Buffer.from("GGUF-FAKE-WEIGHT-DATA-".repeat(200), "utf-8");
    const sha256 = crypto.createHash("sha256").update(payload).digest("hex");
    const server = await startRangeServer(payload);

    try {
      const dir = makeTempDir();
      const entry: WeightManifestEntry = {
        id: "qwen-test",
        repo: "test/qwen",
        filename: "qwen-test.gguf",
        revision: "abc1234",
        sha256,
        sizeBytes: payload.length,
        license: "Apache-2.0",
        tier: "local",
        bundled: false,
        firstBoot: true,
      };

      const progressEvents: DownloadProgressEvent[] = [];
      const saved = await downloadModelWeight(entry, dir, {
        url: server.url,
        onProgress: (evt) => progressEvents.push(evt),
      });

      expect(saved).toBe(path.join(dir, "qwen-test.gguf"));
      expect(fs.readFileSync(saved)).toEqual(payload);
      expect(fs.existsSync(`${saved}.part`)).toBe(false);
      expect(progressEvents.length).toBeGreaterThan(0);
      expect(progressEvents[progressEvents.length - 1].bytesDownloaded).toBe(
        payload.length
      );
    } finally {
      await server.close();
    }
  });

  it("resumes interrupted download from exact .part byte offset", async () => {
    const payload = Buffer.from("0123456789ABCDEF".repeat(256), "utf-8");
    const sha256 = crypto.createHash("sha256").update(payload).digest("hex");
    const dropAt = 1024;
    const server = await startRangeServer(payload, {
      dropFirstRequestAt: dropAt,
    });

    try {
      const dir = makeTempDir();
      const entry: WeightManifestEntry = {
        id: "qwen-resume",
        repo: "test/qwen",
        filename: "qwen-resume.gguf",
        revision: "rev1",
        sha256,
        sizeBytes: payload.length,
        license: "Apache-2.0",
        tier: "local",
        bundled: false,
        firstBoot: false,
      };

      const saved = await downloadModelWeight(entry, dir, {
        url: server.url,
        maxRetries: 2,
        retryDelayMs: 20,
      });

      expect(fs.readFileSync(saved)).toEqual(payload);
      expect(server.rangesSeen).toContain(`bytes=${dropAt}-`);
    } finally {
      await server.close();
    }
  });

  it("throws ChecksumMismatchError and deletes corrupt .part file", async () => {
    const payload = Buffer.from("CORRUPTED-PAYLOAD", "utf-8");
    const server = await startRangeServer(payload);

    try {
      const dir = makeTempDir();
      const entry: WeightManifestEntry = {
        id: "bad-weight",
        repo: "test/bad",
        filename: "bad.gguf",
        revision: "rev1",
        sha256: "0".repeat(64),
        sizeBytes: payload.length,
        license: "MIT",
        tier: "local",
        bundled: false,
        firstBoot: false,
      };

      await expect(
        downloadModelWeight(entry, dir, { url: server.url })
      ).rejects.toThrow(ChecksumMismatchError);
      expect(fs.existsSync(path.join(dir, "bad.gguf"))).toBe(false);
      expect(fs.existsSync(path.join(dir, "bad.gguf.part"))).toBe(false);
    } finally {
      await server.close();
    }
  });

  it("checks hardware RAM/disk fit and validates manifest pins", () => {
    const gb = 1024 ** 3;
    const entry: WeightManifestEntry = {
      id: "qwen3-4b",
      repo: "Qwen/Qwen3-4B-GGUF",
      filename: "qwen3-4b.gguf",
      revision: "deadbeef",
      sha256: "a".repeat(64),
      sizeBytes: 4 * gb,
      license: "Apache-2.0",
      tier: "local",
      bundled: false,
      firstBoot: true,
    };

    // Exceeds total physical RAM -> hardReject
    const tooBig = checkHardwareFit(entry, {
      totalMemBytes: 4 * gb,
      freeMemBytes: 2 * gb,
      diskFreeBytes: 20 * gb,
    });
    expect(tooBig.fits).toBe(false);
    expect(tooBig.hardReject).toBe(true);

    // Fits total RAM, but free RAM < 1.3x (4 * 1.3 = 5.2 GB) -> advisoryWarning
    const tightRam = checkHardwareFit(entry, {
      totalMemBytes: 16 * gb,
      freeMemBytes: 5 * gb,
      diskFreeBytes: 20 * gb,
    });
    expect(tightRam.fits).toBe(false);
    expect(tightRam.hardReject).toBe(false);
    expect(tightRam.advisoryWarning).toBe(true);

    // Plenty of RAM and disk -> fits
    const okFit = checkHardwareFit(entry, {
      totalMemBytes: 16 * gb,
      freeMemBytes: 8 * gb,
      diskFreeBytes: 20 * gb,
    });
    expect(okFit.fits).toBe(true);
    expect(okFit.reasons).toEqual([]);

    expect(validateManifestPins([entry])).toEqual([]);
    const unpinnedErrors = validateManifestPins([
      { ...entry, revision: "", sha256: "short" },
    ]);
    expect(unpinnedErrors).toHaveLength(2);
  });
});
