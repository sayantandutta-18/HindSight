export function escapeHtmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface WebviewHtmlOptions {
  nonce: string;
  cspSource?: string;
  workspaceName?: string;
}

export function buildWebviewHtml(options: WebviewHtmlOptions): string {
  const safeNonce = escapeHtmlAttribute(options.nonce);
  const safeWorkspace = escapeHtmlAttribute(options.workspaceName ?? "Workspace");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${safeNonce}';"
  />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>HintLoop Chat</title>
  <style>
    body {
      font-family: var(--vscode-font-family, system-ui, sans-serif);
      color: var(--vscode-foreground, #e5e7eb);
      background: var(--vscode-sideBar-background, #111827);
      margin: 0;
      padding: 12px;
      font-size: 13px;
    }
    .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      background: var(--vscode-badge-background, #1e293b);
      color: var(--vscode-badge-foreground, #38bdf8);
    }
    textarea, input {
      width: 100%;
      box-sizing: border-box;
      margin-top: 8px;
      padding: 8px;
      border-radius: 4px;
      border: 1px solid var(--vscode-input-border, #334155);
      background: var(--vscode-input-background, #0f172a);
      color: var(--vscode-input-foreground, #f8fafc);
    }
    button {
      margin-top: 8px;
      padding: 6px 10px;
      border: none;
      border-radius: 4px;
      cursor: pointer;
      background: var(--vscode-button-background, #0284c7);
      color: var(--vscode-button-foreground, #ffffff);
      font-weight: 600;
    }
    pre {
      background: var(--vscode-textBlockQuote-background, #0b1220);
      padding: 8px;
      border-radius: 4px;
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .hidden { display: none; }
    .card {
      margin-top: 10px;
      padding: 8px;
      border: 1px solid var(--vscode-panel-border, #334155);
      border-radius: 6px;
    }
  </style>
</head>
<body>
  <div class="row" style="justify-content: space-between;">
    <strong>HintLoop</strong>
    <span id="workspaceBadge" class="badge">${safeWorkspace}</span>
  </div>

  <textarea id="taskInput" rows="3" placeholder="Ask HintLoop to edit or explain..."></textarea>
  <div class="row">
    <button id="routeBtn" type="button">Route</button>
    <button id="runBtn" type="button">Run Agent</button>
  </div>

  <div id="tierBadge" class="badge hidden" style="margin-top: 8px;"></div>

  <div id="approvalCard" class="card hidden">
    <strong id="approvalTitle">Approval Required</strong>
    <pre id="approvalPayload"></pre>
    <input id="correctionInput" class="hidden" type="text" placeholder="Semicolon-separated corrections..." />
    <div class="row">
      <button id="approveBtn" type="button">Approve</button>
      <button id="correctBtn" class="hidden" type="button">Correct</button>
      <button id="abortBtn" type="button">Reject</button>
    </div>
  </div>

  <div id="timeline"></div>

  <script nonce="${safeNonce}">
    const vscode = acquireVsCodeApi();
    let pendingApproval = null;

    function addTimeline(label, body) {
      const root = document.getElementById("timeline");
      const card = document.createElement("div");
      card.className = "card";
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = label;
      const pre = document.createElement("pre");
      pre.textContent = body;
      card.appendChild(badge);
      card.appendChild(pre);
      root.appendChild(card);
    }

    document.getElementById("routeBtn").addEventListener("click", () => {
      const task = document.getElementById("taskInput").value.trim();
      if (task) vscode.postMessage({ type: "route", task });
    });

    document.getElementById("runBtn").addEventListener("click", () => {
      const task = document.getElementById("taskInput").value.trim();
      if (!task) return;
      document.getElementById("timeline").replaceChildren();
      vscode.postMessage({ type: "run", task });
    });

    document.getElementById("approveBtn").addEventListener("click", () => {
      if (!pendingApproval) return;
      vscode.postMessage({ type: "approval", approvalId: pendingApproval.approvalId, approved: true });
      document.getElementById("approvalCard").classList.add("hidden");
      pendingApproval = null;
    });

    document.getElementById("correctBtn").addEventListener("click", () => {
      if (!pendingApproval) return;
      const raw = document.getElementById("correctionInput").value;
      const corrections = raw.split(";").map((s) => s.trim()).filter(Boolean);
      vscode.postMessage({ type: "approval", approvalId: pendingApproval.approvalId, approved: true, corrections });
      document.getElementById("approvalCard").classList.add("hidden");
      pendingApproval = null;
    });

    document.getElementById("abortBtn").addEventListener("click", () => {
      if (!pendingApproval) return;
      vscode.postMessage({ type: "approval", approvalId: pendingApproval.approvalId, approved: false });
      document.getElementById("approvalCard").classList.add("hidden");
      pendingApproval = null;
    });

    window.addEventListener("message", (event) => {
      const msg = event.data;
      if (msg.type === "routing") {
        const badge = document.getElementById("tierBadge");
        badge.classList.remove("hidden");
        badge.textContent = "Tier: " + msg.decision.tier + " (" + (msg.selectedModel || "default") + ")";
      } else if (msg.type === "pending_approval") {
        pendingApproval = msg.request;
        document.getElementById("approvalCard").classList.remove("hidden");
        document.getElementById("approvalTitle").textContent = "Approval: " + msg.request.kind;
        document.getElementById("approvalPayload").textContent = JSON.stringify(msg.request.payload, null, 2);
        const showCorrect = msg.request.kind === "assumption";
        document.getElementById("correctionInput").classList.toggle("hidden", !showCorrect);
        document.getElementById("correctBtn").classList.toggle("hidden", !showCorrect);
      } else if (msg.type === "agent_event") {
        addTimeline(msg.event.type, JSON.stringify(msg.event, null, 2));
      } else if (msg.type === "completed") {
        addTimeline("completed: " + msg.result.status, msg.result.final_response);
      } else if (msg.type === "error") {
        addTimeline("error", msg.message);
      }
    });
  </script>
</body>
</html>`;
}
