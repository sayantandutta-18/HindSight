# HintLoop (HindSight)

> **Version:** `v0.1.0` · **License:** MIT · **Repository:** [github.com/sayantandutta-18/HindSight](https://github.com/sayantandutta-18/HindSight)

**HintLoop** is an open-source, local-first AI coding harness that turns small local models (Ollama) and zero-cost cloud APIs (Google AI Studio Gemini, Groq, OpenRouter `:free`) into a reliable, self-verifying engineering partner.

## Quickstart

### 1. Install
```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e "./engine-py"
```

### 2. Check Environment & Models
```powershell
hintloop doctor
hintloop models list
hintloop models pull qwen2.5-coder:3b
```
For hosted free-tier models, set environment variables in your shell (never commit keys):
```powershell
$env:GEMINI_API_KEY = "your-key"
$env:GROQ_API_KEY = "your-key"
$env:OPENROUTER_API_KEY = "your-key"
```

### 3. Run Tasks with Verification
```powershell
hintloop run "Fix parser edge case" --verify auto
hintloop web --workspace . --port 8765
hintloop map --max-chars 6000
hintloop memory list
hintloop replay --verify "pytest -q" --limit 10
```

## Architecture

| Component | Path | Responsibility |
| --- | --- | --- |
| Python Execution Engine | `engine-py/` | CLI (`hintloop`), unified OpenAI-compatible provider client, AST Repo-Map, pre-edit assumption gate, workspace-contained file tools, `shell=False` command gate, Git shadow worktrees, auto-verifier, failure memory, localhost web dashboard, and Git replay benchmarking. |
| Portable TypeScript Core | `packages/core-ts/` | Runtime-portable task router (`classifyTask`), RAM fit checker (`1.3x` rule), secret/injection/command policy helpers, and shared JSON contract types for Web/VS Code/Android clients. |
| Shared Catalog & Fixtures | `shared/` | Declarative 24-model free catalog (`catalog.json`) and dual-engine routing parity fixtures (`routing_fixtures.json`). |
| Documentation & Pages | `docs/` | Full architecture & security specification (`SPEC.md`) and GitHub Pages landing page (`index.html`). |

## Safety Boundaries

HintLoop applies multiple application-level safety layers:
- **Workspace Path Containment:** All file tools resolve paths with `Path.resolve()` and reject escapes (`../`, external paths, symlinks pointing outside the workspace).
- **Credential & Secret Blocking:** Blocks reading, writing, listing, and searching `.env*`, `.ssh/`, `.aws/`, `.git/`, `*.pem`, `*.key`, `id_rsa`, `id_ed25519`, `.hintloop/`, and `hintloop.toml` by default.
- **Pre-Edit Assumption Gate & Diff Approval:** Requires `declare_assumptions` before mutating tools and unified diff `[y/N]` approval before writing files.
- **Command Gate (`shell=False`):** Accepts only `list[str]` arguments, permanently blocks destructive and nested shell binaries (`rm`, `del`, `sh`, `bash`, `cmd`, `powershell`, `pwsh`), strips secret env vars from child processes, and caps output at `16 KB`.
- **Localhost Web Security:** `hintloop web` binds strictly to `127.0.0.1`, requires a random startup bearer token, validates `Host`/`Origin` headers, locks `workspace_root`, and renders all output with `.textContent`.

> **Important:** HintLoop is **NOT an OS-level sandbox**. Approved commands executed via subprocess can still read or modify files outside the workspace. Run `hintloop replay` and untrusted repositories inside an isolated container or VM.

## Documentation
- [AGENTS.md](AGENTS.md) — Strict agent rules and checkpoint workflow
- [docs/SPEC.md](docs/SPEC.md) — Full architecture and security specification
- [CONTRIBUTING.md](CONTRIBUTING.md) — Guide for adding models, parity fixtures, and running tests

## License
[MIT](LICENSE) © 2026 Sayantan Dutta
