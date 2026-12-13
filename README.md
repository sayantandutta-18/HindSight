<div align="center">

# 🧠 HindSight (`HintLoop`) `v0.5.0`

### **Zero-Cost, Test-Verified, Multi-Platform AI Coding Agent Engine**

*Intelligent 3-tier routing across local Ollama/GGUF & free cloud APIs, pre-edit assumption gating, scoped subagents, loopback-gated live app preview, isolated Git shadow worktrees, AST repo-mapping, and cross-run failure memory.*

[![CI](https://github.com/sayantandutta-18/HindSight/actions/workflows/ci.yml/badge.svg)](https://github.com/sayantandutta-18/HindSight/actions/workflows/ci.yml)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![TypeScript 5+](https://img.shields.io/badge/TypeScript-5%2B-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](LICENSE)
[![Docs](https://img.shields.io/badge/Docs-GitHub%20Pages-8b5cf6?logo=githubpages&logoColor=white)](https://sayantandutta-18.github.io/HindSight/)

[🚀 Quickstart](#-quickstart) • [🏗️ Architecture](#️-architecture) • [🤖 Model Catalog](#-2026-free-tier-model-catalog) • [🛡️ Security Model](#️-security--safety-boundaries) • [💻 CLI Reference](#-cli-command-reference) • [🧪 Verification](#-running-tests--quality-checks)

</div>

---

## ✨ Why HindSight (`HintLoop`)?

Most AI coding agents burn paid frontier tokens on trivial edits, modify files before stating their assumptions, and leave broken patches scattered across your working tree when tests fail.

**HindSight (`HintLoop`)** flips that workflow with a deterministic, test-verified, multi-platform execution pipeline:

| Feature | How It Protects Your Codebase & Budget |
| :--- | :--- |
| 🚦 **3-Tier Complexity Router** | Scores task difficulty, file count, and target extensions (`local` → `mid` → `frontier`) using identical parity-tested logic in Python and TypeScript—checking free RAM (`1.3×` safety headroom) before picking local models. |
| 🛑 **Pre-Edit Assumption Gate** | Blocks `edit_file`, `create_file`, and `run_command` until the agent explicitly calls `declare_assumptions` and you **approve**, **correct**, or **abort** its plan. |
| 🤝 **Scoped Subagents & Clarifying Questions** | Supports `researcher`, `reviewer`, and custom `.hintloop/agents/*.md` profiles bounded strictly by parent permissions (`maxDepth = 1`), plus structured `ask_question` prompts. |
| 🌐 **Loopback-Gated Live Preview** | Runs local dev servers (`host_app` / `stop_server`) strictly bound to `127.0.0.1` / `localhost`, rejecting `0.0.0.0` LAN exposure and auto-cleaning child PIDs. |
| 🌿 **Git Shadow Worktrees** | Executes edits and test runs inside an isolated detached `git worktree` (`--verify`), leaving your active branch untouched until tests pass and you approve the diff. |
| 🧪 **Test-Verified Tier Escalation** | Auto-detects `pytest`, `ruff`, `npm test`, or `cargo test` (`--verify auto`), audits test files for tampering, and escalates failed runs (`local` → `mid` → `frontier`). |
| 🗺️ **AST Repo-Map & Failure Memory** | Compresses Python AST and TS/JS exports into a `6,000`-char map and logs secret-scrubbed lessons to `.hintloop/memory.jsonl`. |

---

## 🏗️ Architecture

HindSight `v0.5.0` ships a **Python execution engine** (`engine-py`) alongside a **portable TypeScript core, harness, CLI, model manager, VS Code extension, Electron desktop app, and Android companion**, all sharing `shared/catalog.json` and `shared/routing_fixtures.json`.

### Monorepo Packages & Apps

| Path | Package / Stack | Responsibility |
| :--- | :--- | :--- |
| `engine-py/` | Python 3.11+, FastAPI, Rich | CLI (`hintloop`), providers, router, `CommandGate`, `ShadowWorktree`, `Verifier`, `FailureMemory`, `RepoMapper`, `ReplayBenchmarker`, and localhost Web SPA. |
| `packages/core-ts/` | `@hintloop/core` | Parity-verified routing engine, safety validators, catalog types, and Web/Replay TypeScript contracts. |
| `packages/harness-ts/` | `@hintloop/harness` | Standalone TypeScript agent harness: `WorkspaceTools`, `CommandGate`, `AssumptionGate`, `FailureMemory`, `buildRepoMap`, `SubagentRegistry`, `ask_question`, `PreviewServerManager`, and `runAgentLoop`. |
| `packages/cli-ts/` | `@hintloop/cli` | Standalone Node.js CLI (`hintloop-ts`) with `doctor`, `models`, `route`, `ask`, `run`, `map`, and `memory`—no Python runtime required. |
| `packages/model-manager/` | `@hintloop/model-manager` | Pinned GGUF weight manifests, `1.3×` RAM/disk hardware fit checker, and resumable HTTP `Range` downloader with mandatory SHA-256 verification. |
| `apps/vscode-extension/` | `hintloop-vscode` | VS Code sidebar Webview chat/agent controller and strictly local-only inline ghost-text completions. |
| `apps/desktop/` | `@hintloop/desktop` | Cross-platform Electron desktop app (Windows/macOS/Linux) with OS encrypted `SecretVault`, Air-Gap Offline Mode, cost savings meter, subagent cards, and live preview pane. |
| `apps/android/` | `@hintloop/android` | Capacitor Android companion (Ask Mode over Cloud HTTPS or Desktop LAN Bridge) with device workspace containment and explicit capability guards. |
| `shared/` | JSON | `catalog.json` (model tiers, RAM requirements, capabilities) and `routing_fixtures.json` (cross-language parity test suite). |
| `tools/` | Node.js ESM | `verify-repo.mjs` anti-drift auditor validating manifests, catalog integrity, Git hygiene, and Python/TS routing parity. |
| `.github/workflows/` | GitHub Actions | `ci.yml` (`ubuntu-latest` + `windows-latest` full matrix) and `release.yml` (`.vsix`, CLI, Android web bundle, Desktop installers, `SHA256SUMS.txt`). |

---

## 🚀 Quickstart

### 1. Prerequisites
* **Python 3.11+** (tested on Python 3.11–3.14)
* **Node.js 20+**
* **Git** (for Shadow Worktrees and Replay Benchmarking)
* *(Optional)* **Ollama** running locally, or free-tier API keys from **Google AI Studio**, **Groq**, or **OpenRouter**.

### 2. Python Engine & Standalone TypeScript CLI

```bash
git clone https://github.com/sayantandutta-18/HindSight.git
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
# VS Code Extension
npm ci --prefix apps/vscode-extension && npm run build --prefix apps/vscode-extension

# Desktop App (requires model-manager built)
npm ci --prefix packages/model-manager && npm run build --prefix packages/model-manager
npm ci --prefix apps/desktop && npm run build --prefix apps/desktop

# Android Companion Web Bundle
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

Configured in `shared/catalog.json` and customizable per workspace via `hintloop.toml` (see `hintloop.example.toml`):

| Tier | Provider | Active Model IDs | Best For |
| :--- | :--- | :--- | :--- |
| **`local`** | Ollama (`127.0.0.1:11434`) | `qwen2.5-coder:0.5b` – `32b`, `qwen3:1.7b` – `14b`, `deepseek-r1-distill-qwen:7b/14b`, `gemma3:4b`, `phi4:14b` | Offline edits, docstrings, formatting, single-file tweaks (auto-filtered by `1.3×` free RAM). |
| **`mid`** | Google Gemini | `gemini-3.5-flash-lite`, `gemini-3.5-flash` | Multi-file bug fixes, feature endpoints, test generation. |
| **`mid`** | Groq | `qwen/qwen3.8-27b`, `openai/gpt-oss-20b` | Ultra-fast inference for iterative code edits. |
| **`mid`** | OpenRouter | `meta-llama/llama-3.3-70b-instruct:free` | Fallback open-weight reasoning across multiple files. |
| **`frontier`** | Google Gemini | `gemini-3.8-flash`, `gemini-pro-latest` | Architecture refactors, concurrency bugs, escalated failures. |
| **`frontier`** | Groq / OpenRouter | `openai/gpt-oss-120b`, `qwen/qwen3-coder:free`, `deepseek/deepseek-r1:free` | Deep multi-module debugging and final-tier escalation. |

---

## 💻 CLI Command Reference

| Command | Description | Example |
| :--- | :--- | :--- |
| `hintloop doctor` | Checks Python/Node, Git, free system RAM, Ollama status, and configured API keys. | `hintloop doctor` |
| `hintloop models list` | Displays catalog models with tier, provider, RAM requirement, and live `Ready` status. | `hintloop models list` |
| `hintloop route "<task>"` | Previews complexity score, matched signals, selected tier, and chosen model. | `hintloop route "Refactor auth middleware" --json` |
| `hintloop ask "<prompt>"` | Sends a fast single-turn question without file tools or workspace mutations. | `hintloop ask "Explain Python's ast.NodeVisitor"` |
| `hintloop run "<task>"` | Runs the safety-gated coding agent with optional auto-verification and shadow worktrees. | `hintloop run "Fix pagination bug" --verify auto` |
| `hintloop web` | Starts the token-authenticated localhost web dashboard on `127.0.0.1`. | `hintloop web --workspace . --port 8765` |
| `hintloop map` | Generates a compressed AST + TypeScript structural repo-map within a character budget. | `hintloop map --workspace . --max-chars 6000` |
| `hintloop memory` | Inspects or prunes recorded failure lessons in `.hintloop/memory.jsonl`. | `hintloop memory list` / `hintloop memory show <id>` |
| `hintloop replay` | Benchmarks models against past Git bug-fix commits inside `.git`-stripped snapshots. | `hintloop replay --verify "pytest -q" --limit 5` |

---

## 🛡️ Security & Safety Boundaries

See [`SECURITY.md`](SECURITY.md) for the full threat model and defense-in-depth architecture:
1. **Workspace Path Containment & Secret Blocking** across Python, TypeScript, Desktop, and Android.
2. **Shell-Less `CommandGate` (`shell=False`)** with binary allowlisting, secret env stripping, and human approval.
3. **Loopback-Only Preview Servers (`127.0.0.1`)** rejecting `0.0.0.0` LAN bindings.
4. **OS Encrypted `SecretVault` & Air-Gap Offline Mode** in the Desktop app.

> **Important Security Notice:** HindSight is an **application-level safety harness**, not an OS-level container or hypervisor sandbox. Only run `hintloop run --verify` or `hintloop replay` on trusted repositories, or inside an isolated container/VM.

---

## 🧪 Running Tests & Quality Checks

```bash
# Anti-drift monorepo audit (manifests, catalog, git hygiene, Python/TS routing parity)
node tools/verify-repo.mjs

# Python lint & test suite
ruff check engine-py
pytest -v engine-py

# All 7 TypeScript packages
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

<div align="center">

Built by **[Sayantan Dutta](https://github.com/sayantandutta-18)** • Powered by local & free-tier LLMs

</div>
