import type { AiFileDiff, AiTurnCheckpoint, CompileResult, Diagnostic, LatexEngine } from "@easy-latex/shared-types";

export type AgentId = "builtin" | "codex" | "claude" | "antigravity";

export type AgentProtocolKind = "acp" | "native";

export type AgentPermissionMode = "ask" | "agent" | "full-access";

export type AgentAuthMethodKind = "browser" | "api-key" | "terminal" | "native";

export interface AgentAuthMethodSummary {
  id: string;
  name: string;
  kind: AgentAuthMethodKind;
  description?: string | undefined;
  /** Additional CLI arguments advertised by an ACP `type: "terminal"` auth method. */
  args?: string[] | undefined;
  /** Additional environment variables advertised by an ACP `type: "terminal"` auth method. */
  env?: Record<string, string> | undefined;
}

export interface AgentCapabilitiesSummary {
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

export type AgentRuntimeState =
  | "installed"
  | "not-installed"
  | "incompatible"
  | "installing"
  | "running"
  | "error";

export interface AgentRuntimeInfo {
  agentId: AgentId;
  state: AgentRuntimeState;
  installed: boolean;
  bundled: boolean;
  installable: boolean;
  pinnedVersion: string;
  detectedVersion?: string | undefined;
  executablePath?: string | undefined;
  source?: "bundled" | "managed" | "system" | "none" | undefined;
  license: string;
  redistributionAllowed: boolean;
  message?: string | undefined;
}

export type AgentAuthStateKind =
  | "authenticated"
  | "unauthenticated"
  | "expired"
  | "unknown"
  | "error";

export interface AgentAuthStatus {
  agentId: AgentId;
  state: AgentAuthStateKind;
  method?: AgentAuthMethodKind | undefined;
  accountLabel?: string | undefined;
  planLabel?: string | undefined;
  hasApiKey: boolean;
  secureStorageAvailable: boolean;
  availableMethods: AgentAuthMethodSummary[];
  message?: string | undefined;
}

export interface AgentQuotaItem {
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

export interface AgentQuotaSummary {
  agentId: AgentId;
  planLabel?: string | undefined;
  accountLabel?: string | undefined;
  items: AgentQuotaItem[];
  fetchedAt: string;
  note?: string | undefined;
}

export interface AgentModelOption {
  id: string;
  name: string;
  description?: string | undefined;
  group?: string | undefined;
  isCurrent?: boolean | undefined;
}

export interface AgentConfigSelectOption {
  value: string;
  name: string;
  description?: string | undefined;
  group?: string | undefined;
}

export interface AgentConfigOption {
  id: string;
  name: string;
  description?: string | undefined;
  category?: string | undefined;
  type: "select" | "boolean";
  currentValue: string | boolean;
  options?: AgentConfigSelectOption[] | undefined;
}

export interface AgentModelDiscoveryResult {
  agentId: AgentId;
  supported: boolean;
  models: AgentModelOption[];
  currentModelId?: string | undefined;
  thinkingLevels: AgentConfigSelectOption[];
  currentThinkingLevel?: string | undefined;
  configOptions: AgentConfigOption[];
  message?: string | undefined;
}

export interface AgentPlanStep {
  id?: string | undefined;
  content: string;
  status: "pending" | "in_progress" | "completed";
  priority?: "high" | "medium" | "low" | undefined;
}

export interface AgentUsageMetrics {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  cachedTokens?: number | undefined;
  costUsd?: number | undefined;
}

export interface AgentPermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export interface AgentPermissionRequestInfo {
  requestId: string;
  runId: string;
  sessionId: string;
  messageId: string;
  toolCallId: string;
  toolName: string;
  toolKind?: string | undefined;
  title: string;
  description: string;
  targetPath?: string | undefined;
  options: AgentPermissionOption[];
  status: "pending" | "approved" | "rejected";
}

export interface AgentDefinitionSummary {
  id: AgentId;
  name: string;
  vendor: "Easy LaTeX" | "OpenAI" | "Anthropic" | "Google";
  protocol: AgentProtocolKind;
  description: string;
  pinnedVersion: string;
  runtime: AgentRuntimeInfo;
  auth: AgentAuthStatus;
  capabilities: AgentCapabilitiesSummary;
}

export interface WorkspaceCheckpointSummary extends AiTurnCheckpoint {
  agentId?: AgentId | undefined;
  acceptedAt?: string | undefined;
  conflicts?: Array<{
    path: string;
    reason: string;
  }> | undefined;
}

export interface CheckpointAcceptResult {
  turnId: string;
  acceptedAt: string;
}

export interface EditorPdfNavigationEvent {
  page: number;
}

export interface AgentCompileSummary {
  success: boolean;
  cancelled: boolean;
  engine: LatexEngine;
  rootDocument: string;
  duration: number;
  errorCount: number;
  warningCount: number;
  pdfUrl?: string | undefined;
  diagnostics?: Diagnostic[] | undefined;
  result?: CompileResult | undefined;
}

export interface AgentDiffSummary {
  files: AiFileDiff[];
}
