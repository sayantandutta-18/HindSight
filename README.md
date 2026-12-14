```markdown
<div align="center">

# 🧠 HindSight (`HintLoop`) `v0.5.0`

### **Zero-Cost, Test-Verified, Multi-Platform AI Coding Agent Engine**

*Intelligent 3-tier routing across local Ollama/GGUF & free cloud APIs, pre-edit assumption gating, scoped subagents, loopback-gated live app preview, isolated Git shadow worktrees, AST repo-mapping, and cross-run failure memory.*

[![CI](https://github.com/sayantandutta-18/HindSight/actions/workflows/ci.yml/badge.svg)](https://github.com/sayantandutta-18/HindSight/actions/workflows/ci.yml)
[![Release](https://github.com/sayantandutta-18/HindSight/actions/workflows/release.yml/badge.svg)](https://github.com/sayantandutta-18/HindSight/releases/tag/v0.5.0)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![TypeScript 5+](https://img.shields.io/badge/TypeScript-5%2B-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](LICENSE)
[![Docs](https://img.shields.io/badge/Docs-GitHub%20Pages-8b5cf6?logo=githubpages&logoColor=white)](https://sayantandutta-18.github.io/HindSight/)

[🚀 Quickstart](#-quickstart) • [🏗️ Architecture](#️-architecture) • [📱 Multi-Platform Apps](#-multi-platform-apps--extensions) • [🤖 Model Catalog](#-2026-free-tier-model-catalog) • [🛡️ Security Model](#️-security--safety-boundaries) • [💻 CLI Reference](#-cli-command-reference) • [🧪 Verification](#-running-tests--quality-checks)

</div>

---

## ✨ Why HindSight (`HintLoop`)?

Most AI coding agents burn paid frontier tokens on trivial edits, modify files before stating their assumptions, and leave broken patches scattered across your working tree when tests fail.

**HindSight (`HintLoop`)** flips that workflow with a deterministic, test-verified, multi-platform execution pipeline:

| Feature | How It Protects Your Codebase & Budget |
| :--- | :--- |
| 🚦 **3-Tier Complexity Router** | Scores task difficulty, file count, and target extensions (`local` → `mid` → `frontier`) using parity-tested logic across Python and TypeScript—checking free RAM (`1.3×` KV-cache safety headroom) before selecting local weights. |
| 🛑 **Pre-Edit Assumption Gate** | Blocks `edit_file`, `create_file`, and `run_command` until the agent explicitly calls `declare_assumptions` and you **approve**, **correct**, or **abort** its plan. |
| 🤝 **Scoped Subagents & Clarifying Questions** | Supports built-in read-only `researcher` and `reviewer` profiles plus custom `.hintloop/agents/*.md` subagents strictly bounded by parent permissions (`maxDepth = 1`), alongside interactive `ask_question` prompts. |
| 🌐 **Loopback-Gated Live Preview** | Runs local dev servers (`host_app` / `stop_server`) strictly bound to `127.0.0.1` / `localhost`, rejecting `0.0.0.0` LAN exposure and auto-terminating child PIDs on session exit. |
| 📦 **Resumable SHA-256 Model Manager** | Manages pinned GGUF weight manifests with `1.3×` RAM/disk fit checks and HTTP `Range` resume support (`ChecksumMismatchError` deletes corrupt `.part` files automatically). |
| 🌿 **Git Shadow Worktrees** | Executes edits and test runs inside an isolated detached `git worktree` (`--verify`), leaving your active branch untouched until tests pass and you approve the diff. |
| 🧪 **Test-Verified Tier Escalation** | Auto-detects `pytest`, `ruff`, `npm test`, or `cargo test` (`--verify auto`), audits test files for tampering, and escalates failed runs (`local` → `mid` → `frontier`). |
| 🗺️ **AST Repo-Map & Failure Memory** | Compresses Python AST and TS/JS exports into a `6,000`-char map and logs secret-scrubbed lessons to `.hintloop/memory.jsonl`. |

---

## 🏗️ Architecture

HindSight `v0.5.0` ships a **Python execution engine** (`engine-py`) alongside **7 portable TypeScript packages & apps**, all sharing `shared/catalog.json` and `shared/routing_fixtures.json` verified by an automated anti-drift CI auditor (`tools/verify-repo.mjs`).

### Monorepo Packages & Apps

| Path | Package / Stack | Responsibility |
| :--- | :--- | :--- |
| `engine-py/` | Python 3.11+, FastAPI, Rich | Reference CLI (`hintloop`), providers, router, `CommandGate`, `ShadowWorktree`, `Verifier`, `FailureMemory`, `RepoMapper`, `ReplayBenchmarker`, and token-authenticated localhost Web SPA. |
| `packages/core-ts/` | `@hintloop/core` | Parity-verified routing engine, safety validators, catalog types, and Web/Replay TypeScript contracts. |
| `packages/harness-ts/` | `@hintloop/harness` | Standalone TypeScript agent harness: `WorkspaceTools`, `CommandGate`, `AssumptionGate`, `FailureMemory`, `buildRepoMap`, `SubagentRegistry`, `ask_question`, `PreviewServerManager`, and `runAgentLoop`. |
| `packages/cli-ts/` | `@hintloop/cli` | Standalone Node.js CLI (`hintloop-ts`) with `doctor`, `models`, `route`, `ask`, `run`, `map`, and `memory`—zero Python runtime required. |
| `packages/model-manager/` | `@hintloop/model-manager` | Pinned GGUF weight manifests, `1.3×` RAM/disk hardware fit checker, resumable HTTP `Range` downloader with mandatory SHA-256 verification, and Ollama / `llama.cpp` runtime adapters. |
| `apps/vscode-extension/` | `hintloop-vscode` | VS Code sidebar Webview chat/agent controller and strictly local-only inline ghost-text completions (packaged as `.vsix`). |
| `apps/desktop/` | `@hintloop/desktop` | Cross-platform Electron desktop app (Windows `.exe`, macOS `.dmg`, Linux `.AppImage`/`.deb`) with OS encrypted `SecretVault`, Air-Gap Offline Mode, token/cost savings meter, subagent activity cards, and live loopback preview pane. |
| `apps/android/` | `@hintloop/android` | Capacitor Android companion (`io.hintloop.android`) supporting Ask Mode over Cloud HTTPS or Desktop LAN Bridge (`hintloop web`) with device workspace containment and explicit runtime capability guards. |
| `shared/` | JSON | `catalog.json` (26 models across `local`, `mid`, `frontier`) and `routing_fixtures.json` (14 cross-language parity fixtures). |
| `tools/` | Node.js ESM | `verify-repo.mjs` zero-dependency anti-drift auditor validating package manifests, catalog integrity, Git hygiene, and Python/TS routing parity. |
| `.github/workflows/` | GitHub Actions | `ci.yml` (`ubuntu-latest` + `windows-latest` matrix) and `release.yml` (VS Code `.vsix`, CLI bundle, Android web bundle, multi-OS Desktop installers, `SHA256SUMS.txt`). |

---

## 📱 Multi-Platform Apps & Extensions

| Target | Capabilities & Security Highlights |
| :--- | :--- |
| **VS Code Extension** (`apps/vscode-extension`) | • Sidebar agent chat with pre-edit assumption approval cards, unified diff review, and command gating.<br>• **Local-Only Ghost-Text Completions:** Enforces loopback containment (`127.0.0.1` / `localhost` / `::1`) so partial editor buffers never leave your machine.<br>• Packaged cleanly via `vsce package` (`hintloop-vscode-0.5.0.vsix`). |
| **Desktop App** (`apps/desktop`) | • **OS Encrypted `SecretVault`:** Uses Windows DPAPI / macOS Keychain / Linux `libsecret` (`safeStorage`)—never writing plaintext keys to disk.<br>• **Air-Gap Offline Mode:** One-click toggle blocking all non-loopback network hosts and locking routing strictly to `local` models.<br>• **Cost Savings Meter & Live Preview:** Tracks tokens, `$0.00` local/free spend vs. frontier savings, redacted Markdown export, and embedded `127.0.0.1` app preview. |
| **Android Companion** (`apps/android`) | • **Dual Transport:** Direct HTTPS Cloud API calls (`Gemini`, `Groq`, `OpenRouter`) or authenticated **LAN Bridge** (`http://<lan-ip>:<port>`) connected to a desktop `hintloop web` instance.<br>• **Honest Capability Guards:** Explicitly disables local GGUF inference and shell terminal execution on Android WebView while providing path-contained workspace file browsing/editing. |

---

## 🚀 Quickstart

### 1. Prerequisites
- **Python 3.11+** (tested on Python 3.11–3.14)
- **Node.js 20+**
- **Git** (for Shadow Worktrees and Replay Benchmarking)
- *(Optional)* **Ollama** running locally on `127.0.0.1:11434`, or free-tier API keys from **Google AI Studio**, **Groq**, or **OpenRouter**.

### 2. Python Engine & Standalone TypeScript CLI

```bash
git clone [https://github.com/sayantandutta-18/HindSight.git](https://github.com/sayantandutta-18/HindSight.git)
cd HindSight

# Python CLI (engine-py)
python -m venv .venv
# Windows PowerShell: .\.venv\Scripts\Activate.ps1
# Linux / macOS:      source .venv/bin/activate
pip install -e "./engine-py[dev]"
hintloop doctor

# TypeScript Core, Harness, and Standalone CLI (packages/cli-ts)
npm ci --prefix packages/core-ts && npm run build --prefix packages/core-ts
npm ci --prefix packages/harness-ts && npm run build --prefix packages/harness-ts
npm ci --prefix packages/cli-ts && npm run build --prefix packages/cli-ts
node packages/cli-ts/dist/bin.js doctor

```

### 3. VS Code Extension, Desktop App & Android Companion

```bash
# Build & install VS Code Extension locally
npm ci --prefix apps/vscode-extension && npm run build --prefix apps/vscode-extension
(cd apps/vscode-extension && npx vsce package --no-dependencies --allow-missing-repository)
code --install-extension apps/vscode-extension/hintloop-vscode-0.5.0.vsix

# Build Model Manager & Desktop App
npm ci --prefix packages/model-manager && npm run build --prefix packages/model-manager
npm ci --prefix apps/desktop && npm run build --prefix apps/desktop

# Build Android Companion Web Bundle
npm ci --prefix apps/android && npm run build:web --prefix apps/android

```

### 4. Configure Free-Tier Provider Keys

HindSight reads API keys from environment variables (or the Desktop OS `SecretVault` / Android Capacitor Preferences)—never auto-loading `.env` files from untrusted workspaces:

```powershell
# Windows PowerShell (User environment)
[System.Environment]::SetEnvironmentVariable("GEMINI_API_KEY", "your-gemini-key", "User")
[System.Environment]::SetEnvironmentVariable("GROQ_API_KEY", "your-groq-key", "User")
[System.Environment]::SetEnvironmentVariable("OPENROUTER_API_KEY", "your-openrouter-key", "User")

```

```bash
# Linux / macOS
export GEMINI_API_KEY="your-gemini-key"
export GROQ_API_KEY="your-groq-key"
export OPENROUTER_API_KEY="your-openrouter-key"

```

---

## 🤖 2026 Free-Tier Model Catalog

Configured in `shared/catalog.json` (26 curated models) and customizable per workspace via `hintloop.toml` (see `hintloop.example.toml`):

| Tier | Provider | Active Model IDs | Best For |
| --- | --- | --- | --- |
| **`local`** | Ollama (`127.0.0.1:11434`) | `qwen2.5-coder:0.5b` – `32b`, `qwen3:1.7b` – `14b`, `deepseek-r1-distill-qwen:7b/14b`, `gemma3:4b`, `phi4:14b` | Offline edits, docstrings, formatting, single-file tweaks (auto-filtered by `1.3×` free RAM). |
| **`mid`** | Google Gemini | `gemini-3.5-flash-lite`, `gemini-3.5-flash` | Multi-file bug fixes, feature endpoints, test generation. |
| **`mid`** | Groq | `qwen/qwen3.8-27b`, `openai/gpt-oss-20b` | Ultra-fast inference for iterative code edits. |
| **`mid`** | OpenRouter | `meta-llama/llama-3.3-70b-instruct:free` | Fallback open-weight reasoning across multiple files. |
| **`frontier`** | Google Gemini | `gemini-3.8-flash`, `gemini-pro-latest` | Architecture refactors, concurrency bugs, escalated failures. |
| **`frontier`** | Groq / OpenRouter | `openai/gpt-oss-120b`, `qwen/qwen3-coder:free`, `deepseek/deepseek-r1:free` | Deep multi-module debugging and final-tier escalation. |

---

## 💻 CLI Command Reference

Both the Python CLI (`hintloop`) and standalone Node.js CLI (`node packages/cli-ts/dist/bin.js`) support core routing, mapping, memory, and agent execution commands:

| Command | Description | Example |
| --- | --- | --- |
| `hintloop doctor` | Checks Python/Node, Git, free system RAM, Ollama status, and configured API keys. | `hintloop doctor` |
| `hintloop models list` | Displays catalog models with tier, provider, RAM requirement, and live `Ready` status. | `hintloop models list` |
| `hintloop route "<task>"` | Previews complexity score, matched signals, selected tier, and chosen model. | `hintloop route "Refactor auth middleware" --json` |
| `hintloop ask "<prompt>"` | Sends a fast single-turn question without file tools or workspace mutations. | `hintloop ask "Explain Python's ast.NodeVisitor"` |
| `hintloop run "<task>"` | Runs the safety-gated coding agent with optional auto-verification and shadow worktrees. | `hintloop run "Fix pagination bug" --verify auto` |
| `hintloop web` | Starts the token-authenticated localhost web dashboard on `127.0.0.1` (also serves Android LAN Bridge). | `hintloop web --workspace . --port 8765` |
| `hintloop map` | Generates a compressed AST + TypeScript structural repo-map within a character budget. | `hintloop map --workspace . --max-chars 6000` |
| `hintloop memory` | Inspects or prunes recorded failure lessons in `.hintloop/memory.jsonl`. | `hintloop memory list` / `hintloop memory show <id>` |
| `hintloop replay` | Benchmarks models against past Git bug-fix commits inside `.git`-stripped snapshots. | `hintloop replay --verify "pytest -q" --limit 5` |

---

## 🛡️ Security & Safety Boundaries

See [`SECURITY.md`](SECURITY.md) for the full threat model and defense-in-depth architecture:

1. **Workspace Path Containment & Secret Blocking** across Python, TypeScript, Desktop, and Android (blocking `..` traversal, symlinks outside workspace, `.env*`, `*.pem`, `*.key`, `id_rsa*`).
2. **Shell-Less `CommandGate` (`shell=False`)** with binary allowlisting, secret environment stripping, and human approval.
3. **Loopback-Only Preview Servers (`127.0.0.1`)** rejecting `0.0.0.0` LAN bindings.
4. **OS Encrypted `SecretVault` & Air-Gap Offline Mode** in the Desktop app, plus strict CSP (`default-src 'none'`) and `.textContent`-only DOM rendering in all WebViews.

> **Important Security Notice:** HindSight is an **application-level safety harness**, not an OS-level container or hypervisor sandbox. Only run `hintloop run --verify` or `hintloop replay` on trusted repositories, or inside an isolated container/VM.

---

## 🧪 Running Tests & Quality Checks

```bash
# Anti-drift monorepo audit (manifests, catalog, git hygiene, Python/TS routing parity)
node tools/verify-repo.mjs

# Python lint & test suite (59 passed)
ruff check engine-py
pytest -v engine-py

# All 7 TypeScript packages (63 passed)
npm test --prefix packages/core-ts
npm test --prefix packages/harness-ts
npm test --prefix packages/model-manager
npm test --prefix packages/cli-ts
npm test --prefix apps/vscode-extension
npm test --prefix apps/desktop
npm test --prefix apps/android

```

---

## 🤝 Contributing

Contributions are welcome! See [`CONTRIBUTING.md`](CONTRIBUTING.md) for guidelines on adding models to `shared/catalog.json`, extending `shared/routing_fixtures.json`, and running offline verification suites.

---

### 💻 Built by **[Sayantan Dutta](https://github.com/sayantandutta-18)** 🚀

**Full-Stack & AI/ML Engineer** 🤖⚡

*Powered by local & free-tier LLMs • Crafted with Python, TypeScript, Electron & Capacitor*

### Commit & Push in PowerShell

After saving the updated `README.md`:

```powershell
node tools/verify-repo.mjs
git add README.md
git commit -m "docs: add author bio and polish README formatting"
git push origin main

```
