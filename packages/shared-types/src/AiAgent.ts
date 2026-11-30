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

export interface AiServiceStatus {
  available: boolean;
  tier: "account" | "guest" | "unavailable";
  guestAllowed: boolean;
  configuredProviders: string[];
  dailyLimit?: number | undefined;
  dailyUsed?: number | undefined;
  remainingDaily?: number | undefined;
  requiresSignIn?: boolean | undefined;
  message?: string | undefined;
}

export type AiAgentMode = "agent" | "ask";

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
}

export type AiApprovalKind = "delete-path" | "large-overwrite";

export interface AiApprovalReference {
  file: string;
  line: number;
  command: string;
  target: string;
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
  status: "pending" | "approved" | "rejected";
}

export interface AiApprovalDecisionInput {
  approvalId: string;
  approved: boolean;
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
  createdAt: string;
  status?: "streaming" | "completed" | "cancelled" | "error" | undefined;
  providerLabel?: string | undefined;
  errorCode?: AiErrorCode | undefined;
  errorMessage?: string | undefined;
  requiresSignIn?: boolean | undefined;
  toolCalls?: AiToolCallRecord[] | undefined;
  approvals?: AiApprovalRequest[] | undefined;
  checkpoint?: AiTurnCheckpoint | undefined;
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
  activeFilePath?: string | undefined;
  activeFileContent?: string | undefined;
  cursorLine?: number | undefined;
  diagnostics?: Diagnostic[] | undefined;
  projectFiles?: string[] | undefined;
}

export interface AiSendMessageInput {
  scope: string;
  sessionId: string;
  prompt: string;
  mode?: AiAgentMode | undefined;
  context?: AiContextSnapshot | undefined;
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
      type: "file-mutated";
      runId: string;
      sessionId: string;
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

export interface AiDesktopApi {
  status(): Promise<AiServiceStatus>;
  listSessions(scope: string): Promise<AiSessionSummary[]>;
  getSession(scope: string, sessionId: string): Promise<AiSession | null>;
  createSession(scope: string): Promise<AiSession>;
  deleteSession(scope: string, sessionId: string): Promise<void>;
  sendMessage(input: AiSendMessageInput): Promise<{ runId: string }>;
  cancelRun(runId?: string): Promise<boolean>;
  resolveApproval(input: AiApprovalDecisionInput): Promise<boolean>;
  revertCheckpoint(scope: string, turnId: string, sessionId?: string, messageId?: string): Promise<AiRollbackResult>;
  onEvent(callback: (event: AiRunEvent) => void): () => void;
}
