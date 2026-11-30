import { randomUUID } from "node:crypto";
import type {
  AiApprovalDecisionInput,
  AiApprovalRequest,
  AiChatMessage,
  AiContentBlock,
  AiContextSnapshot,
  AiLlmMessage,
  AiRollbackResult,
  AiRunEvent,
  AiSendMessageInput,
  AiServiceStatus,
  AiSession,
  AiSessionSummary,
  AiToolCall,
  AiToolCallRecord,
  AiTurnCheckpoint
} from "@easy-latex/shared-types";
import type { CheckpointManager, TurnCheckpointSession } from "./CheckpointManager";
import { buildAgentSystemPrompt } from "./ContextBuilder";
import { GatewayTurnError, type GatewayLlmProvider } from "./GatewayLlmProvider";
import type { SessionStore } from "./SessionStore";
import {
  buildApprovalRequest,
  type ApprovalDecision,
  type ApprovalPromptPayload,
  type LatexToolRegistry
} from "./tools/LatexToolRegistry";
import type { WorkspaceAdapter } from "./tools/WorkspaceAdapter";

type RunListener = (event: AiRunEvent) => void;

const MAX_HISTORY_MESSAGES = 24;
const MAX_TOOL_STEPS = 15;
const DEFAULT_SESSION_TITLE = "Cuộc trò chuyện mới";

function summarizeTitle(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, " ").trim();
  if (!singleLine) return DEFAULT_SESSION_TITLE;
  return singleLine.length > 56 ? `${singleLine.slice(0, 55).trimEnd()}…` : singleLine;
}

function historyToLlmMessages(messages: AiChatMessage[]): AiLlmMessage[] {
  const usable = messages
    .filter(message => message.status !== "error" && (message.content.trim().length > 0 || (message.toolCalls?.length ?? 0) > 0))
    .slice(-MAX_HISTORY_MESSAGES);

  return usable.map(message => {
    let text = message.content;
    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      const actionSummaries = message.toolCalls
        .filter(call => call.status === "completed" || call.status === "rejected")
        .map(call => `- ${call.summary}`)
        .join("\n");
      if (actionSummaries) {
        text = text.trim()
          ? `${text}\n\n[Previous workspace actions]\n${actionSummaries}`
          : `[Previous workspace actions]\n${actionSummaries}`;
      }
    }
    return {
      role: message.role,
      blocks: [{ type: "text", text: text || "(empty)" }]
    };
  });
}

export interface AgentOrchestratorDeps {
  gateway: GatewayLlmProvider;
  sessions: SessionStore;
  adapter?: WorkspaceAdapter | undefined;
  tools?: LatexToolRegistry | undefined;
  checkpoints?: CheckpointManager | undefined;
  maxToolSteps?: number | undefined;
}

interface PendingApprovalEntry {
  runId: string;
  resolve: (decision: ApprovalDecision) => void;
}

export class AgentOrchestrator {
  private readonly gateway: GatewayLlmProvider;
  private readonly sessions: SessionStore;
  private readonly adapter?: WorkspaceAdapter | undefined;
  private readonly tools?: LatexToolRegistry | undefined;
  private readonly checkpoints?: CheckpointManager | undefined;
  private readonly maxToolSteps: number;

  private readonly listeners = new Set<RunListener>();
  private activeRun: { runId: string; controller: AbortController } | null = null;
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>();

  constructor(deps: AgentOrchestratorDeps) {
    this.gateway = deps.gateway;
    this.sessions = deps.sessions;
    this.adapter = deps.adapter;
    this.tools = deps.tools;
    this.checkpoints = deps.checkpoints;
    this.maxToolSteps = deps.maxToolSteps ?? MAX_TOOL_STEPS;
  }

  configure(apiUrl: string): void {
    this.gateway.configure(apiUrl);
  }

  subscribe(listener: RunListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  status(): Promise<AiServiceStatus> {
    return this.gateway.status();
  }

  listSessions(scope: string): Promise<AiSessionSummary[]> {
    return this.sessions.list(scope);
  }

  getSession(scope: string, sessionId: string): Promise<AiSession | null> {
    return this.sessions.get(scope, sessionId);
  }

  createSession(scope: string): Promise<AiSession> {
    return this.sessions.create(scope, DEFAULT_SESSION_TITLE);
  }

  async deleteSession(scope: string, sessionId: string): Promise<void> {
    await this.sessions.delete(scope, sessionId);
  }

  resolveApproval(input: AiApprovalDecisionInput): boolean {
    const pending = this.pendingApprovals.get(input.approvalId);
    if (!pending) return false;
    this.pendingApprovals.delete(input.approvalId);
    pending.resolve({
      approved: input.approved,
      ...(input.reason !== undefined ? { reason: input.reason } : {})
    });
    return true;
  }

  async revertCheckpoint(
    scope: string,
    turnId: string,
    sessionId?: string,
    messageId?: string
  ): Promise<AiRollbackResult> {
    if (!this.checkpoints) {
      throw new Error("Checkpoint rollback is not available in this workspace");
    }
    if (this.activeRun) {
      throw new Error("Wait for the active AI run to finish or stop it before undoing.");
    }

    const result = await this.checkpoints.revert(scope, turnId);

    if (sessionId) {
      const session = await this.sessions.get(scope, sessionId);
      if (session) {
        const revertedAt = new Date().toISOString();
        const updatedMessages = session.messages.map(msg => {
          const matchesTarget = messageId
            ? msg.id === messageId
            : msg.checkpoint?.turnId === turnId;
          if (matchesTarget && msg.checkpoint) {
            return {
              ...msg,
              checkpoint: { ...msg.checkpoint, revertedAt }
            };
          }
          return msg;
        });
        await this.sessions.save(scope, {
          ...session,
          updatedAt: revertedAt,
          messages: updatedMessages
        }).catch(() => undefined);
      }
    }

    this.emit({
      type: "checkpoint-reverted",
      ...(sessionId ? { sessionId } : {}),
      ...(messageId ? { messageId } : {}),
      turnId,
      result
    });
    return result;
  }

  cancel(runId?: string): boolean {
    if (!this.activeRun) return false;
    if (runId && this.activeRun.runId !== runId) return false;
    const targetRunId = this.activeRun.runId;
    this.activeRun.controller.abort();
    for (const [approvalId, entry] of this.pendingApprovals.entries()) {
      if (entry.runId === targetRunId) {
        this.pendingApprovals.delete(approvalId);
        entry.resolve({ approved: false, reason: "Run cancelled" });
      }
    }
    return true;
  }

  dispose(): void {
    this.cancel();
    this.activeRun = null;
  }

  async sendMessage(input: AiSendMessageInput): Promise<{ runId: string }> {
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error("Message cannot be empty");
    if (this.activeRun) {
      throw new Error("An AI response is already in progress. Wait for it to finish or stop it first.");
    }

    let session = await this.sessions.get(input.scope, input.sessionId);
    if (!session) {
      const now = new Date().toISOString();
      session = {
        id: input.sessionId,
        title: DEFAULT_SESSION_TITLE,
        createdAt: now,
        updatedAt: now,
        messages: []
      };
    }

    const runId = randomUUID();
    const now = new Date().toISOString();
    const userMessage: AiChatMessage = {
      id: randomUUID(),
      role: "user",
      content: prompt,
      createdAt: now,
      status: "completed"
    };
    const assistantMessage: AiChatMessage = {
      id: randomUUID(),
      role: "assistant",
      content: "",
      createdAt: now,
      status: "streaming"
    };

    const isFirstUserMessage = session.messages.every(message => message.role !== "user");
    const nextTitle = isFirstUserMessage || session.title === DEFAULT_SESSION_TITLE
      ? summarizeTitle(prompt)
      : session.title;

    const llmHistory = historyToLlmMessages([...session.messages, userMessage]);
    const workingSession: AiSession = {
      ...session,
      title: nextTitle,
      updatedAt: now,
      messages: [...session.messages, userMessage, assistantMessage]
    };
    await this.sessions.save(input.scope, workingSession);

    const controller = new AbortController();
    this.activeRun = { runId, controller };

    this.emit({
      type: "run-started",
      runId,
      sessionId: workingSession.id,
      userMessage,
      assistantMessage
    });

    const toolsEnabled =
      (input.mode ?? "agent") !== "ask" &&
      Boolean(this.tools && this.checkpoints && this.adapter?.matchesScope(input.scope));

    void this.executeRun(
      runId,
      input.scope,
      workingSession,
      assistantMessage,
      llmHistory,
      input.context,
      toolsEnabled,
      controller
    );
    return { runId };
  }

  private async executeRun(
    runId: string,
    scope: string,
    session: AiSession,
    assistantMessage: AiChatMessage,
    initialMessages: AiLlmMessage[],
    context: AiContextSnapshot | undefined,
    toolsEnabled: boolean,
    controller: AbortController
  ): Promise<void> {
    let accumulated = "";
    let providerLabel: string | undefined;
    let remainingDaily: number | undefined;
    const toolCalls: AiToolCallRecord[] = [];
    const approvals: AiApprovalRequest[] = [];
    let checkpointSession: TurnCheckpointSession | null = null;
    let latestCheckpoint: AiTurnCheckpoint | undefined;

    const upsertToolCall = (record: AiToolCallRecord): void => {
      const idx = toolCalls.findIndex(item => item.id === record.id);
      if (idx === -1) toolCalls.push(record);
      else toolCalls[idx] = record;
      this.emit({
        type: "tool-call-updated",
        runId,
        sessionId: session.id,
        messageId: assistantMessage.id,
        toolCall: record
      });
    };

    const upsertApproval = (record: AiApprovalRequest, eventType: "approval-requested" | "approval-resolved"): void => {
      const idx = approvals.findIndex(item => item.id === record.id);
      if (idx === -1) approvals.push(record);
      else approvals[idx] = record;
      this.emit({
        type: eventType,
        runId,
        sessionId: session.id,
        messageId: assistantMessage.id,
        approval: record
      });
    };

    const waitForApproval = (
      toolRecord: AiToolCallRecord,
      payload: ApprovalPromptPayload
    ): Promise<ApprovalDecision> => {
      if (controller.signal.aborted) {
        return Promise.resolve({ approved: false, reason: "Run cancelled" });
      }
      const request = buildApprovalRequest(
        { runId, sessionId: session.id, messageId: assistantMessage.id },
        payload
      );
      upsertToolCall({ ...toolRecord, status: "awaiting-approval" });
      upsertApproval(request, "approval-requested");

      return new Promise<ApprovalDecision>(resolve => {
        const finish = (decision: ApprovalDecision) => {
          controller.signal.removeEventListener("abort", onAbort);
          this.pendingApprovals.delete(request.id);
          const resolved: AiApprovalRequest = {
            ...request,
            status: decision.approved ? "approved" : "rejected"
          };
          upsertApproval(resolved, "approval-resolved");
          if (decision.approved && !controller.signal.aborted) {
            upsertToolCall({ ...toolRecord, status: "running" });
          }
          resolve(decision);
        };

        const onAbort = () => {
          finish({ approved: false, reason: "Run cancelled" });
        };

        controller.signal.addEventListener("abort", onAbort, { once: true });
        this.pendingApprovals.set(request.id, { runId, resolve: finish });
      });
    };

    try {
      const systemPrompt = buildAgentSystemPrompt(context, { toolsEnabled });
      const toolDefinitions = toolsEnabled ? this.tools!.getDefinitions() : undefined;
      if (toolsEnabled && this.checkpoints) {
        checkpointSession = await this.checkpoints.beginTurn(runId);
      }

      const conversation: AiLlmMessage[] = [...initialMessages];

      for (let step = 0; step < this.maxToolSteps; step += 1) {
        let stepText = "";
        const stepToolCalls: AiToolCall[] = [];
        let streamError: GatewayTurnError | null = null;
        let needsStepSeparator = step > 0 && accumulated.length > 0 && !accumulated.endsWith("\n\n");

        for await (const event of this.gateway.streamTurn(
          {
            systemPrompt,
            messages: conversation,
            ...(toolDefinitions && toolDefinitions.length > 0 ? { tools: toolDefinitions } : {})
          },
          controller.signal
        )) {
          if (event.type === "meta") {
            providerLabel = event.provider;
            if (typeof event.remainingDaily === "number") remainingDaily = event.remainingDaily;
            this.emit({
              type: "meta",
              runId,
              sessionId: session.id,
              messageId: assistantMessage.id,
              providerLabel,
              ...(remainingDaily !== undefined ? { remainingDaily } : {})
            });
          } else if (event.type === "text-delta") {
            let delta = event.text;
            if (needsStepSeparator && delta.length > 0) {
              const prefix = accumulated.endsWith("\n") ? "\n" : "\n\n";
              delta = `${prefix}${delta}`;
              needsStepSeparator = false;
            }
            stepText += event.text;
            accumulated += delta;
            this.emit({
              type: "text-delta",
              runId,
              sessionId: session.id,
              messageId: assistantMessage.id,
              delta
            });
          } else if (event.type === "tool-call") {
            stepToolCalls.push(event.call);
          } else if (event.type === "error") {
            streamError = new GatewayTurnError(
              event.message,
              event.code,
              Boolean(event.requiresSignIn),
              Boolean(event.retryable)
            );
            break;
          }
        }

        if (streamError) throw streamError;
        if (controller.signal.aborted) {
          throw new GatewayTurnError("Response stopped.", "cancelled");
        }

        if (stepToolCalls.length === 0 || !toolsEnabled || !this.tools || !checkpointSession) {
          break;
        }

        const assistantBlocks: AiContentBlock[] = [];
        if (stepText.length > 0) {
          assistantBlocks.push({ type: "text", text: stepText });
        }
        for (const call of stepToolCalls) {
          assistantBlocks.push({
            type: "tool-call",
            id: call.id,
            name: call.name,
            arguments: call.arguments,
            ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {})
          });
        }
        conversation.push({ role: "assistant", blocks: assistantBlocks });

        const toolResultBlocks: AiContentBlock[] = [];
        for (const call of stepToolCalls) {
          if (controller.signal.aborted) {
            throw new GatewayTurnError("Response stopped.", "cancelled");
          }

          const pendingInfo = this.tools.describePendingCall(call.name, call.arguments);
          const runningRecord: AiToolCallRecord = {
            id: call.id,
            name: call.name,
            arguments: call.arguments,
            status: "running",
            summary: pendingInfo.summary,
            ...(pendingInfo.targetPath ? { targetPath: pendingInfo.targetPath } : {})
          };
          upsertToolCall(runningRecord);

          const result = await this.tools.execute(call.name, call.arguments, {
            runId,
            sessionId: session.id,
            messageId: assistantMessage.id,
            toolCallId: call.id,
            contextSnapshot: context,
            checkpoint: checkpointSession,
            signal: controller.signal,
            requestApproval: payload => waitForApproval(runningRecord, payload),
            emitMutation: (mutation, projectConfig) => {
              this.emit({
                type: "file-mutated",
                runId,
                sessionId: session.id,
                mutation,
                ...(projectConfig ? { projectConfig } : {})
              });
            }
          });

          if (controller.signal.aborted) {
            throw new GatewayTurnError("Response stopped.", "cancelled");
          }

          const completedRecord: AiToolCallRecord = {
            id: call.id,
            name: call.name,
            arguments: call.arguments,
            status: result.rejected ? "rejected" : result.isError ? "error" : "completed",
            summary: result.summary,
            ...(result.targetPath ? { targetPath: result.targetPath } : {}),
            ...(result.targetLine ? { targetLine: result.targetLine } : {}),
            ...(result.addedLines !== undefined ? { addedLines: result.addedLines } : {}),
            ...(result.removedLines !== undefined ? { removedLines: result.removedLines } : {}),
            ...(result.diff ? { diff: result.diff } : {}),
            ...(result.warnings && result.warnings.length > 0 ? { warnings: result.warnings } : {}),
            ...(result.isError ? { errorMessage: result.output } : {})
          };
          upsertToolCall(completedRecord);

          if (checkpointSession.hasMutations()) {
            await checkpointSession.persist();
            const liveSummary = await checkpointSession.buildSummary();
            if (liveSummary) {
              latestCheckpoint = liveSummary;
              this.emit({
                type: "checkpoint-updated",
                runId,
                sessionId: session.id,
                messageId: assistantMessage.id,
                checkpoint: liveSummary
              });
            }
          }

          toolResultBlocks.push({
            type: "tool-result",
            callId: call.id,
            name: call.name,
            content: result.output,
            ...(result.isError ? { isError: true } : {})
          });
        }

        conversation.push({ role: "tool", blocks: toolResultBlocks });

        if (step === this.maxToolSteps - 1) {
          const limitNotice = `${accumulated.length > 0 ? "\n\n" : ""}*(Đã đạt giới hạn tối đa ${this.maxToolSteps} bước công cụ cho lượt này.)*`;
          accumulated += limitNotice;
          this.emit({
            type: "text-delta",
            runId,
            sessionId: session.id,
            messageId: assistantMessage.id,
            delta: limitNotice
          });
        }
      }

      if (checkpointSession && this.checkpoints && checkpointSession.hasMutations()) {
        latestCheckpoint = (await this.checkpoints.finalizeTurn(checkpointSession)) ?? latestCheckpoint;
      }

      const finalMessage: AiChatMessage = {
        ...assistantMessage,
        content: accumulated,
        status: "completed",
        ...(providerLabel ? { providerLabel } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(approvals.length > 0 ? { approvals } : {}),
        ...(latestCheckpoint ? { checkpoint: latestCheckpoint } : {})
      };
      await this.persistFinalMessage(scope, session, finalMessage);
      this.emit({
        type: "run-completed",
        runId,
        sessionId: session.id,
        message: finalMessage,
        sessionTitle: session.title,
        ...(remainingDaily !== undefined ? { remainingDaily } : {})
      });
    } catch (caught) {
      // Always finalize checkpoint if any file mutations happened before cancellation/error so Undo remains available!
      if (checkpointSession && this.checkpoints && checkpointSession.hasMutations()) {
        latestCheckpoint = (await this.checkpoints.finalizeTurn(checkpointSession).catch(() => null)) ?? latestCheckpoint;
      }

      if (controller.signal.aborted || (caught instanceof GatewayTurnError && caught.code === "cancelled")) {
        const cancelledMessage: AiChatMessage = {
          ...assistantMessage,
          content: accumulated,
          status: "cancelled",
          ...(providerLabel ? { providerLabel } : {}),
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
          ...(approvals.length > 0 ? { approvals } : {}),
          ...(latestCheckpoint ? { checkpoint: latestCheckpoint } : {})
        };
        await this.persistFinalMessage(scope, session, cancelledMessage);
        this.emit({
          type: "run-cancelled",
          runId,
          sessionId: session.id,
          message: cancelledMessage
        });
      } else {
        const error = caught instanceof GatewayTurnError
          ? caught
          : new GatewayTurnError(
              caught instanceof Error && caught.message
                ? caught.message
                : "Could not complete the AI response. Please try again.",
              "unknown"
            );
        const failedMessage: AiChatMessage = {
          ...assistantMessage,
          content: accumulated,
          status: "error",
          ...(providerLabel ? { providerLabel } : {}),
          errorCode: error.code,
          errorMessage: error.message,
          ...(error.requiresSignIn ? { requiresSignIn: true } : {}),
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
          ...(approvals.length > 0 ? { approvals } : {}),
          ...(latestCheckpoint ? { checkpoint: latestCheckpoint } : {})
        };
        await this.persistFinalMessage(scope, session, failedMessage);
        this.emit({
          type: "run-error",
          runId,
          sessionId: session.id,
          message: failedMessage,
          code: error.code,
          error: error.message,
          ...(error.requiresSignIn ? { requiresSignIn: true } : {})
        });
      }
    } finally {
      for (const [approvalId, entry] of this.pendingApprovals.entries()) {
        if (entry.runId === runId) {
          this.pendingApprovals.delete(approvalId);
        }
      }
      if (this.activeRun?.runId === runId) {
        this.activeRun = null;
      }
    }
  }

  private async persistFinalMessage(scope: string, session: AiSession, message: AiChatMessage): Promise<void> {
    const updated: AiSession = {
      ...session,
      updatedAt: new Date().toISOString(),
      messages: session.messages.map(item => (item.id === message.id ? message : item))
    };
    await this.sessions.save(scope, updated).catch(() => undefined);
  }

  private emit(event: AiRunEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}
