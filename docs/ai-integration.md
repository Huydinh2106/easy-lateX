# Easy LaTeX AI Integration Guide

Easy LaTeX integrates multiple AI coding agents behind a single **Unified Agent Interface** so the rest of the application never couples directly to a specific protocol or vendor SDK.

---

## 1. Unified Agent Interface (`AgentProvider`)

Defined in `apps/desktop/src/ai/core/agent-provider.ts`:

```ts
export interface AgentProvider {
  readonly agentId: AgentId;
  readonly protocol: "acp" | "native";
  initialize(cwd: string): Promise<AgentCapabilities>;
  getCapabilities(): AgentCapabilities;
  getAuthStatus(): Promise<AgentAuthStatus>;
  authenticate(options?: AuthOptions): Promise<AuthResult>;
  logout?(): Promise<void>;
  listModels(sessionId?: string): Promise<AgentModelDiscoveryResult>;
  selectModel?(sessionId: string, modelId: string, thinkingLevel?: string): Promise<AgentModelDiscoveryResult>;
  setConfigOption?(sessionId: string, configId: string, value: string | boolean): Promise<AgentConfigOption[]>;
  setMode?(sessionId: string, mode: AgentPermissionMode): Promise<void>;
  createSession(options: SessionOptions): Promise<AgentSessionInfo>;
  loadSession?(options: SessionOptions & { providerSessionId: string }): Promise<AgentSessionInfo>;
  prompt(sessionId: string, input: PromptInput): AsyncIterable<AgentEvent>;
  cancel(sessionId: string): Promise<void>;
  resolvePermission(requestId: string, decision: PermissionDecision): void;
  dispose(): Promise<void>;
}
```

Design rules:
- Optional capabilities (`loadSession`, `selectModel`, `setConfigOption`, `setMode`, `logout`) are declared explicitly via `AgentCapabilities` (negotiated from live `initialize` responses) rather than faked with stub implementations.
- Unsupported operations return structured `{ supported: false, message }` responses or typed `AgentError` subclasses (`AgentNotInstalledError`, `AgentAuthRequiredError`, `AgentUnsupportedCapabilityError`).
- `AgentManager` (`apps/desktop/src/ai/core/agent-manager.ts`) coordinates `AgentRegistry`, `RuntimeManager`, `AuthManager`, `SessionManager`, `ModelRegistry`, `ContextManager`, `PermissionManager`, `CheckpointService`, and `EasyLatexMcpServer`.

---

## 2. ACP Communication Flow

Implemented in `apps/desktop/src/ai/providers/acp/`:

1. **`acp-transport.ts`**: Spawns the agent subprocess via `RuntimeManager` (`shell: false`, isolated process group on POSIX for clean process-tree shutdown), wires stdio through `@agentclientprotocol/sdk`'s `ndJsonStream(writable, readable)`, and forwards sanitized stderr diagnostics.
2. **`acp-client.ts`**: Uses `@agentclientprotocol/sdk` (`client({ name })`, `methods.agent.*`, `methods.client.*`, `PROTOCOL_VERSION`) to handle:
   - `initialize` (capability negotiation + advertised `authMethods`)
   - `authenticate` + `elicitation/create` (`mode: "url"`) for official browser-based login
   - `session/new` / `session/load` passing `cwd`, `mcpServers` (local Easy LaTeX MCP HTTP endpoint with session Bearer token), and `systemPrompt` (`{ mode: "append", content: [{ type: "text", text }] }` when supported)
   - `session/prompt` and `session/cancel`
   - `session/set_config_option` and `session/set_mode`
   - Incoming `session/update` streaming notifications (`agent_message_chunk`, `agent_thought_chunk`, `plan`, `tool_call`, `tool_call_update`, `config_option_update`)
   - Incoming `session/request_permission` routed through `PermissionManager`
3. **`acp-event-mapper.ts`**: Translates ACP notifications into normalized internal `AgentEvent` items (`text-delta`, `thinking-delta`, `plan-updated`, `tool-call`, `permission-request`, `config-updated`, `usage`, `done`, `error`).
4. **`acp-provider.ts`**: Implements `AgentProvider` using `AcpClient`, managing session lifecycle, model/config caching, and disposal.

---

## 3. Supported Agents, Runtime & Licensing Policy

Configured in `apps/desktop/src/ai/registry/definitions/`:

| Agent | Vendor | Definition | Runtime Strategy | License / Redistribution | Auth Methods |
| --- | --- | --- | --- | --- | --- |
| **Easy LaTeX AI** (`builtin`) | Easy LaTeX | `definitions/builtin.ts` | Native agent backed by Easy LaTeX Free Gateway | MIT | Easy LaTeX guest or account access |
| **Codex** (`codex`) | OpenAI | `definitions/codex.ts` | **Bundled** (`@agentclientprotocol/codex-acp@2.12.1` + `@openai/codex@0.172.0` unpacked via Electron Forge) | Apache-2.0 (redistribution permitted) | Official browser login (ACP `authenticate` + URL elicitation) or OpenAI API key in OS Keychain |
| **Claude Code** (`claude`) | Anthropic | `definitions/claude.ts` | **Not bundled**; detected on system OR installed on demand into `userData/runtimes/` at pinned `@agentclientprotocol/claude-agent-acp@0.114.0` **only after explicit user consent** | Depends on proprietary `@anthropic-ai/claude-agent-sdk` (not redistributed) | Official Anthropic API key in OS Keychain or existing official Claude CLI authentication |
| **Antigravity** (`antigravity`) | Google | `definitions/antigravity.ts` | **Not bundled**; detects official `agy` CLI (`agy acp`) on system PATH / well-known install locations | Proprietary Google CLI (not redistributed) | Native `agy` / Google account auth or Gemini API key in OS Keychain |

`RuntimeManager` (`apps/desktop/src/ai/runtime/runtime-manager.ts`):
- Never auto-downloads unpinned `latest` packages at startup.
- Records executable path, detected version, source (`bundled | managed | system`), and SHA-256 hash in SQLite `runtime_metadata`.
- Always terminates the full subprocess tree (`process.kill(-pid)` on POSIX, `taskkill /t /f` on Windows) on cancel, switch, or app shutdown.

---

## 4. Session Architecture & Model Discovery

### Unified Conversation vs. Provider Session (`src/ai/sessions/session-manager.ts`)
- **`UnifiedConversation`** (`conversations` + `messages` tables in SQLite): Owned by Easy LaTeX and independent of any single AI vendor. Users can inspect past messages, tool calls, diffs, and checkpoints regardless of which agent produced them.
- **`ProviderSession`** (`provider_sessions` table): Maps `(conversationId, agentId, workspacePath)` -> `providerSessionId`.
  - Switching agents inside the same conversation preserves the conversation history and opens a dedicated `ProviderSession` for the newly selected agent, injecting a concise summary of recent turns into the new session so continuity is preserved without forcing vendor session compatibility.
  - Switching projects closes active sessions and starts clean sessions scoped to the new `cwd`.

### Dynamic Model Discovery (`src/ai/models/model-registry.ts`)
- Models and reasoning-effort options are discovered dynamically from each agent's ACP `SessionConfigOption` responses (`category: "model"`, `category: "thought_level"`) and cached per `(agentId, workspacePath)`.
- **No static model catalog is hardcoded in the frontend.** If a previously saved model is no longer advertised by the agent, `ModelRegistry` falls back safely to the agent's current default model.

---

## 5. Context Injection & Easy LaTeX MCP Server

### Targeted Context (`src/ai/context/context-manager.ts`)
- Sends lightweight metadata (`activeFilePath`, `cursorLine`, `rootDocument`, `compilerEngine`, current selection, diagnostics summary) plus ACP `resource_link` entries for user-attached `@files`.
- **Never dumps the entire workspace** into the prompt — agents explore the repository natively via ACP `cwd`.

### Easy LaTeX MCP Server (`src/mcp/`)
- Bound strictly to `127.0.0.1` on an ephemeral OS port via Streamable HTTP (`@modelcontextprotocol/sdk`).
- Protected by a per-session random 256-bit `Authorization: Bearer <token>` header and strict localhost `Origin` validation.
- Exposes **only** LaTeX- and editor-specialized tools:
  - **Editor**: `get_active_document`, `get_selected_text`, `get_cursor_position`, `get_open_documents`, `get_editor_buffer`
  - **Compiler**: `get_project_settings`, `get_compiler_configuration`, `set_compiler_engine` (disabled in `ask` mode), `set_auto_compile` (disabled in `ask` mode), `compile_latex` (disabled in `ask` mode)
  - **Diagnostics**: `get_compile_errors`, `get_compile_warnings`
  - **PDF**: `get_current_pdf_page`, `get_pdf_page_count`, `get_pdf_page`, `navigate_pdf`
  - **Bibliography**: `get_bibliography_entries`, `search_academic_references`
  - **App Guide**: `get_easy_latex_guide` (platform-aware `macos` and `windows-linux` user guides, allowed in all modes including `ask`)

---

## 6. Making Every New Feature AI-Operable (Mandatory Feature Checklist)

Easy LaTeX is an **AI-native desktop editor**: whenever a developer or coding AI builds or modifies a user-facing feature (settings, compiler options, editor actions, PDF preview controls, project configuration, bibliography features, etc.), the feature is **not complete** until Easy LaTeX's own AI agents (both ACP agents via MCP and the built-in Easy LaTeX AI provider) can **inspect, operate, and accurately guide users on** that feature.

Reference implementations to follow: `set_compiler_engine` (persisted setting + live renderer sync + Ask Mode guard) and `navigate_pdf` (main-to-renderer UI action push).

### Required Checklist for New Features

1. **Authoritative Main-Process State & Live Renderer Sync**
   - Avoid trapping operable feature state solely inside React component state.
   - Store persisted user settings in `SettingsManager` (`apps/desktop/src/main/services/settings/SettingsManager.ts` + `packages/shared-types/src/Settings.ts` + `apps/desktop/src/main/ipc/validation.ts`) or mirror live editor/UI state via `EditorStateService` (`apps/desktop/src/main/services/project/EditorStateService.ts`).
   - When an AI tool mutates a setting or triggers a UI action in the main process, push the change immediately to the renderer (e.g., `SettingsManager.subscribe()` -> `settings:changed`, or dedicated `editor:*` IPC events) so the UI updates live without reload.

2. **Expose Easy LaTeX MCP Tools (for ACP Agents)**
   - Register read and/or write tools in the appropriate domain under `apps/desktop/src/mcp/tools/` and wire any new service dependencies in `apps/desktop/src/mcp/tool-registry.ts` and `apps/desktop/src/main/bootstrap/bootstrap.ts`.
   - Delegate directly to existing main-process services — never duplicate business logic in tool handlers and never reimplement generic filesystem/shell tools in MCP.
   - For every **mutating** tool, enforce read-only protection inside the handler when `deps.permissionMode === "ask"` and return a clear structured error instructing the agent to stay read-only or guide the user via `get_easy_latex_guide`.

3. **Maintain Parity in the Built-in Native Provider (`Easy LaTeX AI`)**
   - Mirror the read/write tool definitions and handlers in `apps/desktop/src/ai/providers/native/workspace-tools.ts` (`READ_TOOLS` vs `WRITE_TOOLS`), expose any needed hook callbacks on `BuiltinWorkspaceHooks`, pass them through `apps/desktop/src/ai/providers/native/builtin-provider.ts`, and wire them in `apps/desktop/src/main/bootstrap/bootstrap.ts`.
   - Ensure `ask` mode only exposes read-only tools while `agent` / `full-access` modes expose the mutating tools.

4. **Classify Tool Permissions (`apps/desktop/src/ai/permissions/permission-manager.ts`)**
   - Add read-only MCP tool names to `READ_ONLY_EASY_LATEX_MCP_TOOL_PATTERN` and `SAFE_EASY_LATEX_MCP_TOOL_PATTERN`.
   - Add mutating MCP tool names to `MUTATING_OR_ESCALATING_TOOL_NAME_PATTERN` (so `ask` mode denies them) and to `SAFE_EASY_LATEX_MCP_TOOL_PATTERN` (only if the operation is safe and reversible in `agent` mode without an extra confirmation card; leave destructive operations gated behind user approval).

5. **Update Context, Instructions & Activity UI**
   - **Context**: If knowing the feature's current state helps the agent avoid unnecessary tool calls, include a compact field in `AiContextSnapshot` (`packages/shared-types/src/AiAgent.ts`), populate it in `apps/desktop/src/renderer/App.tsx`, and render it in `<easy_latex_context>` inside `apps/desktop/src/ai/context/context-manager.ts`.
   - **Prompts**: Document when and how to use the new tool (and its `ask` vs `agent`/`full-access` rules) in `buildEasyLatexInstructions()` and `buildTurnModeDirective()` in `apps/desktop/src/ai/prompts/latex-instructions.ts`.
   - **Timeline presentation**: Add a clean activity entry (`runningVerb`, `doneVerb`, `subject`, `kind`) in `apps/desktop/src/renderer/features/ai/aiActivityPresentation.ts` so the AI chat UI displays the tool call cleanly.

6. **Keep Platform User Guides Synchronized (`get_easy_latex_guide`)**
   - Update **both** `apps/desktop/resources/guides/easy-latex-guide-macos.md` and `apps/desktop/resources/guides/easy-latex-guide-windows-linux.md` whenever UI labels, menus, buttons, shortcuts, or AI capabilities change.

7. **Add Verification Tests**
   - Cover the new tool in `apps/desktop/test/EasyLatexMcpServer.spec.ts` (including `ask` mode rejection and `agent` mode execution), built-in provider tests (e.g., `apps/desktop/test/AiGuidesAndCompilerEngine.spec.ts`), permission classification, and live renderer sync (`apps/desktop/test/AiWorkspaceSync.spec.tsx`).

### Security Exceptions (Never Expose to AI Agents)

Do **not** expose tools that can:
- Read, export, or modify API keys, OS Keychain credentials, OAuth tokens, or account sessions.
- Escalate the agent's own permission mode (`ask` -> `agent` -> `full-access`) or alter approval policies.
- Disable compiler sandbox protections (`-no-shell-escape`, `--network none`, read-only container root) or workspace boundary/symlink checks.
- Auto-install external runtimes without explicit user consent or run destructive Git commands (`git reset --hard`, `git clean -fd`).

---

## 7. How to Add a New ACP Agent

1. Create `apps/desktop/src/ai/registry/definitions/<agent>.ts` implementing `AgentDefinition` (declare `id`, `name`, `vendor`, `protocol: "acp"`, `runtime` config including exact `pinnedVersion` and license policy, `auth` methods, `permissionModeMap`, and `capabilitiesHints`).
2. Add the new ID to `AiAgentId` in `packages/shared-types/src/AiAgent.ts` and `AgentId` in `apps/desktop/src/shared/contracts/ai.ts`.
3. Register the definition in `apps/desktop/src/ai/registry/default-registry.ts`.
4. Add unit/integration tests in `apps/desktop/test/MultiProviderAgents.spec.ts`.

No renderer changes are needed — the Agent switcher, Settings dialog, and dynamic Model selector render directly from `AgentRegistry` and live ACP capabilities.

---

## 8. How to Add a Future Native Provider (e.g., Codex App Server or Direct SDK)

1. Create `apps/desktop/src/ai/providers/native/<provider>-provider.ts` implementing `AgentProvider`.
2. Register a provider factory or dispatch on `definition.protocol === "native"` in `AgentManager.createProviderForAgent()`.
3. Reuse the existing `AuthManager`, `SessionManager`, `ModelRegistry`, `ContextManager`, `PermissionManager`, `CheckpointService`, and `EasyLatexMcpServer` without modifying any IPC contract or React component.
