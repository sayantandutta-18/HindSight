import { ANDROID_RUNTIME_CAPABILITIES } from "./runtime_guard.js";

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface BuildAndroidHtmlOptions {
  nonce: string;
  workspaceFiles?: string[];
  appName?: string;
}

export function buildAndroidWebHtml(options: BuildAndroidHtmlOptions): string {
  const safeNonce = escapeHtml(options.nonce);
  const safeAppName = escapeHtml(options.appName ?? "HindSight Android");
  const safeBanner = escapeHtml(ANDROID_RUNTIME_CAPABILITIES.bannerMessage);
  const initialFilesJson = JSON.stringify(options.workspaceFiles ?? [])
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${safeNonce}'; connect-src https: http:;"
  />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${safeAppName}</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #090d16; color: #f8fafc; padding: 12px; }
    .banner { background: #1e293b; border-left: 4px solid #f59e0b; padding: 10px 12px; border-radius: 6px; font-size: 13px; margin-bottom: 12px; }
    .card { background: #111827; border: 1px solid #1f2937; border-radius: 10px; padding: 12px; margin-bottom: 12px; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .badge { display: inline-block; padding: 3px 9px; border-radius: 999px; font-size: 12px; font-weight: 700; background: #1e293b; color: #38bdf8; }
    .badge.warn { color: #fbbf24; }
    select, input, textarea { width: 100%; box-sizing: border-box; background: #030712; color: #f8fafc; border: 1px solid #334155; border-radius: 8px; padding: 9px; margin-top: 6px; font-size: 14px; }
    button { background: #38bdf8; color: #082f49; border: none; border-radius: 8px; padding: 9px 14px; font-weight: 700; cursor: pointer; margin-top: 8px; }
    button.secondary { background: #334155; color: #f8fafc; }
    pre { background: #030712; padding: 10px; border-radius: 8px; overflow-x: auto; white-space: pre-wrap; word-break: break-word; font-size: 13px; }
    .hidden { display: none; }
    .file-item { padding: 6px 8px; border-radius: 6px; background: #0f172a; margin-top: 4px; font-family: monospace; font-size: 13px; }
  </style>
</head>
<body>
  <div class="row" style="justify-content:space-between; margin-bottom:10px;">
    <strong>${safeAppName}</strong>
    <span class="badge">Ask Mode</span>
  </div>

  <div id="capabilityBanner" class="banner">${safeBanner}</div>

  <div class="card">
    <strong>Transport Mode</strong>
    <select id="transportSelect">
      <option value="cloud">Cloud HTTPS (Gemini / Groq / OpenRouter)</option>
      <option value="lan_bridge">Desktop LAN Bridge (hintloop web)</option>
    </select>
    <div id="lanConfig" class="hidden">
      <input id="lanUrlInput" type="url" placeholder="http://192.168.1.50:8765" />
      <input id="lanTokenInput" type="password" placeholder="Desktop bearer token" />
    </div>
  </div>

  <div class="card">
    <div class="row" style="justify-content:space-between;">
      <strong>Device Workspace Files</strong>
      <span id="fileCountBadge" class="badge">0 files</span>
    </div>
    <div id="fileTree"></div>
  </div>

  <div class="card">
    <div class="row" style="justify-content:space-between;">
      <strong>Routing Signal Drawer</strong>
      <span id="routeTierBadge" class="badge">tier: pending</span>
    </div>
    <pre id="routeSignals">Enter a task to preview deterministic routing signals.</pre>
  </div>

  <div class="card">
    <textarea id="taskInput" rows="3" placeholder="Ask about your workspace files..."></textarea>
    <button id="askBtn" type="button">Send (Ask Mode)</button>
  </div>

  <div id="chatTimeline"></div>

  <script nonce="${safeNonce}">
    const initialFiles = ${initialFilesJson};
    const tree = document.getElementById("fileTree");
    document.getElementById("fileCountBadge").textContent = initialFiles.length + " files";

    for (const filePath of initialFiles) {
      const row = document.createElement("div");
      row.className = "file-item";
      row.textContent = String(filePath);
      tree.appendChild(row);
    }

    document.getElementById("transportSelect").addEventListener("change", (e) => {
      const isLan = e.target.value === "lan_bridge";
      document.getElementById("lanConfig").classList.toggle("hidden", !isLan);
    });
  </script>
</body>
</html>`;
}
