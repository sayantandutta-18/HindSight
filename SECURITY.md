# Security Model & Policy — HindSight (`HintLoop`)

HindSight (`HintLoop`) is designed as a **local-first, defense-in-depth AI coding harness**. Every workspace mutation, command execution, subagent delegation, and network call passes through explicit application-layer gates before touching your files or credentials.

## 1. Application-Layer Safeguards

- **Workspace Path Containment:**
  - Both `engine-py` (`WorkspaceTools`) and `@hintloop/harness` (`WorkspaceTools`) canonicalize paths (`Path.resolve()` / `fs.realpathSync()`) and reject `..` traversal, external absolute paths, and symlink escapes outside `workspaceRoot`.
  - `apps/android` (`DeviceWorkspaceStore`) enforces equivalent path containment over on-device storage.
- **Secret File Blocking:**
  - Read, write, list, and search operations block credential-shaped paths by default: `.env`, `.env.*`, `.ssh/`, `.aws/`, `.kube/`, `.git/config`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `.hintloop/`, and `hintloop.toml`.
  - Run traces and `.hintloop/memory.jsonl` scrub secret-shaped patterns (`sk-*`, `AIza*`, `gsk_*`, bearer tokens) before writing to disk.
- **Shell-Less `CommandGate` (`shell=False` / `execFile`):**
  - Commands are accepted strictly as `string[]` argument lists—never raw shell strings.
  - Destructive, network-fetch, and nested shell binaries (`rm`, `del`, `sudo`, `curl`, `wget`, `sh`, `bash`, `zsh`, `cmd`, `powershell`, `pwsh`, `env`, `xargs`, `-c`, `/c`) are permanently blocked.
  - Sensitive environment variables (`*KEY*`, `*SECRET*`, `*TOKEN*`, `*PASSWORD*`, `*CREDENTIAL*`, `AWS_*`, `GITHUB_*`) are stripped from child process environments.
  - Every non-blocked command requires explicit human approval.
- **Pre-Edit Assumption Gate & Unified Diff Review:**
  - Mutating tools (`edit_file`, `create_file`, `run_command`) are refused until `declare_assumptions` has been called and reviewed.
  - File edits generate unified diffs and require explicit human approval before writing to disk.
- **Prompt Injection Defense:**
  - File contents returned to models are wrapped in explicit data-boundary tags (`<file_content>`) and scanned for prompt-injection patterns (`has_injection_warning`), emitting visible warnings before subsequent edits.
- **Loopback-Only Dev Servers & Local Web Dashboard:**
  - `PreviewServerManager` (`host_app`) rejects non-loopback bindings (`0.0.0.0`, `::`, bare `--host`) and cleans up child PIDs on exit.
  - `hintloop web` binds strictly to `127.0.0.1`, enforces `Host`/`Origin` validation, and requires a 256-bit cryptographic bearer token on `/api/*` endpoints.
  - Web, VS Code, Desktop, and Android UIs enforce strict Content-Security-Policy headers (`default-src 'none'`) and render untrusted text via `.textContent` (never `innerHTML`).
- **Desktop OS Secret Vault & Air-Gap Mode:**
  - `SecretVault` uses OS encryption (`safeStorage` via DPAPI / Keychain / libsecret) and never writes plaintext API keys to disk.
  - `AirGapGuard` blocks all non-loopback network requests and restricts model selection to `local` tier weights when Air-Gap Offline Mode is enabled.
- **Android Companion Capability Guards:**
  - `AndroidRuntimeCapabilities` explicitly disables native GGUF weight execution (`supportsLocalWeights: false`), shell terminals (`supportsShellTerminal: false`), and build mode (`supportsBuildMode: false`).

## 2. Honest Scope & Limitations

HindSight is an **application-level safety harness**, **NOT** an OS-level container, chroot, or hypervisor sandbox:

- Once you approve a `run_command` or `--verify` test command, the spawned process runs with your OS user permissions and can access files or network endpoints reachable by your user account.
- Only run `hintloop run --verify` or `hintloop replay` on repositories whose code and test suites you trust, or run inside an isolated Docker container / VM when evaluating untrusted code.

## 3. Reporting Security Issues

If you discover a security vulnerability in HindSight, please **do not** open a public GitHub issue with exploit details. Report it privately to the repository maintainer via GitHub Security Advisories at `https://github.com/sayantandutta-18/HindSight/security`.
