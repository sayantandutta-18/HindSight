<div align="center">

# 🧠 HindSight (`HintLoop`)

### **Zero-Cost, Test-Verified, Local-First AI Coding Agent Engine**

*Intelligent 3-tier routing across local Ollama & free cloud APIs, pre-edit assumption gating, isolated Git shadow worktrees, AST repo-mapping, and cross-run failure memory.*

[![CI](https://github.com/sayantandutta-18/HindSight/actions/workflows/ci.yml/badge.svg)](https://github.com/sayantandutta-18/HindSight/actions/workflows/ci.yml)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![TypeScript 5+](https://img.shields.io/badge/TypeScript-5%2B-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![FastAPI](https://img.shields.io/badge/Dashboard-FastAPI%20%2B%20SSE-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](LICENSE)
[![Docs](https://img.shields.io/badge/Docs-GitHub%20Pages-8b5cf6?logo=githubpages&logoColor=white)](https://sayantandutta-18.github.io/HindSight/)

[🚀 Quickstart](#-quickstart) • [🏗️ Architecture](#️-architecture) • [🤖 Model Catalog](#-2026-free-tier-model-catalog) • [🛡️ Security Model](#️-security--safety-boundaries) • [💻 CLI Reference](#-cli-command-reference) • [🌐 Web Dashboard](#-localhost-web-dashboard)

</div>

---

## ✨ Why HindSight (`HintLoop`)?

Most AI coding agents burn paid frontier tokens on trivial edits, modify files before stating their assumptions, and leave broken patches scattered across your working tree when tests fail.

**HindSight (`HintLoop`)** flips that workflow with a deterministic, test-verified execution pipeline:

| Feature | How It Protects Your Codebase & Budget |
| :--- | :--- |
| 🚦 **3-Tier Complexity Router** | Scores task difficulty, file count, and target extensions (`local` → `mid` → `frontier`) using identical parity-tested logic in Python and TypeScript—checking free RAM (`1.3×` safety headroom) before picking local models. |
| 🛑 **Pre-Edit Assumption Gate** | Blocks `edit_file` and `create_file` until the agent explicitly calls `declare_assumptions` and you **approve**, **correct**, or **abort** its plan. |
| 🌿 **Git Shadow Worktrees** | Executes edits and test runs inside an isolated detached `git worktree` (`--verify`), leaving your active branch completely untouched until tests pass and you approve the diff. |
| 🧪 **Test-Verified Tier Escalation** | Auto-detects `pytest`, `ruff`, `npm test`, or `cargo test` (`--verify auto`), audits test files for tampering, and escalates failed runs (`local` → `mid` → `frontier`) with a structured failure brief. |
| 🗺️ **AST Repo-Map Compression** | Compresses Python AST signatures/docstrings and TypeScript/JS exports into a token-budgeted structural map (`6,000` chars) so small models understand the repo without context overflow. |
| 🧬 **Cross-Run Failure Memory** | Logs secret-scrubbed failure patterns and verified fixes to `.hintloop/memory.jsonl`, retrieving top-3 relevant lessons and warning before touching historically fragile files. |
| 📊 **Git Commit Replay Benchmarker** | Evaluates models offline against historical bug-fix commits inside `.git`-stripped `git archive` snapshots so models cannot peek at commit history. |

---

## 🏗️ Architecture

HindSight combines a **Python execution engine** (`engine-py`) with a **shared TypeScript core** (`packages/core-ts`) backed by a single source of truth in `shared/`.

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                          User (CLI / Localhost Web UI)                       │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  1. Context & Memory Hydration  ──►  AST Repo-Map + Top-3 Failure Lessons    │
│  2. Complexity & RAM Router     ──►  local (Ollama) │ mid │ frontier ($0)    │
│  3. Pre-Edit Assumption Gate    ──►  Human Approve / Correct / Abort         │
│  4. Shadow Git Worktree         ──►  Isolated Detached Copy + Diff Approval   │
│  5. CommandGate (shell=False)   ──►  Binary Allowlist + Secret Stripping     │
│  6. Auto Test & Tamper Audit    ──►  PASSED │ FAILED │ COULD_NOT_RUN         │
│  7. Tier Escalation & Memory    ──►  Retry Stronger Tier + Save Fix Pattern  │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Repository Structure

| Path | Stack | Responsibility |
| :--- | :--- | :--- |
| `engine-py/` | Python 3.11+, FastAPI, Rich | CLI (`hintloop`), providers, router, `CommandGate`, agent loop, `ShadowWorktree`, `Verifier`, `FailureMemory`, `RepoMapper`, `ReplayBenchmarker`, and localhost Web SPA. |
| `packages/core-ts/` | TypeScript 5+, Vitest | Parity-verified routing engine, safety validators, catalog types, and Web/Replay TypeScript contracts (`@hintloop/core`). |
| `shared/` | JSON | `catalog.json` (model tiers, RAM requirements, capabilities) and `routing_fixtures.json` (cross-language parity test suite). |
| `docs/` | HTML / CSS | Zero-dependency static landing & architecture documentation for GitHub Pages. |
| `.github/workflows/` | GitHub Actions | Cross-platform CI matrix (`ubuntu-latest` & `windows-latest`) running `ruff`, `pytest`, `vitest`, `tsc`, and secret-leak audits. |

---

## 🚀 Quickstart

### 1. Prerequisites
* **Python 3.11+** (tested on Python 3.11–3.14)
* **Node.js 20+** (for `packages/core-ts` parity tests & build)
* **Git** (for Shadow Worktrees and Replay Benchmarking)
* *(Optional)* **Ollama** running locally, or free-tier API keys from **Google AI Studio**, **Groq**, or **OpenRouter**.

### 2. Installation

```bash
git clone [https://github.com/sayantandutta-18/HindSight.git](https://github.com/sayantandutta-18/HindSight.git)
cd HindSight

# Create and activate virtual environment
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# Linux / macOS:
# source .venv/bin/activate

# Install Python engine + dev tools
pip install -e "./engine-py[dev]"

# Install and build TypeScript core
npm ci --prefix packages/core-ts
npm run build --prefix packages/core-ts
```

### 3. Configure Free-Tier Provider Keys

HindSight reads API keys strictly from your environment variables (never auto-loading `.env` files from untrusted workspaces):

<details>
<summary><b>🪟 Windows PowerShell (Permanent User Environment Variables)</b></summary>

```powershell
[System.Environment]::SetEnvironmentVariable("GEMINI_API_KEY", "your-gemini-key", "User")
[System.Environment]::SetEnvironmentVariable("GROQ_API_KEY", "your-groq-key", "User")
[System.Environment]::SetEnvironmentVariable("OPENROUTER_API_KEY", "your-openrouter-key", "User")
```
*(Restart PowerShell after setting user environment variables.)*
</details>

<details>
<summary><b>🐧 Linux / macOS (Bash / Zsh)</b></summary>

```bash
export GEMINI_API_KEY="your-gemini-key"
export GROQ_API_KEY="your-groq-key"
export OPENROUTER_API_KEY="your-openrouter-key"
```
</details>

### 4. Verify Your Setup

```bash
hintloop doctor
hintloop models list
hintloop ask "Say hello in one sentence"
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
| `hintloop doctor` | Checks Python version, Git availability, free system RAM, Ollama daemon status, and configured API keys. | `hintloop doctor` |
| `hintloop models list` | Displays all catalog models with tier, provider, RAM requirement, and live `Ready` status. | `hintloop models list` |
| `hintloop route "<task>"` | Previews complexity score, matched signals, selected tier, and chosen model without calling an LLM. | `hintloop route "Refactor auth middleware" --json` |
| `hintloop ask "<prompt>"` | Sends a fast single-turn question without file tools or workspace mutations. | `hintloop ask "Explain Python's ast.NodeVisitor"` |
| `hintloop run "<task>"` | Runs the full safety-gated coding agent with optional auto-verification and shadow worktree isolation. | `hintloop run "Fix pagination bug" --verify auto` |
| `hintloop web` | Starts the token-authenticated localhost web dashboard on `127.0.0.1`. | `hintloop web --workspace . --port 8765` |
| `hintloop map` | Generates a compressed AST + TypeScript structural repo-map within a character budget. | `hintloop map --workspace . --max-chars 6000` |
| `hintloop memory` | Inspects or prunes recorded failure lessons in `.hintloop/memory.jsonl`. | `hintloop memory list` / `hintloop memory show <id>` |
| `hintloop replay` | Benchmarks models against past Git bug-fix commits inside `.git`-stripped snapshots. | `hintloop replay --verify "pytest -q" --limit 5` |

---

## 🌐 Localhost Web Dashboard

Launch a zero-build, single-page control center bound strictly to `127.0.0.1`:

```bash
hintloop web --workspace . --port 8765
```

* 🔐 **Cryptographic Session Token:** Generates a 256-bit startup bearer token (`secrets.token_urlsafe(32)`) required on all `/api/*` endpoints.
* 🛡️ **Origin & Host Validation:** Rejects cross-origin requests and DNS rebinding (`403 Forbidden`).
* ⚡ **Live SSE Timeline:** Streams routing decisions, assumption approvals, unified diffs, command execution prompts, and failure memory updates in real time using strict `.textContent` DOM rendering (XSS-safe).

---

## 🛡️ Security & Safety Boundaries

HindSight enforces defense-in-depth controls at the application layer:

1. **Workspace Path Containment:** Every `read_file`, `edit_file`, and `create_file` path is canonicalized with `Path.resolve()` and verified to remain inside `workspace_root` (blocking `..` traversal and symlink escapes).
2. **Secret File Protection:** Automatically blocks reading or writing `.env*`, `*.pem`, `*.key`, `id_rsa*`, `.git/config`, `~/.ssh/*`, and cloud credential directories (`~/.aws`, `~/.kube`).
3. **Shell-Less `CommandGate`:** All commands run with `shell=False` and `shlex.split`, enforce a strict binary allowlist (blocking `rm`, `sudo`, `curl`, `wget`, `powershell`, `bash`, etc.), strip secret environment variables (`*_KEY`, `*_TOKEN`, `*_SECRET`, `*_PASSWORD`), and require explicit human approval.
4. **Prompt Injection Defense:** File contents returned to the LLM are wrapped in explicit data boundary tags with suspicious instruction patterns flagged.

> **Important Security Notice:** HindSight's path, secret, and command gates are **application-level safeguards**, not an OS-level container or hypervisor sandbox. Only run `hintloop run --verify` or `hintloop replay` on repositories whose test suites you trust, or run inside a Docker container / VM when evaluating untrusted code.

---

## 🧪 Running Tests & Quality Checks

```bash
# Python linting & unit/parity suite (60 tests)
ruff check engine-py
pytest -v engine-py

# TypeScript parity & contract suite (26 tests) + compiler check
npm test --prefix packages/core-ts
npm run build --prefix packages/core-ts
```

---

## 🤝 Contributing

Contributions are welcome! See [`CONTRIBUTING.md`](CONTRIBUTING.md) for guidelines on:
* Adding new free-tier models to `shared/catalog.json`
* Extending cross-language routing test cases in `shared/routing_fixtures.json`
* Running offline Python and TypeScript verification suites

---

<div align="center">

Built by **[Sayantan Dutta](https://github.com/sayantandutta-18)** • Powered by local & free-tier LLMs

</div>
