import path from "node:path";
import { app, type BrowserWindow, Menu, safeStorage, session, shell } from "electron";
import { config as loadEnvironment } from "dotenv";
import { AuthManager } from "../../ai/auth/auth-manager";
import { ContextManager } from "../../ai/context/context-manager";
import { AgentManager } from "../../ai/core/agent-manager";
import { ModelRegistry } from "../../ai/models/model-registry";
import { PermissionManager } from "../../ai/permissions/permission-manager";
import { DeviceIdentity } from "../../ai/providers/native/device-identity";
import { createDefaultAgentRegistry } from "../../ai/registry/default-registry";
import { RuntimeManager } from "../../ai/runtime/runtime-manager";
import { SessionManager } from "../../ai/sessions/session-manager";
import { EasyLatexMcpServer } from "../../mcp/server";
import { createElectronJsScriptSpawner } from "../ai/createElectronJsScriptSpawner";
import { channels } from "../ipc/channels";
import { registerAccountIpc } from "../ipc/account.ipc";
import { registerAiIpc } from "../ipc/ai.ipc";
import { registerCompilerIpc } from "../ipc/compiler.ipc";
import { registerEditorIpc } from "../ipc/editor.ipc";
import { registerFileIpc } from "../ipc/file.ipc";
import { registerFormulaIpc } from "../ipc/formula.ipc";
import { registerGitIpc } from "../ipc/git.ipc";
import { registerProjectIpc } from "../ipc/project.ipc";
import { registerSettingsIpc } from "../ipc/settings.ipc";
import { registerSyncTeXIpc } from "../ipc/synctex.ipc";
import { registerVisualIpc } from "../ipc/visual.ipc";
import { hardenElectronSession } from "../security/contentSecurity";
import { assertSafeExternalUrl } from "../security/ipcGuard";
import { AccountManager } from "../services/account/AccountManager";
import { normalizeApiUrl, readReleaseApiUrl } from "../services/account/ApiConfiguration";
import { SecureSessionStorage, type Encryption } from "../services/account/SecureSessionStorage";
import { CheckpointService } from "../services/checkpoint/CheckpointService";
import { ArtifactRegistry } from "../services/compiler/ArtifactRegistry";
import { CompileManager } from "../services/compiler/CompileManager";
import { LocalTeXLiveCompiler } from "../services/compiler/LocalTeXLiveCompiler";
import { PreviewCacheManager } from "../services/compiler/PreviewCacheManager";
import { MANAGED_TEXLIVE_YEAR } from "../services/compiler/texlive/TeXLivePaths";
import { TeXLiveManager } from "../services/compiler/texlive/TeXLiveManager";
import { TikzPreviewCompiler } from "../services/compiler/TikzPreviewCompiler";
import { CredentialService } from "../services/credentials/CredentialService";
import { DatabaseService } from "../services/database/DatabaseService";
import { FileManager } from "../services/filesystem/FileManager";
import { GitManager } from "../services/git/GitManager";
import { EditorStateService } from "../services/project/EditorStateService";
import { ProjectService } from "../services/project/ProjectService";
import { SettingsManager } from "../services/settings/SettingsManager";
import { SyncTeXManager } from "../services/synctex/SyncTeXManager";
import { FileWatcher } from "../services/watcher/FileWatcher";
import { createMainWindow } from "../windows/mainWindow";
import { registerMacApplicationMenu } from "../windows/macApplicationMenu";
import { registerEasyLatexProtocol } from "./protocols";
import { removeRetiredBuiltinAiData } from "./retire-builtin-ai-sources";

export interface AppRuntimeContext {
  getMainWindow: () => BrowserWindow | null;
  openWindowIfNeeded: () => BrowserWindow;
  dispose: () => Promise<void>;
}

function createSafeStorageEncryption(): Encryption {
  return {
    available: () =>
      safeStorage.isEncryptionAvailable() &&
      (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text"),
    encrypt: (value) => safeStorage.encryptString(value),
    decrypt: (value) => safeStorage.decryptString(value)
  };
}

export async function bootstrapApplication(): Promise<AppRuntimeContext> {
  loadEnvironment({
    path: [
      path.resolve(process.cwd(), ".env.local"),
      path.resolve(process.cwd(), "../../.env.local"),
      path.resolve(process.cwd(), ".env")
    ],
    quiet: true
  });

  const userDataDir = app.getPath("userData");
  const encryption = createSafeStorageEncryption();

  // 1. Core Local Storage & Security Services
  const database = new DatabaseService(path.join(userDataDir, "easy-latex.sqlite"));
  const credentials = new CredentialService(path.join(userDataDir, "credentials.enc.json"), encryption);

  // 2. Core LaTeX & Workspace Application Services
  const files = new FileManager();
  const watcher = new FileWatcher();
  const settings = new SettingsManager(
    path.join(userDataDir, "settings.json"),
    path.join(app.getPath("documents"), "Easy LaTeX")
  );
  await settings.load();

  const previewCache = new PreviewCacheManager(path.join(userDataDir, "preview-cache"));
  const artifacts = new ArtifactRegistry(previewCache.runtimeSnapshotsDirectory());
  await artifacts.cleanupRuntimeSnapshots();

  const editorState = new EditorStateService();
  const projectService = new ProjectService(files, watcher, settings, previewCache, artifacts, database);
  const resourcesPath = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), "resources");
  const managedTeXLiveRoot =
    process.env.EASY_LATEX_TEXLIVE_ROOT?.trim() || path.join(userDataDir, "texlive", MANAGED_TEXLIVE_YEAR);
  const texLiveManager = new TeXLiveManager({
    rootDirectory: managedTeXLiveRoot,
    seedDirectory: path.join(resourcesPath, "texlive"),
    ...(process.env.EASY_LATEX_TEXLIVE_REPOSITORY?.trim()
      ? { repositoryOverride: process.env.EASY_LATEX_TEXLIVE_REPOSITORY.trim() }
      : {})
  });
  const synctex = new SyncTeXManager(projectService, files);
  const compiler = new CompileManager(
    new LocalTeXLiveCompiler(texLiveManager),
    projectService,
    files,
    settings,
    artifacts,
    synctex,
    previewCache
  );
  const tikz = new TikzPreviewCompiler(new LocalTeXLiveCompiler(texLiveManager), () => files.getWorkspaceRoot());
  const git = new GitManager(files);
  const checkpoints = new CheckpointService(database, {
    getCompilerEngine: () => settings.get("compilerEngine"),
    setCompilerEngine: async (engine) => {
      await settings.set("compilerEngine", engine);
    }
  });

  let mainWindow: BrowserWindow | null = null;
  const getWindow = (): BrowserWindow | null => mainWindow;
  const openWindow = (): BrowserWindow => {
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
    mainWindow = createMainWindow((closedWindow) => {
      if (mainWindow === closedWindow) mainWindow = null;
    });
    return mainWindow;
  };

  const openSafeExternal = async (rawUrl: string): Promise<void> => {
    const safe = assertSafeExternalUrl(rawUrl);
    await shell.openExternal(safe.toString());
  };

  // 3. Easy LaTeX Account Service (optional cloud collaboration account)
  const initialApiUrl =
    (await settings.get("collaborationApiUrl")) ||
    process.env.EASY_LATEX_API_URL ||
    (await readReleaseApiUrl(process.resourcesPath)) ||
    (!app.isPackaged ? await readReleaseApiUrl(path.join(app.getAppPath(), "resources")) : "");
  let currentApiUrl = initialApiUrl;

  const accounts = new AccountManager(
    { url: currentApiUrl },
    new SecureSessionStorage(path.join(userDataDir, "account-session.json"), encryption),
    openSafeExternal
  );
  const deviceIdentity = new DeviceIdentity(path.join(userDataDir, "ai-device.json"));

  const permissionManager = new PermissionManager();

  // 4. Easy LaTeX Specialized MCP Server (Editor, Compiler, Diagnostics, PDF, Bibliography)
  const mcpServer = new EasyLatexMcpServer({
    files,
    project: projectService,
    settings,
    compiler,
    editorState,
    synctex,
    getPermissionMode: () => permissionManager.getMode()
  });

  // 5. Local-First Multi-Agent Subsystem (Built-in Easy LaTeX AI + ACP Agents)
  const agentRegistry = createDefaultAgentRegistry();
  const runtimeManager = new RuntimeManager({
    managedRuntimesDir: path.join(userDataDir, "runtimes"),
    agentHomesDir: path.join(userDataDir, "agent-homes"),
    database,
    resourcesPath,
    spawnJsScript: createElectronJsScriptSpawner()
  });
  const authManager = new AuthManager({
    registry: agentRegistry,
    credentials,
    openExternalUrl: openSafeExternal
  });
  await removeRetiredBuiltinAiData(userDataDir, authManager).catch(() => {
    console.warn("Could not remove some retired built-in AI settings or credentials.");
  });
  const sessionManager = new SessionManager(database);
  const modelRegistry = new ModelRegistry(database);
  const contextManager = new ContextManager();

  const agentManager = new AgentManager({
    registry: agentRegistry,
    runtime: runtimeManager,
    auth: authManager,
    sessions: sessionManager,
    models: modelRegistry,
    context: contextManager,
    permissions: permissionManager,
    database,
    checkpoints,
    mcpProvider: mcpServer,
    compiler: {
      build: (options) => compiler.build(options),
      cancel: () => compiler.cancel(),
      getLastResult: () => compiler.getLastResult(),
      getEngine: () => settings.get("compilerEngine"),
      subscribeResult: (listener) => compiler.subscribeResult(listener),
      canCompile: async () => {
        const current = projectService.current();
        if (!current) return false;
        if (current.project.rootDocument) return true;
        const refreshed = await projectService.refreshFromFilesystem().catch(() => null);
        return Boolean(refreshed?.project.rootDocument);
      }
    },
    watcher,
    getWorkspaceRoot: () => projectService.current()?.project.workspacePath ?? null,
    openExternalUrl: openSafeExternal,
    builtin: {
      getGatewayApiUrl: () => process.env.EASY_LATEX_AI_API_URL?.trim() || currentApiUrl,
      getAccessToken: async () => {
        if (process.env.EASY_LATEX_AI_API_URL?.trim()) return null;
        const state = await accounts.state();
        return state.account ? accounts.accessToken() : null;
      },
      getDeviceId: () => deviceIdentity.getId(),
      workspaceHooks: {
        compileProject: () => compiler.build(),
        getLatestDiagnostics: () => {
          const last = compiler.getLastResult();
          return last ? [...last.errors, ...last.warnings] : [];
        },
        getCompilerConfig: async () => ({
          engine: await settings.get("compilerEngine"),
          autoCompile: await settings.get("autoCompile"),
          rootDocument: projectService.current()?.project.rootDocument ?? null,
          runtimeStatus: await compiler.getRuntimeStatus()
        }),
        setProjectConfig: async (patch) => {
          if (patch.rootDocument) {
            await projectService.setRoot(patch.rootDocument);
          }
          if (patch.compilerEngine) {
            await settings.set("compilerEngine", patch.compilerEngine);
          }
          if (typeof patch.autoCompile === "boolean") {
            await settings.set("autoCompile", patch.autoCompile);
          }
        }
      }
    }
  });

  // Clean up MCP session routes and provider sessions when switching or opening a new project folder.
  let lastWorkspacePath: string | null = null;
  projectService.onProjectChanged((nextProject) => {
    const nextPath = nextProject?.project.workspacePath ?? null;
    if (lastWorkspacePath !== nextPath) {
      if (lastWorkspacePath) {
        mcpServer.revokeWorkspaceSessions(lastWorkspacePath);
      }
      editorState.clear();
      void agentManager.onProjectClosed().catch(() => undefined);
    }
    lastWorkspacePath = nextPath;
  });

  // 6. Register Modular Typed IPC Handlers
  registerAccountIpc(accounts, getWindow, async (value) => {
    const url = normalizeApiUrl(value);
    if ((await accounts.state()).account) throw new Error("Sign out before changing the server");
    await accounts.cancel();
    await settings.set("collaborationApiUrl", url);
    currentApiUrl = url;
    await accounts.configure(url);
  });
  registerAiIpc(agentManager, getWindow);
  registerEditorIpc(editorState, getWindow);
  registerProjectIpc(projectService, getWindow);
  registerFileIpc(files, projectService, getWindow, watcher);
  registerCompilerIpc(compiler, getWindow);
  registerFormulaIpc(path.join(userDataDir, "formula-models"), getWindow);
  registerVisualIpc(files, tikz, getWindow);
  registerSyncTeXIpc(synctex, getWindow);
  registerGitIpc(git, getWindow);
  registerSettingsIpc(settings, getWindow);

  // 7. Forward Main -> Renderer Events
  watcher.subscribe((event) => {
    if (event.kind === "created" || event.kind === "deleted" || event.kind === "rescan") {
      void projectService.refreshFromFilesystem().catch(() => undefined);
    }
    mainWindow?.webContents.send(channels.fileChanged, event);
  });
  compiler.subscribe((event) => mainWindow?.webContents.send(channels.compilerEvent, event));
  settings.subscribe((next) => mainWindow?.webContents.send(channels.settingsChanged, next));
  agentManager.subscribe((event) => mainWindow?.webContents.send(channels.aiEvent, event));

  registerEasyLatexProtocol(artifacts, previewCache);
  hardenElectronSession(session.defaultSession);

  if (process.platform === "darwin") registerMacApplicationMenu(getWindow);
  else Menu.setApplicationMenu(null);

  openWindow();

  return {
    getMainWindow: getWindow,
    openWindowIfNeeded: openWindow,
    async dispose(): Promise<void> {
      await agentManager.dispose().catch(() => undefined);
      await mcpServer.stop().catch(() => undefined);
      await watcher.close().catch(() => undefined);
      await compiler.cancel().catch(() => undefined);
      await tikz.close().catch(() => undefined);
      await accounts.cancel().catch(() => undefined);
      await artifacts.cleanupRuntimeSnapshots().catch(() => undefined);
      database.close();
    }
  };
}
