import type { AiImageMimeType } from "@easy-latex/shared-types";
import type {
  AgentAuthStatus,
  AgentConfigOption,
  AgentId,
  AgentModelDiscoveryResult,
  AgentPermissionMode,
  AgentProtocolKind
} from "../../shared/contracts/ai";
import type { AgentCapabilities } from "./agent-capabilities";
import type { AgentEvent } from "./agent-events";

export interface AuthOptions {
  methodId?: string | undefined;
  apiKey?: string | undefined;
  signal?: AbortSignal | undefined;
  onAuthUrl?: ((url: string, message?: string) => Promise<void> | void) | undefined;
}

export interface AuthResult {
  authenticated: boolean;
  status: AgentAuthStatus;
  message?: string | undefined;
}

export interface McpServerConnectionSpec {
  name: string;
  transport: "http" | "stdio";
  url?: string | undefined;
  headers?: Array<{ name: string; value: string }> | undefined;
  command?: string | undefined;
  args?: string[] | undefined;
  env?: Array<{ name: string; value: string }> | undefined;
}

export interface SessionOptions {
  cwd: string;
  mcpServers?: McpServerConnectionSpec[] | undefined;
  systemInstructions?: string | undefined;
  permissionMode?: AgentPermissionMode | undefined;
  modelId?: string | undefined;
  thinkingLevel?: string | undefined;
}

export interface RestoreSessionOptions {
  sessionId: string;
  cwd: string;
  mcpServers?: McpServerConnectionSpec[] | undefined;
  permissionMode?: AgentPermissionMode | undefined;
}

export interface AgentSession {
  sessionId: string;
  agentId: AgentId;
  cwd: string;
  modeId?: string | undefined;
  availableModes?: Array<{ id: string; name: string; description?: string | undefined }> | undefined;
  configOptions: AgentConfigOption[];
}

export interface PromptResourceLink {
  uri: string;
  name: string;
  mimeType?: string | undefined;
  description?: string | undefined;
}

export interface PromptImageAttachment {
  name?: string | undefined;
  mimeType: AiImageMimeType;
  dataBase64: string;
}

export interface PromptInput {
  text: string;
  systemContextPrefix?: string | undefined;
  resourceLinks?: PromptResourceLink[] | undefined;
  images?: PromptImageAttachment[] | undefined;
  signal?: AbortSignal | undefined;
}

export interface PermissionResolution {
  outcome: "selected" | "cancelled";
  optionId?: string | undefined;
}

/**
 * Unified internal interface decoupling Easy LaTeX from any specific protocol (ACP vs Native SDK).
 * Unsupported optional features must throw `AgentUnsupportedCapabilityError` or report `supported: false`
 * rather than fabricating fake implementations.
 */
export interface AgentProvider {
  readonly agentId: AgentId;
  readonly protocol: AgentProtocolKind;

  initialize(cwd?: string): Promise<AgentCapabilities>;
  isAlive(): boolean;

  getAuthStatus(): Promise<AgentAuthStatus>;
  authenticate(options: AuthOptions): Promise<AuthResult>;
  logout?(): Promise<void>;

  listModels(sessionId?: string): Promise<AgentModelDiscoveryResult>;
  setConfigOption?(
    sessionId: string,
    configId: string,
    value: string | boolean
  ): Promise<AgentConfigOption[]>;
  setMode?(sessionId: string, modeId: string): Promise<void>;
  syncPermissionMode?(sessionId: string, permissionMode: AgentPermissionMode): Promise<string | undefined>;

  createSession(options: SessionOptions): Promise<AgentSession>;
  restoreSession?(options: RestoreSessionOptions): Promise<AgentSession>;

  prompt(sessionId: string, input: PromptInput): AsyncIterable<AgentEvent>;
  respondPermission(requestId: string, resolution: PermissionResolution): Promise<void>;

  cancel(sessionId: string): Promise<void>;
  dispose(): Promise<void>;
}
