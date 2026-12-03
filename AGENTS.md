# Easy LaTeX — Engineering & AI Agent Guide

This repository contains **Easy LaTeX**, a local-first desktop LaTeX editor with integrated multi-provider AI agents over the **Agent Client Protocol (ACP)** and a specialized **Easy LaTeX MCP Server**.

## Repository Structure

```text
easy-lateX/
├── apps/
│   ├── desktop/                 # Electron + React + TypeScript desktop app
│   │   ├── src/
│   │   │   ├── main/            # Electron main process (local backend)
│   │   │   │   ├── bootstrap/   # Composition root & custom protocol registration
│   │   │   │   ├── windows/     # Hardened BrowserWindow & macOS menu
│   │   │   │   ├── security/    # IPC sender guard, CSP/navigation hardening, workspace boundary
│   │   │   │   ├── ipc/         # Domain IPC handlers & validation
│   │   │   │   └── services/    # project, filesystem, watcher, compiler, synctex, checkpoint, database, credentials, settings, formula, git, account
│   │   │   ├── preload/         # Minimal contextBridge preload + domain bridges
│   │   │   ├── ai/              # Unified Agent Interface, ACP provider, registry, runtime, auth, sessions, models, context, permissions, prompts
│   │   │   ├── mcp/             # Loopback Easy LaTeX MCP Server (editor, compiler, diagnostics, pdf, bibliography tools)
│   │   │   ├── renderer/        # Sandboxed React UI (editor, visual mode, PDF preview, AI assistant)
│   │   │   └── shared/          # Pure shared constants, contracts, types, path-safety utils
│   │   └── test/                # Unit & integration tests (Vitest)
│   └── api/                     # Optional cloud account service
├── packages/
│   ├── latex/                   # Pure LaTeX parser, diagnostics, SyncTeX, Visual Mode AST, unified diff
│   └── shared-types/            # Cross-workspace TypeScript interfaces
└── docs/
    ├── architecture.md
    ├── ai-integration.md
    └── security.md
```

## Architecture Rules (Must Follow)

1. **Strict Process & Layer Boundaries**:
   - `apps/desktop/src/renderer/` MUST NEVER import `node:*`, `electron`, `src/main/`, `src/ai/`, or `src/mcp/`.
   - `apps/desktop/src/shared/` and `packages/shared-types/` MUST NEVER import `electron`, `src/main/`, `src/renderer/`, or provider implementations.
2. **ACP-First & Unified Interface**:
   - Do not couple application services or renderer code directly to ACP wire types; extend `AgentProvider` (`src/ai/core/agent-provider.ts`) and map ACP events in `src/ai/providers/acp/acp-event-mapper.ts`.
   - Never hardcode AI model lists in the frontend; discover models dynamically through `ModelRegistry` and ACP `SessionConfigOption`.
3. **Native Workspace Access vs. MCP**:
   - Let agents read/search/edit workspace files with their own native tools via ACP `cwd`.
   - Only add Easy LaTeX-specific tools (editor state/buffers, LaTeX compiler, diagnostics, PDF preview, bibliography) to `src/mcp/tools/`. Never reimplement generic filesystem or shell tools in MCP.
4. **Licensing & Auth Compliance**:
   - Only redistribute permissively licensed runtimes (e.g. `@agentclientprotocol/codex-acp` Apache-2.0). Never bundle proprietary runtimes (`@anthropic-ai/claude-agent-sdk`, Google `agy` CLI).
   - Never auto-download external packages on startup without explicit user consent.
   - Never scrape or forward OAuth tokens from external CLIs; store user API keys only via `CredentialService` (Electron `safeStorage`) and redact secrets from all logs and errors.
5. **Non-Destructive Checkpoints & Editor Safety**:
   - Never run destructive Git commands (`git reset --hard`, `git clean -fd`) in checkpoint revert logic.
   - Never silently overwrite an unsaved (`dirty`) editor buffer when external disk changes arrive.
6. **Preserve Existing UI Design System**:
   - Keep the existing Easy LaTeX visual design, editor (Code & Visual modes), and PDF preview intact when evolving AI features.
7. **AI-Operable Features by Default (Mandatory Agent Parity)**:
   - Whenever you add or modify any user-facing application feature, setting, or workflow (e.g., compiler options, editor actions/state, PDF controls, project configuration, bibliography, panels), you MUST also make it **inspectable and operable by Easy LaTeX's own AI agents** (both ACP agents via MCP and the built-in Easy LaTeX AI provider), except for security-sensitive controls (credentials/auth, permission-mode escalation, sandbox/security policy).
   - Every new feature MUST complete the AI-operability checklist (see [docs/ai-integration.md](docs/ai-integration.md) Section 6):
     1. **Main-process state & live UI sync**: Keep authoritative feature state in main-process services (`SettingsManager`, `ProjectService`, `EditorStateService`, etc.) and broadcast live updates back to the renderer (e.g., `settings:changed`, `editor:*` events) instead of keeping state exclusively in React local state.
     2. **MCP tools (ACP agents)**: Add/update Easy LaTeX-specific read/write tools in `apps/desktop/src/mcp/tools/` and `tool-registry.ts`, delegating directly to existing services and blocking mutations when `permissionMode === "ask"`.
     3. **Built-in agent parity**: Wire matching tools and `BuiltinWorkspaceHooks` in `apps/desktop/src/ai/providers/native/workspace-tools.ts`, `builtin-provider.ts`, and `apps/desktop/src/main/bootstrap/bootstrap.ts`.
     4. **Permissions**: Classify new tool names in `apps/desktop/src/ai/permissions/permission-manager.ts` (`MUTATING_OR_ESCALATING_TOOL_NAME_PATTERN`, `READ_ONLY_EASY_LATEX_MCP_TOOL_PATTERN`, `SAFE_EASY_LATEX_MCP_TOOL_PATTERN`).
     5. **Prompts, context, UI timeline & guides**: Update `src/ai/context/context-manager.ts`, `src/ai/prompts/latex-instructions.ts`, `src/renderer/features/ai/aiActivityPresentation.ts`, and BOTH platform guides (`apps/desktop/resources/guides/easy-latex-guide-macos.md` and `easy-latex-guide-windows-linux.md`).
     6. **Tests**: Verify MCP + built-in tool behavior, Ask Mode read-only blocking, and live renderer synchronization.

## Verification Commands

Run from repository root:

```bash
npm run typecheck    # TypeScript strict check across all 4 workspaces
npm run lint         # ESLint type-checked rules
npm test             # Vitest suites across api, desktop, and latex
npm run build        # Full workspace build + Electron Forge desktop package
```

## Key Reference Docs

- [docs/architecture.md](docs/architecture.md) — System architecture, storage, file sync, checkpoints
- [docs/ai-integration.md](docs/ai-integration.md) — `AgentProvider`, ACP lifecycle, adding new ACP/Native providers
- [docs/security.md](docs/security.md) — Electron hardening, IPC guards, permission modes, credential protection
