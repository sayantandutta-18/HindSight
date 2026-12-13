export function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildDesktopHtml(nonce: string, workspaceName = "Workspace"): string {
  const safeNonce = escapeAttr(nonce);
  const safeWorkspace = escapeAttr(workspaceName);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${safeNonce}'; frame-src http://127.0.0.1:* http://localhost:*;"
  />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>HindSight Desktop</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #0b1120; color: #f8fafc; padding: 16px; }
    .topbar { display: flex; justify-content: space-between; align-items: center; gap: 12px; border-bottom: 1px solid #1e293b; padding-bottom: 12px; margin-bottom: 16px; }
    .badge { display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; background: #1e293b; color: #38bdf8; }
    .card { background: #111827; border: 1px solid #1f2937; border-radius: 8px; padding: 14px; margin-bottom: 14px; }
    textarea, input { width: 100%; box-sizing: border-box; background: #030712; color: #f8fafc; border: 1px solid #334155; border-radius: 6px; padding: 8px; margin-top: 6px; }
    button { background: #38bdf8; color: #082f49; border: none; border-radius: 6px; padding: 7px 12px; font-weight: 700; cursor: pointer; margin-top: 8px; }
    button.secondary { background: #334155; color: #f8fafc; }
    pre { background: #030712; padding: 10px; border-radius: 6px; overflow-x: auto; white-space: pre-wrap; word-break: break-word; }
    .hidden { display: none; }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  </style>
</head>
<body>
  <div class="topbar">
    <div class="row">
      <strong>HindSight Desktop</strong>
      <span id="wsBadge" class="badge">${safeWorkspace}</span>
    </div>
    <div class="row">
      <label class="row"><input id="airgapToggle" type="checkbox" style="width:auto;margin:0;" /><span>Air-Gap Offline Mode</span></label>
      <span id="savingsMeter" class="badge">Spend: \$0.00 | Saved: \$0.00</span>
      <button id="exportBtn" class="secondary" type="button" style="margin:0;">Export .md</button>
    </div>
  </div>

  <div class="card">
    <textarea id="taskInput" rows="3" placeholder="Enter coding task..."></textarea>
    <div class="row">
      <button id="runBtn" type="button">Run Agent</button>
    </div>
  </div>

  <div id="approvalCard" class="card hidden">
    <strong id="approvalTitle">Approval Required</strong>
    <pre id="approvalPayload"></pre>
    <div id="questionOptions" class="row hidden"></div>
    <input id="correctionInput" class="hidden" type="text" placeholder="Semicolon-separated corrections or custom answer..." />
    <div class="row">
      <button id="approveBtn" type="button">Approve</button>
      <button id="correctBtn" class="secondary hidden" type="button">Correct</button>
      <button id="rejectBtn" class="secondary" type="button">Reject</button>
    </div>
  </div>

  <div id="previewCard" class="card hidden">
    <div class="row" style="justify-content:space-between;">
      <div>
        <strong>Live App Preview</strong>
        <span id="previewUrlBadge" class="badge"></span>
      </div>
      <button id="stopPreviewBtn" class="secondary" type="button" style="margin:0;">Stop Server</button>
    </div>
    <iframe id="previewFrame" title="Live App Preview" style="width:100%;height:300px;border:1px solid #334155;border-radius:6px;margin-top:8px;background:#fff;"></iframe>
  </div>

  <div id="subagentCard" class="card hidden">
    <strong>Subagent Activity</strong>
    <div id="subagentList" style="margin-top:8px;"></div>
  </div>

  <div class="card">
    <strong>Model Hardware Fit</strong>
    <div id="modelList" class="row" style="margin-top:8px;"></div>
  </div>

  <div id="timeline"></div>

  <script nonce="${safeNonce}">
    const api = window.hintloopDesktop;
    let pendingId = null;

    function addLine(label, body) {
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

    async function refreshStatus() {
      if (!api) return;
      const status = await api.invoke("hintloop:status");
      document.getElementById("airgapToggle").checked = status.offlineMode;
      document.getElementById("savingsMeter").textContent =
        "Spend: \$" + status.sessionSummary.actualSpendUsd.toFixed(4) +
        " | Saved: \$" + status.sessionSummary.estimatedSavingsUsd.toFixed(4);
      const list = document.getElementById("modelList");
      list.replaceChildren();
      for (const m of status.models.slice(0, 8)) {
        const badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = m.id + " (" + (m.ramFit ? "Fits" : "Large") + ")";
        list.appendChild(badge);
      }
    }

    document.getElementById("airgapToggle").addEventListener("change", async (e) => {
      if (!api) return;
      await api.invoke("hintloop:setOfflineMode", e.target.checked);
      await refreshStatus();
    });

    document.getElementById("exportBtn").addEventListener("click", async () => {
      if (!api) return;
      const md = await api.invoke("hintloop:exportTranscript");
      addLine("markdown-export", md);
    });

    document.getElementById("runBtn").addEventListener("click", async () => {
      const task = document.getElementById("taskInput").value.trim();
      if (!task || !api) return;
      document.getElementById("timeline").replaceChildren();
      await api.invoke("hintloop:runTask", task);
    });

    document.getElementById("approveBtn").addEventListener("click", async () => {
      if (!pendingId || !api) return;
      await api.invoke("hintloop:submitApproval", pendingId, { approved: true });
      document.getElementById("approvalCard").classList.add("hidden");
      pendingId = null;
    });

    document.getElementById("correctBtn").addEventListener("click", async () => {
      if (!pendingId || !api) return;
      const raw = document.getElementById("correctionInput").value;
      const corrections = raw.split(";").map((s) => s.trim()).filter(Boolean);
      await api.invoke("hintloop:submitApproval", pendingId, { approved: true, corrections, answer: raw.trim() });
      document.getElementById("approvalCard").classList.add("hidden");
      pendingId = null;
    });

    document.getElementById("stopPreviewBtn").addEventListener("click", async () => {
      if (!api) return;
      await api.invoke("hintloop:stopPreview");
    });

    document.getElementById("rejectBtn").addEventListener("click", async () => {
      if (!pendingId || !api) return;
      await api.invoke("hintloop:submitApproval", pendingId, { approved: false });
      document.getElementById("approvalCard").classList.add("hidden");
      pendingId = null;
    });

    if (api && api.onEvent) {
      api.onEvent((evt) => {
        if (evt.type === "pending_approval") {
          pendingId = evt.approvalId;
          document.getElementById("approvalCard").classList.remove("hidden");
          document.getElementById("approvalTitle").textContent = "Approval: " + evt.kind;
          document.getElementById("approvalPayload").textContent = JSON.stringify(evt.payload, null, 2);
          const showCorrect = evt.kind === "assumption" || (evt.kind === "question" && evt.payload.allowCustomInput !== false);
          document.getElementById("correctionInput").classList.toggle("hidden", !showCorrect);
          document.getElementById("correctBtn").classList.toggle("hidden", !showCorrect);
          const qContainer = document.getElementById("questionOptions");
          qContainer.replaceChildren();
          if (evt.kind === "question" && Array.isArray(evt.payload.options)) {
            qContainer.classList.remove("hidden");
            for (const opt of evt.payload.options) {
              const btn = document.createElement("button");
              btn.type = "button";
              btn.textContent = String(opt);
              btn.addEventListener("click", async () => {
                if (!pendingId || !api) return;
                await api.invoke("hintloop:submitApproval", pendingId, { approved: true, answer: String(opt) });
                document.getElementById("approvalCard").classList.add("hidden");
                pendingId = null;
              });
              qContainer.appendChild(btn);
            }
          } else {
            qContainer.classList.add("hidden");
          }
        } else if (evt.type === "subagent_activity") {
          document.getElementById("subagentCard").classList.remove("hidden");
          const list = document.getElementById("subagentList");
          const row = document.createElement("div");
          row.className = "badge";
          row.style.margin = "4px";
          row.textContent = evt.profile + " [" + evt.status + "]" + (evt.task ? ": " + evt.task : "");
          list.appendChild(row);
        } else if (evt.type === "preview_state") {
          const card = document.getElementById("previewCard");
          if (evt.activeUrl) {
            card.classList.remove("hidden");
            document.getElementById("previewUrlBadge").textContent = evt.activeUrl;
            document.getElementById("previewFrame").src = evt.activeUrl;
          } else {
            card.classList.add("hidden");
            document.getElementById("previewUrlBadge").textContent = "";
            document.getElementById("previewFrame").src = "about:blank";
          }
        } else if (evt.type === "session_summary") {
          document.getElementById("savingsMeter").textContent =
            "Spend: \$" + evt.summary.actualSpendUsd.toFixed(4) +
            " | Saved: \$" + evt.summary.estimatedSavingsUsd.toFixed(4);
        } else {
          addLine(evt.type, JSON.stringify(evt, null, 2));
        }
      });
    }

    refreshStatus();
  </script>
</body>
</html>`;
}
