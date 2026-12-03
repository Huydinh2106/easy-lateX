import { randomUUID } from "node:crypto";
import type {
  AiContentBlock,
  AiLlmMessage,
  AiServiceStatus,
  AiToolCall
} from "@easy-latex/shared-types";
import type {
  AgentAuthStatus,
  AgentConfigOption,
  AgentModelDiscoveryResult,
  AgentPermissionMode,
  AgentPermissionOption
} from "../../../shared/contracts/ai";
import type { AgentCapabilities } from "../../core/agent-capabilities";
import type { AgentErrorCode } from "../../core/agent-errors";
import type { AgentEvent } from "../../core/agent-events";
import type {
  AgentProvider,
  AgentSession,
  AuthResult,
  PermissionResolution,
  PromptInput,
  SessionOptions
} from "../../core/agent-provider";
import type { PermissionManager } from "../../permissions/permission-manager";
import { BuiltinTurnError, type BuiltinGatewayClient } from "./gateway-client";
import {
  classifyNativeToolKind,
  describeNativeToolCall,
  executeNativeWorkspaceTool,
  extractNativeToolTargetPaths,
  getBuiltinToolDefinitions,
  type BuiltinWorkspaceHooks
} from "./workspace-tools";

const MAX_TOOL_STEPS = 20;
const MAX_SESSION_MESSAGES = 40;

function trimSessionWindow(messages: AiLlmMessage[], limit: number): AiLlmMessage[] {
  const sliced = messages.slice(-limit);
  let start = 0;
  while (start < sliced.length && sliced[start]?.role === "tool") {
    start += 1;
  }
  return sliced.slice(start);
}

const NATIVE_PERMISSION_OPTIONS: AgentPermissionOption[] = [
  { optionId: "allow_once", name: "Approve", kind: "allow_once" },
  { optionId: "reject_once", name: "Reject", kind: "reject_once" }
];

interface BuiltinSessionState {
  sessionId: string;
  cwd: string;
  systemInstructions: string;
  permissionMode: AgentPermissionMode;
  messages: AiLlmMessage[];
}

export interface BuiltinAgentProviderDeps {
  client: BuiltinGatewayClient;
  permissions: PermissionManager;
  isSecureStoragePersistent: () => boolean;
  workspaceHooks?: BuiltinWorkspaceHooks | undefined;
}

function mapBuiltinErrorCode(error: BuiltinTurnError): AgentErrorCode {
  if (error.code === "cancelled") return "cancelled";
  if (error.code === "quota_exceeded") return "quota_exceeded";
  if (error.code === "unauthorized" || error.requiresSignIn) return "auth_required";
  if (error.code === "invalid_request") return "invalid_input";
  if (error.code === "unconfigured") return "not_installed";
  return "unknown";
}

/**
 * Unified `AgentProvider` (`protocol: "native"`) for Easy LaTeX's built-in AI assistant.
 *
 * Allows users without OpenAI Codex, Claude Code, or Antigravity to chat, edit across
 * their entire project folder, and compile LaTeX immediately via Easy LaTeX Free Gateway.
 */
export class BuiltinAgentProvider implements AgentProvider {
  readonly agentId = "builtin" as const;
  readonly protocol = "native" as const;

  private readonly sessions = new Map<string, BuiltinSessionState>();
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly pendingPermissions = new Map<string, { sessionId: string; resolve: (res: PermissionResolution) => void }>();

  constructor(private readonly deps: BuiltinAgentProviderDeps) {}

  private buildCapabilities(): AgentCapabilities {
    return {
      supportsStreaming: true,
      supportsNativeWorkspace: true,
      supportsMcpHttp: false,
      supportsMcpStdio: false,
      supportsSessionLoad: false,
      supportsSessionResume: false,
      supportsSessionList: false,
      supportsModelSelection: false,
      supportsThinkingLevel: false,
      supportsModes: true,
      supportsPlanUpdates: false,
      supportsSystemPrompt: true,
      supportsFullAccessMode: false,
      supportsBrowserAuth: false,
      supportsApiKeyAuth: false,
      authMethods: [
        {
          id: "native",
          name: "Easy LaTeX Free (No key needed)",
          kind: "native"
        }
      ]
    };
  }

  private buildConfigOptions(): AgentConfigOption[] {
    return [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "gateway",
        options: [
          {
            value: "gateway",
            name: "Easy LaTeX Free",
            description: "Free Gemini / Groq / OpenRouter auto-fallback · No API key",
            group: "Built-in Free"
          }
        ]
      }
    ];
  }

  initialize(): Promise<AgentCapabilities> {
    return Promise.resolve(this.buildCapabilities());
  }

  isAlive(): boolean {
    return true;
  }

  getAuthStatus(): Promise<AgentAuthStatus> {
    return Promise.resolve({
      agentId: "builtin",
      state: "authenticated",
      method: "native",
      accountLabel: "Free Gateway",
      hasApiKey: false,
      secureStorageAvailable: this.deps.isSecureStoragePersistent(),
      availableMethods: this.buildCapabilities().authMethods
    });
  }

  async getServiceStatus(signal?: AbortSignal): Promise<AiServiceStatus> {
    const status = await this.deps.client.status(signal);
    return {
      ...status,
      activeAgentId: "builtin",
      activeModelId: "gateway",
      permissionMode: this.deps.permissions.getMode(),
      runtimeInstalled: true,
      authenticated: status.available
    };
  }

  async authenticate(): Promise<AuthResult> {
    const status = await this.getAuthStatus();
    return {
      authenticated: status.state === "authenticated",
      status
    };
  }

  listModels(): Promise<AgentModelDiscoveryResult> {
    const configOptions = this.buildConfigOptions();
    const modelOpt = configOptions[0];
    const currentValue = typeof modelOpt?.currentValue === "string" ? modelOpt.currentValue : "gateway";
    return Promise.resolve({
      agentId: "builtin",
      supported: true,
      models: (modelOpt?.options ?? []).map((opt) => ({
        id: opt.value,
        name: opt.name,
        ...(opt.description ? { description: opt.description } : {}),
        ...(opt.group ? { group: opt.group } : {}),
        isCurrent: opt.value === currentValue
      })),
      currentModelId: currentValue,
      thinkingLevels: [],
      configOptions
    });
  }

  setMode(sessionId: string, modeId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.permissionMode = modeId === "ask" ? "ask" : "agent";
    }
    return Promise.resolve();
  }

  syncPermissionMode(sessionId: string, permissionMode: AgentPermissionMode): Promise<string | undefined> {
    const nextMode: AgentPermissionMode = permissionMode === "ask" ? "ask" : "agent";
    const session = this.sessions.get(sessionId);
    if (session) {
      session.permissionMode = nextMode;
    }
    return Promise.resolve(nextMode);
  }

  createSession(options: SessionOptions): Promise<AgentSession> {
    const sessionId = `builtin-${randomUUID()}`;
    const permissionMode: AgentPermissionMode = options.permissionMode === "ask" ? "ask" : "agent";
    this.sessions.set(sessionId, {
      sessionId,
      cwd: options.cwd,
      systemInstructions: options.systemInstructions ?? "",
      permissionMode,
      messages: []
    });

    return Promise.resolve({
      sessionId,
      agentId: "builtin",
      cwd: options.cwd,
      modeId: permissionMode,
      availableModes: [
        { id: "agent", name: "Workspace Agent" },
        { id: "ask", name: "Ask (Read-only)" }
      ],
      configOptions: this.buildConfigOptions()
    });
  }

  async *prompt(sessionId: string, input: PromptInput): AsyncIterable<AgentEvent> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      yield {
        type: "error",
        sessionId,
        code: "session_not_found",
        message: "Built-in AI session was not found. Start a new message."
      };
      return;
    }

    const controller = new AbortController();
    this.activeControllers.set(sessionId, controller);
    const onExternalAbort = () => controller.abort();
    input.signal?.addEventListener("abort", onExternalAbort, { once: true });

    const userText = input.systemContextPrefix
      ? `${input.systemContextPrefix}\n\n${input.text}`
      : input.text;

    const userBlocks: AiContentBlock[] = [{ type: "text", text: userText }];
    for (const img of input.images ?? []) {
      userBlocks.push({
        type: "image",
        mimeType: img.mimeType,
        dataBase64: img.dataBase64
      });
    }

    const workingMessages: AiLlmMessage[] = [
      ...session.messages.slice(-MAX_SESSION_MESSAGES),
      { role: "user", blocks: userBlocks }
    ];

    const hasVisionInput = workingMessages.some((msg) => msg.blocks.some((b) => b.type === "image"));
    const permissionMode: AgentPermissionMode = this.deps.permissions.getMode() === "ask" ? "ask" : "agent";
    session.permissionMode = permissionMode;
    const tools = getBuiltinToolDefinitions(
      permissionMode,
      Boolean(this.deps.workspaceHooks?.compileProject),
      Boolean(this.deps.workspaceHooks?.setProjectConfig)
    );
    const systemPrompt = session.systemInstructions || "You are Easy LaTeX AI, a helpful LaTeX assistant working across the user's project folder.";

    let finalStopReason: "end_turn" | "max_tokens" | "cancelled" = "end_turn";

    try {
      for (let step = 0; step < MAX_TOOL_STEPS; step += 1) {
        if (controller.signal.aborted) {
          finalStopReason = "cancelled";
          break;
        }

        let stepText = "";
        const stepToolCalls: AiToolCall[] = [];
        let streamError: {
          code: AgentErrorCode;
          message: string;
          retryable?: boolean | undefined;
          requiresSignIn?: boolean | undefined;
        } | null = null;

        for await (const ev of this.deps.client.streamTurn(
          {
            systemPrompt,
            messages: workingMessages,
            tools,
            ...(hasVisionInput ? { requireVision: true } : {})
          },
          controller.signal
        )) {
          if (controller.signal.aborted) {
            finalStopReason = "cancelled";
            break;
          }

          if (ev.type === "meta") {
            const label = ev.model ? `${ev.provider} · ${ev.model}` : ev.provider;
            yield {
              type: "meta.updated",
              sessionId,
              providerLabel: label,
              ...(typeof ev.remainingDaily === "number" ? { remainingDaily: ev.remainingDaily } : {})
            };
          } else if (ev.type === "thinking-delta") {
            yield { type: "thinking.delta", sessionId, text: ev.text };
          } else if (ev.type === "text-delta") {
            stepText += ev.text;
            yield { type: "message.delta", sessionId, text: ev.text };
          } else if (ev.type === "tool-call") {
            stepToolCalls.push(ev.call);
          } else if (ev.type === "usage") {
            yield { type: "usage.updated", sessionId, usage: ev.usage };
          } else if (ev.type === "done") {
            if (ev.stopReason === "max_tokens") finalStopReason = "max_tokens";
            else if (ev.stopReason === "cancelled") finalStopReason = "cancelled";
          } else if (ev.type === "error") {
            streamError = {
              code:
                ev.code === "quota_exceeded"
                  ? "quota_exceeded"
                  : ev.requiresSignIn || ev.code === "unauthorized"
                    ? "auth_required"
                    : "unknown",
              message: ev.message,
              ...(ev.retryable !== undefined ? { retryable: ev.retryable } : {}),
              ...(ev.requiresSignIn !== undefined ? { requiresSignIn: ev.requiresSignIn } : {})
            };
          }
        }

        if (streamError) {
          yield {
            type: "error",
            sessionId,
            code: streamError.code,
            message: streamError.message,
            ...(streamError.retryable !== undefined ? { retryable: streamError.retryable } : {}),
            ...(streamError.requiresSignIn !== undefined ? { requiresSignIn: streamError.requiresSignIn } : {})
          };
          return;
        }

        if (controller.signal.aborted) {
          finalStopReason = "cancelled";
          break;
        }

        const assistantBlocks: AiContentBlock[] = [];
        if (stepText) assistantBlocks.push({ type: "text", text: stepText });
        for (const call of stepToolCalls) {
          assistantBlocks.push({
            type: "tool-call",
            id: call.id,
            name: call.name,
            arguments: call.arguments,
            ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {})
          });
        }
        if (assistantBlocks.length > 0) {
          workingMessages.push({ role: "assistant", blocks: assistantBlocks });
        }

        if (stepToolCalls.length === 0) {
          break;
        }

        const toolResultBlocks: AiContentBlock[] = [];
        for (const call of stepToolCalls) {
          if (controller.signal.aborted) {
            finalStopReason = "cancelled";
            break;
          }

          const toolKind = classifyNativeToolKind(call.name);
          const targetPaths = extractNativeToolTargetPaths(call.name, call.arguments);
          const pendingDesc = describeNativeToolCall(call.name, call.arguments);
          const evaluation = this.deps.permissions.evaluateToolPermission({
            agentId: "builtin",
            mode: permissionMode,
            workspaceRoot: session.cwd,
            toolName: call.name,
            toolKind,
            targetPaths,
            options: NATIVE_PERMISSION_OPTIONS,
            approvalPolicy: this.deps.permissions.getApprovalPolicy()
          });

          if (evaluation.decision === "deny") {
            yield {
              type: "tool.started",
              sessionId,
              toolCallId: call.id,
              name: call.name,
              title: pendingDesc.summary,
              kind: toolKind,
              rawInput: call.arguments,
              ...(pendingDesc.targetPath ? { locations: [{ path: pendingDesc.targetPath }] } : {})
            };
            yield {
              type: "tool.completed",
              sessionId,
              toolCallId: call.id,
              status: "failed",
              title: `${pendingDesc.summary} (denied)`
            };
            toolResultBlocks.push({
              type: "tool-result",
              callId: call.id,
              name: call.name,
              content: `Permission denied: ${evaluation.reason}`,
              isError: true
            });
            continue;
          }

          if (evaluation.decision === "ask-user") {
            const requestId = randomUUID();
            // Register pending permission BEFORE yielding so synchronous responses are never dropped.
            const decisionPromise = this.waitForPermission(requestId, sessionId, controller.signal);
            yield {
              type: "permission.requested",
              sessionId,
              requestId,
              toolCallId: call.id,
              toolName: call.name,
              toolKind,
              title: pendingDesc.summary,
              description: evaluation.reason,
              ...(pendingDesc.targetPath ? { targetPath: pendingDesc.targetPath } : {}),
              options: NATIVE_PERMISSION_OPTIONS
            };

            const decision = await decisionPromise;
            const approved = decision.outcome === "selected" && decision.optionId === "allow_once";
            if (!approved) {
              toolResultBlocks.push({
                type: "tool-result",
                callId: call.id,
                name: call.name,
                content: "User rejected this action. Do not perform it and continue accordingly.",
                isError: true
              });
              continue;
            }
          }

          yield {
            type: "tool.started",
            sessionId,
            toolCallId: call.id,
            name: call.name,
            title: pendingDesc.summary,
            kind: toolKind,
            rawInput: call.arguments,
            ...(pendingDesc.targetPath ? { locations: [{ path: pendingDesc.targetPath }] } : {})
          };

          const execResult = await executeNativeWorkspaceTool(
            session.cwd,
            call.name,
            call.arguments,
            this.deps.workspaceHooks ?? {}
          );

          yield {
            type: "tool.completed",
            sessionId,
            toolCallId: call.id,
            status: execResult.isError ? "failed" : "completed",
            title: execResult.summary,
            ...(execResult.targetPath
              ? {
                  locations: [
                    {
                      path: execResult.targetPath,
                      ...(execResult.targetLine ? { line: execResult.targetLine } : {})
                    }
                  ]
                }
              : {})
          };

          toolResultBlocks.push({
            type: "tool-result",
            callId: call.id,
            name: call.name,
            content: execResult.output,
            ...(execResult.isError ? { isError: true } : {})
          });
        }

        if (toolResultBlocks.length > 0) {
          workingMessages.push({ role: "tool", blocks: toolResultBlocks });
        }
      }

      // Persist clean conversation window for follow-up turns; strip raw image base64 from older turns to keep payloads light.
      session.messages = trimSessionWindow(workingMessages, MAX_SESSION_MESSAGES).map((msg) => ({
        ...msg,
        blocks: msg.blocks.map((block) =>
          block.type === "image"
            ? { type: "text" as const, text: "[Previously attached image]" }
            : block
        )
      }));

      yield {
        type: "session.completed",
        sessionId,
        stopReason: finalStopReason
      };
    } catch (caught) {
      if (caught instanceof BuiltinTurnError) {
        yield {
          type: "error",
          sessionId,
          code: mapBuiltinErrorCode(caught),
          message: caught.message,
          retryable: caught.retryable,
          ...(caught.requiresSignIn ? { requiresSignIn: true } : {})
        };
      } else if (controller.signal.aborted) {
        yield {
          type: "session.completed",
          sessionId,
          stopReason: "cancelled"
        };
      } else {
        yield {
          type: "error",
          sessionId,
          code: "unknown",
          message: caught instanceof Error ? caught.message : "Built-in AI turn failed."
        };
      }
    } finally {
      input.signal?.removeEventListener("abort", onExternalAbort);
      if (this.activeControllers.get(sessionId) === controller) {
        this.activeControllers.delete(sessionId);
      }
    }
  }

  private waitForPermission(
    requestId: string,
    sessionId: string,
    signal: AbortSignal
  ): Promise<PermissionResolution> {
    if (signal.aborted) {
      return Promise.resolve({ outcome: "cancelled" });
    }
    return new Promise<PermissionResolution>((resolve) => {
      const onAbort = () => {
        if (this.pendingPermissions.delete(requestId)) {
          resolve({ outcome: "cancelled" });
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.pendingPermissions.set(requestId, {
        sessionId,
        resolve: (res) => {
          signal.removeEventListener("abort", onAbort);
          resolve(res);
        }
      });
    });
  }

  respondPermission(requestId: string, resolution: PermissionResolution): Promise<void> {
    const entry = this.pendingPermissions.get(requestId);
    if (entry) {
      this.pendingPermissions.delete(requestId);
      entry.resolve(resolution);
    }
    return Promise.resolve();
  }

  cancel(sessionId: string): Promise<void> {
    this.activeControllers.get(sessionId)?.abort();
    for (const [id, pending] of this.pendingPermissions.entries()) {
      if (pending.sessionId === sessionId) {
        this.pendingPermissions.delete(id);
        pending.resolve({ outcome: "cancelled" });
      }
    }
    return Promise.resolve();
  }

  dispose(): Promise<void> {
    for (const controller of this.activeControllers.values()) {
      controller.abort();
    }
    this.activeControllers.clear();
    for (const [id, pending] of this.pendingPermissions.entries()) {
      this.pendingPermissions.delete(id);
      pending.resolve({ outcome: "cancelled" });
    }
    this.sessions.clear();
    return Promise.resolve();
  }
}
