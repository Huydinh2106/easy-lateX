import { randomUUID } from "node:crypto";
import path from "node:path";
import type {
  AiAgentMode,
  AiApprovalDecisionInput,
  AiApprovalRequest,
  AiChatMessage,
  AiCompileToolInfo,
  AiErrorCode,
  AiImageMimeType,
  AiMessageAttachment,
  AiRollbackResult,
  AiRunEvent,
  AiSendMessageInput,
  AiServiceStatus,
  AiSession,
  AiSessionSummary,
  AiSettings,
  AiSettingsUpdateInput,
  AiToolCallRecord,
  AiTurnCheckpoint,
  CompileOptions,
  CompileResult,
  LatexEngine
} from "@easy-latex/shared-types";
import type {
  AgentAuthStatus,
  AgentConfigOption,
  AgentDefinitionSummary,
  AgentId,
  AgentModelDiscoveryResult,
  AgentPermissionMode,
  AgentPlanStep,
  AgentQuotaSummary,
  AgentRuntimeInfo,
  CheckpointAcceptResult
} from "../../shared/contracts/ai";
import type { DatabaseService } from "../../main/services/database/DatabaseService";
import type { FileWatcher } from "../../main/services/watcher/FileWatcher";
import type { AuthManager } from "../auth/auth-manager";
import type { ContextManager } from "../context/context-manager";
import type { ModelRegistry } from "../models/model-registry";
import type { PermissionManager } from "../permissions/permission-manager";
import { buildTurnModeDirective } from "../prompts/latex-instructions";
import { QuotaService } from "../quota/quota-service";
import { AcpAgentProvider } from "../providers/acp/acp-provider";
import { BuiltinAgentProvider } from "../providers/native/builtin-provider";
import { BuiltinGatewayClient } from "../providers/native/gateway-client";
import type { BuiltinWorkspaceHooks } from "../providers/native/workspace-tools";
import type { AgentDefinition } from "../registry/agent-config";
import type { AgentRegistry } from "../registry/agent-registry";
import type { RuntimeManager } from "../runtime/runtime-manager";
import type { SessionManager, UnifiedConversation } from "../sessions/session-manager";
import { DEFAULT_UNINITIALIZED_CAPABILITIES, type AgentCapabilities } from "./agent-capabilities";
import { normalizeAgentError, type AgentErrorCode } from "./agent-errors";
import type { AgentEvent } from "./agent-events";
import type {
  AgentProvider,
  AuthResult,
  McpServerConnectionSpec,
  PromptImageAttachment
} from "./agent-provider";
import {
  buildCompileErrorSignature,
  buildCompileRepairPrompt,
  buildCompileToolSummary,
  computeWorkspaceFingerprint,
  hasCompileErrors
} from "./compile-repair";

export interface TurnCheckpointHandle {
  readonly turnId: string;
  finalize(): Promise<{
    checkpoint: AiTurnCheckpoint | null;
    mutatedPaths: string[];
  }>;
}

export interface CheckpointCoordinator {
  beginTurn(params: {
    turnId: string;
    workspaceRoot: string;
    conversationId: string;
    messageId: string;
    agentId: AgentId;
  }): Promise<TurnCheckpointHandle>;
  revertTurn(workspaceRoot: string, turnId: string): Promise<AiRollbackResult>;
  acceptTurn(workspaceRoot: string, turnId: string): Promise<CheckpointAcceptResult>;
}

export interface McpConnectionProvider {
  getSessionServers(workspaceRoot: string, permissionMode: AgentPermissionMode): Promise<McpServerConnectionSpec[]>;
  setPermissionMode?(permissionMode: AgentPermissionMode): void;
}

export interface AgentCompilerCoordinator {
  build(options?: CompileOptions): Promise<CompileResult>;
  cancel?(): Promise<boolean>;
  getLastResult?(): CompileResult | null;
  getEngine?(): Promise<LatexEngine> | LatexEngine;
  canCompile?(): Promise<boolean> | boolean;
  subscribeResult?(listener: (result: CompileResult) => Promise<void> | void): () => void;
}

export interface BuiltinAgentDeps {
  getGatewayApiUrl: () => string;
  getAccessToken?: (() => Promise<string | null>) | undefined;
  getDeviceId?: (() => Promise<string>) | undefined;
  workspaceHooks?: BuiltinWorkspaceHooks | undefined;
  fetchImpl?: typeof fetch | undefined;
}

export interface AgentManagerDeps {
  registry: AgentRegistry;
  runtime: RuntimeManager;
  auth: AuthManager;
  sessions: SessionManager;
  models: ModelRegistry;
  context: ContextManager;
  permissions: PermissionManager;
  database?: DatabaseService | undefined;
  checkpoints?: CheckpointCoordinator | undefined;
  mcpProvider?: McpConnectionProvider | undefined;
  compiler?: AgentCompilerCoordinator | undefined;
  /** Optional override for the maximum automatic compile-repair rounds per turn (useful for tests). */
  maxCompileRepairRounds?: number | undefined;
  watcher?: FileWatcher | undefined;
  getWorkspaceRoot: () => string | null;
  openExternalUrl?: ((url: string) => Promise<void>) | undefined;
  builtin?: BuiltinAgentDeps | undefined;
  /** Optional custom quota service (useful for tests). */
  quotas?: QuotaService | undefined;
  /** Optional provider factory override (e.g., Native Providers or test doubles). */
  providerFactory?: ((definition: AgentDefinition) => AgentProvider) | undefined;
}

interface PendingPermissionMeta {
  runId: string;
  agentId: AgentId;
  approval: AiApprovalRequest;
  allowOptionId?: string | undefined;
  rejectOptionId?: string | undefined;
}

function mapAgentErrorToLegacyCode(code: AgentErrorCode): AiErrorCode {
  switch (code) {
    case "not_installed":
    case "incompatible_runtime":
      return "unconfigured";
    case "auth_required":
    case "auth_failed":
      return "unauthorized";
    case "quota_exceeded":
      return "quota_exceeded";
    case "cancelled":
      return "cancelled";
    case "timeout":
    case "process_crashed":
      return "provider_unavailable";
    case "invalid_input":
      return "invalid_request";
    default:
      return "unknown";
  }
}

function mapUiModeToPermissionMode(mode?: AiAgentMode): AgentPermissionMode {
  if (mode === "ask") return "ask";
  if (mode === "full-access") return "full-access";
  return "agent";
}

function mapToolKindToApprovalKind(toolKind?: string): AiApprovalRequest["kind"] {
  if (toolKind === "delete") return "delete-path";
  return "edit-approval";
}

function toWorkspaceRelative(workspaceRoot: string, rawPath?: string): string | undefined {
  if (!rawPath) return undefined;
  if (!path.isAbsolute(rawPath)) return rawPath.split(path.sep).join("/");
  const rel = path.relative(workspaceRoot, rawPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return rawPath;
  return rel.split(path.sep).join("/");
}

function extractToolTargetPath(
  workspaceRoot: string,
  locations?: Array<{ path: string; line?: number | undefined }>,
  content?: Array<{ type: string; path?: string | undefined }>,
  rawInput?: unknown
): string | undefined {
  const fromLocation = locations?.[0]?.path;
  if (fromLocation) return toWorkspaceRelative(workspaceRoot, fromLocation);

  const diffItem = content?.find((item) => item.type === "diff" && typeof item.path === "string" && item.path.trim());
  if (diffItem?.path) return toWorkspaceRelative(workspaceRoot, diffItem.path);

  if (rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)) {
    const rec = rawInput as Record<string, unknown>;
    for (const key of ["path", "file_path", "filePath", "targetPath", "target", "rootDocument"]) {
      const value = rec[key];
      if (typeof value === "string" && value.trim()) {
        return toWorkspaceRelative(workspaceRoot, value.trim());
      }
    }
  }
  return undefined;
}

const DEFAULT_AGENT_SETTINGS_KEY = "ai.preferences";
const DEFAULT_MAX_COMPILE_RETRIES = 10;
const MIN_COMPILE_RETRIES = 1;
const MAX_COMPILE_RETRIES = 25;
const MAX_CONSECUTIVE_NO_MUTATION_REPAIRS = 2;
const MAX_CONSECUTIVE_IDENTICAL_ERRORS = 3;

function isCompileToolRecord(record: Pick<AiToolCallRecord, "name" | "summary">): boolean {
  const name = record.name.trim();
  const summary = record.summary.trim();
  return (
    /(?:^|[._:/-])(?:compile_latex|compile_project)$/i.test(name) ||
    /(?:^|[._:/-])(?:compile_latex|compile_project)$/i.test(summary) ||
    /^compil(?:e|ing|ed)\s+latex\s+project$/i.test(summary)
  );
}

interface StoredAiPreferences {
  activeAgentId: AgentId;
  approvalPolicy: "auto-safe" | "ask-every-edit";
  autoCompile: boolean;
  maxCompileRetries: number;
}

export class AgentManager {
  private readonly providers = new Map<AgentId, AgentProvider>();
  private readonly capabilitiesCache = new Map<AgentId, AgentCapabilities>();
  private readonly quotas: QuotaService;
  private readonly activeProviderSessions = new Map<
    string,
    {
      sessionId: string;
      configOptions: AgentConfigOption[];
      modeId?: string | undefined;
      availableModes?: Array<{ id: string; name: string; description?: string | undefined }> | undefined;
    }
  >();
  private readonly runListeners = new Set<(event: AiRunEvent) => void>();
  private readonly agentEventListeners = new Set<(agentId: AgentId, event: AgentEvent) => void>();
  private readonly pendingPermissions = new Map<string, PendingPermissionMeta>();

  private activeRun: {
    runId: string;
    agentId: AgentId;
    providerSessionId?: string | undefined;
    controller: AbortController;
    isWriteCapable: boolean;
  } | null = null;

  private activeAgentId: AgentId;
  private autoCompile = true;
  private maxCompileRetries = DEFAULT_MAX_COMPILE_RETRIES;

  constructor(private readonly deps: AgentManagerDeps) {
    this.quotas = deps.quotas ?? new QuotaService({ runtimeManager: deps.runtime });
    const saved = deps.database?.getSetting<Partial<StoredAiPreferences>>(DEFAULT_AGENT_SETTINGS_KEY);
    this.activeAgentId =
      saved?.activeAgentId && deps.registry.has(saved.activeAgentId)
        ? saved.activeAgentId
        : deps.registry.getDefaultAgentId();
    if (saved?.approvalPolicy === "auto-safe" || saved?.approvalPolicy === "ask-every-edit") {
      deps.permissions.setApprovalPolicy(saved.approvalPolicy);
    }
    if (typeof saved?.autoCompile === "boolean") this.autoCompile = saved.autoCompile;
    if (typeof saved?.maxCompileRetries === "number") {
      this.maxCompileRetries = Math.max(
        MIN_COMPILE_RETRIES,
        Math.min(MAX_COMPILE_RETRIES, Math.round(saved.maxCompileRetries))
      );
    }
  }

  private persistPreferences(): void {
    const payload: StoredAiPreferences = {
      activeAgentId: this.activeAgentId,
      approvalPolicy: this.deps.permissions.getApprovalPolicy(),
      autoCompile: this.autoCompile,
      maxCompileRetries: this.maxCompileRetries
    };
    this.deps.database?.setSetting(DEFAULT_AGENT_SETTINGS_KEY, payload);
  }

  subscribe(listener: (event: AiRunEvent) => void): () => void {
    this.runListeners.add(listener);
    return () => this.runListeners.delete(listener);
  }

  subscribeAgentEvents(listener: (agentId: AgentId, event: AgentEvent) => void): () => void {
    this.agentEventListeners.add(listener);
    return () => this.agentEventListeners.delete(listener);
  }

  private emitRunEvent(event: AiRunEvent): void {
    for (const listener of this.runListeners) {
      listener(event);
    }
  }

  private emitAgentEvent(agentId: AgentId, event: AgentEvent): void {
    for (const listener of this.agentEventListeners) {
      listener(agentId, event);
    }
  }

  getActiveAgentId(): AgentId {
    return this.activeAgentId;
  }

  setActiveAgentId(agentId: AgentId): AgentId {
    this.deps.registry.get(agentId);
    this.activeAgentId = agentId;
    this.persistPreferences();
    return this.activeAgentId;
  }

  getPermissionMode(): AgentPermissionMode {
    return this.deps.permissions.getMode();
  }

  private async syncSessionPermissionMode(
    agentId: AgentId,
    provider: AgentProvider,
    session: {
      sessionId: string;
      configOptions: AgentConfigOption[];
      modeId?: string | undefined;
      availableModes?: Array<{ id: string; name: string; description?: string | undefined }> | undefined;
    },
    permissionMode: AgentPermissionMode
  ): Promise<void> {
    const def = this.deps.registry.get(agentId);
    const effectiveMode: AgentPermissionMode =
      permissionMode === "full-access" && !def.modes.supportsFullAccess ? "agent" : permissionMode;

    if (provider.syncPermissionMode) {
      const applied = await provider.syncPermissionMode(session.sessionId, effectiveMode).catch(() => undefined);
      if (applied) {
        session.modeId = applied;
      }
      return;
    }

    if (!provider.setMode) return;
    const targetModeId = this.deps.permissions.resolveAgentModeId(
      def,
      effectiveMode,
      (session.availableModes ?? []).map((m) => m.id)
    );
    if (!targetModeId || session.modeId === targetModeId) return;
    try {
      await provider.setMode(session.sessionId, targetModeId);
      session.modeId = targetModeId;
    } catch {
      // Leave session.modeId unchanged so subsequent turns retry if needed.
    }
  }

  async setPermissionMode(
    mode: AgentPermissionMode,
    options: { agentId?: AgentId | undefined; fullAccessAcknowledged?: boolean | undefined } = {}
  ): Promise<AgentPermissionMode> {
    const targetAgent = options.agentId ?? this.activeAgentId;
    const def = this.deps.registry.get(targetAgent);
    const updated = this.deps.permissions.setMode(mode, def, {
      ...(options.fullAccessAcknowledged !== undefined
        ? { fullAccessAcknowledged: options.fullAccessAcknowledged }
        : {})
    });

    this.deps.mcpProvider?.setPermissionMode?.(updated);

    // Propagate mode switch across all live provider sessions so switching modes or agents never leaves stale sandboxes.
    for (const [key, session] of this.activeProviderSessions.entries()) {
      const sep = key.lastIndexOf(":");
      if (sep === -1) continue;
      const sessionAgentId = key.slice(sep + 1) as AgentId;
      if (!this.deps.registry.has(sessionAgentId)) continue;
      const provider = this.providers.get(sessionAgentId);
      if (!provider?.isAlive()) continue;
      await this.syncSessionPermissionMode(sessionAgentId, provider, session, updated);
    }

    return updated;
  }

  getProvider(agentId: AgentId): AgentProvider {
    const existing = this.providers.get(agentId);
    if (existing) return existing;

    const definition = this.deps.registry.get(agentId);
    let provider: AgentProvider;
    if (this.deps.providerFactory) {
      provider = this.deps.providerFactory(definition);
    } else if (definition.protocol === "native") {
      const client = new BuiltinGatewayClient({
        getGatewayApiUrl: this.deps.builtin?.getGatewayApiUrl ?? (() => ""),
        getAccessToken: this.deps.builtin?.getAccessToken,
        getDeviceId: this.deps.builtin?.getDeviceId,
        fetchImpl: this.deps.builtin?.fetchImpl
      });
      provider = new BuiltinAgentProvider({
        client,
        permissions: this.deps.permissions,
        isSecureStoragePersistent: () => this.deps.auth.isSecureStoragePersistent(),
        workspaceHooks: this.deps.builtin?.workspaceHooks
      });
    } else {
      provider = new AcpAgentProvider({
        definition,
        runtimeManager: this.deps.runtime,
        permissions: this.deps.permissions,
        getApiKey: () => this.deps.auth.getApiKeyForRuntime(agentId),
        isSecureStoragePersistent: () => this.deps.auth.isSecureStoragePersistent(),
        getDefaultCwd: () => this.deps.getWorkspaceRoot() ?? process.cwd(),
        onAuthUrl: this.deps.openExternalUrl
      });
    }

    this.providers.set(agentId, provider);
    return provider;
  }

  async listAgents(): Promise<AgentDefinitionSummary[]> {
    const defs = this.deps.registry.list();
    return Promise.all(
      defs.map(async (def) => {
        const runtime = await this.deps.runtime.inspectRuntime(def);
        const liveProvider =
          !this.deps.providerFactory && def.protocol === "native"
            ? this.getProvider(def.id)
            : this.providers.get(def.id);
        const rawAuth = await this.deps.auth.getAuthStatus(def.id, liveProvider?.isAlive() ? liveProvider : undefined);
        const cachedQuota = this.quotas.getCached(def.id);
        const auth: AgentAuthStatus = cachedQuota
          ? {
              ...rawAuth,
              ...(!rawAuth.planLabel && cachedQuota.planLabel ? { planLabel: cachedQuota.planLabel } : {}),
              ...(!rawAuth.accountLabel && cachedQuota.accountLabel ? { accountLabel: cachedQuota.accountLabel } : {})
            }
          : rawAuth;
        const cachedCaps = this.capabilitiesCache.get(def.id);
        const capabilities = cachedCaps ?? {
          ...DEFAULT_UNINITIALIZED_CAPABILITIES,
          supportsFullAccessMode: def.modes.supportsFullAccess,
          supportsBrowserAuth:
            def.auth.supportedMethods.includes("browser") ||
            def.auth.supportedMethods.includes("terminal"),
          supportsApiKeyAuth: def.auth.supportedMethods.includes("api-key")
        };

        return {
          id: def.id,
          name: def.name,
          vendor: def.vendor,
          protocol: def.protocol,
          description: def.description,
          pinnedVersion: def.runtime.pinnedVersion,
          runtime,
          auth,
          capabilities
        };
      })
    );
  }

  async checkRuntime(agentId: AgentId): Promise<AgentRuntimeInfo> {
    const def = this.deps.registry.get(agentId);
    return this.deps.runtime.inspectRuntime(def);
  }

  async installRuntime(agentId: AgentId, userConsented: boolean): Promise<AgentRuntimeInfo> {
    const def = this.deps.registry.get(agentId);
    return this.deps.runtime.installRuntime(def, userConsented);
  }

  async getAuthStatus(agentId: AgentId): Promise<AgentAuthStatus> {
    const def = this.deps.registry.get(agentId);
    const runtime = await this.deps.runtime.inspectRuntime(def);
    if (!runtime.installed) {
      return this.deps.auth.getAuthStatus(agentId);
    }
    const provider = this.getProvider(agentId);
    return this.deps.auth.getAuthStatus(agentId, provider);
  }

  async getAgentQuotas(options: { force?: boolean | undefined } = {}): Promise<Partial<Record<AgentId, AgentQuotaSummary>>> {
    const defs = this.deps.registry.list();
    const entries = await Promise.all(
      defs.map(async (def): Promise<[AgentId, AgentQuotaSummary | null]> => {
        try {
          const runtime = await this.deps.runtime.inspectRuntime(def);
          const liveProvider =
            !this.deps.providerFactory && def.protocol === "native"
              ? this.getProvider(def.id)
              : this.providers.get(def.id);
          const auth = await this.deps.auth.getAuthStatus(def.id, liveProvider?.isAlive() ? liveProvider : undefined);
          const getBuiltinStatus =
            def.id === "builtin" && liveProvider instanceof BuiltinAgentProvider
              ? () => liveProvider.getServiceStatus()
              : undefined;
          const summary = await this.quotas.getQuota(
            {
              agentId: def.id,
              runtime,
              auth,
              ...(getBuiltinStatus ? { getBuiltinStatus } : {})
            },
            options
          );
          return [def.id, summary];
        } catch {
          return [def.id, null];
        }
      })
    );

    const result: Partial<Record<AgentId, AgentQuotaSummary>> = {};
    for (const [agentId, summary] of entries) {
      if (summary) {
        result[agentId] = summary;
      }
    }
    return result;
  }

  async login(agentId: AgentId, methodId?: string): Promise<AuthResult> {
    const provider = this.getProvider(agentId);
    const caps = await provider.initialize();
    this.capabilitiesCache.set(agentId, caps);
    const result = await this.deps.auth.login(agentId, provider, { ...(methodId ? { methodId } : {}) });
    if (result.authenticated) {
      this.clearAgentSessions(agentId);
      this.deps.models.clearCache(agentId);
      this.quotas.invalidate(agentId);
      const refreshedCaps = await provider.initialize().catch(() => null);
      if (refreshedCaps) {
        this.capabilitiesCache.set(agentId, refreshedCaps);
      }
    }
    return result;
  }

  async setApiKey(agentId: AgentId, apiKey: string | null): Promise<AgentAuthStatus> {
    const def = this.deps.registry.get(agentId);
    const runtime = await this.deps.runtime.inspectRuntime(def);
    const provider = runtime.installed ? this.getProvider(agentId) : this.providers.get(agentId);
    this.clearAgentSessions(agentId);
    this.deps.models.clearCache(agentId);
    this.quotas.invalidate(agentId);
    const status = await this.deps.auth.setApiKey(agentId, apiKey, provider);
    if (provider?.isAlive()) {
      const caps = await provider.initialize().catch(() => null);
      if (caps) {
        this.capabilitiesCache.set(agentId, caps);
      }
    }
    // If an API key was saved and the agent uses explicit ACP api-key login (not already invoked during initialize), apply it now.
    if (apiKey && apiKey.trim() && provider && def.auth.preferredApiKeyMethodId && !def.auth.authenticateApiKeyOnStart) {
      try {
        const caps = await provider.initialize();
        this.capabilitiesCache.set(agentId, caps);
        await provider.authenticate({ apiKey: apiKey.trim(), methodId: def.auth.preferredApiKeyMethodId });
        return await this.deps.auth.getAuthStatus(agentId, provider);
      } catch {
        // Key is already safely persisted in OS Keychain and injected via env on next start.
      }
    }
    return status;
  }

  async logout(agentId: AgentId): Promise<AgentAuthStatus> {
    const def = this.deps.registry.get(agentId);
    const runtime = await this.deps.runtime.inspectRuntime(def);
    const hadApiKey = await this.deps.auth.hasApiKey(agentId);
    let provider = this.providers.get(agentId);
    if (
      !provider &&
      runtime.installed &&
      !(hadApiKey && def.auth.preserveExternalKeyringOnApiKeyLogout) &&
      (def.auth.supportedMethods.includes("browser") || def.auth.supportedMethods.includes("terminal"))
    ) {
      provider = this.getProvider(agentId);
      await provider.initialize().catch(() => undefined);
    }
    this.clearAgentSessions(agentId);
    this.deps.models.clearCache(agentId);
    this.quotas.invalidate(agentId);
    return this.deps.auth.logout(agentId, provider);
  }

  async listModels(agentId: AgentId): Promise<AgentModelDiscoveryResult> {
    const def = this.deps.registry.get(agentId);
    const runtime = await this.deps.runtime.inspectRuntime(def);
    if (!runtime.installed) {
      const cached = this.deps.models.getCachedDiscovery(agentId);
      if (cached) return cached;
      return {
        agentId,
        supported: false,
        models: [],
        thinkingLevels: [],
        configOptions: [],
        message: runtime.message ?? `${def.name} runtime is not installed.`
      };
    }

    const provider = this.getProvider(agentId);
    const activeSession = [...this.activeProviderSessions.entries()].find(([key]) => key.endsWith(`:${agentId}`))?.[1];
    const discovered = await this.deps.models.discoverModels(agentId, provider, activeSession?.sessionId);
    if (provider.isAlive()) {
      await this.deps.auth.getAuthStatus(agentId, provider).catch(() => undefined);
    }
    return discovered;
  }

  async selectModel(agentId: AgentId, modelId: string, thinkingLevel?: string): Promise<AgentModelDiscoveryResult> {
    if (agentId === "builtin") {
      if (modelId !== "gateway") throw new Error("Easy LaTeX AI only supports Easy LaTeX Free.");
      return this.listModels(agentId);
    }

    this.deps.models.setPreference(agentId, {
      modelId,
      ...(thinkingLevel !== undefined ? { thinkingLevel } : {})
    });

    const provider = this.providers.get(agentId);
    if (provider?.isAlive() && provider.setConfigOption) {
      for (const [key, session] of this.activeProviderSessions.entries()) {
        if (!key.endsWith(`:${agentId}`)) continue;
        const modelCfg = session.configOptions.find((c) => c.type === "select" && (c.category === "model" || c.id === "model"));
        if (modelCfg) {
          const updated = await provider.setConfigOption(session.sessionId, modelCfg.id, modelId).catch(() => null);
          if (updated) {
            session.configOptions = updated;
            this.deps.models.recordDiscoveredConfigOptions(agentId, updated);
          }
        }
        if (thinkingLevel) {
          const thinkCfg = session.configOptions.find(
            (c) => c.type === "select" && (c.category === "thought_level" || /think|reason|effort/i.test(c.id))
          );
          if (thinkCfg) {
            const updated = await provider.setConfigOption(session.sessionId, thinkCfg.id, thinkingLevel).catch(() => null);
            if (updated) {
              session.configOptions = updated;
              this.deps.models.recordDiscoveredConfigOptions(agentId, updated);
            }
          }
        }
      }
    }

    const cached = this.deps.models.getCachedDiscovery(agentId);
    if (cached) return cached;
    return this.listModels(agentId);
  }

  async setSessionConfigOption(agentId: AgentId, configId: string, value: string | boolean): Promise<AgentConfigOption[]> {
    if (configId.trim().toLowerCase() === "mode") {
      throw new Error("Use setPermissionMode to change the active permission mode.");
    }
    const provider = this.providers.get(agentId);
    if (!provider?.isAlive() || !provider.setConfigOption) {
      return this.deps.models.getCachedDiscovery(agentId)?.configOptions ?? [];
    }
    let latest: AgentConfigOption[] = [];
    for (const [key, session] of this.activeProviderSessions.entries()) {
      if (!key.endsWith(`:${agentId}`)) continue;
      latest = await provider.setConfigOption(session.sessionId, configId, value);
      session.configOptions = latest;
      this.deps.models.recordDiscoveredConfigOptions(agentId, latest);
    }
    return latest;
  }

  // --- Compatibility & Settings Facade for existing Desktop UI ---

  async status(): Promise<AiServiceStatus> {
    const def = this.deps.registry.get(this.activeAgentId);
    if (def.protocol === "native" && !this.deps.providerFactory) {
      const provider = this.getProvider(def.id);
      if (provider instanceof BuiltinAgentProvider) {
        return provider.getServiceStatus();
      }
    }

    const runtime = await this.deps.runtime.inspectRuntime(def);
    const hasKey = await this.deps.auth.hasApiKey(def.id);
    const pref = this.deps.models.getPreference(def.id);
    const providerLabel = pref.modelId ? `${def.name} (${pref.modelId})` : def.name;

    if (!runtime.installed) {
      return {
        available: false,
        tier: "unavailable",
        guestAllowed: false,
        configuredProviders: [providerLabel],
        activeAgentId: def.id,
        activeModelId: pref.modelId,
        permissionMode: this.deps.permissions.getMode(),
        runtimeInstalled: false,
        authenticated: false,
        message: runtime.message ?? `${def.name} runtime is not installed.`
      };
    }

    const liveProvider = this.providers.get(def.id);
    const auth = await this.deps.auth.getAuthStatus(def.id, liveProvider?.isAlive() ? liveProvider : undefined);
    const isAuthenticated = auth.state === "authenticated" || hasKey || auth.state === "unknown";

    return {
      available: runtime.installed,
      tier: isAuthenticated ? "account" : "unavailable",
      guestAllowed: false,
      configuredProviders: [providerLabel],
      activeAgentId: def.id,
      activeModelId: pref.modelId,
      permissionMode: this.deps.permissions.getMode(),
      runtimeInstalled: true,
      authenticated: auth.state === "authenticated",
      requiresSignIn: auth.state === "unauthenticated",
      ...(auth.state === "unauthenticated"
        ? { message: auth.message ?? `Sign in to ${def.name} in AI Settings to start chatting.` }
        : {})
    };
  }

  getSettings(): AiSettings {
    const isBuiltin = this.activeAgentId === "builtin";
    const pref = this.deps.models.getPreference(this.activeAgentId);
    return {
      approvalPolicy: this.deps.permissions.getApprovalPolicy(),
      autoCompile: this.autoCompile,
      maxCompileRetries: this.maxCompileRetries,
      providerSource: isBuiltin ? "gateway" : "acp",
      activeAgentId: this.activeAgentId,
      activeModelId: isBuiltin ? "gateway" : pref.modelId,
      activeThinkingLevel: isBuiltin ? undefined : pref.thinkingLevel,
      permissionMode: this.deps.permissions.getMode()
    };
  }

  async updateSettings(input: AiSettingsUpdateInput): Promise<AiSettings> {
    if (input.approvalPolicy !== undefined) {
      this.deps.permissions.setApprovalPolicy(input.approvalPolicy);
    }
    if (input.autoCompile !== undefined) {
      this.autoCompile = Boolean(input.autoCompile);
    }
    if (input.maxCompileRetries !== undefined) {
      this.maxCompileRetries = Math.max(
        MIN_COMPILE_RETRIES,
        Math.min(MAX_COMPILE_RETRIES, Math.round(input.maxCompileRetries))
      );
    }
    if (input.activeAgentId !== undefined && this.deps.registry.has(input.activeAgentId)) {
      this.activeAgentId = input.activeAgentId;
    }
    if (input.permissionMode !== undefined) {
      await this.setPermissionMode(input.permissionMode, {
        agentId: this.activeAgentId,
        fullAccessAcknowledged: input.fullAccessAcknowledged
      });
    }
    if (this.activeAgentId !== "builtin" && (input.activeModelId !== undefined || input.activeThinkingLevel !== undefined)) {
      this.deps.models.setPreference(this.activeAgentId, {
        ...(input.activeModelId !== undefined ? { modelId: input.activeModelId } : {}),
        ...(input.activeThinkingLevel !== undefined ? { thinkingLevel: input.activeThinkingLevel } : {})
      });
    }

    this.persistPreferences();
    return this.getSettings();
  }

  // --- Conversations ---

  async listSessions(scope: string): Promise<AiSessionSummary[]> {
    await this.deps.sessions.migrateLegacyWorkspaceSessions(scope);
    return this.deps.sessions.listConversations(scope);
  }

  async getSession(scope: string, sessionId: string): Promise<AiSession | null> {
    await this.deps.sessions.migrateLegacyWorkspaceSessions(scope);
    const conv = this.deps.sessions.getConversation(sessionId);
    if (!conv || conv.workspaceScope !== scope) return null;
    return conv;
  }

  createSession(scope: string): Promise<AiSession> {
    return Promise.resolve(this.deps.sessions.createConversation(scope, this.activeAgentId));
  }

  deleteSession(_scope: string, sessionId: string): Promise<void> {
    for (const key of [...this.activeProviderSessions.keys()]) {
      if (key.startsWith(`${sessionId}:`)) {
        this.activeProviderSessions.delete(key);
      }
    }
    this.deps.sessions.deleteConversation(sessionId);
    return Promise.resolve();
  }

  // --- Approvals & Checkpoints ---

  resolveApproval(input: AiApprovalDecisionInput): boolean {
    const entry = this.pendingPermissions.get(input.approvalId);
    if (!entry) return false;
    this.pendingPermissions.delete(input.approvalId);

    const provider = this.providers.get(entry.agentId);
    const chosenOptionId = input.optionId ?? (input.approved ? entry.allowOptionId : entry.rejectOptionId);
    if (provider) {
      void provider
        .respondPermission(
          input.approvalId,
          chosenOptionId
            ? { outcome: "selected", optionId: chosenOptionId }
            : { outcome: "cancelled" }
        )
        .catch(() => undefined);
    }

    const resolved: AiApprovalRequest = {
      ...entry.approval,
      status: input.approved ? "approved" : "rejected"
    };
    this.emitRunEvent({
      type: "approval-resolved",
      runId: entry.runId,
      sessionId: entry.approval.sessionId,
      messageId: entry.approval.messageId,
      approval: resolved
    });
    return true;
  }

  async revertCheckpoint(
    scope: string,
    turnId: string,
    sessionId?: string,
    messageId?: string
  ): Promise<AiRollbackResult> {
    if (!this.deps.checkpoints) {
      throw new Error("Checkpoint rollback is not available.");
    }
    if (this.activeRun) {
      throw new Error("Wait for the active AI run to finish or stop it before undoing.");
    }

    const result = await this.deps.checkpoints.revertTurn(scope, turnId);
    for (const p of [...result.restoredPaths, ...result.removedPaths]) {
      this.deps.watcher?.markAgentMutation(p);
    }

    if (sessionId) {
      const conv = this.deps.sessions.getConversation(sessionId);
      if (conv) {
        const revertedAt = new Date().toISOString();
        conv.updatedAt = revertedAt;
        conv.messages = conv.messages.map((msg) => {
          const matches = messageId ? msg.id === messageId : msg.checkpoint?.turnId === turnId;
          if (matches && msg.checkpoint) {
            return { ...msg, checkpoint: { ...msg.checkpoint, revertedAt } };
          }
          return msg;
        });
        this.deps.sessions.saveConversation(conv);
      }
    }

    this.emitRunEvent({
      type: "checkpoint-reverted",
      ...(sessionId ? { sessionId } : {}),
      ...(messageId ? { messageId } : {}),
      turnId,
      result
    });
    return result;
  }

  async acceptCheckpoint(scope: string, turnId: string): Promise<CheckpointAcceptResult> {
    if (!this.deps.checkpoints) {
      throw new Error("Checkpoint service is not available.");
    }
    return this.deps.checkpoints.acceptTurn(scope, turnId);
  }

  // --- Prompt Execution ---

  async sendMessage(input: AiSendMessageInput): Promise<{ runId: string }> {
    const attachments = input.attachments ?? [];
    const rawPrompt = input.prompt.trim();
    if (!rawPrompt && attachments.length === 0) throw new Error("Message cannot be empty");
    const promptText = rawPrompt || "Please inspect the attached image(s) or file(s).";
    if (this.activeRun) {
      throw new Error("An AI task is already running. Wait for it to finish or stop it first.");
    }

    await this.deps.sessions.migrateLegacyWorkspaceSessions(input.scope);

    const targetAgentId: AgentId = input.agentId && this.deps.registry.has(input.agentId)
      ? input.agentId
      : this.activeAgentId;
    if (targetAgentId !== this.activeAgentId) {
      this.activeAgentId = targetAgentId;
      this.persistPreferences();
    }

    const permissionMode = input.mode
      ? mapUiModeToPermissionMode(input.mode)
      : this.deps.permissions.getMode();
    if (permissionMode !== this.deps.permissions.getMode()) {
      await this.setPermissionMode(permissionMode, {
        agentId: targetAgentId,
        ...(permissionMode === "full-access" ? { fullAccessAcknowledged: true } : {})
      });
    } else {
      this.deps.mcpProvider?.setPermissionMode?.(permissionMode);
    }

    let conversation = this.deps.sessions.getConversation(input.sessionId);
    if (!conversation) {
      conversation = this.deps.sessions.createConversation(input.scope, targetAgentId);
      conversation.id = input.sessionId;
    }

    const runId = randomUUID();
    const now = new Date().toISOString();
    const attachedPaths = (input.context?.attachedFiles ?? [])
      .map((item) => (item.kind === "directory" ? `${item.path.replace(/\/+$/, "")}/` : item.path))
      .filter(Boolean);
    const selectionLabel = input.context?.selection
      ? (input.context.selection.label ??
        `${input.context.selection.path}:${input.context.selection.startLine}${
          input.context.selection.endLine > input.context.selection.startLine
            ? `-${input.context.selection.endLine}`
            : ""
        }`)
      : undefined;

    const storedAttachments: AiMessageAttachment[] = attachments.map((att) => ({
      id: att.id,
      name: att.name,
      mimeType: att.mimeType,
      kind: att.kind,
      size: att.size,
      ...(att.kind === "image" && att.dataBase64 ? { dataBase64: att.dataBase64 } : {})
    }));

    const userMessage: AiChatMessage = {
      id: randomUUID(),
      role: "user",
      content: rawPrompt,
      createdAt: now,
      status: "completed",
      ...(attachedPaths.length > 0 ? { attachedFiles: attachedPaths } : {}),
      ...(storedAttachments.length > 0 ? { attachments: storedAttachments } : {}),
      ...(selectionLabel ? { selectionLabel } : {})
    };

    const assistantMessage: AiChatMessage = {
      id: randomUUID(),
      role: "assistant",
      content: "",
      createdAt: now,
      status: "streaming",
      agentId: targetAgentId
    };

    const priorMessages = [...conversation.messages];
    const titleSeed = rawPrompt || (attachments[0]?.name ? `Attached ${attachments[0].name}` : promptText);
    const nextTitle = this.deps.sessions.deriveTitleIfNeeded(conversation, titleSeed);
    const workingConversation: UnifiedConversation = {
      ...conversation,
      title: nextTitle,
      activeAgentId: targetAgentId,
      updatedAt: now,
      messages: [...priorMessages, userMessage, assistantMessage]
    };
    this.deps.sessions.saveConversation(workingConversation);

    const controller = new AbortController();
    this.activeRun = {
      runId,
      agentId: targetAgentId,
      controller,
      isWriteCapable: permissionMode !== "ask"
    };

    this.emitRunEvent({
      type: "run-started",
      runId,
      sessionId: workingConversation.id,
      userMessage,
      assistantMessage
    });

    void this.executeTurn({
      runId,
      agentId: targetAgentId,
      scope: input.scope,
      conversation: workingConversation,
      priorMessages,
      assistantMessage,
      promptText,
      permissionMode,
      context: input.context,
      attachments,
      controller
    });

    return { runId };
  }

  private async ensureProviderSession(params: {
    provider: AgentProvider;
    capabilities: AgentCapabilities;
    conversationId: string;
    agentId: AgentId;
    cwd: string;
    permissionMode: AgentPermissionMode;
    systemInstructions: string;
    mcpServers: McpServerConnectionSpec[];
  }): Promise<{ providerSessionId: string; isNewSession: boolean; configOptions: AgentConfigOption[] }> {
    const key = `${params.conversationId}:${params.agentId}`;
    const inMemory = this.activeProviderSessions.get(key);
    if (inMemory && params.provider.isAlive()) {
      const prevMode = inMemory.modeId;
      await this.syncSessionPermissionMode(params.agentId, params.provider, inMemory, params.permissionMode);
      if (inMemory.modeId && inMemory.modeId !== prevMode) {
        const existingBinding = this.deps.sessions.getProviderSession(params.conversationId, params.agentId);
        if (existingBinding) {
          this.deps.sessions.saveProviderSession({
            ...existingBinding,
            modeId: inMemory.modeId,
            updatedAt: new Date().toISOString()
          });
        }
      }
      return {
        providerSessionId: inMemory.sessionId,
        isNewSession: false,
        configOptions: inMemory.configOptions
      };
    }

    const storedBinding = this.deps.sessions.getProviderSession(params.conversationId, params.agentId);
    if (
      storedBinding &&
      storedBinding.cwd === params.cwd &&
      params.provider.restoreSession &&
      (params.capabilities.supportsSessionResume || params.capabilities.supportsSessionLoad)
    ) {
      try {
        const restored = await params.provider.restoreSession({
          sessionId: storedBinding.providerSessionId,
          cwd: params.cwd,
          mcpServers: params.mcpServers,
          permissionMode: params.permissionMode
        });
        const sessionEntry = {
          sessionId: restored.sessionId,
          configOptions: restored.configOptions,
          ...(restored.modeId ? { modeId: restored.modeId } : {}),
          ...(restored.availableModes ? { availableModes: restored.availableModes } : {})
        };
        await this.syncSessionPermissionMode(params.agentId, params.provider, sessionEntry, params.permissionMode);
        this.activeProviderSessions.set(key, sessionEntry);
        if (restored.configOptions.length > 0) {
          this.deps.models.recordDiscoveredConfigOptions(params.agentId, restored.configOptions);
        }
        if (sessionEntry.modeId && sessionEntry.modeId !== storedBinding.modeId) {
          this.deps.sessions.saveProviderSession({
            ...storedBinding,
            modeId: sessionEntry.modeId,
            updatedAt: new Date().toISOString()
          });
        }
        return {
          providerSessionId: restored.sessionId,
          isNewSession: false,
          configOptions: restored.configOptions
        };
      } catch {
        // If remote/local provider session expired or is missing, cleanly create a fresh one below.
        this.deps.sessions.clearProviderSession(params.conversationId, params.agentId);
      }
    }

    const pref = this.deps.models.getPreference(params.agentId);
    const created = await params.provider.createSession({
      cwd: params.cwd,
      mcpServers: params.mcpServers,
      systemInstructions: params.systemInstructions,
      permissionMode: params.permissionMode,
      ...(pref.modelId ? { modelId: pref.modelId } : {}),
      ...(pref.thinkingLevel ? { thinkingLevel: pref.thinkingLevel } : {})
    });

    this.activeProviderSessions.set(key, {
      sessionId: created.sessionId,
      configOptions: created.configOptions,
      ...(created.modeId ? { modeId: created.modeId } : {}),
      ...(created.availableModes ? { availableModes: created.availableModes } : {})
    });
    if (created.configOptions.length > 0) {
      this.deps.models.recordDiscoveredConfigOptions(params.agentId, created.configOptions);
    }

    this.deps.sessions.saveProviderSession({
      conversationId: params.conversationId,
      agentId: params.agentId,
      providerSessionId: created.sessionId,
      cwd: params.cwd,
      ...(pref.modelId ? { modelId: pref.modelId } : {}),
      ...(created.modeId ? { modeId: created.modeId } : {}),
      updatedAt: new Date().toISOString()
    });

    return {
      providerSessionId: created.sessionId,
      isNewSession: true,
      configOptions: created.configOptions
    };
  }

  private async executeTurn(params: {
    runId: string;
    agentId: AgentId;
    scope: string;
    conversation: UnifiedConversation;
    priorMessages: AiChatMessage[];
    assistantMessage: AiChatMessage;
    promptText: string;
    permissionMode: AgentPermissionMode;
    context: AiSendMessageInput["context"];
    attachments?: AiMessageAttachment[] | undefined;
    controller: AbortController;
  }): Promise<void> {
    const {
      runId,
      agentId,
      scope,
      conversation,
      priorMessages,
      assistantMessage,
      promptText,
      permissionMode,
      context,
      attachments = [],
      controller
    } = params;

    const cwd = this.deps.getWorkspaceRoot() ?? scope;
    const def = this.deps.registry.get(agentId);
    const provider = this.getProvider(agentId);
    const turnStartedAt = Date.now();

    let accumulatedText = "";
    let accumulatedThinking = "";
    const toolCalls: AiToolCallRecord[] = [];
    const approvals: AiApprovalRequest[] = [];
    let latestPlan: AgentPlanStep[] | undefined;
    let latestCheckpoint: AiTurnCheckpoint | undefined;
    let latestCompileSummary: AiCompileToolInfo | undefined;
    let checkpointHandle: TurnCheckpointHandle | null = null;
    let providerLabel = def.name;
    let activeModelId = this.deps.models.getPreference(agentId).modelId;
    let unsubscribeCompileResult: (() => void) | undefined;

    const upsertToolCall = (record: AiToolCallRecord): void => {
      const idx = toolCalls.findIndex((item) => item.id === record.id);
      if (idx === -1) toolCalls.push(record);
      else toolCalls[idx] = record;
      this.emitRunEvent({
        type: "tool-call-updated",
        runId,
        sessionId: conversation.id,
        messageId: assistantMessage.id,
        toolCall: record
      });
    };

    try {
      const capabilities = await provider.initialize(cwd);
      this.capabilitiesCache.set(agentId, capabilities);

      const mcpServers = this.deps.mcpProvider
        ? await this.deps.mcpProvider.getSessionServers(cwd, permissionMode)
        : [];

      const initialPrepared = this.deps.context.preparePromptContext({
        cwd,
        context,
        permissionMode,
        hasMcpTools: mcpServers.length > 0,
        agentSupportsSystemPrompt: capabilities.supportsSystemPrompt,
        isFirstTurnInProviderSession: true
      });

      const { providerSessionId, isNewSession, configOptions } = await this.ensureProviderSession({
        provider,
        capabilities,
        conversationId: conversation.id,
        agentId,
        cwd,
        permissionMode,
        systemInstructions: initialPrepared.systemInstructions,
        mcpServers
      });

      if (this.activeRun?.runId === runId) {
        this.activeRun.providerSessionId = providerSessionId;
      }

      const discoveredModel = configOptions.find(
        (c) => c.type === "select" && (c.category === "model" || c.id === "model")
      );
      if (typeof discoveredModel?.currentValue === "string") {
        activeModelId = discoveredModel.currentValue;
      }
      const discoveredModelName =
        discoveredModel?.options?.find((opt) => opt.value === activeModelId)?.name ?? activeModelId;
      providerLabel = discoveredModelName ? `${def.name} · ${discoveredModelName}` : def.name;
      let latestRemainingDaily: number | undefined;

      this.emitRunEvent({
        type: "meta",
        runId,
        sessionId: conversation.id,
        messageId: assistantMessage.id,
        providerLabel
      });

      // Capture pre-turn workspace checkpoint BEFORE the agent starts any write-capable turn!
      if (permissionMode !== "ask" && this.deps.checkpoints && this.deps.getWorkspaceRoot()) {
        checkpointHandle = await this.deps.checkpoints.beginTurn({
          turnId: runId,
          workspaceRoot: cwd,
          conversationId: conversation.id,
          messageId: assistantMessage.id,
          agentId
        });
      }

      const maxRepairRounds =
        this.deps.maxCompileRepairRounds !== undefined
          ? Math.max(0, Math.round(this.deps.maxCompileRepairRounds))
          : Math.max(this.maxCompileRetries, DEFAULT_MAX_COMPILE_RETRIES);

      const trackCompilation = permissionMode !== "ask" && Boolean(this.deps.compiler);
      const preTurnFingerprint = trackCompilation ? await computeWorkspaceFingerprint(cwd) : "";

      const compileState: {
        sawCompileInTurn: boolean;
        compileAttempts: number;
        latestResult: CompileResult | null;
        fingerprintAtLastCompile: string | null;
        lastRecordedRef: CompileResult | null;
        activeVerifyToolId: string | null;
        roundSummary: AiCompileToolInfo | undefined;
        pendingRecord: Promise<unknown>;
      } = {
        sawCompileInTurn: false,
        compileAttempts: 0,
        latestResult: null,
        fingerprintAtLastCompile: null,
        lastRecordedRef: null,
        activeVerifyToolId: null,
        roundSummary: undefined,
        pendingRecord: Promise.resolve()
      };

      const recordCompileResult = async (result: CompileResult): Promise<AiCompileToolInfo> => {
        if (result === compileState.lastRecordedRef && latestCompileSummary) {
          return latestCompileSummary;
        }
        compileState.lastRecordedRef = result;
        if (result.cancelled) {
          compileState.latestResult = result;
          return latestCompileSummary ?? buildCompileToolSummary(result, compileState.compileAttempts, maxRepairRounds);
        }
        compileState.sawCompileInTurn = true;
        compileState.compileAttempts += 1;
        compileState.latestResult = result;
        compileState.fingerprintAtLastCompile = await computeWorkspaceFingerprint(cwd);
        const summary = buildCompileToolSummary(result, compileState.compileAttempts, maxRepairRounds);
        latestCompileSummary = summary;
        compileState.roundSummary = summary;

        this.emitRunEvent({
          type: "compile-completed",
          runId,
          sessionId: conversation.id,
          messageId: assistantMessage.id,
          result,
          summary
        });

        // Attach structured compile details onto an active agent-triggered compile tool call.
        const activeCompileTool = [...toolCalls]
          .reverse()
          .find((tc) => tc.status === "running" && tc.id !== compileState.activeVerifyToolId && isCompileToolRecord(tc));
        if (activeCompileTool) {
          upsertToolCall({
            ...activeCompileTool,
            targetPath: result.rootDocument,
            compile: summary
          });
        }
        return summary;
      };

      if (trackCompilation && this.deps.compiler?.subscribeResult) {
        unsubscribeCompileResult = this.deps.compiler.subscribeResult((result) => {
          const task = recordCompileResult(result);
          compileState.pendingRecord = compileState.pendingRecord.then(() => task, () => task);
          return task.then(() => undefined);
        });
      }

      // Prepare prompt payload; include prior visible history ONLY when starting a brand-new provider session
      // inside an existing multi-turn conversation (e.g., switched Codex -> Claude or Gemini).
      const promptPrepared = this.deps.context.preparePromptContext({
        cwd,
        context,
        ...(attachments.length > 0 ? { attachments } : {}),
        permissionMode,
        hasMcpTools: mcpServers.length > 0,
        agentSupportsSystemPrompt: capabilities.supportsSystemPrompt,
        isFirstTurnInProviderSession: isNewSession,
        ...(isNewSession && priorMessages.length > 0 ? { crossProviderHistory: priorMessages } : {})
      });

      const promptImages: PromptImageAttachment[] = attachments
        .filter(
          (att): att is AiMessageAttachment & { dataBase64: string; mimeType: AiImageMimeType } =>
            att.kind === "image" &&
            typeof att.dataBase64 === "string" &&
            att.dataBase64.length > 0 &&
            (att.mimeType === "image/png" || att.mimeType === "image/jpeg" || att.mimeType === "image/webp")
        )
        .map((att) => ({
          name: att.name,
          mimeType: att.mimeType,
          dataBase64: att.dataBase64
        }));

      let fatalError: { code: AgentErrorCode; message: string; requiresSignIn?: boolean | undefined } | null = null;
      let wasCancelled = false;

      let repairRound = 0;
      let consecutiveNoMutationRepairs = 0;
      let consecutiveIdenticalErrors = 0;
      let fingerprintBeforeRepairRound = preTurnFingerprint;
      let engineBeforeRepairRound: LatexEngine | null =
        trackCompilation && this.deps.compiler?.getEngine ? await this.deps.compiler.getEngine() : null;
      let previousErrorSignature: string | null = null;
      let nextPromptText = promptText;
      let nextSystemContextPrefix = promptPrepared.turnContextPrefix;

      while (true) {
        const roundToolIdMap = new Map<string, string>();
        const resolveRoundToolId = (rawId: string, isStart: boolean): string => {
          const existingMapped = roundToolIdMap.get(rawId);
          if (existingMapped) return existingMapped;
          if (isStart && toolCalls.some((t) => t.id === rawId)) {
            const namespaced = `${rawId}#r${String(repairRound)}`;
            roundToolIdMap.set(rawId, namespaced);
            return namespaced;
          }
          roundToolIdMap.set(rawId, rawId);
          return rawId;
        };

        compileState.roundSummary = undefined;
        let needsTextSeparator = repairRound > 0 && accumulatedText.length > 0 && !accumulatedText.endsWith("\n\n");
        let needsThinkingSeparator =
          repairRound > 0 && accumulatedThinking.length > 0 && !accumulatedThinking.endsWith("\n");

        const promptPayload =
          repairRound === 0
            ? {
                text: nextPromptText,
                systemContextPrefix: nextSystemContextPrefix,
                resourceLinks: promptPrepared.resourceLinks,
                ...(promptImages.length > 0 ? { images: promptImages } : {}),
                signal: controller.signal
              }
            : {
                text: nextPromptText,
                systemContextPrefix: nextSystemContextPrefix,
                signal: controller.signal
              };

        for await (const event of provider.prompt(providerSessionId, promptPayload)) {
          this.emitAgentEvent(agentId, event);

          if (event.type === "message.delta") {
            let delta = event.text;
            if (needsTextSeparator && delta.length > 0) {
              const prefix = accumulatedText.endsWith("\n") ? "\n" : "\n\n";
              delta = `${prefix}${delta}`;
              needsTextSeparator = false;
            }
            accumulatedText += delta;
            this.emitRunEvent({
              type: "text-delta",
              runId,
              sessionId: conversation.id,
              messageId: assistantMessage.id,
              delta
            });
          } else if (event.type === "thinking.delta") {
            let delta = event.text;
            if (needsThinkingSeparator && delta.length > 0) {
              delta = `\n${delta}`;
              needsThinkingSeparator = false;
            }
            accumulatedThinking += delta;
            this.emitRunEvent({
              type: "thinking-delta",
              runId,
              sessionId: conversation.id,
              messageId: assistantMessage.id,
              delta
            });
          } else if (event.type === "plan.updated") {
            latestPlan = event.entries;
            this.emitRunEvent({
              type: "plan-updated",
              runId,
              sessionId: conversation.id,
              messageId: assistantMessage.id,
              plan: event.entries
            });
          } else if (event.type === "tool.started") {
            const mappedToolId = resolveRoundToolId(event.toolCallId, true);
            const targetPath = extractToolTargetPath(cwd, event.locations, undefined, event.rawInput);
            if (targetPath && (event.kind === "edit" || event.kind === "delete" || event.kind === "move")) {
              this.deps.watcher?.markAgentMutation(targetPath);
            }
            upsertToolCall({
              id: mappedToolId,
              name: event.name ?? event.kind ?? "tool",
              arguments: (event.rawInput && typeof event.rawInput === "object" && !Array.isArray(event.rawInput))
                ? (event.rawInput as Record<string, unknown>)
                : {},
              status: "running",
              summary: event.title,
              ...(targetPath ? { targetPath } : {}),
              ...(event.locations?.[0]?.line ? { targetLine: event.locations[0].line } : {})
            });
          } else if (event.type === "tool.updated") {
            const mappedToolId = resolveRoundToolId(event.toolCallId, false);
            const existing = toolCalls.find((t) => t.id === mappedToolId);
            const targetPath =
              extractToolTargetPath(cwd, event.locations, event.content, event.rawInput) ?? existing?.targetPath;
            if (targetPath) {
              this.deps.watcher?.markAgentMutation(targetPath);
            }
            upsertToolCall({
              id: mappedToolId,
              name: event.name ?? existing?.name ?? "tool",
              arguments: existing?.arguments ?? {},
              status: event.status === "failed" ? "error" : event.status === "completed" ? "completed" : "running",
              summary: event.title ?? existing?.summary ?? "Running tool…",
              ...(targetPath ? { targetPath } : {}),
              ...(event.locations?.[0]?.line ?? existing?.targetLine
                ? { targetLine: event.locations?.[0]?.line ?? existing?.targetLine }
                : {}),
              ...(existing?.compile ? { compile: existing.compile } : {})
            });
          } else if (event.type === "tool.completed") {
            const mappedToolId = resolveRoundToolId(event.toolCallId, false);
            const existing = toolCalls.find((t) => t.id === mappedToolId);
            const targetPath =
              extractToolTargetPath(cwd, event.locations, event.content) ?? existing?.targetPath;
            if (targetPath) {
              this.deps.watcher?.markAgentMutation(targetPath);
            }
            const nextName = existing?.name ?? "tool";
            const nextSummary = event.title ?? existing?.summary ?? "Completed tool";
            const attachedCompile =
              existing?.compile ??
              (compileState.roundSummary && isCompileToolRecord({ name: nextName, summary: nextSummary })
                ? compileState.roundSummary
                : undefined);
            upsertToolCall({
              id: mappedToolId,
              name: nextName,
              arguments: existing?.arguments ?? {},
              status: event.status === "failed" ? "error" : "completed",
              summary: nextSummary,
              ...(targetPath ? { targetPath } : {}),
              ...(event.locations?.[0]?.line ?? existing?.targetLine
                ? { targetLine: event.locations?.[0]?.line ?? existing?.targetLine }
                : {}),
              ...(attachedCompile ? { compile: attachedCompile } : {})
            });
          } else if (event.type === "permission.requested") {
            const mappedToolId = resolveRoundToolId(event.toolCallId, false);
            const allowOpt = event.options.find((o) => o.kind === "allow_once" || o.kind === "allow_always");
            const rejectOpt = event.options.find((o) => o.kind === "reject_once" || o.kind === "reject_always");
            const relTarget = toWorkspaceRelative(cwd, event.targetPath) ?? event.toolName;
            const approval: AiApprovalRequest = {
              id: event.requestId,
              runId,
              sessionId: conversation.id,
              messageId: assistantMessage.id,
              toolCallId: mappedToolId,
              toolName: event.toolName,
              kind: mapToolKindToApprovalKind(event.toolKind),
              title: event.title,
              description: event.description,
              targetPath: relTarget,
              status: "pending",
              permissionOptions: event.options
            };
            approvals.push(approval);
            this.pendingPermissions.set(event.requestId, {
              runId,
              agentId,
              approval,
              ...(allowOpt ? { allowOptionId: allowOpt.optionId } : {}),
              ...(rejectOpt ? { rejectOptionId: rejectOpt.optionId } : {})
            });
            this.emitRunEvent({
              type: "approval-requested",
              runId,
              sessionId: conversation.id,
              messageId: assistantMessage.id,
              approval
            });
          } else if (event.type === "meta.updated") {
            if (event.providerLabel) providerLabel = event.providerLabel;
            if (typeof event.remainingDaily === "number") latestRemainingDaily = event.remainingDaily;
            this.emitRunEvent({
              type: "meta",
              runId,
              sessionId: conversation.id,
              messageId: assistantMessage.id,
              providerLabel,
              ...(latestRemainingDaily !== undefined ? { remainingDaily: latestRemainingDaily } : {})
            });
          } else if (event.type === "configuration.updated") {
            const tracked = this.activeProviderSessions.get(`${conversation.id}:${agentId}`);
            if (event.configOptions) {
              if (tracked) tracked.configOptions = event.configOptions;
              this.deps.models.recordDiscoveredConfigOptions(agentId, event.configOptions);
            }
            if (event.modeId && tracked) {
              tracked.modeId = event.modeId;
            }
          } else if (event.type === "session.completed") {
            if (event.stopReason === "cancelled") {
              wasCancelled = true;
            }
          } else if (event.type === "error") {
            if (event.code === "cancelled") {
              wasCancelled = true;
            } else {
              fatalError = {
                code: event.code,
                message: event.message,
                ...(event.requiresSignIn !== undefined ? { requiresSignIn: event.requiresSignIn } : {})
              };
            }
          }
        }

        await compileState.pendingRecord;

        if (fatalError || wasCancelled || controller.signal.aborted) {
          break;
        }
        if (!trackCompilation || !this.deps.compiler) {
          break;
        }

        const currentFingerprint = await computeWorkspaceFingerprint(cwd);
        const currentEngine = this.deps.compiler.getEngine ? await this.deps.compiler.getEngine() : null;
        const hasAnyWorkspaceMutation = currentFingerprint !== preTurnFingerprint;
        if (!compileState.sawCompileInTurn && !hasAnyWorkspaceMutation) {
          // Pure Q&A / read-only / engine-only turn without compile: do not auto-compile or trigger repair edits.
          break;
        }

        if (compileState.latestResult?.cancelled) {
          wasCancelled = true;
          break;
        }

        const engineChangedSinceLastCompile =
          compileState.latestResult !== null &&
          currentEngine !== null &&
          currentEngine !== compileState.latestResult.engine;

        const hasUnverifiedMutation =
          compileState.latestResult === null
            ? hasAnyWorkspaceMutation
            : currentFingerprint !== compileState.fingerprintAtLastCompile || engineChangedSinceLastCompile;

        if (hasUnverifiedMutation) {
          if (!compileState.sawCompileInTurn && !this.autoCompile) {
            break;
          }
          const compilable = this.deps.compiler.canCompile ? await this.deps.compiler.canCompile() : true;
          if (!compilable) {
            break;
          }

          const verifyToolId = `verify-compile-${String(repairRound + 1)}`;
          compileState.activeVerifyToolId = verifyToolId;
          upsertToolCall({
            id: verifyToolId,
            name: "compile_latex",
            arguments: {},
            status: "running",
            summary: "Compile LaTeX project"
          });

          try {
            const verifyResult = await this.deps.compiler.build();
            if (verifyResult.cancelled || controller.signal.aborted) {
              upsertToolCall({
                id: verifyToolId,
                name: "compile_latex",
                arguments: {},
                status: "error",
                summary: "Compilation cancelled"
              });
              wasCancelled = true;
              break;
            }
            const summary = await recordCompileResult(verifyResult);
            upsertToolCall({
              id: verifyToolId,
              name: "compile_latex",
              arguments: {},
              status: "completed",
              summary: !hasCompileErrors(verifyResult)
                ? `Compiled ${verifyResult.engine} · Success (${(verifyResult.duration / 1000).toFixed(1)}s)`
                : `Compiled ${verifyResult.engine} · ${String(verifyResult.errors.length)} ${
                    verifyResult.errors.length === 1 ? "error" : "errors"
                  }`,
              targetPath: verifyResult.rootDocument,
              compile: summary
            });
          } catch (compileError) {
            // Infrastructure failures (e.g., unavailable compiler runtime) are not
            // LaTeX source errors that the agent can fix by editing .tex files — exit loop cleanly.
            const errorMessage =
              compileError instanceof Error && compileError.message
                ? compileError.message
                : "Could not verify LaTeX compilation.";
            upsertToolCall({
              id: verifyToolId,
              name: "compile_latex",
              arguments: {},
              status: "error",
              summary: "Compile LaTeX project",
              errorMessage
            });
            break;
          } finally {
            compileState.activeVerifyToolId = null;
          }
        }

        const evaluatedCompile = compileState.latestResult;
        if (!evaluatedCompile || !hasCompileErrors(evaluatedCompile) || evaluatedCompile.offlineRequired) {
          // Verified build passed with 0 compile errors, or offline package download is required (not a .tex syntax issue).
          break;
        }

        const currentErrorSignature = buildCompileErrorSignature(evaluatedCompile);
        let previousRoundHadNoEdits = false;
        let repeatedSameErrors = false;

        if (repairRound > 0) {
          const sameFiles = currentFingerprint === fingerprintBeforeRepairRound;
          const sameEngine = engineBeforeRepairRound === null || currentEngine === engineBeforeRepairRound;
          if (sameFiles && sameEngine) {
            consecutiveNoMutationRepairs += 1;
            previousRoundHadNoEdits = true;
          } else {
            consecutiveNoMutationRepairs = 0;
          }

          if (previousErrorSignature !== null && currentErrorSignature === previousErrorSignature) {
            consecutiveIdenticalErrors += 1;
            repeatedSameErrors = true;
          } else {
            consecutiveIdenticalErrors = 0;
          }
        }

        const stopDueToNoEdits = consecutiveNoMutationRepairs >= MAX_CONSECUTIVE_NO_MUTATION_REPAIRS;
        const stopDueToIdenticalErrors = consecutiveIdenticalErrors >= MAX_CONSECUTIVE_IDENTICAL_ERRORS;
        const stopDueToRoundCap = repairRound >= maxRepairRounds;

        if (stopDueToNoEdits || stopDueToIdenticalErrors || stopDueToRoundCap) {
          const remainingCount = evaluatedCompile.errors.length;
          const remainingLabel =
            remainingCount > 0
              ? `${String(remainingCount)} compile ${remainingCount === 1 ? "error remains" : "errors remain"}`
              : "compilation is still failing";
          const reasonDetail = stopDueToNoEdits
            ? "the agent made no further file edits"
            : stopDueToIdenticalErrors
              ? "the same compile errors persisted across repeated fix attempts"
              : `reached the safety limit of ${String(maxRepairRounds)} automatic compile-fix ${
                  maxRepairRounds === 1 ? "pass" : "passes"
                }`;
          const noticePrefix =
            accumulatedText.length === 0 ? "" : accumulatedText.endsWith("\n\n") ? "" : accumulatedText.endsWith("\n") ? "\n" : "\n\n";
          const notice = `${noticePrefix}*(Automatic compile-fix stopped because ${reasonDetail}; ${remainingLabel}.)*`;
          accumulatedText += notice;
          this.emitRunEvent({
            type: "text-delta",
            runId,
            sessionId: conversation.id,
            messageId: assistantMessage.id,
            delta: notice
          });
          break;
        }

        fingerprintBeforeRepairRound = currentFingerprint;
        engineBeforeRepairRound = currentEngine;
        previousErrorSignature = currentErrorSignature;
        repairRound += 1;
        nextPromptText = buildCompileRepairPrompt({
          result: evaluatedCompile,
          repairRound,
          hasMcpTools: mcpServers.length > 0,
          agentId,
          previousRoundHadNoEdits,
          repeatedSameErrors
        });
        nextSystemContextPrefix = buildTurnModeDirective(permissionMode);
      }

      // Finalize workspace checkpoint and notify editor of any native disk mutations!
      if (checkpointHandle) {
        const finalized = await checkpointHandle.finalize().catch(() => ({ checkpoint: null, mutatedPaths: [] }));
        for (const mutatedPath of finalized.mutatedPaths) {
          this.deps.watcher?.markAgentMutation(mutatedPath);
        }
        if (finalized.checkpoint) {
          latestCheckpoint = finalized.checkpoint;
          // Checkpoint notifications follow the compile event. Only associate them
          // with its PDF when the source still matches, once for the entire batch.
          const latestCompile = compileState.latestResult;
          const compiledPdfUrl = latestCompile?.pdfUrl && !latestCompile.cancelled &&
            !wasCancelled && !controller.signal.aborted && finalized.checkpoint.changes.length > 0 &&
            compileState.fingerprintAtLastCompile === await computeWorkspaceFingerprint(cwd)
            ? latestCompile.pdfUrl : undefined;
          this.emitRunEvent({
            type: "checkpoint-updated",
            runId,
            sessionId: conversation.id,
            messageId: assistantMessage.id,
            checkpoint: finalized.checkpoint
          });
          for (const change of finalized.checkpoint.changes) {
            this.emitRunEvent({
              type: "file-mutated",
              runId,
              sessionId: conversation.id,
              ...(compiledPdfUrl ? { compiledPdfUrl } : {}),
              mutation: {
                path: change.path,
                kind: change.kind,
                ...(change.oldPath ? { oldPath: change.oldPath } : {})
              }
            });
          }
        }
      }

      const finalMessage: AiChatMessage = {
        ...assistantMessage,
        content: accumulatedText,
        ...(accumulatedThinking ? { thinking: accumulatedThinking } : {}),
        durationMs: Math.max(0, Date.now() - turnStartedAt),
        status: fatalError ? "error" : (wasCancelled || controller.signal.aborted) ? "cancelled" : "completed",
        providerLabel,
        agentId,
        ...(activeModelId ? { modelId: activeModelId } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(approvals.length > 0 ? { approvals } : {}),
        ...(latestPlan && latestPlan.length > 0 ? { plan: latestPlan } : {}),
        ...(latestCheckpoint ? { checkpoint: latestCheckpoint } : {}),
        ...(latestCompileSummary ? { compileSummary: latestCompileSummary } : {}),
        ...(fatalError
          ? {
              errorCode: mapAgentErrorToLegacyCode(fatalError.code),
              errorMessage: fatalError.message,
              requiresSignIn: Boolean(fatalError.requiresSignIn || fatalError.code === "auth_required")
            }
          : {})
      };

      const savedConversation: UnifiedConversation = {
        ...conversation,
        activeAgentId: agentId,
        ...(activeModelId ? { activeModelId } : {}),
        updatedAt: new Date().toISOString(),
        messages: conversation.messages.map((m) => (m.id === finalMessage.id ? finalMessage : m))
      };
      this.deps.sessions.saveConversation(savedConversation);

      this.quotas.invalidate(agentId);
      if (fatalError) {
        this.emitRunEvent({
          type: "run-error",
          runId,
          sessionId: conversation.id,
          message: finalMessage,
          code: mapAgentErrorToLegacyCode(fatalError.code),
          error: fatalError.message,
          requiresSignIn: Boolean(fatalError.requiresSignIn || fatalError.code === "auth_required")
        });
      } else if (wasCancelled || controller.signal.aborted) {
        this.emitRunEvent({
          type: "run-cancelled",
          runId,
          sessionId: conversation.id,
          message: finalMessage
        });
      } else {
        this.emitRunEvent({
          type: "run-completed",
          runId,
          sessionId: conversation.id,
          message: finalMessage,
          sessionTitle: savedConversation.title,
          ...(latestRemainingDaily !== undefined ? { remainingDaily: latestRemainingDaily } : {})
        });
      }
    } catch (caught) {
      const normalized = normalizeAgentError(caught, agentId);
      const isCancelled = normalized.code === "cancelled" || controller.signal.aborted;

      if (checkpointHandle) {
        const finalized = await checkpointHandle.finalize().catch(() => ({ checkpoint: null, mutatedPaths: [] }));
        if (finalized.checkpoint) {
          latestCheckpoint = finalized.checkpoint;
        }
      }

      const finalMessage: AiChatMessage = {
        ...assistantMessage,
        content: accumulatedText,
        ...(accumulatedThinking ? { thinking: accumulatedThinking } : {}),
        durationMs: Math.max(0, Date.now() - turnStartedAt),
        status: isCancelled ? "cancelled" : "error",
        providerLabel,
        agentId,
        ...(activeModelId ? { modelId: activeModelId } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(approvals.length > 0 ? { approvals } : {}),
        ...(latestPlan && latestPlan.length > 0 ? { plan: latestPlan } : {}),
        ...(latestCheckpoint ? { checkpoint: latestCheckpoint } : {}),
        ...(latestCompileSummary ? { compileSummary: latestCompileSummary } : {}),
        ...(!isCancelled
          ? {
              errorCode: mapAgentErrorToLegacyCode(normalized.code),
              errorMessage: normalized.message,
              requiresSignIn: normalized.code === "auth_required"
            }
          : {})
      };

      const savedConversation: UnifiedConversation = {
        ...conversation,
        updatedAt: new Date().toISOString(),
        messages: conversation.messages.map((m) => (m.id === finalMessage.id ? finalMessage : m))
      };
      this.deps.sessions.saveConversation(savedConversation);

      this.quotas.invalidate(agentId);
      if (isCancelled) {
        this.emitRunEvent({
          type: "run-cancelled",
          runId,
          sessionId: conversation.id,
          message: finalMessage
        });
      } else {
        this.emitRunEvent({
          type: "run-error",
          runId,
          sessionId: conversation.id,
          message: finalMessage,
          code: mapAgentErrorToLegacyCode(normalized.code),
          error: normalized.message,
          requiresSignIn: normalized.code === "auth_required"
        });
      }
    } finally {
      unsubscribeCompileResult?.();
      for (const [reqId, entry] of this.pendingPermissions.entries()) {
        if (entry.runId === runId) {
          this.pendingPermissions.delete(reqId);
        }
      }
      if (this.activeRun?.runId === runId) {
        this.activeRun = null;
      }
    }
  }

  cancel(runId?: string): boolean {
    if (!this.activeRun) return false;
    if (runId && this.activeRun.runId !== runId) return false;

    const current = this.activeRun;
    current.controller.abort();

    for (const [reqId, entry] of this.pendingPermissions.entries()) {
      if (entry.runId === current.runId) {
        this.pendingPermissions.delete(reqId);
        const provider = this.providers.get(entry.agentId);
        void provider?.respondPermission(reqId, { outcome: "cancelled" }).catch(() => undefined);
      }
    }

    if (current.providerSessionId) {
      const provider = this.providers.get(current.agentId);
      void provider?.cancel(current.providerSessionId).catch(() => undefined);
    }

    if (current.isWriteCapable) {
      void this.deps.compiler?.cancel?.().catch(() => undefined);
    }
    return true;
  }

  clearAgentSessions(agentId?: AgentId): void {
    if (!agentId) {
      this.activeProviderSessions.clear();
      return;
    }
    for (const key of [...this.activeProviderSessions.keys()]) {
      if (key.endsWith(`:${agentId}`)) {
        this.activeProviderSessions.delete(key);
      }
    }
  }

  async onProjectClosed(): Promise<void> {
    this.cancel();
    this.activeProviderSessions.clear();
    await Promise.all([...this.providers.values()].map((provider) => provider.dispose().catch(() => undefined)));
    await this.deps.runtime.disposeAll();
  }

  async dispose(): Promise<void> {
    await this.onProjectClosed();
    this.providers.clear();
    this.capabilitiesCache.clear();
  }
}
