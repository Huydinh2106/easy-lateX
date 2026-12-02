import path from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, Menu, net, protocol, session, safeStorage, shell } from "electron";
import { config as loadEnvironment } from "dotenv";
import { AccountManager } from "./services/account/AccountManager";
import { SecureSessionStorage } from "./services/account/SecureSessionStorage";
import { normalizeApiUrl, readReleaseApiUrl } from './services/account/ApiConfiguration';
import { AgentOrchestrator } from "./services/ai/AgentOrchestrator";
import { AiConfigService } from "./services/ai/AiConfigService";
import { CheckpointManager } from "./services/ai/CheckpointManager";
import { DeviceIdentity } from "./services/ai/DeviceIdentity";
import { DirectLlmProvider } from "./services/ai/DirectLlmProvider";
import { GatewayLlmProvider } from "./services/ai/GatewayLlmProvider";
import { SessionStore } from "./services/ai/SessionStore";
import { LatexToolRegistry } from "./services/ai/tools/LatexToolRegistry";
import { LocalWorkspaceAdapter } from "./services/ai/tools/WorkspaceAdapter";
import { registerAccountIpc } from "./ipc/account.ipc";
import { registerAiIpc } from "./ipc/ai.ipc";
import { channels } from "./ipc/channels";
import { registerCompilerIpc } from "./ipc/compiler.ipc";
import { registerFileIpc } from "./ipc/file.ipc";
import { registerFormulaIpc } from "./ipc/formula.ipc";
import { registerGitIpc } from "./ipc/git.ipc";
import { registerProjectIpc } from "./ipc/project.ipc";
import { registerSettingsIpc } from "./ipc/settings.ipc";
import { registerSyncTeXIpc } from "./ipc/synctex.ipc";
import { registerVisualIpc } from "./ipc/visual.ipc";
import { registerMacApplicationMenu } from "./macApplicationMenu";
import { ArtifactRegistry } from "./services/compiler/ArtifactRegistry";
import { CompileManager } from "./services/compiler/CompileManager";
import { DEFAULT_COMPILER_IMAGE, DockerLatexCompiler } from "./services/compiler/DockerLatexCompiler";
import { PreviewCacheManager } from "./services/compiler/PreviewCacheManager";
import { TikzPreviewCompiler } from "./services/compiler/TikzPreviewCompiler";
import { FileManager } from "./services/filesystem/FileManager";
import { FileWatcher } from "./services/filesystem/FileWatcher";
import { GitManager } from "./services/git/GitManager";
import { SettingsManager } from "./services/settings/SettingsManager";
import { SyncTeXManager } from "./services/synctex/SyncTeXManager";
import { WorkspaceManager } from "./services/workspace/WorkspaceManager";

protocol.registerSchemesAsPrivileged([
  { scheme: "easy-latex", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);
app.enableSandbox();

let mainWindow: BrowserWindow | null = null;
let watcher: FileWatcher | null = null;
let compiler: CompileManager | null = null;
let tikz: TikzPreviewCompiler | null = null;
let accounts: AccountManager | null = null;
let aiChat: AgentOrchestrator | null = null;
let artifacts: ArtifactRegistry | null = null;

function createWindow(): BrowserWindow {
  const icon = path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), "resources"), "app-icon.png");
  app.dock?.setIcon(icon);
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: "#fafafa",
    icon,
    title: "Easy LaTeX",
    titleBarStyle: "hidden",
    titleBarOverlay: process.platform === "darwin" ? true : {
      color: "#00000000",
      symbolColor: "#525252",
      height: 44
    },
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 16, y: 16 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    if (url !== window.webContents.getURL()) event.preventDefault();
  });
  window.once("ready-to-show", () => window.show());
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    void window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    void window.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
  }
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });
  return window;
}

async function bootstrap(): Promise<void> {
  loadEnvironment({ path: [path.resolve(process.cwd(), ".env.local"), path.resolve(process.cwd(), "../../.env.local"), path.resolve(process.cwd(), ".env")], quiet: true });
  const files = new FileManager();
  watcher = new FileWatcher();
  const settings = new SettingsManager(
    path.join(app.getPath("userData"), "settings.json"),
    path.join(app.getPath("documents"), "Easy LaTeX")
  );
  await settings.load();
  const previewCache = new PreviewCacheManager(path.join(app.getPath("userData"), "preview-cache"));
  artifacts = new ArtifactRegistry(previewCache.runtimeSnapshotsDirectory());
  await artifacts.cleanupRuntimeSnapshots();
  const workspace = new WorkspaceManager(files, watcher, settings, previewCache, artifacts);
  const compilerImage = process.env.EASY_LATEX_DOCKER_IMAGE?.trim() || DEFAULT_COMPILER_IMAGE;
  const synctex = new SyncTeXManager(workspace, files);
  compiler = new CompileManager(new DockerLatexCompiler(compilerImage), workspace, files, settings, artifacts, synctex, previewCache);
  tikz = new TikzPreviewCompiler(new DockerLatexCompiler(compilerImage), () => files.getWorkspaceRoot());
  const git = new GitManager(files);
  const getWindow = (): BrowserWindow | null => mainWindow;
  const apiUrl = await settings.get('collaborationApiUrl')
    || process.env.EASY_LATEX_API_URL
    || await readReleaseApiUrl(process.resourcesPath)
    || (!app.isPackaged ? await readReleaseApiUrl(path.join(app.getAppPath(), 'resources')) : '');

  accounts = new AccountManager({url:apiUrl},
    new SecureSessionStorage(path.join(app.getPath("userData"),"account-session.json"), {
      available: () => safeStorage.isEncryptionAvailable() && (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text"),
      encrypt: value => safeStorage.encryptString(value), decrypt: value => safeStorage.decryptString(value)
    }), async url => { await shell.openExternal(url); });
  const aiApiUrl = process.env.EASY_LATEX_AI_API_URL?.trim() || apiUrl;
  const usesCustomAiOverride = Boolean(process.env.EASY_LATEX_AI_API_URL?.trim());
  const aiSecrets = new SecureSessionStorage(path.join(app.getPath("userData"), "ai-secrets.json"), {
    available: () => safeStorage.isEncryptionAvailable() && (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text"),
    encrypt: value => safeStorage.encryptString(value),
    decrypt: value => safeStorage.decryptString(value)
  });
  const aiConfig = new AiConfigService(path.join(app.getPath("userData"), "ai-config.json"), aiSecrets);
  const aiDirectProvider = new DirectLlmProvider(aiConfig);
  const aiWorkspaceAdapter = new LocalWorkspaceAdapter(files, workspace, settings, compiler);
  const aiCheckpoints = new CheckpointManager(aiWorkspaceAdapter);
  const aiTools = new LatexToolRegistry(aiWorkspaceAdapter);
  aiChat = new AgentOrchestrator({
    gateway: new GatewayLlmProvider(
      aiApiUrl,
      {
        getAccessToken: async () => {
          if (usesCustomAiOverride || !accounts) return null;
          const state = await accounts.state();
          if (!state.account) return null;
          return accounts.accessToken();
        }
      },
      new DeviceIdentity(path.join(app.getPath("userData"), "ai-device.json"))
    ),
    directProvider: aiDirectProvider,
    config: aiConfig,
    sessions: new SessionStore(path.join(app.getPath("userData"), "ai-sessions"), files),
    adapter: aiWorkspaceAdapter,
    tools: aiTools,
    checkpoints: aiCheckpoints
  });
  registerAccountIpc(accounts, getWindow, async value=>{
    const url=normalizeApiUrl(value);
    if((await accounts!.state()).account)throw new Error('Sign out before changing the server');
    await accounts!.cancel();
    await settings.set('collaborationApiUrl',url);
    await accounts!.configure(url);
    if (!usesCustomAiOverride) aiChat?.configure(url);
  });
  registerAiIpc(aiChat, getWindow);
  registerProjectIpc(workspace, getWindow);
  registerFileIpc(files, workspace, getWindow);
  registerCompilerIpc(compiler, getWindow);
  registerFormulaIpc(path.join(app.getPath("userData"), "formula-models"), getWindow);
  registerVisualIpc(files, tikz, getWindow);
  registerSyncTeXIpc(synctex, getWindow);
  registerGitIpc(git, getWindow);
  registerSettingsIpc(settings, getWindow);

  watcher.subscribe((event) => mainWindow?.webContents.send(channels.fileChanged, event));
  compiler.subscribe((event) => mainWindow?.webContents.send(channels.compilerEvent, event));
  aiChat.subscribe((event) => mainWindow?.webContents.send(channels.aiEvent, event));

  protocol.handle("easy-latex", async (request) => {
    const artifact = artifacts?.resolve(request.url) ?? await previewCache.resolveCoverUrl(request.url);
    if (!artifact) return new Response("Not found", { status: 404 });
    return net.fetch(pathToFileURL(artifact).toString());
  });

  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  if (process.platform === "darwin") registerMacApplicationMenu(getWindow);
  else Menu.setApplicationMenu(null);
  mainWindow = createWindow();
}

void app.whenReady().then(async () => {
  await bootstrap();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
  });
});

app.on("before-quit", () => {
  watcher?.stop();
  void compiler?.cancel();
  void tikz?.close();
  void accounts?.cancel();
  aiChat?.dispose();
  void artifacts?.cleanupRuntimeSnapshots();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
