import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CommandGate,
  MAX_OUTPUT_BYTES,
  SecurityError,
  sanitizeEnv,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hintloop-ts-safety-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("CommandGate", () => {
  it("blocks dangerous binaries and nested shell flags", async () => {
    const ws = makeTempDir();
    const gate = new CommandGate(ws, () => true);

    for (const cmd of [
      ["rm", "-rf", "."],
      ["sudo", "ls"],
      ["curl", "https://example.com"],
      ["wget", "https://example.com"],
      ["powershell.exe", "-Command", "dir"],
      ["bash", "-c", "ls"],
      ["sh", "-c", "ls"],
      ["cmd", "/c", "dir"],
      ["node", "-c", "console.log(1)"],
    ]) {
      await expect(gate.runCommand(cmd)).rejects.toThrow(SecurityError);
    }
  });

  it("refuses unapproved commands and sanitizes secret env vars", async () => {
    const ws = makeTempDir();
    const gateReject = new CommandGate(ws, () => false);
    const resReject = await gateReject.runCommand([process.execPath, "--version"]);
    expect(resReject.approved).toBe(false);

    const sanitized = sanitizeEnv({
      GEMINI_API_KEY: "secret",
      GITHUB_TOKEN: "tok",
      MY_PASSWORD: "pw",
      SAFE_VAR: "ok",
    });
    expect(sanitized.GEMINI_API_KEY).toBeUndefined();
    expect(sanitized.GITHUB_TOKEN).toBeUndefined();
    expect(sanitized.MY_PASSWORD).toBeUndefined();
    expect(sanitized.SAFE_VAR).toBe("ok");

    process.env.TEST_HARNESS_SECRET = "do-not-leak";
    const gateApprove = new CommandGate(ws, () => true);
    const res = await gateApprove.runCommand([
      process.execPath,
      "-e",
      "console.log('TEST_HARNESS_SECRET' in process.env)",
    ]);
    delete process.env.TEST_HARNESS_SECRET;

    expect(res.approved).toBe(true);
    expect(res.returncode).toBe(0);
    expect(res.stdout.trim()).toBe("false");
  });

  it("caps output at 16 KB and enforces timeouts", async () => {
    const ws = makeTempDir();
    const gate = new CommandGate(ws, () => true);

    const capRes = await gate.runCommand([
      process.execPath,
      "-e",
      "process.stdout.write('A'.repeat(30000))",
    ]);
    expect(capRes.truncated).toBe(true);
    expect(Buffer.byteLength(capRes.stdout, "utf-8")).toBeLessThanOrEqual(
      MAX_OUTPUT_BYTES
    );

    const timeoutRes = await gate.runCommand(
      [process.execPath, "-e", "setTimeout(() => {}, 2500)"],
      ws,
      1
    );
    expect(timeoutRes.timed_out).toBe(true);
  });
});
