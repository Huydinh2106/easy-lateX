import type { ContentBlock, McpServer, Stream } from "@agentclientprotocol/sdk";
import type {
  AgentAuthStatus,
  AgentConfigOption,
  AgentId,
  AgentModelDiscoveryResult,
  AgentPermissionMode
} from "../../../shared/contracts/ai";
import type { AgentCapabilities } from "../../core/agent-capabilities";
import {
  AgentAuthRequiredError,
  AgentError,
  AgentProcessCrashedError,
  AgentUnsupportedCapabilityError,
  normalizeAgentError
} from "../../core/agent-errors";
import type { AgentEvent } from "../../core/agent-events";
import type {
  AgentProvider,
  AgentSession,
  AuthOptions,
  AuthResult,
  McpServerConnectionSpec,
  PermissionResolution,
  PromptInput,
  RestoreSessionOptions,
  SessionOptions
} from "../../core/agent-provider";
import type { PermissionManager } from "../../permissions/permission-manager";
import type { AgentDefinition } from "../../registry/agent-config";
import type { RuntimeManager } from "../../runtime/runtime-manager";
import { AcpClient } from "./acp-client";
import {
  extractModelDiscoveryFromConfigOptions,
  mapSessionConfigOptions
} from "./acp-event-mapper";
import { createStdioAcpTransport, type AcpTransportHandle } from "./acp-transport";

export interface AcpAgentProviderDeps {
  definition: AgentDefinition;
  runtimeManager: RuntimeManager;
  permissions: PermissionManager;
  getApiKey?: (() => Promise<string | null>) | undefined;
  isSecureStoragePersistent?: (() => boolean) | undefined;
  getDefaultCwd: () => string;
  onAuthUrl?: ((url: string, message?: string) => Promise<void> | void) | undefined;
  /** Optional custom stream factory used by protocol integration tests (bypasses subprocess spawn). */
  customStreamFactory?: (() => Promise<Stream>) | undefined;
}

function toAcpMcpServers(
  specs: McpServerConnectionSpec[] | undefined,
  capabilities: AgentCapabilities
): McpServer[] {
  if (!specs || specs.length === 0) return [];
  const servers: McpServer[] = [];
  for (const spec of specs) {
    if (spec.transport === "http" && spec.url) {
      if (!capabilities.supportsMcpHttp) continue;
      servers.push({
        type: "http",
        name: spec.name,
        url: spec.url,
        headers: spec.headers ?? []
      });
    } else if (spec.transport === "stdio" && spec.command) {
      servers.push({
        name: spec.name,
        command: spec.command,
        args: spec.args ?? [],
        env: spec.env ?? []
      });
    }
  }
  return servers;
}

interface SessionModeMetadata {
  modeId?: string | undefined;
  availableModes: Array<{ id: string; name: string; description?: string | undefined }>;
}

function findModeConfigOption(configOptions: AgentConfigOption[]): AgentConfigOption | undefined {
  return configOptions.find(
    (c) => c.type === "select" && (c.category === "mode" || c.id.toLowerCase() === "mode")
  );
}

function extractModeMetadata(
  wireModes:
    | {
        currentModeId?: string | undefined;
        availableModes?: Array<{ id: string; name: string; description?: string | null | undefined }> | undefined;
      }
    | null
    | undefined,
  configOptions: AgentConfigOption[]
): SessionModeMetadata {
  const modeCfg = findModeConfigOption(configOptions);
  const fromWire = (wireModes?.availableModes ?? []).map((m) => ({
    id: m.id,
    name: m.name,
    ...(m.description ? { description: m.description } : {})
  }));
  const fromConfig = (modeCfg?.options ?? []).map((o) => ({
    id: o.value,
    name: o.name,
    ...(o.description ? { description: o.description } : {})
  }));
  const availableModes = fromWire.length > 0 ? fromWire : fromConfig;
  const modeId =
    wireModes?.currentModeId ??
    (typeof modeCfg?.currentValue === "string" ? modeCfg.currentValue : undefined);
  return {
    ...(modeId ? { modeId } : {}),
    availableModes
  };
}

export class AcpAgentProvider implements AgentProvider {
  readonly agentId: AgentId;
  readonly protocol = "acp" as const;

  private transport: AcpTransportHandle | null = null;
  private client: AcpClient | null = null;
  private capabilities: AgentCapabilities | null = null;
  private spawnedCwd: string | null = null;
  private readonly sessionWorkspaces = new Map<string, string>();
  private readonly sessionConfigOptions = new Map<string, AgentConfigOption[]>();
  private readonly sessionModes = new Map<string, SessionModeMetadata>();
  private lastConfigOptions: AgentConfigOption[] = [];
  private initPromise: Promise<AgentCapabilities> | null = null;
  private lastKnownAuthStatus: AgentAuthStatus | null = null;
  private discoveredPlanLabel: string | undefined;
  private sessionVerifiedAuth = false;

  constructor(private readonly deps: AcpAgentProviderDeps) {
    this.agentId = deps.definition.id;
  }

  isAlive(): boolean {
    if (!this.client || this.client.isClosed) return false;
    if (this.transport && this.transport.isClosed()) return false;
    return true;
  }

  async initialize(preferredCwd?: string): Promise<AgentCapabilities> {
    if (
      this.isAlive() &&
      this.capabilities &&
      (this.deps.customStreamFactory || !preferredCwd || !this.spawnedCwd || this.spawnedCwd === preferredCwd)
    ) {
      return this.capabilities;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    const task = this.startAndInitialize(preferredCwd).finally(() => {
      if (this.initPromise === task) this.initPromise = null;
    });
    this.initPromise = task;
    return task;
  }

  private async startAndInitialize(preferredCwd?: string): Promise<AgentCapabilities> {
    await this.dispose();

    const env: Record<string, string | undefined> = {};
    let isolatedHomeDir: string | undefined;
    if (this.deps.definition.auth.isolatedHomeEnvVar || this.deps.definition.auth.buildIsolatedHomeArgs) {
      isolatedHomeDir = await this.deps.runtimeManager.ensureIsolatedHomeDir(this.agentId);
      if (this.deps.definition.auth.isolatedHomeEnvVar) {
        env[this.deps.definition.auth.isolatedHomeEnvVar] = isolatedHomeDir;
      }
    }
    const extraArgs =
      isolatedHomeDir && this.deps.definition.auth.buildIsolatedHomeArgs
        ? this.deps.definition.auth.buildIsolatedHomeArgs(isolatedHomeDir)
        : undefined;
    const apiKey = await this.deps.getApiKey?.().catch(() => null);
    if (apiKey && this.deps.definition.auth.apiKeyEnvVar) {
      env[this.deps.definition.auth.apiKeyEnvVar] = apiKey;
      if (this.deps.definition.auth.fallbackApiKeyEnvVar) {
        env[this.deps.definition.auth.fallbackApiKeyEnvVar] = apiKey;
      }
    } else if (this.deps.definition.auth.isolateApiKeyEnv) {
      if (this.deps.definition.auth.apiKeyEnvVar) {
        env[this.deps.definition.auth.apiKeyEnvVar] = undefined;
      }
      if (this.deps.definition.auth.fallbackApiKeyEnvVar) {
        env[this.deps.definition.auth.fallbackApiKeyEnvVar] = undefined;
      }
    }
    if (this.deps.definition.buildModeEnv) {
      Object.assign(env, this.deps.definition.buildModeEnv(this.deps.permissions.getMode()));
    }

    let stream: Stream;
    if (this.deps.customStreamFactory) {
      stream = await this.deps.customStreamFactory();
    } else {
      const effectiveCwd = preferredCwd ?? this.deps.getDefaultCwd();
      const processHandle = await this.deps.runtimeManager.spawnAgent(this.deps.definition, {
        cwd: effectiveCwd,
        env,
        ...(extraArgs && extraArgs.length > 0 ? { extraArgs } : {})
      });
      this.spawnedCwd = effectiveCwd;
      this.transport = createStdioAcpTransport(processHandle);
      stream = this.transport.stream;
    }

    const client = new AcpClient({
      agentId: this.agentId,
      stream,
      permissions: this.deps.permissions,
      getWorkspaceRoot: (sessionId) => this.sessionWorkspaces.get(sessionId) ?? this.deps.getDefaultCwd(),
      onAuthUrl: this.deps.onAuthUrl
    });

    client.subscribe((event) => {
      if (event.type === "configuration.updated") {
        if (event.configOptions) {
          this.sessionConfigOptions.set(event.sessionId, event.configOptions);
          this.lastConfigOptions = event.configOptions;
          const fromCfg = extractModeMetadata(undefined, event.configOptions);
          if (fromCfg.modeId || fromCfg.availableModes.length > 0) {
            const prev = this.sessionModes.get(event.sessionId);
            this.sessionModes.set(event.sessionId, {
              modeId: fromCfg.modeId ?? prev?.modeId,
              availableModes: fromCfg.availableModes.length > 0 ? fromCfg.availableModes : (prev?.availableModes ?? [])
            });
          }
        }
        if (event.modeId) {
          const prev = this.sessionModes.get(event.sessionId);
          this.sessionModes.set(event.sessionId, {
            modeId: event.modeId,
            availableModes: prev?.availableModes ?? []
          });
        }
      }
    });

    this.client = client;

    // Electron can report exit before stdout closes. Reject pending ACP
    // requests immediately instead of waiting for the initialize timeout.
    const transport = this.transport;
    const stopWatchingExit = transport?.onExit(() => client.close());
    try {
      if (transport?.isClosed()) client.close();
      const rawCaps = await client.initialize(this.deps.definition.modes.supportsFullAccess);
      const caps: AgentCapabilities = {
        ...rawCaps,
        supportsBrowserAuth:
          rawCaps.supportsBrowserAuth ||
          this.deps.definition.auth.supportedMethods.includes("browser") ||
          this.deps.definition.auth.supportedMethods.includes("terminal"),
        supportsApiKeyAuth:
          rawCaps.supportsApiKeyAuth ||
          this.deps.definition.auth.supportedMethods.includes("api-key")
      };
      this.capabilities = caps;

      if (apiKey && this.deps.definition.auth.authenticateApiKeyOnStart) {
        const apiKeyMethodId =
          this.deps.definition.auth.preferredApiKeyMethodId ??
          caps.authMethods.find((m) => m.kind === "api-key")?.id;
        if (
          apiKeyMethodId &&
          (caps.authMethods.length === 0 || caps.authMethods.some((m) => m.id === apiKeyMethodId))
        ) {
          await client.authenticate(apiKeyMethodId);
          this.sessionVerifiedAuth = true;
          this.lastKnownAuthStatus = {
            agentId: this.agentId,
            state: "authenticated",
            method: "api-key",
            hasApiKey: true,
            secureStorageAvailable: Boolean(this.deps.isSecureStoragePersistent?.()),
            availableMethods: caps.authMethods
          };
        }
      }

      return caps;
    } catch (error) {
      const exited = transport?.isClosed();
      const stderr = transport?.getRecentStderr();
      await this.dispose();
      const base = normalizeAgentError(error, this.agentId);
      if (exited || stderr) {
        const message = exited ? `Agent "${this.agentId}" exited during initialization.` : base.message;
        const lines = stderr?.split(/\r?\n/);
        const detail = lines?.find((line) => /^\w*Error\b/.test(line)) ?? lines?.find((line) => line.trim());
        throw new AgentProcessCrashedError(this.agentId, detail ? `${message} ${detail.slice(0, 400)}` : message, error);
      }
      throw base;
    } finally {
      stopWatchingExit?.();
    }
  }

  private async ensureClient(targetCwd?: string): Promise<{ client: AcpClient; capabilities: AgentCapabilities }> {
    const capabilities = await this.initialize(targetCwd);
    if (!this.client || this.client.isClosed) {
      throw new AgentProcessCrashedError(this.agentId, `ACP connection to "${this.agentId}" is not active.`);
    }
    return { client: this.client, capabilities };
  }

  async getAuthStatus(): Promise<AgentAuthStatus> {
    const hasApiKey = Boolean(await this.deps.getApiKey?.().catch(() => null));
    const secureStorageAvailable = Boolean(this.deps.isSecureStoragePersistent?.());

    if (!this.isAlive()) {
      try {
        await this.initialize();
      } catch (error) {
        return {
          agentId: this.agentId,
          state: "unknown",
          hasApiKey,
          secureStorageAvailable,
          availableMethods: this.capabilities?.authMethods ?? [],
          message: normalizeAgentError(error, this.agentId).message
        };
      }
    }

    const caps = this.capabilities;
    const availableMethods = caps?.authMethods ?? [];

    const probed = await this.client?.probeAuthStatus().catch(() => null);
    if (probed && probed.state !== "unknown") {
      if (probed.state === "authenticated") {
        this.sessionVerifiedAuth = true;
      } else {
        this.sessionVerifiedAuth = false;
      }
      const planLabel = probed.planLabel ?? this.discoveredPlanLabel;
      const status: AgentAuthStatus = {
        agentId: this.agentId,
        state: probed.state,
        ...(probed.accountLabel ? { accountLabel: probed.accountLabel } : {}),
        ...(planLabel ? { planLabel } : {}),
        ...(probed.method
          ? { method: /api/i.test(probed.method) ? "api-key" : "browser" }
          : probed.state === "authenticated"
            ? { method: hasApiKey ? "api-key" : "native" }
            : {}),
        hasApiKey,
        secureStorageAvailable,
        availableMethods
      };
      this.lastKnownAuthStatus = status;
      return status;
    }

    if (hasApiKey) {
      const status: AgentAuthStatus = {
        agentId: this.agentId,
        state: "authenticated",
        method: "api-key",
        hasApiKey: true,
        secureStorageAvailable,
        availableMethods
      };
      this.lastKnownAuthStatus = status;
      return status;
    }

    if (this.sessionVerifiedAuth) {
      const planLabel = this.discoveredPlanLabel ?? this.lastKnownAuthStatus?.planLabel;
      const status: AgentAuthStatus = {
        agentId: this.agentId,
        state: "authenticated",
        method: "native",
        ...(this.lastKnownAuthStatus?.accountLabel ? { accountLabel: this.lastKnownAuthStatus.accountLabel } : {}),
        ...(planLabel ? { planLabel } : {}),
        hasApiKey: false,
        secureStorageAvailable,
        availableMethods
      };
      this.lastKnownAuthStatus = status;
      return status;
    }

    const fallback: AgentAuthStatus = this.lastKnownAuthStatus ?? {
      agentId: this.agentId,
      state: "unknown",
      hasApiKey: false,
      secureStorageAvailable,
      availableMethods,
      ...(this.deps.definition.auth.policyNote ? { message: this.deps.definition.auth.policyNote } : {})
    };
    return fallback;
  }

  async authenticate(options: AuthOptions): Promise<AuthResult> {
    const { client, capabilities } = await this.ensureClient();
    if (options.onAuthUrl) {
      client.setAuthUrlHandler(options.onAuthUrl);
    }

    const advertisedIds = new Set(capabilities.authMethods.map((m) => m.id));
    const pickIfAdvertised = (candidate?: string): string | undefined =>
      candidate && (advertisedIds.size === 0 || advertisedIds.has(candidate)) ? candidate : undefined;

    const chosenMethodId =
      pickIfAdvertised(options.methodId) ??
      (options.apiKey
        ? pickIfAdvertised(this.deps.definition.auth.preferredApiKeyMethodId) ??
          capabilities.authMethods.find((m) => m.kind === "api-key")?.id
        : pickIfAdvertised(this.deps.definition.auth.preferredBrowserMethodId) ??
          capabilities.authMethods.find((m) => m.kind === "browser")?.id ??
          capabilities.authMethods.find((m) => m.kind === "terminal")?.id ??
          capabilities.authMethods[0]?.id);

    const chosenMethod = chosenMethodId
      ? capabilities.authMethods.find((m) => m.id === chosenMethodId)
      : undefined;

    if (!chosenMethodId) {
      if (options.apiKey && this.deps.definition.auth.apiKeyEnvVar) {
        // Restart process so newly persisted API key env var is picked up.
        await this.dispose();
        await this.initialize();
        const status = await this.getAuthStatus();
        return { authenticated: status.state === "authenticated", status };
      }
      throw new AgentUnsupportedCapabilityError(this.agentId, "interactive authentication");
    }

    if (chosenMethod?.kind === "terminal") {
      try {
        const authEnv: Record<string, string | undefined> = {
          ...(chosenMethod.env ?? {})
        };
        let isolatedHomeDir: string | undefined;
        if (this.deps.definition.auth.isolatedHomeEnvVar || this.deps.definition.auth.buildIsolatedHomeArgs) {
          isolatedHomeDir = await this.deps.runtimeManager.ensureIsolatedHomeDir(this.agentId);
          if (this.deps.definition.auth.isolatedHomeEnvVar) {
            authEnv[this.deps.definition.auth.isolatedHomeEnvVar] = isolatedHomeDir;
          }
        }
        const isolatedHomeArgs =
          isolatedHomeDir && this.deps.definition.auth.buildIsolatedHomeArgs
            ? this.deps.definition.auth.buildIsolatedHomeArgs(isolatedHomeDir)
            : [];
        if (this.deps.definition.auth.apiKeyEnvVar) {
          authEnv[this.deps.definition.auth.apiKeyEnvVar] = undefined;
        }
        if (this.deps.definition.auth.fallbackApiKeyEnvVar) {
          authEnv[this.deps.definition.auth.fallbackApiKeyEnvVar] = undefined;
        }

        const previousCwd = this.spawnedCwd ?? undefined;
        await this.deps.runtimeManager.runTerminalAuth(this.deps.definition, {
          cwd: previousCwd ?? this.deps.getDefaultCwd(),
          args: [...isolatedHomeArgs, ...(chosenMethod.args ?? [])],
          env: authEnv,
          signal: options.signal,
          onAuthUrl: options.onAuthUrl
        });

        this.lastConfigOptions = [];
        await this.dispose();
        await this.initialize(previousCwd);
        const status = await this.getAuthStatus();
        const authenticated = status.state === "authenticated" || status.state === "unknown";
        const resolvedStatus: AgentAuthStatus = authenticated
          ? {
              ...status,
              state: "authenticated",
              method: status.method ?? "browser"
            }
          : {
              ...status,
              state: "unauthenticated",
              message:
                status.message ??
                `Sign-in finished, but ${this.deps.definition.name} did not report an active session.`
            };
        this.sessionVerifiedAuth = authenticated;
        this.lastKnownAuthStatus = resolvedStatus;
        return {
          authenticated,
          status: resolvedStatus,
          ...(authenticated ? {} : { message: resolvedStatus.message })
        };
      } catch (error) {
        const normalized = normalizeAgentError(error, this.agentId);
        const refreshed = await this.getAuthStatus().catch(() => null);
        const status: AgentAuthStatus = refreshed && refreshed.state === "authenticated"
          ? refreshed
          : {
              agentId: this.agentId,
              state: "unauthenticated",
              hasApiKey: Boolean(await this.deps.getApiKey?.().catch(() => null)),
              secureStorageAvailable: Boolean(this.deps.isSecureStoragePersistent?.()),
              availableMethods: capabilities.authMethods,
              message: normalized.message
            };
        this.lastKnownAuthStatus = status;
        return { authenticated: status.state === "authenticated", status, message: normalized.message };
      } finally {
        client.setAuthUrlHandler(this.deps.onAuthUrl);
      }
    }

    try {
      await client.authenticate(chosenMethodId, options.signal);
      this.lastConfigOptions = [];
      this.sessionVerifiedAuth = true;
      const status = await this.getAuthStatus();
      const authenticatedStatus: AgentAuthStatus = {
        ...status,
        state: "authenticated",
        method: options.apiKey ? "api-key" : "browser"
      };
      this.lastKnownAuthStatus = authenticatedStatus;
      return { authenticated: true, status: authenticatedStatus };
    } catch (error) {
      const normalized = normalizeAgentError(error, this.agentId);
      const refreshed = await this.getAuthStatus().catch(() => null);
      const status: AgentAuthStatus = refreshed && refreshed.state === "authenticated"
        ? refreshed
        : {
            agentId: this.agentId,
            state: "unauthenticated",
            hasApiKey: Boolean(await this.deps.getApiKey?.().catch(() => null)),
            secureStorageAvailable: Boolean(this.deps.isSecureStoragePersistent?.()),
            availableMethods: capabilities.authMethods,
            message: normalized.message
          };
      this.lastKnownAuthStatus = status;
      return { authenticated: status.state === "authenticated", status, message: normalized.message };
    } finally {
      client.setAuthUrlHandler(this.deps.onAuthUrl);
    }
  }

  async logout(): Promise<void> {
    if (!this.isAlive()) {
      this.lastKnownAuthStatus = null;
      this.sessionVerifiedAuth = false;
      return;
    }
    try {
      await this.client?.logout();
    } catch {
      // Some ACP runtimes may not implement logout; still dispose process cleanly.
    }
    this.lastConfigOptions = [];
    this.lastKnownAuthStatus = null;
    this.discoveredPlanLabel = undefined;
    this.sessionVerifiedAuth = false;
    await this.dispose();
  }

  async createSession(options: SessionOptions): Promise<AgentSession> {
    const { client, capabilities } = await this.ensureClient(options.cwd);
    const mcpServers = toAcpMcpServers(options.mcpServers, capabilities);

    let response;
    try {
      response = await client.newSession({
        cwd: options.cwd,
        mcpServers,
        ...(options.systemInstructions ? { systemInstructions: options.systemInstructions } : {})
      });
    } catch (error) {
      const normalized = normalizeAgentError(error, this.agentId);
      if (normalized.code === "auth_required") {
        this.sessionVerifiedAuth = false;
        this.lastKnownAuthStatus = {
          agentId: this.agentId,
          state: "unauthenticated",
          hasApiKey: Boolean(await this.deps.getApiKey?.().catch(() => null)),
          secureStorageAvailable: Boolean(this.deps.isSecureStoragePersistent?.()),
          availableMethods: capabilities.authMethods,
          message: normalized.message
        };
        throw new AgentAuthRequiredError(this.agentId, normalized.message);
      }
      throw normalized;
    }

    const sessionId = response.sessionId;
    this.sessionVerifiedAuth = true;
    const wireMeta = (response as { _meta?: Record<string, unknown> })._meta;
    const agyMeta = wireMeta?.antigravity;
    if (agyMeta && typeof agyMeta === "object") {
      const tier = (agyMeta as Record<string, unknown>).tier;
      if (tier && typeof tier === "object" && typeof (tier as Record<string, unknown>).name === "string") {
        const tierName = ((tier as Record<string, unknown>).name as string).trim();
        if (tierName) {
          this.discoveredPlanLabel = tierName;
        }
      }
    }
    this.sessionWorkspaces.set(sessionId, options.cwd);

    let configOptions = mapSessionConfigOptions(response.configOptions);
    this.sessionConfigOptions.set(sessionId, configOptions);
    if (configOptions.length > 0) this.lastConfigOptions = configOptions;

    const modeMeta = extractModeMetadata(response.modes, configOptions);
    this.sessionModes.set(sessionId, modeMeta);

    // Map Easy LaTeX permission mode -> real agent mode/sandbox on the newly created session.
    const desiredPermissionMode = options.permissionMode ?? this.deps.permissions.getMode();
    const modeId = await this.syncPermissionMode(sessionId, desiredPermissionMode);
    configOptions = this.sessionConfigOptions.get(sessionId) ?? configOptions;
    const availableModes = this.sessionModes.get(sessionId)?.availableModes;
    const returnedModes = availableModes && availableModes.length > 0 ? availableModes : undefined;

    // Apply preferred model & thinking level if advertised by this session's config options.
    if (options.modelId) {
      const modelCfg = configOptions.find((c) => c.type === "select" && (c.category === "model" || c.id === "model"));
      if (modelCfg && modelCfg.currentValue !== options.modelId && modelCfg.options?.some((o) => o.value === options.modelId)) {
        try {
          const updated = await client.setSessionConfigOption(sessionId, modelCfg.id, options.modelId);
          configOptions = mapSessionConfigOptions(updated);
          this.sessionConfigOptions.set(sessionId, configOptions);
          this.lastConfigOptions = configOptions;
        } catch {
          // Ignore unavailable model preference and keep agent default.
        }
      }
    }

    if (options.thinkingLevel) {
      const thinkCfg = configOptions.find(
        (c) => c.type === "select" && (c.category === "thought_level" || /think|reason|effort/i.test(c.id))
      );
      if (thinkCfg && thinkCfg.currentValue !== options.thinkingLevel && thinkCfg.options?.some((o) => o.value === options.thinkingLevel)) {
        try {
          const updated = await client.setSessionConfigOption(sessionId, thinkCfg.id, options.thinkingLevel);
          configOptions = mapSessionConfigOptions(updated);
          this.sessionConfigOptions.set(sessionId, configOptions);
          this.lastConfigOptions = configOptions;
        } catch {
          // Ignore unavailable thinking level.
        }
      }
    }

    return {
      sessionId,
      agentId: this.agentId,
      cwd: options.cwd,
      ...(modeId ? { modeId } : {}),
      ...(returnedModes ? { availableModes: returnedModes } : {}),
      configOptions
    };
  }

  async restoreSession(options: RestoreSessionOptions): Promise<AgentSession> {
    const { client, capabilities } = await this.ensureClient(options.cwd);
    const mcpServers = toAcpMcpServers(options.mcpServers, capabilities);
    const desiredPermissionMode = options.permissionMode ?? this.deps.permissions.getMode();

    if (capabilities.supportsSessionResume) {
      const resumed = await client.resumeSession({
        sessionId: options.sessionId,
        cwd: options.cwd,
        mcpServers
      });
      this.sessionWorkspaces.set(options.sessionId, options.cwd);
      let configOptions = mapSessionConfigOptions(resumed.configOptions);
      this.sessionConfigOptions.set(options.sessionId, configOptions);
      if (configOptions.length > 0) this.lastConfigOptions = configOptions;
      const modeMeta = extractModeMetadata(resumed.modes, configOptions);
      this.sessionModes.set(options.sessionId, modeMeta);
      const modeId = await this.syncPermissionMode(options.sessionId, desiredPermissionMode);
      configOptions = this.sessionConfigOptions.get(options.sessionId) ?? configOptions;
      const availableModes = this.sessionModes.get(options.sessionId)?.availableModes;
      return {
        sessionId: options.sessionId,
        agentId: this.agentId,
        cwd: options.cwd,
        ...(modeId ? { modeId } : {}),
        ...(availableModes && availableModes.length > 0 ? { availableModes } : {}),
        configOptions
      };
    }

    if (capabilities.supportsSessionLoad) {
      const loaded = await client.loadSession({
        sessionId: options.sessionId,
        cwd: options.cwd,
        mcpServers
      });
      this.sessionWorkspaces.set(options.sessionId, options.cwd);
      let configOptions = mapSessionConfigOptions(loaded.configOptions);
      this.sessionConfigOptions.set(options.sessionId, configOptions);
      if (configOptions.length > 0) this.lastConfigOptions = configOptions;
      const modeMeta = extractModeMetadata(loaded.modes, configOptions);
      this.sessionModes.set(options.sessionId, modeMeta);
      const modeId = await this.syncPermissionMode(options.sessionId, desiredPermissionMode);
      configOptions = this.sessionConfigOptions.get(options.sessionId) ?? configOptions;
      const availableModes = this.sessionModes.get(options.sessionId)?.availableModes;
      return {
        sessionId: options.sessionId,
        agentId: this.agentId,
        cwd: options.cwd,
        ...(modeId ? { modeId } : {}),
        ...(availableModes && availableModes.length > 0 ? { availableModes } : {}),
        configOptions
      };
    }

    throw new AgentUnsupportedCapabilityError(this.agentId, "session restore");
  }

  async listModels(sessionId?: string): Promise<AgentModelDiscoveryResult> {
    const known = (sessionId ? this.sessionConfigOptions.get(sessionId) : undefined) ?? this.lastConfigOptions;
    if (known.length > 0) {
      return extractModelDiscoveryFromConfigOptions(this.agentId, known);
    }

    // If no session has published configOptions yet, initialize and probe via a fresh session if possible.
    if (!this.isAlive()) {
      await this.initialize();
    }

    try {
      const probeSession = await this.createSession({ cwd: this.deps.getDefaultCwd() });
      return extractModelDiscoveryFromConfigOptions(this.agentId, probeSession.configOptions);
    } catch (error) {
      const normalized = normalizeAgentError(error, this.agentId);
      return {
        agentId: this.agentId,
        supported: false,
        models: [],
        thinkingLevels: [],
        configOptions: [],
        message: normalized.message
      };
    }
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string | boolean
  ): Promise<AgentConfigOption[]> {
    const { client } = await this.ensureClient();
    const raw = await client.setSessionConfigOption(sessionId, configId, value);
    const mapped = mapSessionConfigOptions(raw);
    this.sessionConfigOptions.set(sessionId, mapped);
    this.lastConfigOptions = mapped;
    return mapped;
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    const { client } = await this.ensureClient();
    const knownConfigs = this.sessionConfigOptions.get(sessionId) ?? [];
    const modeCfg = findModeConfigOption(knownConfigs);
    try {
      await client.setSessionMode(sessionId, modeId);
    } catch (error) {
      // Fallback for ACP v2 / config-option-only servers where mode is controlled via session/set_config_option.
      if (modeCfg) {
        await this.setConfigOption(sessionId, modeCfg.id, modeId);
      } else {
        throw error;
      }
    }

    const prevMeta = this.sessionModes.get(sessionId);
    this.sessionModes.set(sessionId, {
      modeId,
      availableModes: prevMeta?.availableModes ?? []
    });

    const latestConfigs = this.sessionConfigOptions.get(sessionId);
    if (latestConfigs && latestConfigs.some((c) => c.type === "select" && (c.category === "mode" || c.id.toLowerCase() === "mode"))) {
      const updatedConfigs = latestConfigs.map((c) =>
        c.type === "select" && (c.category === "mode" || c.id.toLowerCase() === "mode")
          ? { ...c, currentValue: modeId }
          : c
      );
      this.sessionConfigOptions.set(sessionId, updatedConfigs);
      this.lastConfigOptions = updatedConfigs;
    }
  }

  async syncPermissionMode(sessionId: string, permissionMode: AgentPermissionMode): Promise<string | undefined> {
    const meta = this.sessionModes.get(sessionId) ?? extractModeMetadata(undefined, this.sessionConfigOptions.get(sessionId) ?? []);
    const availableIds = meta.availableModes.map((m) => m.id);
    const effectivePermissionMode: AgentPermissionMode =
      permissionMode === "full-access" && !this.deps.definition.modes.supportsFullAccess
        ? "agent"
        : permissionMode;
    const targetModeId = this.deps.permissions.resolveAgentModeId(
      this.deps.definition,
      effectivePermissionMode,
      availableIds
    );
    if (!targetModeId) {
      return meta.modeId;
    }
    if (meta.modeId === targetModeId) {
      return meta.modeId;
    }
    try {
      await this.setMode(sessionId, targetModeId);
      return targetModeId;
    } catch {
      // Keep current mode metadata untouched so if it was a transient error it can be retried,
      // while PermissionManager still enforces Ask/Agent boundaries on every requestPermission.
      return meta.modeId;
    }
  }

  async *prompt(sessionId: string, input: PromptInput): AsyncIterable<AgentEvent> {
    const { client } = await this.ensureClient();

    const blocks: ContentBlock[] = [];
    const composedText = input.systemContextPrefix
      ? `${input.systemContextPrefix}\n\n${input.text}`
      : input.text;
    blocks.push({ type: "text", text: composedText });

    for (const img of input.images ?? []) {
      blocks.push({
        type: "image",
        mimeType: img.mimeType,
        data: img.dataBase64
      });
    }

    for (const link of input.resourceLinks ?? []) {
      blocks.push({
        type: "resource_link",
        uri: link.uri,
        name: link.name,
        ...(link.mimeType ? { mimeType: link.mimeType } : {}),
        ...(link.description ? { description: link.description } : {})
      });
    }

    const queue: AgentEvent[] = [];
    let notifyWaiter: (() => void) | null = null;
    let done = false;
    let accumulatedText = "";

    const push = (event: AgentEvent) => {
      if (event.type === "message.delta") {
        accumulatedText += event.text;
      }
      queue.push(event);
      const wake = notifyWaiter;
      notifyWaiter = null;
      wake?.();
    };

    const unsubscribe = client.subscribe((event) => {
      if (event.type === "error" || event.sessionId === sessionId) {
        push(event);
      }
    });

    const onTransportExit = this.transport?.onExit((code, signal) => {
      if (!done) {
        const stderr = this.transport?.getRecentStderr();
        push({
          type: "error",
          sessionId,
          code: "process_crashed",
          message: `Agent "${this.agentId}" exited unexpectedly (code=${String(code)}, signal=${String(signal)})${stderr ? `: ${stderr.slice(-300)}` : ""}`,
          retryable: true
        });
        done = true;
        const wake = notifyWaiter;
        notifyWaiter = null;
        wake?.();
      }
    });

    const promptPromise = client
      .sendPrompt(sessionId, blocks, input.signal)
      .then((response) => {
        push({
          type: "message.completed",
          sessionId,
          text: accumulatedText,
          stopReason: response.stopReason
        });
        push({
          type: "session.completed",
          sessionId,
          stopReason: response.stopReason
        });
      })
      .catch((error) => {
        const normalized = normalizeAgentError(error, this.agentId);
        push({
          type: "error",
          sessionId,
          code: normalized.code,
          message: normalized.message,
          retryable: normalized.retryable
        });
      })
      .finally(() => {
        done = true;
        const wake = notifyWaiter;
        notifyWaiter = null;
        wake?.();
      });

    try {
      while (!done || queue.length > 0) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => {
            notifyWaiter = resolve;
          });
          continue;
        }
        const next = queue.shift()!;
        yield next;
      }
      await promptPromise;
    } finally {
      unsubscribe();
      onTransportExit?.();
    }
  }

  respondPermission(requestId: string, resolution: PermissionResolution): Promise<void> {
    if (!this.client) {
      throw new AgentError("protocol_error", "No active ACP client to resolve permission request.", {
        agentId: this.agentId
      });
    }
    this.client.resolvePermission(requestId, resolution);
    return Promise.resolve();
  }

  async cancel(sessionId: string): Promise<void> {
    if (!this.client || this.client.isClosed) return;
    await this.client.cancel(sessionId);
  }

  async dispose(): Promise<void> {
    const client = this.client;
    const transport = this.transport;
    this.client = null;
    this.transport = null;
    this.capabilities = null;
    this.spawnedCwd = null;
    this.lastConfigOptions = [];
    this.lastKnownAuthStatus = null;
    this.discoveredPlanLabel = undefined;
    this.sessionVerifiedAuth = false;
    this.sessionWorkspaces.clear();
    this.sessionConfigOptions.clear();
    this.sessionModes.clear();
    client?.close();
    await transport?.close();
  }
}
