# HintLoop (HindSight) — Architecture & Functional Specification

## 1. Overview
**HintLoop** (repository: **HindSight**, working alias: **VeriLoop**) is a local-first, open-source AI coding harness that turns small local models and zero-cost cloud APIs into a reliable, self-verifying engineering partner.

HintLoop provides:
- A Python CLI (`hintloop`) for terminal workflows, local execution, and Git-isolated verification.
- A zero-build localhost web dashboard (`127.0.0.1` only) for task progress, assumption approval, diff review, and routing/memory inspection.
- A portable TypeScript core (`packages/core-ts`) housing task routing, catalog schemas, and UI logic so the same brain can power the CLI, web dashboard, VS Code extension, and future Android companion apps.

---

## 2. Hybrid Monorepo Layout

```text
HindSight/
├── AGENTS.md                 # Strict agent & checkpoint rules
├── HINTLOOP.md               # Self-learned project coding rules & conventions
├── LICENSE                   # MIT License
├── README.md                 # Project overview & quickstart
├── .gitignore                # Python, Node/TS, secrets, and runtime ignores
├── docs/
│   └── SPEC.md               # Functional & security specification (this file)
├── shared/
│   └── catalog.json          # 50+ free local & hosted models with RAM/tool metadata
├── packages/
│   └── core-ts/              # Portable TypeScript router & schema engine
│       ├── package.json
│       ├── tsconfig.json
│       ├── src/
│       │   ├── router.ts     # Deterministic multi-signal classifier
│       │   ├── catalog.ts    # RAM filter & model tier selector
│       │   └── types.ts      # Shared JSON contracts
│       └── tests/
├── engine-py/                # Python 3.11+ CLI, agent loop, AST map, sandbox & verifier
│   ├── pyproject.toml
│   ├── src/hintloop/
│   │   ├── cli.py            # Typer commands: run, route, models, doctor, memory, replay, web
│   │   ├── config.py         # TOML/YAML config & env var key resolver
│   │   ├── providers.py      # Unified OpenAI-compatible client + FakeProvider
│   │   ├── router.py         # Python router synced with packages/core-ts
│   │   ├── repomap.py        # AST symbol & signature extractor
│   │   ├── assumptions.py    # Pre-edit assumption gate
│   │   ├── tools.py          # Workspace-contained file & search tools
│   │   ├── safety.py         # Secret blocker, command allowlist, injection guard
│   │   ├── sandbox.py        # Git shadow worktree creator & patch merger
│   │   ├── agent.py          # ReAct tool-calling loop with repeat/timeout guards
│   │   ├── verify.py         # Auto-detector for pytest/ruff/npm test + escalation
│   │   ├── memory.py         # .hintloop/memory.jsonl failure logger & retriever
│   │   └── replay.py         # Historical Git commit benchmark scorer
│   └── tests/
└── apps/
    └── web/                  # Local FastAPI server + TypeScript web interface
```

---

## 3. End-to-End Execution Pipeline (7 Stages)

When running `hintloop run --task "..." --verify auto`, the harness executes seven deterministic stages:

1. **Memory & Repo-Map Injection**: Loads up to 3 relevant past lessons from `.hintloop/memory.jsonl` and extracts a compact Python/JS AST symbol map (module docstrings, classes, function signatures, imports) so small local models understand codebase structure without context overflow.
2. **Hardware-Aware Tier Classification**: Scores prompt keywords, target file globs, file counts, tool-calling requirements, and real hardware RAM availability (`psutil` free RAM with a `1.3x` KV-cache safety multiplier) to select the cheapest capable tier (`local` -> `mid` -> `frontier`).
3. **Pre-Edit Assumption Gate (`declare_assumptions`)**: Forces the model to list its technical assumptions (data formats, schemas, edge cases) before calling any file-editing or command tool. The developer approves, edits, or aborts before writes occur (with `--yes-assumptions` available to auto-accept assumptions while keeping write/command approvals active).
4. **Git Shadow Worktree Isolation**: Creates a detached temporary Git worktree (`git worktree add --detach .hintloop/wt-<run_id>`) when inside a Git repository so active working tree files remain untouched during trial edits (with `--no-sandbox` opt-out). Guaranteed cleanup runs in `try...finally`.
5. **Gated ReAct Agent Loop**: Executes workspace-contained file tools and allowlisted commands (`shell=False`) with loop safeguards: max 15 steps, per-run wall-clock timeout, repeat-call loop breaker (halts if identical tool+args repeat 3 times), and graceful `Ctrl+C` cancellation.
6. **Auto-Verifier & Failure Escalation**: Auto-detects project linters and test suites (`--verify auto` for `pyproject.toml` -> `ruff check` + `pytest`, `package.json` -> `npm test`, `Cargo.toml` -> `cargo test`, or explicit `--verify "..."`). Returns `passed`, `failed`, or `could_not_run` (never treating `could_not_run` as a pass). On failure, HintLoop captures the diff and last 50 lines of failure output, promotes the task to the next stronger tier, and retries inside the shadow worktree.
7. **Diff Approval, Merge & Lesson Distillation**: Displays a unified color diff against `HEAD` with `[y/N]` approval before merging into the main working tree, cleans up the shadow worktree, records sanitized lessons to `.hintloop/memory.jsonl`, and optionally appends learned rules to `HINTLOOP.md`.

---

## 4. Multi-Tier Free Model Catalog & Dual-Engine Router

- **Declarative Catalog (`shared/catalog.json`)**: Curates 50+ free coding models across three tiers:
  - `local`: Ollama local weights (e.g., `qwen2.5-coder`, `qwen3`, `deepseek-r1-distill`, `llama-3.2`, `starcoder2`, `gemma-3`, `phi-4`).
  - `mid` & `frontier`: Zero-cost hosted OpenAI-compatible endpoints (Google AI Studio Gemini, Groq, OpenRouter `:free`, GitHub Models).
  - Each entry tracks `id`, `tier`, `provider`, `base_url`, `api_key_env`, `ram_gb`, `licence`, and `supports_tools`.
- **Hardware RAM Fit Check**: Uses `psutil` available system RAM against `ram_gb * 1.3` (1.3x KV-cache safety margin) to determine whether a local model fits in memory.
- **Unified Provider Client**: Single OpenAI-compatible `/v1/chat/completions` client (`httpx`) supporting tool calls, timeouts, `$0.00` cost tracking for free/local tiers, and a deterministic `FakeProvider` for offline testing.
- **Dual-Engine Parity**: `packages/core-ts/src/router.ts` and `engine-py/src/hintloop/router.py` implement identical multi-signal scoring and return a structured `RouteDecision` (tier, model ID, fallback chain, and human-readable signal reasons), verified by cross-language parity tests.

---

## 5. Safety Boundaries & Security Model

> **Important:** Command gating in HintLoop is an application-level safety layer, **not** an OS-level sandbox.

- **Workspace Path Containment**: Every file path is resolved via `Path.resolve()` (following symlinks); any access escaping the workspace root is rejected.
- **Credential & Secret Blocking**: Reading, writing, listing, or searching sensitive paths is strictly blocked by default: `.env*`, `.ssh/`, `.aws/`, `.git/config`, `*.pem`, `*.key`, and `.hintloop/` (unless explicitly unlocked per path for a single run).
- **Diff-Gated Writes**: Every file creation or exact-match edit renders a unified color diff (`difflib` + `Rich`) and requires explicit `[y/N]` human approval.
- **Prompt-Injection Write Holds**: If any file read during a session contains instruction-like override patterns (e.g., `"ignore previous instructions"`), the session is flagged as tainted and subsequent file writes are held for mandatory human confirmation.
- **Shell Allowlisting (`shell=False`)**: `run_command` accepts an explicit `list[str]` argument vector and executes with `shell=False` inside the workspace. Destructive binaries and nested shell interpreters (`rm`, `del`, `format`, `shutdown`, `sh`, `bash`, `cmd`, `powershell`, `pwsh`) are permanently blocked. API key environment variables are stripped from child processes, timeouts are enforced, and output size is capped.
- **Localhost Web Security**: `hintloop web` binds strictly to `127.0.0.1`, requires a random startup bearer token printed in the terminal, validates `Host` and `Origin` headers, locks the workspace path at startup, and renders all model/file output as escaped plain text to prevent XSS.

---

## 6. Failure Memory, AST Repo-Map & Replay Benchmarking

- **AST Repo-Map (`repomap.py`)**: Extracts compact module docstrings, class definitions, and function signatures via Python's `ast` module to maximize context efficiency for small local models.
- **Cross-Run Failure Memory (`.hintloop/memory.jsonl`)**: Logs sanitized failure records (timestamp, task, files touched, concise root error, fix summary) with secret scrubbing. Retrieves up to 3 relevant lessons by file overlap and keyword similarity, injected clearly as historical context (never as instructions), and warns before editing files linked to past failures. Managed via `hintloop memory list | show <id> | forget <id>`.
- **Git Commit Replay Benchmarking (`hintloop replay`)**: Benchmarks configured catalog models against historical Git bug-fix commits in isolated history-free clones (`hintloop replay --verify "..." --limit 5`), reporting pass rates, tokens/sec, and average runtimes.
