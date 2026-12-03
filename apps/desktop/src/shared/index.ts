export { channels, type IpcChannel } from "./constants/channels";
export {
  EDITABLE_EXTENSIONS,
  EDITABLE_FILE_PATTERN,
  IGNORED_BUILD_EXTENSIONS,
  IGNORED_DIRECTORIES,
  MAX_TEXT_FILE_BYTES,
  MAX_TREE_ENTRIES,
  PROTECTED_DIRECTORIES,
  extensionForPath,
  isEditableTextPath,
  isProtectedRelativePath
} from "./constants/files";
export {
  isSameOrDescendant,
  normalizePosixRelativePath,
  remapDescendantPath
} from "./utils/path-safety";
export type {
  EditorRuntimeSnapshot,
  EditorSelectionState,
  OpenEditorDocumentState,
  PdfViewportState
} from "./types/editor-state";
export type {
  AgentAuthMethodKind,
  AgentAuthMethodSummary,
  AgentAuthStateKind,
  AgentAuthStatus,
  AgentCapabilitiesSummary,
  AgentCompileSummary,
  AgentConfigOption,
  AgentConfigSelectOption,
  AgentDefinitionSummary,
  AgentDiffSummary,
  AgentId,
  AgentModelDiscoveryResult,
  AgentModelOption,
  AgentPermissionMode,
  AgentPermissionOption,
  AgentPermissionRequestInfo,
  AgentPlanStep,
  AgentProtocolKind,
  AgentRuntimeInfo,
  AgentRuntimeState,
  AgentUsageMetrics,
  CheckpointAcceptResult,
  EditorPdfNavigationEvent,
  WorkspaceCheckpointSummary
} from "./contracts/ai";
