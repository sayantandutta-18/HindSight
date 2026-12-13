import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { buildAndroidWebHtml } from "./ui.js";

export function emitAndroidWebBundle(
  outDir = path.resolve("dist", "web"),
  workspaceFiles: string[] = []
): string {
  fs.mkdirSync(outDir, { recursive: true });
  const nonce = crypto.randomBytes(16).toString("hex");
  const html = buildAndroidWebHtml({ nonce, workspaceFiles });
  const target = path.join(outDir, "index.html");
  fs.writeFileSync(target, html, "utf-8");
  return target;
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith("build_web.js");

if (isDirectRun) {
  const out = emitAndroidWebBundle();
  console.log(`Emitted Android WebView bundle: ${out}`);
}
