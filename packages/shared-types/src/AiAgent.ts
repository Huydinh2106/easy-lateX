import type { CompileResult } from "./CompileResult";
import type { Diagnostic } from "./Diagnostic";
import type { LatexEngine } from "./Project";

export type AiProviderKind = "gemini" | "openai-compatible";

export type AiMessageRole = "user" | "assistant" | "tool";

export type AiImageMimeType = "image/png" | "image/jpeg" | "image/webp";

export interface AiToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AiToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  thoughtSignature?: string | undefined;
}

export type AiContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: AiImageMimeType; dataBase64: string }
  | { type: "tool-call"; id: string; name: string; arguments: Record<string, unknown>; thoughtSignature?: string | undefined }
  | { type: "tool-result"; callId: string; name: string; content: string; isError?: boolean | undefined };

export interface AiLlmMessage {
  role: AiMessageRole;
  blocks: AiContentBlock[];
}

export interface AiGatewayTurnRequest {
  systemPrompt: string;
  messages: AiLlmMessage[];
  tools?: AiToolDefinition[] | undefined;
  temperature?: number | undefined;
  maxOutputTokens?: number | undefined;
  requireVision?: boolean | undefined;
}

export interface AiGatewayUsage {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  cachedTokens?: number | undefined;
}

export type AiGatewayStopReason = "end_turn" | "tool_use" | "max_tokens" | "cancelled";

export type AiErrorCode =
  | "unconfigured"
  | "unauthorized"
  | "quota_exceeded"
  | "rate_limited"
  | "provider_unavailable"
  | "invalid_request"
  | "network"
  | "cancelled"
  | "unknown";

export type AiGatewayEvent =
  | { type: "meta"; provider: string; model: string; fallbackUsed: boolean; remainingDaily?: number | undefined }
  | { type: "thinking-delta"; text: string }
  | { type: "text-delta"; text: string }
  | { type: "tool-call"; call: AiToolCall }
  | { type: "usage"; usage: AiGatewayUsage }
  | { type: "done"; stopReason: AiGatewayStopReason }
  | { type: "error"; code: AiErrorCode; message: string; retryable?: boolean | undefined; requiresSignIn?: boolean | undefined };

export type AiAgentId = "builtin" | "codex" | "claude" | "antigravity";

export type AiPermissionMode = "ask" | "agent" | "full-access";

export interface AiServiceStatus {
  available: boolean;
  tier: "account" | "guest" | "unavailable";
  guestAllowed: boolean;
  configuredProviders: string[];
  activeAgentId?: AiAgentId | undefined;
  activeModelId?: string | undefined;
  permissionMode?: AiPermissionMode | undefined;
  runtimeInstalled?: boolean | undefined;
  authenticated?: boolean | undefined;
  dailyLimit?: number | undefined;
  dailyUsed?: number | undefined;
  remainingDaily?: number | undefined;
  requiresSignIn?: boolean | undefined;
  message?: string | undefined;
}

export type AiAgentMode = "agent" | "outline" | "ask" | "full-access";

export type AiApprovalPolicy = "auto-safe" | "ask-every-edit";

export type AiProviderSource = "acp" | "gateway";

export interface AiSettings {
  approvalPolicy: AiApprovalPolicy;
  autoCompile: boolean;
  maxCompileRetries: number;
  providerSource: AiProviderSource;
  activeAgentId?: AiAgentId | undefined;
  activeModelId?: string | undefined;
  activeThinkingLevel?: string | undefined;
  permissionMode?: AiPermissionMode | undefined;
}

export interface AiSettingsUpdateInput {
  approvalPolicy?: AiApprovalPolicy | undefined;
  autoCompile?: boolean | undefined;
  maxCompileRetries?: number | undefined;
  activeAgentId?: AiAgentId | undefined;
  activeModelId?: string | undefined;
  activeThinkingLevel?: string | undefined;
  permissionMode?: AiPermissionMode | undefined;
  fullAccessAcknowledged?: boolean | undefined;
}

export type AiOutlineSectionLevel = "chapter" | "section" | "subsection";

export interface AiOutlineSection {
  id: string;
  level: AiOutlineSectionLevel;
  title: string;
  notes?: string | undefined;
}

export interface AiOutlineProposal {
  id: string;
  runId: string;
  sessionId: string;
  messageId: string;
  title: string;
  summary?: string | undefined;
  compilerEngine?: LatexEngine | undefined;
  targetFiles?: string[] | undefined;
  sections: AiOutlineSection[];
  status: "pending" | "approved" | "rejected";
  userNote?: string | undefined;
}

export interface AiOutlineDecisionInput {
  outlineId: string;
  approved: boolean;
  title?: string | undefined;
  summary?: string | undefined;
  compilerEngine?: LatexEngine | undefined;
  targetFiles?: string[] | undefined;
  sections?: AiOutlineSection[] | undefined;
  userNote?: string | undefined;
}

export interface AiSelectionContext {
  path: string;
  startLine: number;
  endLine: number;
  text: string;
  sourceMode?: "code" | "visual" | undefined;
  label?: string | undefined;
}

export interface AiPdfSelectionContext {
  text: string;
  page: number;
  endPage: number;
  /** Approximate source location from SyncTeX, when available. */
  source?: { path: string; startLine: number; endLine: number } | undefined;
}

export interface AiAttachedFileContext {
  path: string;
  kind?: "file" | "directory" | undefined;
  content?: string | undefined;
}

export interface AiMessageAttachment {
  id: string;
  name: string;
  mimeType: string;
  kind: "image" | "file";
  size: number;
  /** Base64 image data (without data: URL prefix) for image attachments (`image/png`, `image/jpeg`, `image/webp`). */
  dataBase64?: string | undefined;
  /** Extracted UTF-8 text content for text/LaTeX/code/data/PDF file attachments. */
  textContent?: string | undefined;
}

export interface AiCompileToolInfo {
  success: boolean;
  cancelled: boolean;
  engine: LatexEngine;
  rootDocument: string;
  duration: number;
  errorCount: number;
  warningCount: number;
  attempt: number;
  maxRetries: number;
  pdfUrl?: string | undefined;
  diagnostics?: Diagnostic[] | undefined;
}

export type AiDiffLineType = "context" | "add" | "remove";

export interface AiDiffLine {
  type: AiDiffLineType;
  content: string;
  oldLineNumber?: number | undefined;
  newLineNumber?: number | undefined;
}

export interface AiDiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: AiDiffLine[];
}

export type AiFileChangeKind = "created" | "modified" | "deleted" | "renamed";

export interface AiFileDiff {
  path: string;
  kind: AiFileChangeKind;
  oldPath?: string | undefined;
  addedLines: number;
  removedLines: number;
  hunks: AiDiffHunk[];
  truncated?: boolean | undefined;
}

export type AiToolCallStatus =
  | "running"
  | "awaiting-approval"
  | "completed"
  | "rejected"
  | "error";

export interface AiToolCallRecord {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: AiToolCallStatus;
  summary: string;
  targetPath?: string | undefined;
  targetLine?: number | undefined;
  addedLines?: number | undefined;
  removedLines?: number | undefined;
  diff?: AiFileDiff | undefined;
  warnings?: string[] | undefined;
  errorMessage?: string | undefined;
  compile?: AiCompileToolInfo | undefined;
}

export type AiApprovalKind = "delete-path" | "large-overwrite" | "edit-approval";

export interface AiApprovalReference {
  file: string;
  line: number;
  command: string;
  target: string;
}

export interface AiPermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export interface AiPlanEntry {
  id?: string | undefined;
  content: string;
  status: "pending" | "in_progress" | "completed";
  priority?: "high" | "medium" | "low" | undefined;
}

export interface AiApprovalRequest {
  id: string;
  runId: string;
  sessionId: string;
  messageId: string;
  toolCallId: string;
  toolName: string;
  kind: AiApprovalKind;
  title: string;
  description: string;
  targetPath: string;
  isDirectory?: boolean | undefined;
  affectedFileCount?: number | undefined;
  isRootDocument?: boolean | undefined;
  references?: AiApprovalReference[] | undefined;
  diff?: AiFileDiff | undefined;
  permissionOptions?: AiPermissionOption[] | undefined;
  status: "pending" | "approved" | "rejected";
}

export interface AiApprovalDecisionInput {
  approvalId: string;
  approved: boolean;
  optionId?: string | undefined;
  reason?: string | undefined;
}

export interface AiCheckpointChange {
  path: string;
  kind: AiFileChangeKind;
  oldPath?: string | undefined;
  addedLines: number;
  removedLines: number;
  diff?: AiFileDiff | undefined;
}

export interface AiTurnCheckpoint {
  turnId: string;
  createdAt: string;
  changes: AiCheckpointChange[];
  revertedAt?: string | undefined;
  configChanged?: boolean | undefined;
}

export interface AiRollbackResult {
  turnId: string;
  restoredPaths: string[];
  removedPaths: string[];
  rootDocument?: string | undefined;
  compilerEngine?: LatexEngine | undefined;
}

export interface AiFileMutation {
  path: string;
  kind: AiFileChangeKind;
  oldPath?: string | undefined;
  content?: string | undefined;
  modifiedAt?: number | undefined;
  size?: number | undefined;
}

export interface AiProjectConfigMutation {
  rootDocument?: string | undefined;
  compilerEngine?: LatexEngine | undefined;
}

export interface AiChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  thinking?: string | undefined;
  createdAt: string;
  durationMs?: number | undefined;
  status?: "streaming" | "completed" | "cancelled" | "error" | undefined;
  providerLabel?: string | undefined;
  agentId?: AiAgentId | undefined;
  modelId?: string | undefined;
  errorCode?: AiErrorCode | undefined;
  errorMessage?: string | undefined;
  requiresSignIn?: boolean | undefined;
  toolCalls?: AiToolCallRecord[] | undefined;
  approvals?: AiApprovalRequest[] | undefined;
  plan?: AiPlanEntry[] | undefined;
  outline?: AiOutlineProposal | undefined;
  checkpoint?: AiTurnCheckpoint | undefined;
  compileSummary?: AiCompileToolInfo | undefined;
  attachedFiles?: string[] | undefined;
  attachments?: AiMessageAttachment[] | undefined;
  selectionLabel?: string | undefined;
}

export interface AiSessionSummary {
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
}

export interface AiSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: AiChatMessage[];
}

export interface AiContextSnapshot {
  workspaceScope: string;
  projectName?: string | undefined;
  rootDocument?: string | undefined;
  compilerEngine?: LatexEngine | undefined;
  autoCompile?: boolean | undefined;
  activeFilePath?: string | undefined;
  activeFileContent?: string | undefined;
  cursorLine?: number | undefined;
  diagnostics?: Diagnostic[] | undefined;
  projectFiles?: string[] | undefined;
  projectDirectories?: string[] | undefined;
  selection?: AiSelectionContext | undefined;
  pdfSelection?: AiPdfSelectionContext | undefined;
  attachedFiles?: AiAttachedFileContext[] | undefined;
}

export interface AiSendMessageInput {
  scope: string;
  sessionId: string;
  prompt: string;
  agentId?: AiAgentId | undefined;
  mode?: AiAgentMode | undefined;
  context?: AiContextSnapshot | undefined;
  attachments?: AiMessageAttachment[] | undefined;
}

export type AiRunEvent =
  | {
      type: "run-started";
      runId: string;
      sessionId: string;
      userMessage: AiChatMessage;
      assistantMessage: AiChatMessage;
    }
  | {
      type: "meta";
      runId: string;
      sessionId: string;
      messageId: string;
      providerLabel: string;
      remainingDaily?: number | undefined;
    }
  | {
      type: "text-delta";
      runId: string;
      sessionId: string;
      messageId: string;
      delta: string;
    }
  | {
      type: "thinking-delta";
      runId: string;
      sessionId: string;
      messageId: string;
      delta: string;
    }
  | {
      type: "plan-updated";
      runId: string;
      sessionId: string;
      messageId: string;
      plan: AiPlanEntry[];
    }
  | {
      type: "tool-call-updated";
      runId: string;
      sessionId: string;
      messageId: string;
      toolCall: AiToolCallRecord;
    }
  | {
      type: "approval-requested";
      runId: string;
      sessionId: string;
      messageId: string;
      approval: AiApprovalRequest;
    }
  | {
      type: "approval-resolved";
      runId: string;
      sessionId: string;
      messageId: string;
      approval: AiApprovalRequest;
    }
  | {
      type: "outline-proposed";
      runId: string;
      sessionId: string;
      messageId: string;
      outline: AiOutlineProposal;
    }
  | {
      type: "outline-resolved";
      runId: string;
      sessionId: string;
      messageId: string;
      outline: AiOutlineProposal;
    }
  | {
      type: "compile-completed";
      runId: string;
      sessionId: string;
      messageId: string;
      result: CompileResult;
      summary: AiCompileToolInfo;
    }
  | {
      type: "file-mutated";
      runId: string;
      sessionId: string;
      /** Preview already built from the source files in this checkpoint. */
      compiledPdfUrl?: string | undefined;
      mutation: AiFileMutation;
      projectConfig?: AiProjectConfigMutation | undefined;
    }
  | {
      type: "checkpoint-updated";
      runId: string;
      sessionId: string;
      messageId: string;
      checkpoint: AiTurnCheckpoint;
    }
  | {
      type: "checkpoint-reverted";
      sessionId?: string | undefined;
      messageId?: string | undefined;
      turnId: string;
      result: AiRollbackResult;
    }
  | {
      type: "run-completed";
      runId: string;
      sessionId: string;
      message: AiChatMessage;
      sessionTitle: string;
      remainingDaily?: number | undefined;
    }
  | {
      type: "run-cancelled";
      runId: string;
      sessionId: string;
      message: AiChatMessage;
    }
  | {
      type: "run-error";
      runId: string;
      sessionId: string;
      message: AiChatMessage;
      code: AiErrorCode;
      error: string;
      requiresSignIn?: boolean | undefined;
    };

export interface AiAgentRuntimeSummary {
  agentId: AiAgentId;
  state: "installed" | "not-installed" | "incompatible" | "installing" | "running" | "error";
  installed: boolean;
  bundled: boolean;
  installable: boolean;
  pinnedVersion: string;
  detectedVersion?: string | undefined;
  source?: "bundled" | "managed" | "system" | "none" | undefined;
  license: string;
  redistributionAllowed: boolean;
  message?: string | undefined;
}

export interface AiAgentAuthSummary {
  agentId: AiAgentId;
  state: "authenticated" | "unauthenticated" | "expired" | "unknown" | "error";
  method?: "browser" | "api-key" | "terminal" | "native" | undefined;
  accountLabel?: string | undefined;
  planLabel?: string | undefined;
  hasApiKey: boolean;
  secureStorageAvailable: boolean;
  availableMethods: Array<{
    id: string;
    name: string;
    kind: "browser" | "api-key" | "terminal" | "native";
    description?: string | undefined;
  }>;
  message?: string | undefined;
}

export interface AiAgentQuotaItem {
  id: string;
  label: string;
  group?: string | undefined;
  remainingPercent?: number | undefined;
  used?: number | undefined;
  limit?: number | undefined;
  remaining?: number | undefined;
  valueText?: string | undefined;
  resetsAt?: string | undefined;
}

export interface AiAgentQuotaSummary {
  agentId: AiAgentId;
  planLabel?: string | undefined;
  accountLabel?: string | undefined;
  items: AiAgentQuotaItem[];
  fetchedAt: string;
  note?: string | undefined;
}

export interface AiAgentCapabilitiesSummary {
  protocolVersion?: number | undefined;
  supportsStreaming: boolean;
  supportsNativeWorkspace: boolean;
  supportsMcpHttp: boolean;
  supportsMcpStdio: boolean;
  supportsSessionLoad: boolean;
  supportsSessionResume: boolean;
  supportsSessionList: boolean;
  supportsModelSelection: boolean;
  supportsThinkingLevel: boolean;
  supportsModes: boolean;
  supportsPlanUpdates: boolean;
  supportsSystemPrompt: boolean;
  supportsFullAccessMode: boolean;
  supportsBrowserAuth: boolean;
  supportsApiKeyAuth: boolean;
}

export interface AiAgentSummary {
  id: AiAgentId;
  name: string;
  vendor: "Easy LaTeX" | "OpenAI" | "Anthropic" | "Google";
  protocol: "acp" | "native";
  description: string;
  pinnedVersion: string;
  runtime: AiAgentRuntimeSummary;
  auth: AiAgentAuthSummary;
  capabilities: AiAgentCapabilitiesSummary;
}

export interface AiAgentModelOption {
  id: string;
  name: string;
  description?: string | undefined;
  group?: string | undefined;
  isCurrent?: boolean | undefined;
}

export interface AiAgentConfigSelectOption {
  value: string;
  name: string;
  description?: string | undefined;
  group?: string | undefined;
}

export interface AiAgentConfigOption {
  id: string;
  name: string;
  description?: string | undefined;
  category?: string | undefined;
  type: "select" | "boolean";
  currentValue: string | boolean;
  options?: AiAgentConfigSelectOption[] | undefined;
}

export interface AiAgentModelDiscovery {
  agentId: AiAgentId;
  supported: boolean;
  models: AiAgentModelOption[];
  currentModelId?: string | undefined;
  thinkingLevels: AiAgentConfigSelectOption[];
  currentThinkingLevel?: string | undefined;
  configOptions: AiAgentConfigOption[];
  message?: string | undefined;
}

export interface AiCheckpointAcceptResult {
  turnId: string;
  acceptedAt: string;
}

export interface AiDesktopApi {
  status(): Promise<AiServiceStatus>;
  listAgents?(): Promise<AiAgentSummary[]>;
  checkRuntime?(agentId: AiAgentId): Promise<AiAgentRuntimeSummary>;
  installRuntime?(agentId: AiAgentId, userConsented: boolean): Promise<AiAgentRuntimeSummary>;
  getAuthStatus?(agentId: AiAgentId): Promise<AiAgentAuthSummary>;
  getAgentQuotas?(options?: { force?: boolean | undefined }): Promise<Partial<Record<AiAgentId, AiAgentQuotaSummary>>>;
  loginAgent?(agentId: AiAgentId, methodId?: string): Promise<{ authenticated: boolean; status: AiAgentAuthSummary; message?: string | undefined }>;
  setAgentApiKey?(agentId: AiAgentId, apiKey: string | null): Promise<AiAgentAuthSummary>;
  logoutAgent?(agentId: AiAgentId): Promise<AiAgentAuthSummary>;
  listModels?(agentId: AiAgentId): Promise<AiAgentModelDiscovery>;
  selectModel?(agentId: AiAgentId, modelId: string, thinkingLevel?: string): Promise<AiAgentModelDiscovery>;
  setConfigOption?(agentId: AiAgentId, configId: string, value: string | boolean): Promise<AiAgentConfigOption[]>;
  setPermissionMode?(mode: AiPermissionMode, options?: { agentId?: AiAgentId | undefined; fullAccessAcknowledged?: boolean | undefined }): Promise<AiPermissionMode>;
  getSettings(): Promise<AiSettings>;
  updateSettings(input: AiSettingsUpdateInput): Promise<AiSettings>;
  listSessions(scope: string): Promise<AiSessionSummary[]>;
  getSession(scope: string, sessionId: string): Promise<AiSession | null>;
  createSession(scope: string): Promise<AiSession>;
  deleteSession(scope: string, sessionId: string): Promise<void>;
  sendMessage(input: AiSendMessageInput): Promise<{ runId: string }>;
  cancelRun(runId?: string): Promise<boolean>;
  resolveApproval(input: AiApprovalDecisionInput): Promise<boolean>;
  resolveOutline(input: AiOutlineDecisionInput): Promise<boolean>;
  revertCheckpoint(scope: string, turnId: string, sessionId?: string, messageId?: string): Promise<AiRollbackResult>;
  acceptCheckpoint?(scope: string, turnId: string): Promise<AiCheckpointAcceptResult>;
  onEvent(callback: (event: AiRunEvent) => void): () => void;
}
