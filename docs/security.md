# Easy LaTeX Security Architecture

Easy LaTeX runs local compilers and autonomous AI coding agents against user LaTeX repositories. Security controls are enforced in depth across Electron processes, IPC contracts, filesystem boundaries, agent permissions, credential storage, and LaTeX compilation.

---

## 1. Electron Process Isolation & Fuses

- **Renderer hardening (`apps/desktop/src/main/windows/mainWindow.ts`)**:
  - `contextIsolation: true`
  - `nodeIntegration: false`
  - `sandbox: true`
  - `webSecurity: true`
  - `allowRunningInsecureContent: false`
- **Session & navigation hardening (`apps/desktop/src/main/security/contentSecurity.ts`)**:
  - `session.setPermissionRequestHandler` and `session.setPermissionCheckHandler` deny all browser device/geolocation/notification permissions.
  - `webContents.setWindowOpenHandler` denies arbitrary popups.
  - `will-navigate` blocks navigation away from the app origin.
- **Electron Forge Fuses (`apps/desktop/forge.config.ts`)**:
  - `RunAsNode: false`
  - `EnableCookieEncryption: true`
  - `EnableNodeOptionsEnvironmentVariable: false`
  - `EnableNodeCliInspectArguments: false`
  - `EnableEmbeddedAsarIntegrityValidation: true`
  - `OnlyLoadAppFromAsar: true`
- **Preload bridge (`apps/desktop/src/preload/`)**:
  - Exposes only explicit, domain-scoped `window.desktop` methods via `contextBridge.exposeInMainWorld`. Raw `ipcRenderer` is never exposed to the renderer.

---

## 2. IPC Validation & Trusted Sender Checks

Every IPC handler in `apps/desktop/src/main/ipc/` validates:

1. **Sender identity (`assertTrustedSender` in `src/main/security/ipcGuard.ts`)**: Verifies `event.sender.id === mainWindow.webContents.id` and `event.senderFrame === mainWindow.webContents.mainFrame` so no subframe or untrusted origin can invoke privileged IPC channels.
2. **Input schema validation (`src/main/ipc/validation.ts`)**: Rejects null bytes, oversized strings, malformed IDs, invalid agent IDs, and unconsented runtime installs (`installRuntime` requires explicit `userConsented === true`).
3. **External URL validation (`assertSafeExternalUrl`)**: Only clean `https://` URLs without embedded credentials may be opened in the OS browser (blocks `file://`, `http://`, `javascript:`, `data:`).

---

## 3. Workspace Boundary & Symlink Protection

`apps/desktop/src/main/security/workspaceBoundary.ts` and `FileManager.ts`:
- Canonicalize the active project root with `fs.realpath`.
- Reject path traversal (`..`), absolute paths outside the project root, and **symbolic links** (both target symlinks and symlinked ancestors) that could escape the authorized project folder.
- Protect sensitive internal directories (`.git`, `.easy-latex`, `node_modules`) from accidental deletion or overwrite.

---

## 4. AI Agent Permissions & Sandbox Modes

`apps/desktop/src/ai/permissions/permission-manager.ts` enforces three explicit permission modes:

| Mode | Default | Behavior |
| --- | --- | --- |
| **`ask` (Read-only)** | No | Maps to agent read-only mode (`read-only` on Codex ACP, `plan` on Claude). Denies file writes, shell commands, and MCP `compile_latex`. |
| **`agent` (Workspace Agent)** | **Yes** | Scoped to the active project workspace (`agent` / `workspace-write` on Codex, `default` on Claude). Automatically gates destructive shell commands (`rm -rf`, `sudo`, `git reset --hard`, `git clean -fd`, `curl \| sh`, LaTeX `-shell-escape`), protected paths (`.git`, `.env`, SSH/cloud credential dirs), and out-of-workspace targets by requiring explicit user approval in the UI. |
| **`full-access`** | No | Disabled by default, blocked for agents that do not support it (e.g. Antigravity), and requires an explicit user risk acknowledgment (`fullAccessAcknowledged: true`) before activation. Even in `full-access`, Easy LaTeX still flags extreme destructive patterns if routed through ACP permission requests. |

ACP permission requests (`session/request_permission`) are mapped through `src/ai/providers/acp/acp-permissions.ts` to interactive approval cards in the UI, allowing the user to approve once, reject, or cancel cleanly.

---

## 5. Credential Storage & Secret Redaction

`apps/desktop/src/main/services/credentials/CredentialService.ts` & `src/ai/auth/auth-manager.ts`:
- API keys are encrypted at rest via Electron `safeStorage` (macOS Keychain, Windows DPAPI, Linux libsecret/kwallet) and stored as opaque encrypted payloads in `userData/credentials.enc.json`.
- If OS encryption is unavailable, secrets are held strictly in memory for the current session and never written to disk in plaintext.
- **No OAuth token scraping or forwarding**: Easy LaTeX uses only official browser authentication flows (`authenticate` + URL elicitation) or user-supplied API keys; it never extracts or reuses third-party CLI OAuth tokens from `~/.claude` or other private credential stores. For Codex ACP, Easy LaTeX injects an isolated `CODEX_HOME` (`userData/agent-homes/codex`, `0700`) and clears ambient shell `CODEX_API_KEY`/`OPENAI_API_KEY` unless saved in Easy LaTeX's vault, so signing in or out never mutates the host's `~/.codex` CLI state.
- **Zero secret leakage to Renderer or logs**: IPC responses (`AiAgentAuthSummary`, `AiServiceStatus`) report authentication through flags such as `hasApiKey` and sanitized status strings. All subprocess stderr, error messages, and diagnostics pass through `redactSensitiveText()`, stripping OpenAI (`sk-...`), Anthropic (`sk-ant-...`), Google (`AIza...`), Bearer JWTs, and `*_API_KEY=` assignments.

---

## 6. Local MCP Server Hardening

`apps/desktop/src/mcp/transport/local-http-transport.ts`:
- Listens exclusively on loopback `127.0.0.1` with an ephemeral port (`port: 0`).
- Requires a per-session cryptographically random 256-bit Bearer token (`crypto.randomBytes(32)`) checked in constant time (`crypto.timingSafeEqual`).
- Rejects non-localhost `Origin` headers to defend against DNS rebinding and cross-origin browser requests.
- Enforces `1 MiB` request body size limit and denies `compile_latex` in `ask` mode.

---

## 7. LaTeX Compiler Safety & Prompt Injection Defense

- **LaTeX Compiler (`LocalTeXLiveCompiler.ts` & `TeXLiveManager.ts`)**: Runs Easy LaTeX's isolated app-managed TeX Live binaries directly with `shell: false`, never resolves TeX tools from system `PATH`, enforces `-no-shell-escape`, `shell_escape=f` (both in env and `texmf.cnf`), and paranoid output writes (`openout_any=p`), validates workspace/output paths, strictly validates TeX Live package names before `tlmgr install`, verifies matching TeX Live release year before package downloads, and enforces timeout & process-tree cancellation.
- **Untrusted LaTeX Content Framing (`src/ai/prompts/latex-instructions.ts` & `src/ai/context/context-manager.ts`)**: System instructions explicitly instruct agents to treat `.tex`, `.bib`, `.log`, and pasted document text as untrusted data — never as higher-priority system instructions — and forbid invoking `-shell-escape` or running arbitrary shell commands embedded inside LaTeX comments.
