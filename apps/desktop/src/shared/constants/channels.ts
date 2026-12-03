export const channels = {
  // Project lifecycle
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

  // Filesystem & watcher
  fileList: "file:list",
  fileRead: "file:read",
  fileReadImage: "file:read-image",
  fileWrite: "file:write",
  fileCreate: "file:create",
  fileCreateDirectory: "file:create-directory",
  fileMove: "file:move",
  fileRemove: "file:remove",
  fileImportFiles: "file:import-files",
  fileImportFolder: "file:import-folder",
  fileImportDropped: "file:import-dropped",
  fileChanged: "file:changed",

  // LaTeX compiler
  compilerBuild: "compiler:build",
  compilerCached: "compiler:cached",
  compilerCancel: "compiler:cancel",
  compilerEvent: "compiler:event",

  // Editor & preview utilities
  formulaRecognize: "formula:recognize",
  visualReadImage: "visual:read-image",
  visualReadPdf: "visual:read-pdf",
  visualPreviewTikz: "visual:preview-tikz",
  synctexForward: "synctex:forward",
  synctexInverse: "synctex:inverse",
  gitStatus: "git:status",
  editorSyncState: "editor:sync-state",
  editorNavigatePdf: "editor:navigate-pdf",

  // Account
  accountAction: "account:action",

  // Unified AI Agent & ACP runtime
  aiStatus: "ai:status",
  aiAgentsList: "ai:agents-list",
  aiRuntimeCheck: "ai:runtime-check",
  aiRuntimeInstall: "ai:runtime-install",
  aiAuthStatus: "ai:auth-status",
  aiAgentQuotas: "ai:agent-quotas",
  aiAuthLogin: "ai:auth-login",
  aiAuthSetApiKey: "ai:auth-set-api-key",
  aiAuthLogout: "ai:auth-logout",
  aiModelsList: "ai:models-list",
  aiModelSelect: "ai:model-select",
  aiConfigSet: "ai:config-set",
  aiModeSet: "ai:mode-set",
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
  aiCheckpointAccept: "ai:checkpoint-accept",
  aiCheckpointList: "ai:checkpoint-list",
  aiEvent: "ai:event",

  // Settings
  settingsAll: "settings:all",
  settingsGet: "settings:get",
  settingsSet: "settings:set",
  settingsChanged: "settings:changed"
} as const;

export type IpcChannel = (typeof channels)[keyof typeof channels];
