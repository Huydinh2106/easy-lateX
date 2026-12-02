import { randomUUID } from "node:crypto";
import type {
  AiAgentMode,
  AiApprovalDecisionInput,
  AiApprovalRequest,
  AiAttachedFileContext,
  AiChatMessage,
  AiCompileToolInfo,
  AiContentBlock,
  AiContextSnapshot,
  AiLlmMessage,
  AiOutlineDecisionInput,
  AiOutlineProposal,
  AiOutlineSection,
  AiRollbackResult,
  AiRunEvent,
  AiSendMessageInput,
  AiServiceStatus,
  AiSession,
  AiSessionSummary,
  AiSettings,
  AiSettingsUpdateInput,
  AiToolCall,
  AiToolCallRecord,
  AiTurnCheckpoint
} from "@easy-latex/shared-types";
import type { AiConfigService } from "./AiConfigService";
import type { CheckpointManager, TurnCheckpointSession } from "./CheckpointManager";
import { buildAgentSystemPrompt } from "./ContextBuilder";
import { GatewayTurnError, type GatewayLlmProvider, type LlmTurnProvider } from "./GatewayLlmProvider";
import type { SessionStore } from "./SessionStore";
import {
  buildApprovalRequest,
  buildOutlineProposal,
  type ApprovalDecision,
  type ApprovalPromptPayload,
  type CompileTracker,
  type LatexToolRegistry,
  type OutlineDecision,
  type OutlinePromptPayload
} from "./tools/LatexToolRegistry";
import type { WorkspaceAdapter } from "./tools/WorkspaceAdapter";

type RunListener = (event: AiRunEvent) => void;

const MAX_HISTORY_MESSAGES = 24;
const MAX_TOOL_STEPS = 15;
const DEFAULT_MAX_COMPILE_RETRIES = 3;
const MAX_ATTACHED_FILES = 5;
const DEFAULT_SESSION_TITLE = "Cuộc trò chuyện mới";

const FALLBACK_SETTINGS: AiSettings = {
  approvalPolicy: "auto-safe",
  autoCompile: true,
  maxCompileRetries: DEFAULT_MAX_COMPILE_RETRIES,
  providerSource: "gateway",
  ollamaBaseUrl: "http://127.0.0.1:11434/v1",
  ollamaModel: "qwen2.5-coder:7b",
  byokBaseUrl: "https://api.openai.com/v1",
  byokModel: "gemini-2.5-flash",
  hasByokApiKey: false,
  secureStorageAvailable: false
};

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

function extractMentionedFilePaths(prompt: string, knownFiles: ReadonlySet<string>): string[] {
  const found: string[] = [];
  const pattern = /(?:^|\s)@([^\s,;:!?()[\]{}"'`]+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(prompt)) !== null) {
    const candidate = match[1]!.replace(/[.,;:]+$/, "");
    if (knownFiles.has(candidate) && !found.includes(candidate)) {
      found.push(candidate);
    }
  }
  return found;
}

function synthesizeOutlineFromText(
  text: string,
  context: AiContextSnapshot | undefined
): OutlinePromptPayload | null {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let title = "";
  const sections: AiOutlineSection[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const h1 = /^#\s+(.+)$/.exec(line);
    if (h1 && !title) {
      title = h1[1]!.replace(/[*_`]/g, "").trim();
      continue;
    }
    const h2 = /^##\s+(.+)$/.exec(line);
    if (h2) {
      sections.push({
        id: `sec-${sections.length + 1}`,
        level: "section",
        title: h2[1]!.replace(/[*_`]/g, "").trim()
      });
      continue;
    }
    const h3 = /^###\s+(.+)$/.exec(line);
    if (h3) {
      sections.push({
        id: `sec-${sections.length + 1}`,
        level: "subsection",
        title: h3[1]!.replace(/[*_`]/g, "").trim()
      });
      continue;
    }
    const numbered = /^\d+(?:\.\d+)*[.)]\s+(.+)$/.exec(line);
    if (numbered) {
      const isSub = /^\d+\.\d+/.test(line);
      const body = numbered[1]!.replace(/[*_`]/g, "").trim();
      const [head, ...rest] = body.split(/\s+[-–—:]\s+/);
      sections.push({
        id: `sec-${sections.length + 1}`,
        level: isSub ? "subsection" : "section",
        title: (head ?? body).trim(),
        ...(rest.length > 0 ? { notes: rest.join(" — ").trim() } : {})
      });
    }
  }

  if (sections.length < 2) return null;
  return {
    title: title || context?.projectName || "Dàn ý tài liệu LaTeX",
    ...(context?.compilerEngine ? { compilerEngine: context.compilerEngine } : {}),
    ...(context?.rootDocument ? { targetFiles: [context.rootDocument] } : {}),
    sections: sections.slice(0, 40)
  };
}

export interface AgentOrchestratorDeps {
  gateway: GatewayLlmProvider;
  directProvider?: LlmTurnProvider | undefined;
  config?: AiConfigService | undefined;
  sessions: SessionStore;
  adapter?: WorkspaceAdapter | undefined;
  tools?: LatexToolRegistry | undefined;
  checkpoints?: CheckpointManager | undefined;
  maxToolSteps?: number | undefined;
  maxCompileRetries?: number | undefined;
}

interface PendingApprovalEntry {
  runId: string;
  resolve: (decision: ApprovalDecision) => void;
}

interface PendingOutlineEntry {
  runId: string;
  proposal: AiOutlineProposal;
  resolve: (decision: OutlineDecision) => void;
}

export class AgentOrchestrator {
  private readonly gateway: GatewayLlmProvider;
  private readonly directProvider?: LlmTurnProvider | undefined;
  private readonly config?: AiConfigService | undefined;
  private readonly sessions: SessionStore;
  private readonly adapter?: WorkspaceAdapter | undefined;
  private readonly tools?: LatexToolRegistry | undefined;
  private readonly checkpoints?: CheckpointManager | undefined;
  private readonly maxToolSteps: number;
  private readonly maxCompileRetriesOverride?: number | undefined;

  private readonly listeners = new Set<RunListener>();
  private activeRun: { runId: string; controller: AbortController } | null = null;
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>();
  private readonly pendingOutlines = new Map<string, PendingOutlineEntry>();

  constructor(deps: AgentOrchestratorDeps) {
    this.gateway = deps.gateway;
    this.directProvider = deps.directProvider;
    this.config = deps.config;
    this.sessions = deps.sessions;
    this.adapter = deps.adapter;
    this.tools = deps.tools;
    this.checkpoints = deps.checkpoints;
    this.maxToolSteps = deps.maxToolSteps ?? MAX_TOOL_STEPS;
    this.maxCompileRetriesOverride = deps.maxCompileRetries;
  }

  configure(apiUrl: string): void {
    this.gateway.configure(apiUrl);
  }

  subscribe(listener: RunListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async getSettings(): Promise<AiSettings> {
    if (!this.config) return { ...FALLBACK_SETTINGS };
    return this.config.getSettings();
  }

  async updateSettings(input: AiSettingsUpdateInput): Promise<AiSettings> {
    if (!this.config) {
      throw new Error("AI settings storage is not configured");
    }
    return this.config.updateSettings(input);
  }

  async status(): Promise<AiServiceStatus> {
    const settings = await this.getSettings();
    if (settings.providerSource !== "gateway" && this.directProvider) {
      return this.directProvider.status();
    }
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

  resolveOutline(input: AiOutlineDecisionInput): boolean {
    const pending = this.pendingOutlines.get(input.outlineId);
    if (!pending) return false;
    this.pendingOutlines.delete(input.outlineId);

    const updatedSections = input.sections && input.sections.length > 0
      ? input.sections
          .map((section, idx) => ({
            id: section.id?.trim() || `sec-${idx + 1}`,
            level: section.level,
            title: section.title.trim(),
            ...(section.notes?.trim() ? { notes: section.notes.trim() } : {})
          }))
          .filter(section => section.title.length > 0)
      : pending.proposal.sections;

    const updatedProposal: AiOutlineProposal = {
      ...pending.proposal,
      title: input.title?.trim() || pending.proposal.title,
      ...(input.summary !== undefined
        ? (input.summary.trim() ? { summary: input.summary.trim() } : {})
        : (pending.proposal.summary ? { summary: pending.proposal.summary } : {})),
      ...(input.compilerEngine !== undefined
        ? { compilerEngine: input.compilerEngine }
        : (pending.proposal.compilerEngine ? { compilerEngine: pending.proposal.compilerEngine } : {})),
      ...(input.targetFiles !== undefined
        ? { targetFiles: input.targetFiles.map(f => f.trim()).filter(Boolean) }
        : (pending.proposal.targetFiles ? { targetFiles: pending.proposal.targetFiles } : {})),
      sections: updatedSections.length > 0 ? updatedSections : pending.proposal.sections,
      ...(input.userNote?.trim() ? { userNote: input.userNote.trim() } : {}),
      status: input.approved ? "approved" : "rejected"
    };

    pending.resolve({
      approved: input.approved,
      proposal: updatedProposal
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
    for (const [outlineId, entry] of this.pendingOutlines.entries()) {
      if (entry.runId === targetRunId) {
        this.pendingOutlines.delete(outlineId);
        entry.resolve({
          approved: false,
          proposal: { ...entry.proposal, status: "rejected" }
        });
      }
    }
    return true;
  }

  dispose(): void {
    this.cancel();
    this.activeRun = null;
  }

  private async enrichContext(
    scope: string,
    prompt: string,
    context: AiContextSnapshot | undefined
  ): Promise<{ context: AiContextSnapshot | undefined; attachedPaths: string[] }> {
    if (!context) return { context: undefined, attachedPaths: [] };

    const canReadFromDisk = Boolean(this.adapter?.matchesScope(scope));
    const knownFiles = new Set(context.projectFiles ?? []);
    if (knownFiles.size === 0 && canReadFromDisk && this.adapter) {
      const entries = await this.adapter.listFiles().catch(() => []);
      for (const entry of entries) {
        if (entry.kind === "file") knownFiles.add(entry.path);
      }
    }

    const explicitPaths = (context.attachedFiles ?? []).map(item => item.path);
    const mentionedPaths = extractMentionedFilePaths(prompt, knownFiles);
    const orderedPaths: string[] = [];
    for (const candidate of [...explicitPaths, ...mentionedPaths]) {
      const trimmed = candidate.trim();
      if (!trimmed || orderedPaths.includes(trimmed)) continue;
      orderedPaths.push(trimmed);
      if (orderedPaths.length >= MAX_ATTACHED_FILES) break;
    }

    if (orderedPaths.length === 0) {
      return { context, attachedPaths: [] };
    }

    const existingByPath = new Map((context.attachedFiles ?? []).map(item => [item.path, item.content]));
    const resolvedAttachments: AiAttachedFileContext[] = [];

    for (const filePath of orderedPaths) {
      const provided = existingByPath.get(filePath);
      if (typeof provided === "string") {
        resolvedAttachments.push({ path: filePath, content: provided });
        continue;
      }
      if (canReadFromDisk && this.adapter && this.adapter.isEditableTextPath(filePath)) {
        try {
          const read = await this.adapter.readTextFile(filePath);
          resolvedAttachments.push({ path: filePath, content: read.content });
          continue;
        } catch {
          // Skip unreadable files cleanly.
        }
      }
      resolvedAttachments.push({ path: filePath });
    }

    return {
      context: { ...context, attachedFiles: resolvedAttachments },
      attachedPaths: orderedPaths
    };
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

    const { context: enrichedContext, attachedPaths } = await this.enrichContext(input.scope, prompt, input.context);
    const selectionLabel = enrichedContext?.selection
      ? (enrichedContext.selection.label
        ?? `${enrichedContext.selection.path}:${enrichedContext.selection.startLine}${enrichedContext.selection.endLine > enrichedContext.selection.startLine ? `-${enrichedContext.selection.endLine}` : ""}`)
      : undefined;

    const runId = randomUUID();
    const now = new Date().toISOString();
    const userMessage: AiChatMessage = {
      id: randomUUID(),
      role: "user",
      content: prompt,
      createdAt: now,
      status: "completed",
      ...(attachedPaths.length > 0 ? { attachedFiles: attachedPaths } : {}),
      ...(selectionLabel ? { selectionLabel } : {})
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

    const mode: AiAgentMode = input.mode ?? "agent";
    const toolsEnabled =
      mode !== "ask" &&
      Boolean(this.tools && this.checkpoints && this.adapter?.matchesScope(input.scope));

    void this.executeRun(
      runId,
      input.scope,
      workingSession,
      assistantMessage,
      llmHistory,
      enrichedContext,
      mode,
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
    mode: AiAgentMode,
    toolsEnabled: boolean,
    controller: AbortController
  ): Promise<void> {
    let accumulated = "";
    let providerLabel: string | undefined;
    let remainingDaily: number | undefined;
    const toolCalls: AiToolCallRecord[] = [];
    const approvals: AiApprovalRequest[] = [];
    let latestOutline: AiOutlineProposal | undefined;
    let latestCompileSummary: AiCompileToolInfo | undefined;
    let checkpointSession: TurnCheckpointSession | null = null;
    let latestCheckpoint: AiTurnCheckpoint | undefined;
    let outlineApproved = mode !== "outline";
    let cancelledByOutlineRejection = false;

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

    const waitForOutlineApproval = (
      payload: OutlinePromptPayload,
      toolRecord?: AiToolCallRecord
    ): Promise<OutlineDecision> => {
      const proposal = buildOutlineProposal(
        { runId, sessionId: session.id, messageId: assistantMessage.id },
        payload
      );
      if (controller.signal.aborted) {
        return Promise.resolve({ approved: false, proposal: { ...proposal, status: "rejected" } });
      }

      latestOutline = proposal;
      if (toolRecord) {
        upsertToolCall({ ...toolRecord, status: "awaiting-approval" });
      }
      this.emit({
        type: "outline-proposed",
        runId,
        sessionId: session.id,
        messageId: assistantMessage.id,
        outline: proposal
      });

      return new Promise<OutlineDecision>(resolve => {
        const finish = (decision: OutlineDecision) => {
          controller.signal.removeEventListener("abort", onAbort);
          this.pendingOutlines.delete(proposal.id);
          latestOutline = decision.proposal;
          this.emit({
            type: "outline-resolved",
            runId,
            sessionId: session.id,
            messageId: assistantMessage.id,
            outline: decision.proposal
          });
          if (toolRecord && decision.approved && !controller.signal.aborted) {
            upsertToolCall({ ...toolRecord, status: "running" });
          }
          resolve(decision);
        };

        const onAbort = () => {
          finish({ approved: false, proposal: { ...proposal, status: "rejected" } });
        };

        controller.signal.addEventListener("abort", onAbort, { once: true });
        this.pendingOutlines.set(proposal.id, { runId, proposal, resolve: finish });
      });
    };

    try {
      const settings = await this.getSettings();
      const activeProvider: LlmTurnProvider =
        settings.providerSource !== "gateway" && this.directProvider
          ? this.directProvider
          : this.gateway;
      const compileEnabled = Boolean(toolsEnabled && this.adapter?.canCompile());
      const maxCompileRetries = this.maxCompileRetriesOverride ?? settings.maxCompileRetries;
      const compileTracker: CompileTracker = {
        attempts: 0,
        failedAttempts: 0,
        maxRetries: maxCompileRetries
      };

      if (toolsEnabled && this.checkpoints) {
        checkpointSession = await this.checkpoints.beginTurn(runId);
      }

      const conversation: AiLlmMessage[] = [...initialMessages];

      for (let step = 0; step < this.maxToolSteps; step += 1) {
        const inOutlinePlanning = toolsEnabled && mode === "outline" && !outlineApproved;
        const systemPrompt = buildAgentSystemPrompt(context, {
          toolsEnabled,
          mode,
          outlineApproved,
          compileEnabled,
          autoCompile: settings.autoCompile,
          maxCompileRetries
        });
        const toolDefinitions = toolsEnabled
          ? this.tools!.getDefinitions({
              phase: inOutlinePlanning ? "outline-planning" : "full",
              allowCompile: compileEnabled
            })
          : undefined;
        const allowedToolNames = new Set((toolDefinitions ?? []).map(def => def.name));

        let stepText = "";
        const stepToolCalls: AiToolCall[] = [];
        let streamError: GatewayTurnError | null = null;
        let needsStepSeparator = step > 0 && accumulated.length > 0 && !accumulated.endsWith("\n\n");

        for await (const event of activeProvider.streamTurn(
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

        // Fallback: if in Outline mode and the model wrote a structured outline as text instead of calling `propose_outline`,
        // synthesize an editable outline card and pause in AwaitingOutline!
        if (inOutlinePlanning && stepToolCalls.length === 0) {
          const fallbackPayload = synthesizeOutlineFromText(stepText, context);
          if (fallbackPayload) {
            const decision = await waitForOutlineApproval(fallbackPayload);
            if (controller.signal.aborted) {
              throw new GatewayTurnError("Response stopped.", "cancelled");
            }
            if (!decision.approved) {
              cancelledByOutlineRejection = true;
              break;
            }
            outlineApproved = true;
            conversation.push({ role: "assistant", blocks: [{ type: "text", text: stepText }] });
            const approved = decision.proposal;
            const sectionLines = approved.sections
              .map((sec, idx) => `${idx + 1}. [${sec.level}] ${sec.title}${sec.notes ? ` — ${sec.notes}` : ""}`)
              .join("\n");
            const followUp = [
              "Tôi đã duyệt dàn ý sau. Hãy tiến hành tạo/cập nhật các tệp LaTeX theo đúng dàn ý này và biên dịch để kiểm tra:",
              `Tiêu đề: ${approved.title}`,
              approved.summary ? `Tóm tắt: ${approved.summary}` : "",
              approved.compilerEngine ? `Trình biên dịch: ${approved.compilerEngine}` : "",
              approved.targetFiles?.length ? `Tệp dự kiến: ${approved.targetFiles.join(", ")}` : "",
              `Các mục:\n${sectionLines}`,
              approved.userNote ? `Ghi chú thêm: ${approved.userNote}` : ""
            ].filter(Boolean).join("\n");
            conversation.push({ role: "user", blocks: [{ type: "text", text: followUp }] });
            continue;
          }
          break;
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
        let stopAfterToolBatch = false;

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

          // Enforce outline-planning boundary defensively even if a model attempts a write call before approval.
          if (!allowedToolNames.has(call.name)) {
            const blockedMessage = inOutlinePlanning
              ? `Tool "${call.name}" is locked until the user approves the outline. Call propose_outline first.`
              : `Tool "${call.name}" is not available in this workspace.`;
            upsertToolCall({
              ...runningRecord,
              status: "error",
              errorMessage: blockedMessage
            });
            toolResultBlocks.push({
              type: "tool-result",
              callId: call.id,
              name: call.name,
              content: JSON.stringify({ error: blockedMessage }),
              isError: true
            });
            continue;
          }

          const result = await this.tools.execute(call.name, call.arguments, {
            runId,
            sessionId: session.id,
            messageId: assistantMessage.id,
            toolCallId: call.id,
            contextSnapshot: context,
            checkpoint: checkpointSession,
            signal: controller.signal,
            approvalPolicy: settings.approvalPolicy,
            compileTracker,
            requestApproval: payload => waitForApproval(runningRecord, payload),
            requestOutlineApproval: payload => waitForOutlineApproval(payload, runningRecord),
            emitMutation: (mutation, projectConfig) => {
              this.emit({
                type: "file-mutated",
                runId,
                sessionId: session.id,
                mutation,
                ...(projectConfig ? { projectConfig } : {})
              });
            },
            emitCompileResult: (compileResult, summary) => {
              latestCompileSummary = summary;
              this.emit({
                type: "compile-completed",
                runId,
                sessionId: session.id,
                messageId: assistantMessage.id,
                result: compileResult,
                summary
              });
            }
          });

          if (controller.signal.aborted) {
            throw new GatewayTurnError("Response stopped.", "cancelled");
          }

          if (result.outlineApproved) {
            outlineApproved = true;
          }
          if (result.outlineRejected) {
            cancelledByOutlineRejection = true;
            stopAfterToolBatch = true;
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
            ...(result.compile ? { compile: result.compile } : {}),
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

          if (stopAfterToolBatch) break;
        }

        if (stopAfterToolBatch) {
          break;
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

      if (cancelledByOutlineRejection) {
        const cancelledMessage: AiChatMessage = {
          ...assistantMessage,
          content: accumulated || "Đã hủy tạo bản nháp từ dàn ý.",
          status: "cancelled",
          ...(providerLabel ? { providerLabel } : {}),
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
          ...(approvals.length > 0 ? { approvals } : {}),
          ...(latestOutline ? { outline: latestOutline } : {}),
          ...(latestCheckpoint ? { checkpoint: latestCheckpoint } : {}),
          ...(latestCompileSummary ? { compileSummary: latestCompileSummary } : {})
        };
        await this.persistFinalMessage(scope, session, cancelledMessage);
        this.emit({
          type: "run-cancelled",
          runId,
          sessionId: session.id,
          message: cancelledMessage
        });
        return;
      }

      const finalMessage: AiChatMessage = {
        ...assistantMessage,
        content: accumulated,
        status: "completed",
        ...(providerLabel ? { providerLabel } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(approvals.length > 0 ? { approvals } : {}),
        ...(latestOutline ? { outline: latestOutline } : {}),
        ...(latestCheckpoint ? { checkpoint: latestCheckpoint } : {}),
        ...(latestCompileSummary ? { compileSummary: latestCompileSummary } : {})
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
          ...(latestOutline ? { outline: latestOutline } : {}),
          ...(latestCheckpoint ? { checkpoint: latestCheckpoint } : {}),
          ...(latestCompileSummary ? { compileSummary: latestCompileSummary } : {})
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
          ...(latestOutline ? { outline: latestOutline } : {}),
          ...(latestCheckpoint ? { checkpoint: latestCheckpoint } : {}),
          ...(latestCompileSummary ? { compileSummary: latestCompileSummary } : {})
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
      for (const [outlineId, entry] of this.pendingOutlines.entries()) {
        if (entry.runId === runId) {
          this.pendingOutlines.delete(outlineId);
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
