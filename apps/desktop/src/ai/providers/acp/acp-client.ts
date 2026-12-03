import {
  client as createAcpClientApp,
  methods,
  PROTOCOL_VERSION,
  type ClientConnection,
  type ContentBlock,
  type InitializeResponse,
  type LoadSessionResponse,
  type McpServer,
  type NewSessionResponse,
  type PromptResponse,
  type ResumeSessionResponse,
  type SessionConfigOption,
  type Stream
} from "@agentclientprotocol/sdk";
import type { AgentAuthMethodSummary, AgentId } from "../../../shared/contracts/ai";
import { assertSafeExternalUrl } from "../../../main/security/ipcGuard";
import type { AgentCapabilities } from "../../core/agent-capabilities";
import { AgentError, AgentTimeoutError } from "../../core/agent-errors";
import type { AgentEvent } from "../../core/agent-events";
import type { PermissionResolution } from "../../core/agent-provider";
import type { PermissionManager } from "../../permissions/permission-manager";
import { mapAcpSessionNotification, mapSessionConfigOptions } from "./acp-event-mapper";
import { AcpPermissionBridge } from "./acp-permissions";

export interface AcpClientOptions {
  agentId: AgentId;
  stream: Stream;
  permissions: PermissionManager;
  getWorkspaceRoot: (sessionId: string) => string;
  onAuthUrl?: ((url: string, message?: string) => Promise<void> | void) | undefined;
  requestTimeoutMs?: number | undefined;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_PROMPT_TIMEOUT_MS = 10 * 60_000;

function mapAuthMethods(raw: InitializeResponse["authMethods"]): AgentAuthMethodSummary[] {
  if (!raw || raw.length === 0) return [];
  return raw.map((method) => {
    const isTerminal = "type" in method && method.type === "terminal";
    const isApiKey = /api[_-]?key/i.test(method.id) || /api\s*key/i.test(method.name);
    const isBrowser = !isTerminal && !isApiKey && /chat[_-]?gpt|oauth|google|browser|login/i.test(`${method.id} ${method.name}`);
    const terminalArgs =
      isTerminal && "args" in method && Array.isArray(method.args)
        ? method.args.filter((item): item is string => typeof item === "string")
        : undefined;
    const rawEnv = isTerminal && "env" in method && method.env && typeof method.env === "object" ? method.env : undefined;
    const terminalEnv = rawEnv
      ? Object.fromEntries(
          Object.entries(rawEnv).filter((entry): entry is [string, string] => typeof entry[1] === "string")
        )
      : undefined;
    return {
      id: method.id,
      name: method.name,
      kind: isTerminal ? "terminal" : isApiKey ? "api-key" : isBrowser ? "browser" : "native",
      ...(method.description ? { description: method.description } : {}),
      ...(terminalArgs && terminalArgs.length > 0 ? { args: terminalArgs } : {}),
      ...(terminalEnv && Object.keys(terminalEnv).length > 0 ? { env: terminalEnv } : {})
    };
  });
}

export interface ProbedAuthStatus {
  state: "authenticated" | "unauthenticated" | "unknown";
  accountLabel?: string | undefined;
  planLabel?: string | undefined;
  method?: string | undefined;
}

function formatScopedPlan(prefix: string, value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return prefix;
  if (trimmed.toLowerCase().startsWith(prefix.toLowerCase())) return trimmed;
  return `${prefix} ${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
}

function parseAuthStatusPayload(raw: unknown): ProbedAuthStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;

  let state: "authenticated" | "unauthenticated" | "unknown" | null = null;
  let inferredMethod: string | undefined;
  let inferredLabel: string | undefined;
  let inferredPlan: string | undefined;

  if (typeof obj.state === "string") {
    if (obj.state === "authenticated" || obj.state === "not_required") state = "authenticated";
    else if (obj.state === "unauthenticated") state = "unauthenticated";
    else state = "unknown";
  } else if (typeof obj.type === "string") {
    // Codex ACP `authentication/status` shape:
    // { type: "chat-gpt", email } | { type: "api-key" } | { type: "gateway", name } | { type: "unauthenticated" }
    if (obj.type === "unauthenticated") {
      state = "unauthenticated";
    } else if (obj.type === "chat-gpt" || obj.type === "chatgpt") {
      state = "authenticated";
      inferredMethod = "browser";
    } else if (obj.type === "api-key" || obj.type === "apiKey") {
      state = "authenticated";
      inferredMethod = "api-key";
    } else if (obj.type === "gateway") {
      state = "authenticated";
      inferredMethod = "native";
      if (typeof obj.name === "string" && obj.name.trim()) inferredLabel = obj.name.trim();
    }
  } else if (typeof obj.authenticated === "boolean") {
    state = obj.authenticated ? "authenticated" : "unauthenticated";
  } else if (typeof obj.isAuthenticated === "boolean") {
    state = obj.isAuthenticated ? "authenticated" : "unauthenticated";
  } else if (typeof obj.status === "string") {
    if (obj.status === "authenticated" || obj.status === "not_required") state = "authenticated";
    else if (obj.status === "unauthenticated") state = "unauthenticated";
    else state = "unknown";
  }
  if (!state) return null;

  let label: string | undefined = inferredLabel;
  if (Array.isArray(obj.accounts) && obj.accounts.length > 0) {
    const accounts = obj.accounts.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"));
    const primary = accounts.find((acc) => acc.active === true) ?? accounts[0];
    if (primary) {
      if (typeof primary.email === "string" && primary.email.trim()) label = primary.email.trim();
      else if (typeof primary.label === "string" && primary.label.trim()) label = primary.label.trim();
      else if (typeof primary.name === "string" && primary.name.trim()) label = primary.name.trim();

      if (primary._meta && typeof primary._meta === "object") {
        const claudeMeta = (primary._meta as Record<string, unknown>).claudeCode;
        if (claudeMeta && typeof claudeMeta === "object") {
          const rec = claudeMeta as Record<string, unknown>;
          const kind = rec.kind;
          if (!inferredMethod) {
            if (kind === "api_key") inferredMethod = "api-key";
            else if (kind === "account") inferredMethod = "browser";
          }
          if (!inferredPlan && typeof rec.plan === "string" && rec.plan.trim()) {
            inferredPlan = formatScopedPlan("Claude", rec.plan);
          }
        }
      }
      if (
        !inferredPlan &&
        typeof primary.label === "string" &&
        primary.label.trim() &&
        primary.label.trim() !== label &&
        !/api\s*key/i.test(primary.label)
      ) {
        inferredPlan = primary.label.trim();
      }
    }
  }
  if (!label) {
    if (typeof obj.email === "string" && obj.email.trim()) label = obj.email.trim();
    else if (typeof obj.account === "string" && obj.account.trim()) label = obj.account.trim();
    else if (typeof obj.accountLabel === "string" && obj.accountLabel.trim()) label = obj.accountLabel.trim();
  }
  if (!inferredPlan && typeof obj.planType === "string" && obj.planType.trim()) {
    inferredPlan = obj.planType.trim();
  }
  const method = typeof obj.method === "string" ? obj.method : inferredMethod;

  return {
    state,
    ...(label ? { accountLabel: label } : {}),
    ...(inferredPlan ? { planLabel: inferredPlan } : {}),
    ...(method ? { method } : {})
  };
}

export class AcpClient {
  private readonly connection: ClientConnection;
  private readonly permissionBridge: AcpPermissionBridge;
  private readonly eventListeners = new Set<(event: AgentEvent) => void>();
  private readonly requestTimeoutMs: number;
  private authUrlCallback?: ((url: string, message?: string) => Promise<void> | void) | undefined;
  private capabilities: AgentCapabilities | null = null;
  private pushedAuthStatus: ProbedAuthStatus | null = null;
  private closed = false;

  constructor(private readonly options: AcpClientOptions) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.authUrlCallback = options.onAuthUrl;
    this.permissionBridge = new AcpPermissionBridge(
      options.agentId,
      options.permissions,
      options.getWorkspaceRoot,
      (event) => this.emit(event)
    );

    const app = createAcpClientApp({ name: `easy-latex-${options.agentId}` })
      .onNotification(methods.client.session.update, ({ params }) => {
        const events = mapAcpSessionNotification(params);
        for (const event of events) {
          this.emit(event);
        }
      })
      .onRequest(methods.client.session.requestPermission, ({ params, signal }) =>
        this.permissionBridge.handlePermissionRequest(params, signal)
      )
      .onRequest(methods.client.elicitation.create, async ({ params }) => {
        if (params.mode === "url" && typeof params.url === "string") {
          const safe = assertSafeExternalUrl(params.url);
          if (this.authUrlCallback) {
            await this.authUrlCallback(safe.toString(), typeof params.message === "string" ? params.message : undefined);
            return { action: "accept" as const };
          }
          return { action: "decline" as const };
        }
        return { action: "decline" as const };
      })
      .onNotification(methods.client.elicitation.complete, () => {
        // Browser sign-in elicitation finished cleanly.
      })
      .onNotification("auth/status_update", (raw) => raw, ({ params }) => {
        const parsed = parseAuthStatusPayload(params);
        if (parsed) {
          this.pushedAuthStatus = parsed;
        }
      });

    this.connection = app.connect(options.stream);
    void this.connection.closed.then(() => {
      this.closed = true;
      this.permissionBridge.cancelAll();
    });
  }

  get isClosed(): boolean {
    return this.closed || this.connection.signal.aborted;
  }

  get closedPromise(): Promise<void> {
    return this.connection.closed;
  }

  setAuthUrlHandler(handler: ((url: string, message?: string) => Promise<void> | void) | undefined): void {
    this.authUrlCallback = handler;
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  private emit(event: AgentEvent): void {
    for (const listener of this.eventListeners) {
      listener(event);
    }
  }

  private async withTimeout<T>(operation: string, promise: Promise<T>, timeoutMs = this.requestTimeoutMs): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new AgentTimeoutError(this.options.agentId, operation, timeoutMs)), timeoutMs);
        })
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async initialize(supportsFullAccessMode: boolean): Promise<AgentCapabilities> {
    const response = await this.withTimeout(
      "initialize",
      this.connection.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: "easy-latex", title: "Easy LaTeX", version: "0.1.0" },
        clientCapabilities: {
          // Leave fs & terminal false so native agents use their own native workspace tools directly against cwd.
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          plan: {},
          auth: { terminal: true },
          elicitation: { url: {} }
        }
      })
    );

    const authMethods = mapAuthMethods(response.authMethods);
    const agentCaps = response.agentCapabilities;
    this.capabilities = {
      protocolVersion: response.protocolVersion,
      supportsStreaming: true,
      supportsNativeWorkspace: true,
      supportsMcpHttp: Boolean(agentCaps?.mcpCapabilities?.http),
      supportsMcpStdio: true,
      supportsSessionLoad: Boolean(agentCaps?.loadSession),
      supportsSessionResume: Boolean(agentCaps?.sessionCapabilities?.resume),
      supportsSessionList: Boolean(agentCaps?.sessionCapabilities?.list),
      supportsModelSelection: true,
      supportsThinkingLevel: true,
      supportsModes: true,
      supportsPlanUpdates: true,
      supportsSystemPrompt: Boolean(agentCaps?.sessionCapabilities?.systemPrompt),
      supportsFullAccessMode,
      supportsBrowserAuth: authMethods.some((m) => m.kind === "browser" || m.kind === "terminal"),
      supportsApiKeyAuth: authMethods.some((m) => m.kind === "api-key"),
      authMethods,
      ...(response.agentInfo
        ? {
            agentInfo: {
              name: response.agentInfo.name,
              version: response.agentInfo.version,
              ...(response.agentInfo.title ? { title: response.agentInfo.title } : {})
            }
          }
        : {})
    };
    return this.capabilities;
  }

  getCapabilities(): AgentCapabilities | null {
    return this.capabilities;
  }

  async authenticate(methodId: string, signal?: AbortSignal): Promise<void> {
    await this.connection.agent.request(
      methods.agent.authenticate,
      { methodId },
      signal ? { cancellationSignal: signal } : undefined
    );
  }

  async logout(): Promise<void> {
    await this.withTimeout(
      "logout",
      this.connection.agent.request(methods.agent.logout, {})
    );
  }

  getPushedAuthStatus(): ProbedAuthStatus | null {
    return this.pushedAuthStatus;
  }

  async probeAuthStatus(): Promise<ProbedAuthStatus | null> {
    if (this.pushedAuthStatus && this.pushedAuthStatus.state !== "unknown") {
      return this.pushedAuthStatus;
    }

    try {
      const response = await this.withTimeout(
        "auth/status",
        this.connection.agent.request<Record<string, unknown>, Record<string, unknown>>("auth/status", {}),
        10_000
      );
      const parsed = parseAuthStatusPayload(response);
      if (parsed && parsed.state !== "unknown") {
        this.pushedAuthStatus = parsed;
        return parsed;
      }
    } catch {
      // Fall through to legacy extension method if standard auth/status is unsupported.
    }

    try {
      const response = await this.withTimeout(
        "authentication/status",
        this.connection.agent.request<Record<string, unknown>, Record<string, unknown>>("authentication/status", {}),
        5_000
      );
      const parsed = parseAuthStatusPayload(response);
      if (parsed) {
        if (parsed.state !== "unknown") this.pushedAuthStatus = parsed;
        return parsed;
      }
      return this.pushedAuthStatus;
    } catch {
      return this.pushedAuthStatus;
    }
  }

  async newSession(params: {
    cwd: string;
    mcpServers: McpServer[];
    systemInstructions?: string | undefined;
  }): Promise<NewSessionResponse> {
    const requestPayload = {
      cwd: params.cwd,
      mcpServers: params.mcpServers,
      ...(params.systemInstructions && this.capabilities?.supportsSystemPrompt
        ? {
            systemPrompt: {
              mode: "append" as const,
              content: [{ type: "text" as const, text: params.systemInstructions }]
            }
          }
        : {})
    };
    return this.withTimeout(
      "session/new",
      this.connection.agent.request(methods.agent.session.new, requestPayload)
    );
  }

  async loadSession(params: { sessionId: string; cwd: string; mcpServers: McpServer[] }): Promise<LoadSessionResponse> {
    const res = await this.withTimeout(
      "session/load",
      this.connection.agent.request(methods.agent.session.load, params)
    );
    return res ?? {};
  }

  async resumeSession(params: { sessionId: string; cwd: string; mcpServers: McpServer[] }): Promise<ResumeSessionResponse> {
    return this.withTimeout(
      "session/resume",
      this.connection.agent.request(methods.agent.session.resume, params)
    );
  }

  async setSessionMode(sessionId: string, modeId: string): Promise<void> {
    await this.withTimeout(
      "session/set_mode",
      this.connection.agent.request(methods.agent.session.setMode, { sessionId, modeId })
    );
  }

  async setSessionConfigOption(
    sessionId: string,
    configId: string,
    value: string | boolean
  ): Promise<SessionConfigOption[]> {
    const response = await this.withTimeout(
      "session/set_config_option",
      this.connection.agent.request(
        methods.agent.session.setConfigOption,
        typeof value === "boolean"
          ? { sessionId, configId, type: "boolean", value }
          : { sessionId, configId, value }
      )
    );
    const mapped = mapSessionConfigOptions(response.configOptions);
    this.emit({ type: "configuration.updated", sessionId, configOptions: mapped });
    return response.configOptions;
  }

  async sendPrompt(sessionId: string, blocks: ContentBlock[], signal?: AbortSignal): Promise<PromptResponse> {
    const timeoutSignal = AbortSignal.timeout(DEFAULT_PROMPT_TIMEOUT_MS);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    const onAbort = () => {
      this.permissionBridge.cancelSessionPermissions(sessionId);
      void this.cancel(sessionId).catch(() => undefined);
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    try {
      return await this.connection.agent.request(
        methods.agent.session.prompt,
        { sessionId, prompt: blocks },
        { cancellationSignal: combinedSignal }
      );
    } catch (error) {
      if (signal?.aborted) {
        return { stopReason: "cancelled" };
      }
      if (timeoutSignal.aborted) {
        throw new AgentTimeoutError(this.options.agentId, "session/prompt", DEFAULT_PROMPT_TIMEOUT_MS);
      }
      throw error instanceof Error
        ? new AgentError("protocol_error", error.message, { agentId: this.options.agentId, cause: error })
        : error;
    } finally {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    }
  }

  async cancel(sessionId: string): Promise<void> {
    this.permissionBridge.cancelSessionPermissions(sessionId);
    if (this.isClosed) return;
    await this.connection.agent.notify(methods.agent.session.cancel, { sessionId });
  }

  resolvePermission(requestId: string, resolution: PermissionResolution): boolean {
    return this.permissionBridge.resolvePending(requestId, resolution);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.permissionBridge.cancelAll();
    this.connection.close();
  }
}
