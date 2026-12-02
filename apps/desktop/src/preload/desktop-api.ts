import { ipcRenderer, webUtils } from "electron";
import type { AiRunEvent, CompileEvent, CompileOptions, DesktopApi, FileChangeEvent } from "@easy-latex/shared-types";

const channels = {
  projectOpen: "project:open",
  projectCreate: "project:create",
  projectChooseProjectsDirectory: "project:choose-projects-directory",
  projectOpenRecent: "project:open-recent",
  projectRecent: "project:recent",
  projectForgetRecent: "project:forget-recent",
  projectCurrent: "project:current",
  projectSetRoot: "project:set-root",
  projectSaveCover: "project:save-cover",
  projectCachedPdfForCover: "project:cached-pdf-for-cover",
  fileList: "file:list",
  fileRead: "file:read",
  fileWrite: "file:write",
  fileCreate: "file:create",
  fileCreateDirectory: "file:create-directory",
  fileMove: "file:move",
  fileRemove: "file:remove",
  fileImportFiles: "file:import-files",
  fileImportFolder: "file:import-folder",
  fileImportDropped: "file:import-dropped",
  fileChanged: "file:changed",
  compilerBuild: "compiler:build",
  compilerCached: "compiler:cached",
  compilerCancel: "compiler:cancel",
  compilerEvent: "compiler:event",
  formulaRecognize: "formula:recognize",
  visualReadImage: "visual:read-image",
  visualPreviewTikz: "visual:preview-tikz",
  synctexForward: "synctex:forward",
  synctexInverse: "synctex:inverse",
  gitStatus: "git:status",
  aiStatus: "ai:status",
  aiSettingsGet: "ai:settings-get",
  aiSettingsUpdate: "ai:settings-update",
  aiSessionList: "ai:session-list",
  aiSessionGet: "ai:session-get",
  aiSessionCreate: "ai:session-create",
  aiSessionDelete: "ai:session-delete",
  aiSend: "ai:send",
  aiCancel: "ai:cancel",
  aiApprovalResolve: "ai:approval-resolve",
  aiOutlineResolve: "ai:outline-resolve",
  aiCheckpointRevert: "ai:checkpoint-revert",
  aiEvent: "ai:event",
  settingsAll: "settings:all",
  settingsGet: "settings:get",
  settingsSet: "settings:set"
} as const;

export const desktopApi: DesktopApi = {
  auth: {
    state: () => ipcRenderer.invoke("account:action", "state"),
    configure: url => ipcRenderer.invoke('account:action', 'configure', url),
    signIn: input => ipcRenderer.invoke("account:action", "signIn", input),
    signInWithGoogle: () => ipcRenderer.invoke("account:action", "signInWithGoogle"),
    signUp: input => ipcRenderer.invoke("account:action", "signUp", input),
    resetPassword: email => ipcRenderer.invoke("account:action", "resetPassword", email),
    updatePassword: password => ipcRenderer.invoke("account:action", "updatePassword", password),
    cancel: () => ipcRenderer.invoke("account:action", "cancel"),
    signOut: () => ipcRenderer.invoke("account:action", "signOut")
  },
  project: {
    open: () => ipcRenderer.invoke(channels.projectOpen),
    create: (name) => ipcRenderer.invoke(channels.projectCreate, name),
    chooseProjectsDirectory: () => ipcRenderer.invoke(channels.projectChooseProjectsDirectory),
    openRecent: (workspacePath) => ipcRenderer.invoke(channels.projectOpenRecent, workspacePath),
    recent: () => ipcRenderer.invoke(channels.projectRecent),
    forgetRecent: (workspacePath) => ipcRenderer.invoke(channels.projectForgetRecent, workspacePath),
    current: () => ipcRenderer.invoke(channels.projectCurrent),
    setRoot: (rootDocument) => ipcRenderer.invoke(channels.projectSetRoot, rootDocument),
    saveCover: (input) => ipcRenderer.invoke(channels.projectSaveCover, input),
    cachedPdfForCover: (workspacePath) => ipcRenderer.invoke(channels.projectCachedPdfForCover, workspacePath)
  },
  file: {
    list: () => ipcRenderer.invoke(channels.fileList),
    read: (path) => ipcRenderer.invoke(channels.fileRead, path),
    write: (input) => ipcRenderer.invoke(channels.fileWrite, input),
    create: (path) => ipcRenderer.invoke(channels.fileCreate, path),
    createDirectory: (path) => ipcRenderer.invoke(channels.fileCreateDirectory, path),
    move: (input) => ipcRenderer.invoke(channels.fileMove, input),
    remove: (path) => ipcRenderer.invoke(channels.fileRemove, path),
    importFiles: (destinationDirectory) => ipcRenderer.invoke(channels.fileImportFiles, destinationDirectory),
    importFolder: (destinationDirectory) => ipcRenderer.invoke(channels.fileImportFolder, destinationDirectory),
    importDropped: (sourcePaths, destinationDirectory) => ipcRenderer.invoke(channels.fileImportDropped, { sourcePaths, destinationDirectory }),
    pathForDroppedFile: (file) => webUtils.getPathForFile(file),
    onChanged(callback) {
      const listener = (_event: Electron.IpcRendererEvent, value: FileChangeEvent): void => callback(value);
      ipcRenderer.on(channels.fileChanged, listener);
      return () => ipcRenderer.removeListener(channels.fileChanged, listener);
    }
  },
  compiler: {
    build: (options?: CompileOptions) => ipcRenderer.invoke(channels.compilerBuild, options),
    cached: () => ipcRenderer.invoke(channels.compilerCached),
    cancel: () => ipcRenderer.invoke(channels.compilerCancel),
    onEvent(callback) {
      const listener = (_event: Electron.IpcRendererEvent, value: CompileEvent): void => callback(value);
      ipcRenderer.on(channels.compilerEvent, listener);
      return () => ipcRenderer.removeListener(channels.compilerEvent, listener);
    }
  },
  formula: {
    recognize: pixels => ipcRenderer.invoke(channels.formulaRecognize, pixels)
  },
  visual: {
    readImage: (workspacePath, file) => ipcRenderer.invoke(channels.visualReadImage, workspacePath, file),
    previewTikz: input => ipcRenderer.invoke(channels.visualPreviewTikz, input)
  },
  synctex: {
    forward: (input) => ipcRenderer.invoke(channels.synctexForward, input),
    inverse: (input) => ipcRenderer.invoke(channels.synctexInverse, input)
  },
  git: {
    status: () => ipcRenderer.invoke(channels.gitStatus)
  },
  ai: {
    status: () => ipcRenderer.invoke(channels.aiStatus),
    getSettings: () => ipcRenderer.invoke(channels.aiSettingsGet),
    updateSettings: (input) => ipcRenderer.invoke(channels.aiSettingsUpdate, input),
    listSessions: (scope) => ipcRenderer.invoke(channels.aiSessionList, scope),
    getSession: (scope, sessionId) => ipcRenderer.invoke(channels.aiSessionGet, { scope, sessionId }),
    createSession: (scope) => ipcRenderer.invoke(channels.aiSessionCreate, scope),
    deleteSession: (scope, sessionId) => ipcRenderer.invoke(channels.aiSessionDelete, { scope, sessionId }),
    sendMessage: (input) => ipcRenderer.invoke(channels.aiSend, input),
    cancelRun: (runId) => ipcRenderer.invoke(channels.aiCancel, runId),
    resolveApproval: (input) => ipcRenderer.invoke(channels.aiApprovalResolve, input),
    resolveOutline: (input) => ipcRenderer.invoke(channels.aiOutlineResolve, input),
    revertCheckpoint: (scope, turnId, sessionId, messageId) =>
      ipcRenderer.invoke(channels.aiCheckpointRevert, {
        scope,
        turnId,
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(messageId !== undefined ? { messageId } : {})
      }),
    onEvent(callback) {
      const listener = (_event: Electron.IpcRendererEvent, value: AiRunEvent): void => callback(value);
      ipcRenderer.on(channels.aiEvent, listener);
      return () => ipcRenderer.removeListener(channels.aiEvent, listener);
    }
  },
  settings: {
    all: () => ipcRenderer.invoke(channels.settingsAll),
    get: (key) => ipcRenderer.invoke(channels.settingsGet, key),
    set: (key, value) => ipcRenderer.invoke(channels.settingsSet, key, value)
  }
};
