# HintLoop (HindSight) — Agent Rules

These rules govern all AI coding assistants and contributors working in this repository. Follow them without exception at every checkpoint.

## 1. Hybrid Monorepo Architecture
- **Python 3.11+ Execution Engine**: Lives in `engine-py/src/hintloop/` with unit tests in `engine-py/tests/`.
- **Portable TypeScript Core**: Lives in `packages/core-ts/src/` with unit tests in `packages/core-ts/tests/`. Must remain runtime-portable (Node 20+, browser/WebView, VS Code, future Android companion) with no Python runtime dependency.
- **Shared Catalog & Schemas**: Shared declarative model catalogs and JSON/TOML contracts live in `shared/`.
- **Local Web Dashboard**: Lives in `apps/web/`, reusing the existing engine without duplicating core routing or execution logic.

## 2. Checkpoint Discipline
- **Execute ONLY the current checkpoint.** Never build future features, modules, or abstractions ahead of schedule.
- Read `AGENTS.md` and `docs/SPEC.md` before implementing any checkpoint.
- Keep changes minimal, focused, and strictly scoped to the active checkpoint's acceptance criteria.

## 3. Testing & Verification Rules
- Every feature must have offline unit tests:
  - Python: `pytest` in `engine-py/tests/`
  - TypeScript: `vitest` in `packages/core-ts/tests/`
- **Never call live LLMs, external APIs, or the internet inside unit tests.** Always use mocked providers (`FakeProvider`) or deterministic local fixtures.
- **Never delete, skip, or weaken a failing test to make it pass.** Stop adding features, explain the root cause first, and apply the smallest correct fix.
- Verify cross-language parity between Python and TypeScript whenever shared logic (such as task routing) is modified.

## 4. Security & Secrets Hygiene
- **Never hardcode API keys, tokens, passwords, or secrets in any file** (including tests, fixtures, docs, and examples).
- Never commit `.env`, `.hintloop/`, `hintloop.toml`, or credential files.
- Always use environment variable references (e.g., `api_key_env`) for hosted provider credentials.

## 5. Approval Gates & Destructive Actions
- **Ask for explicit user approval before:**
  - Installing new dependencies (`pip`, `npm`, `pnpm`, etc.)
  - Deleting files or directories
  - Running destructive shell commands (`rm`, `git reset --hard`, `git clean`, etc.)

## 6. Checkpoint Completion & Git Workflow
- After completing every checkpoint:
  1. Provide the exact local verification commands in plain English.
  2. Run `git status` and `git diff` review so the user can inspect all changes.
  3. **Explicitly ask for the user's permission before committing or running `git push` to `https://github.com/sayantandutta-18/HindSight`.**
