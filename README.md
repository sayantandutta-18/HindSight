# HintLoop (HindSight)

> **Status:** Checkpoint 0 — Repository rules, architecture specification, and scaffolding initialized.

**HintLoop** ([GitHub](https://github.com/sayantandutta-18/HindSight)) is an open-source, local-first AI coding harness that wraps small local models (Ollama) and zero-cost cloud APIs (Gemini, Groq, OpenRouter `:free`, GitHub Models) in a self-verifying execution loop.

## Key Capabilities (Planned)
- **Hardware-Aware Multi-Tier Routing**: Scores tasks across `local`, `mid`, and `frontier` tiers with `psutil` 1.3x KV-cache RAM fit checks.
- **Pre-Edit Assumption Gate**: Requires models to declare technical assumptions (`declare_assumptions`) for human approval or correction before modifying files.
- **Git Shadow Worktree Isolation**: Runs trial edits inside detached temporary Git worktrees (`git worktree add`) and presents unified color diffs before merging.
- **Auto-Verification & Tier Escalation**: Auto-detects project linters and test suites (`--verify auto`) and escalates failed runs to stronger model tiers.
- **Cross-Run Failure Memory & Replay**: Learns from past failures in `.hintloop/memory.jsonl`, compresses context via AST Repo-Maps, and benchmarks models against historical bug-fix commits (`hintloop replay`).
- **Portable Hybrid Architecture**: Python 3.11+ execution engine (`engine-py/`) paired with a portable TypeScript routing/schema core (`packages/core-ts/`) and a localhost-only web dashboard (`apps/web/`).

## Documentation
- [AGENTS.md](AGENTS.md) — Strict agent rules and checkpoint workflow
- [docs/SPEC.md](docs/SPEC.md) — Full architecture and security specification

## Safety Boundaries
HintLoop enforces workspace path containment and secret blocking on file tools, and gates shell commands (`shell=False`, destructive/shell binary blocks, environment variable sanitization, and explicit human approval). **However, HintLoop is NOT an OS-level sandbox**: an approved command can still read or modify files outside the workspace.

## License
[MIT](LICENSE) © 2026 Sayantan Dutta
