# Easy LaTeX Architecture

Easy LaTeX is an AI-first desktop writing app built with **Electron**, **React**, **TypeScript**, and **Node.js**. Agents draft and revise files in a local LaTeX project. The visual editor refines the same document, and the source editor exposes its LaTeX when needed.

- **Local-first**: All project files, SQLite metadata, OS Keychain credentials, LaTeX compilation, and AI agent subprocesses run locally on the user's machine.
- **ACP-first & Native-ready**: The application communicates with AI coding agents through an internal **Unified Agent Interface** (`AgentProvider`) using the Adapter Pattern, with the **Agent Client Protocol (ACP)** as the primary provider and a clean seam for future Native Providers (such as a direct Codex App Server or vendor SDK adapter).
- **Modular Monolith + Multi-process**: Strict process isolation separates the sandboxed Renderer Process, the minimal Preload Bridge, the Electron Main Process (local backend), the formula recognition worker thread, the app-managed local TeX Live compiler subprocesses, and external ACP agent subprocesses.
- **Native Workspace Access**: AI agents receive the active project directory via ACP `cwd` and operate directly on project files with their own native tools (`read`, `search`, `edit`, `patch`, `terminal`, `git`).
- **Specialized MCP Extension**: The in-process Easy LaTeX MCP Server augments agents strictly with editor- and LaTeX-specific capabilities (unsaved editor buffers, cursor/selection state, structured compiler diagnostics, PDF preview state/navigation, and BibTeX search) rather than duplicating generic filesystem or shell tools.
- **AI-Operable by Default**: Every user-facing application feature, setting, or workflow added to Easy LaTeX must also be exposed cleanly for Easy LaTeX's built-in and ACP AI agents to inspect, operate (when permitted by the active permission mode), and explain via up-to-date platform user guides. See [docs/ai-integration.md](ai-integration.md#6-making-every-new-feature-ai-operable-mandatory-feature-checklist) for the required implementation checklist.

---

## 1. High-Level Process & Module Diagram

```text
Easy LaTeX Desktop (apps/desktop)
├── Renderer Process (src/renderer/) — sandboxed Chromium, zero Node.js access
│   ├── LaTeX Editor (CodeMirror 6 + Visual Mode)
│   ├── PDF Preview (pdfjs-dist + SyncTeX)
│   ├── Project Explorer & Problems Panel
│   ├── AI Assistant (AiChatPanel, AiComposer, AiMessageList, AiSettingsDialog)
│   └── Hooks (useWorkspaceController, useAiAgentController, useAccountController)
│
├── Secure Preload Bridge (src/preload/) — contextBridge only
│   └── bridges/{project,file,compiler,ai,editor,workspaceExtras}Bridge.ts
│
└── Main Process / Local Backend (src/main/, src/ai/, src/mcp/)
    ├── Bootstrap & Security
    │   ├── bootstrap/{bootstrap,protocols}.ts
    │   ├── windows/{mainWindow,macApplicationMenu}.ts
    │   ├── security/{ipcGuard,contentSecurity,workspaceBoundary}.ts
    │   └── ipc/{project,file,ai,editor,account,formula,visual}.ipc.ts
    │
    ├── Application Services (src/main/services/)
    │   ├── project/{ProjectService,EditorStateService}.ts
    │   ├── filesystem/FileManager.ts
    │   ├── watcher/FileWatcher.ts (Chokidar v4)
    │   ├── compiler/{CompileManager,LocalTeXLiveCompiler,PreviewCacheManager,TikzPreviewCompiler}.ts + texlive/
    │   ├── synctex/SyncTeXManager.ts
    │   ├── checkpoint/CheckpointService.ts
    │   ├── database/DatabaseService.ts (node:sqlite DatabaseSync)
    │   ├── credentials/CredentialService.ts (Electron safeStorage)
    │   ├── settings/SettingsManager.ts
    │   ├── formula/FormulaRecognitionService.ts
    │   ├── git/GitService.ts
    │   └── account/AccountManager.ts
    │
    ├── AI Core & Providers (src/ai/)
    │   ├── core/{agent-manager,agent-provider,agent-events,agent-capabilities,agent-errors}.ts
    │   ├── providers/acp/{acp-provider,acp-client,acp-transport,acp-event-mapper,acp-permissions}.ts
    │   ├── registry/{agent-registry,agent-config,default-registry}.ts + definitions/{codex,claude,antigravity}.ts
    │   ├── runtime/runtime-manager.ts
    │   ├── auth/auth-manager.ts
    │   ├── sessions/session-manager.ts
    │   ├── models/model-registry.ts
    │   ├── context/context-manager.ts
    │   ├── permissions/permission-manager.ts
    │   └── prompts/latex-instructions.ts
    │
    └── Easy LaTeX MCP Server (src/mcp/)
        ├── server.ts + tool-registry.ts
        ├── transport/local-http-transport.ts (127.0.0.1 Streamable HTTP + Bearer token)
        └── tools/{editor,compiler,diagnostics,pdf,bibliography}/
```

Monorepo workspace packages:
- `packages/shared-types`: Cross-layer TypeScript contracts shared across desktop, api, and latex packages.
- `packages/latex`: Pure LaTeX parsing, log diagnostics, SyncTeX parsing, Visual Mode AST/serialization, unified diff generation, and reference analysis.
- `apps/api`: Optional account/cloud service endpoints (unchanged).
- `apps/desktop`: The Electron desktop application.

---

## 2. Dependency Boundaries

Automated tests in `apps/desktop/test/ArchitectureAndSecurity.spec.ts` enforce:

1. **`src/renderer/`** MUST NEVER import `node:*`, `electron`, `src/main/`, `src/ai/`, or `src/mcp/`. All host capabilities are accessed strictly through typed `window.desktop` bridges exposed by `src/preload/`.
2. **`src/shared/`** and **`packages/shared-types/`** MUST NEVER import `electron`, `src/main/`, `src/renderer/`, or `src/ai/providers/`.
3. **Application core (`src/ai/core/agent-manager.ts` and `src/main/`)** depends on the unified `AgentProvider` contract, not on raw ACP transport internals.
4. **No parallel legacy AI stack**: The old custom ReAct/Gateway agent loop (`src/main/services/ai/`) has been completely removed.

---

## 3. File Synchronization & Editor Buffer Integrity

Because ACP agents edit project files directly on disk using native workspace tools, Easy LaTeX maintains a deterministic sync loop:

1. **Chokidar File Watcher (`src/main/services/watcher/FileWatcher.ts`)**:
   - Watches the canonicalized (`realpathSync`) project directory with `awaitWriteFinish` stabilization so atomic writes (temp file + rename) do not emit truncated reads.
   - Ignores build/system directories (`.git`, `node_modules`, `.easy-latex`, `out`, `build`) and LaTeX auxiliary artifacts (`.aux`, `.log`, `.fls`, `.fdb_latexmk`, `.synctex.gz`, `.toc`, `.bbl`, `.blg`, etc.).
   - Batches bursts of rapid filesystem events (`140ms` debounce window) into a single `FileChangeEvent` with `changes[]` and `source` (`"external" | "agent" | "editor"`).
   - Suppresses editor self-write echoes via `markEditorWrite()` (`1200ms` suppression window) so saving followed immediately by typing or Undo never triggers a false conflict.
2. **Renderer Buffer & Conflict Protection (`src/renderer/hooks/useWorkspaceController.ts`)**:
   - **Clean editor buffer**: Reloads silently from disk and marks the PDF preview stale.
   - **Dirty (unsaved) editor buffer**: **Never** overwrites unsaved user edits. Sets `saveState = "conflict"`, preserves the unsaved buffer intact, and presents a conflict banner with three explicit user choices:
     - **Keep Mine**: Acknowledges the new disk mtime while keeping unsaved editor content ready to save.
     - **Reload Disk**: Replaces editor content with the on-disk version.
     - **Merge**: Inserts standard conflict markers (`<<<<<<< Editor (unsaved)` / `=======` / `>>>>>>> Disk`) so the user can merge manually.
3. **Live Editor State Mirror (`src/main/services/project/EditorStateService.ts`)**:
   - The renderer debounces lightweight snapshots (`activeDocument` including dirty buffer, cursor line/column, selection, current PDF page & page count) over `editor:sync-state` so MCP tools can inspect unsaved edits and editor state in real time.

---

## 4. Checkpoint & Diff System for External Disk Edits

`src/main/services/checkpoint/CheckpointService.ts` provides Cursor-style Review / Accept / Revert safety without touching user Git history (never runs `git reset --hard`, `git clean`, or `git checkout`):

1. **Pre-turn Snapshot**: Before an agent turn starts, captures SHA-256 hashes and content-addressed blobs of workspace files (respecting ignore rules and binary/size limits).
2. **Post-turn Diff**: After the turn ends (or cancels), rescans the workspace, detects created, modified, deleted, and content-matched renamed files, generates unified diffs (`@easy-latex/latex`), and persists checkpoint metadata and pre/post turn content snapshots directly in SQLite (`checkpoints` table).
3. **Safe Revert with Conflict Detection & 3-Way Merge**:
   - If disk contents still match the post-turn agent revision -> restores pre-turn contents cleanly.
   - If the user edited the file **after** the agent turn:
     - Disjoint line edits are merged via a line-level 3-way merge (`base = afterAgent`, `ours = currentDisk`, `theirs = beforeAgent`).
     - Overlapping edits throw `CheckpointConflictError` rather than silently destroying user work.
4. **Accept**: Marks a turn's checkpoint as accepted in SQLite.

---

## 5. Local Storage

| Store | Location | Purpose |
| --- | --- | --- |
| **SQLite (`node:sqlite` `DatabaseSync`)** | `userData/easy-latex.sqlite` (WAL mode, FK enforced, versioned migrations) | Projects metadata, `UnifiedConversation` & messages, per-provider `ProviderSession` mappings, model preferences, runtime inspection metadata, app settings, and turn checkpoints. |
| **OS Credential Storage (`Electron safeStorage`)** | `userData/credentials.enc.json` (encrypted blobs only) | Provider API keys (OpenAI, Anthropic, Google). Falls back to memory-only if OS keychain encryption is unavailable; never writes plaintext keys to disk. |
| **Managed Agent Runtimes** | `userData/runtimes/` | User-consented pinned npm runtimes (e.g. `@agentclientprotocol/claude-agent-acp@0.114.0`). |
| **Isolated Agent Homes** | `userData/agent-homes/<agentId>/` | App-scoped runtime home (e.g. `CODEX_HOME`) so signing in/out inside Easy LaTeX never modifies system CLI logins (`~/.codex`) or external desktop apps. |
| **Managed TeX Live Runtime** | `userData/texlive/2026/` | Compact app-managed portable TeX Live 2026 (`pdflatex`, `xelatex`, `lualatex`, `bibtex`, `biber`, `latexmk`, `tlmgr`) plus shared on-demand installed packages and remote catalog cache. |
| **Project Filesystem** | User's chosen workspace folder | Primary source of truth for `.tex`, `.bib`, images, and assets. |

Legacy workspace sessions stored in `.easy-latex/agent/sessions/*.json` are migrated non-destructively into SQLite on first access.

---

## 6. Known Limitations

- **Live LLM end-to-end verification**: Automated tests verify the real bundled `@agentclientprotocol/codex-acp` subprocess initialize handshake and process lifecycle, while authenticated LLM turns, Claude Agent ACP, and Antigravity ACP are verified with full ACP protocol test doubles until user credentials and optional external CLIs (`claude-agent-acp`, `agy`) are present on the machine.
- **Node.js dependency for JS-entrypoint ACP adapters**: Because Electron Forge sets `FuseV1Options.RunAsNode = false` for security, JS-based ACP adapters (`codex-acp`, `claude-agent-acp`) require a Node.js executable (bundled under `resources/runtime/node` if packaged for distribution, or system `node`). Native CLI binaries such as `agy` execute directly without Node.
- **App-managed local TeX Live compilation**: First-time compilation bootstraps the compact TeX Live 2026 runtime (unless pre-seeded under `resources/texlive`) and downloads any missing TeX Live packages on demand from the matching-version TeX Live repository into `userData/texlive/2026/`. Documents whose required packages are installed compile completely offline; offline builds needing additional downloads report that an internet connection is required and preserve the latest PDF preview.
