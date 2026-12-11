# Contributing to HintLoop (HindSight)

Thank you for contributing! Please follow the repository rules in [AGENTS.md](AGENTS.md) and architecture guidelines in [docs/SPEC.md](docs/SPEC.md).

## 1. Adding a Free Model to `shared/catalog.json`
1. Open `shared/catalog.json` and append a new JSON object with all required fields:
   - `id`: Exact model identifier (e.g., `"qwen2.5-coder:7b"` or `"gemini-2.5-flash"`)
   - `name`: Human-readable display name
   - `tier`: `"local" | "mid" | "frontier"`
   - `provider`: `"ollama" | "gemini" | "groq" | "openrouter"`
   - `base_url`: OpenAI-compatible endpoint URL
   - `api_key_env`: `null` for local Ollama, or env var name (e.g., `"GEMINI_API_KEY"`) for hosted endpoints
   - `ram_gb`: Approximate weight memory in GiB for local models, or `null` for cloud models
   - `supports_tools`: `true` or `false`
   - `license`: SPDX or model license identifier
2. Never hardcode API keys or secrets anywhere in `shared/catalog.json`.

## 2. Adding Routing Parity Fixtures to `shared/routing_fixtures.json`
Whenever you update task classification rules in `packages/core-ts/src/router.ts` or `engine-py/src/hintloop/router.py`:
1. Keep both implementations **100% identical** in keyword lists, path markers, weights, and tier thresholds.
2. Add a new fixture entry to `shared/routing_fixtures.json` with `name`, `task`, `files`, `attempt`, `previous_failed`, `requires_tools`, and `expected_tier`.
3. Run both `pytest` and `vitest` to verify cross-language parity passes.

## 3. Running Offline Test Suites
All unit tests must run **100% offline** using `FakeProvider` or `httpx.MockTransport`—never call live LLMs or external APIs in tests.

### Python (`engine-py/`)
```powershell
.\.venv\Scripts\Activate.ps1
pip install -e "engine-py[dev]"
ruff check engine-py
pytest -v engine-py
```

### TypeScript (`packages/core-ts/`)
```powershell
npm ci --prefix packages/core-ts
npm test --prefix packages/core-ts
npm run build --prefix packages/core-ts
```
