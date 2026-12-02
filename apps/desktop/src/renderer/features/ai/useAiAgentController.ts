import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AiAgentMode,
  AiApprovalRequest,
  AiChatMessage,
  AiContextSnapshot,
  AiOutlineDecisionInput,
  AiRunEvent,
  AiSelectionContext,
  AiServiceStatus,
  AiSessionSummary,
  AiSettings,
  AiSettingsUpdateInput,
  AiToolCallRecord
} from "@easy-latex/shared-types";

const DISCONNECTED_STATUS: AiServiceStatus = {
  available: false,
  tier: "unavailable",
  guestAllowed: false,
  configuredProviders: [],
  message: "AI chat is not connected yet. Sending will be available once the AI service is reachable."
};

const DEFAULT_AI_SETTINGS: AiSettings = {
  approvalPolicy: "auto-safe",
  autoCompile: true,
  maxCompileRetries: 3,
  providerSource: "gateway",
  ollamaBaseUrl: "http://127.0.0.1:11434/v1",
  ollamaModel: "qwen2.5-coder:7b",
  byokBaseUrl: "https://api.openai.com/v1",
  byokModel: "gemini-2.5-flash",
  hasByokApiKey: false,
  secureStorageAvailable: false
};

function readableError(caught: unknown, fallback: string): string {
  if (!(caught instanceof Error)) return fallback;
  return caught.message.replace(/^Error invoking remote method '[^']+': Error: /, "");
}

function upsertToolCall(list: AiToolCallRecord[] | undefined, next: AiToolCallRecord): AiToolCallRecord[] {
  const existing = list ?? [];
  const idx = existing.findIndex(item => item.id === next.id);
  if (idx === -1) return [...existing, next];
  return existing.map((item, index) => (index === idx ? next : item));
}

function upsertApproval(list: AiApprovalRequest[] | undefined, next: AiApprovalRequest): AiApprovalRequest[] {
  const existing = list ?? [];
  const idx = existing.findIndex(item => item.id === next.id);
  if (idx === -1) return [...existing, next];
  return existing.map((item, index) => (index === idx ? next : item));
}

export interface SendMessageOptions {
  modeOverride?: AiAgentMode | undefined;
  selection?: AiSelectionContext | null | undefined;
  attachedFiles?: string[] | undefined;
}

export interface UseAiAgentControllerOptions {
  context?: AiContextSnapshot | undefined;
  accountId?: string | null | undefined;
  beforeSend?: (() => Promise<boolean> | boolean) | undefined;
}

export function useAiAgentController({ context, accountId, beforeSend }: UseAiAgentControllerOptions) {
  const aiApi = typeof window !== "undefined" ? window.desktop?.ai : undefined;
  const scope = context?.workspaceScope ?? "";

  const [status, setStatus] = useState<AiServiceStatus>(DISCONNECTED_STATUS);
  const [statusLoading, setStatusLoading] = useState(Boolean(aiApi));
  const [settings, setSettings] = useState<AiSettings>(DEFAULT_AI_SETTINGS);
  const [sessions, setSessions] = useState<AiSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [streamingRunId, setStreamingRunId] = useState<string | null>(null);
  const [revertingTurnId, setRevertingTurnId] = useState<string | null>(null);
  const [mode, setMode] = useState<AiAgentMode>("agent");
  const [error, setError] = useState<string | null>(null);

  const activeSessionRef = useRef<string | null>(null);
  activeSessionRef.current = activeSessionId;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const contextRef = useRef(context);
  contextRef.current = context;
  const beforeSendRef = useRef(beforeSend);
  beforeSendRef.current = beforeSend;
  const streamingRunRef = useRef<string | null>(null);
  streamingRunRef.current = streamingRunId;
  const modeRef = useRef<AiAgentMode>(mode);
  modeRef.current = mode;

  const refreshStatus = useCallback(async (): Promise<void> => {
    if (!aiApi) {
      setStatus(DISCONNECTED_STATUS);
      setStatusLoading(false);
      return;
    }
    setStatusLoading(true);
    try {
      const next = await aiApi.status();
      setStatus(next);
    } catch (caught) {
      setStatus({
        ...DISCONNECTED_STATUS,
        message: readableError(caught, "Could not connect to Easy LaTeX AI.")
      });
    } finally {
      setStatusLoading(false);
    }
  }, [aiApi]);

  const refreshSettings = useCallback(async (): Promise<void> => {
    if (!aiApi || typeof aiApi.getSettings !== "function") return;
    try {
      const loaded = await aiApi.getSettings();
      setSettings(loaded);
    } catch {
      // Keep default settings if unavailable.
    }
  }, [aiApi]);

  const refreshSessions = useCallback(async (targetScope: string, resetActive: boolean): Promise<void> => {
    if (!aiApi || !targetScope) {
      setSessions([]);
      setActiveSessionId(null);
      setMessages([]);
      return;
    }
    try {
      const list = await aiApi.listSessions(targetScope);
      if (scopeRef.current !== targetScope) return;
      setSessions(list);
      if (resetActive) {
        setActiveSessionId(null);
        setMessages([]);
      }
    } catch {
      if (scopeRef.current === targetScope) {
        setSessions([]);
      }
    }
  }, [aiApi]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus, accountId]);

  useEffect(() => {
    void refreshSettings();
  }, [refreshSettings]);

  useEffect(() => {
    setError(null);
    if (streamingRunRef.current && aiApi) {
      void aiApi.cancelRun(streamingRunRef.current).catch(() => undefined);
      setStreamingRunId(null);
    }
    void refreshSessions(scope, true);
  }, [aiApi, scope, refreshSessions]);

  useEffect(() => {
    if (!aiApi) return undefined;
    const handleEvent = (event: AiRunEvent) => {
      if (event.type === "run-started") {
        setStreamingRunId(event.runId);
        if (activeSessionRef.current === event.sessionId) {
          setMessages(previous => [
            ...previous.filter(item => item.id !== event.userMessage.id && item.id !== event.assistantMessage.id),
            event.userMessage,
            event.assistantMessage
          ]);
        }
        return;
      }

      if (event.type === "meta") {
        if (typeof event.remainingDaily === "number") {
          setStatus(previous => ({
            ...previous,
            remainingDaily: event.remainingDaily,
            available: event.remainingDaily! > 0
          }));
        }
        if (activeSessionRef.current === event.sessionId) {
          setMessages(previous =>
            previous.map(item =>
              item.id === event.messageId ? { ...item, providerLabel: event.providerLabel } : item
            )
          );
        }
        return;
      }

      if (event.type === "text-delta") {
        if (activeSessionRef.current === event.sessionId) {
          setMessages(previous =>
            previous.map(item =>
              item.id === event.messageId ? { ...item, content: item.content + event.delta } : item
            )
          );
        }
        return;
      }

      if (event.type === "tool-call-updated") {
        if (activeSessionRef.current === event.sessionId) {
          setMessages(previous =>
            previous.map(item =>
              item.id === event.messageId
                ? { ...item, toolCalls: upsertToolCall(item.toolCalls, event.toolCall) }
                : item
            )
          );
        }
        return;
      }

      if (event.type === "approval-requested" || event.type === "approval-resolved") {
        if (activeSessionRef.current === event.sessionId) {
          setMessages(previous =>
            previous.map(item =>
              item.id === event.messageId
                ? { ...item, approvals: upsertApproval(item.approvals, event.approval) }
                : item
            )
          );
        }
        return;
      }

      if (event.type === "outline-proposed" || event.type === "outline-resolved") {
        if (activeSessionRef.current === event.sessionId) {
          setMessages(previous =>
            previous.map(item =>
              item.id === event.messageId ? { ...item, outline: event.outline } : item
            )
          );
        }
        return;
      }

      if (event.type === "compile-completed") {
        if (activeSessionRef.current === event.sessionId) {
          setMessages(previous =>
            previous.map(item =>
              item.id === event.messageId ? { ...item, compileSummary: event.summary } : item
            )
          );
        }
        return;
      }

      if (event.type === "checkpoint-updated") {
        if (activeSessionRef.current === event.sessionId) {
          setMessages(previous =>
            previous.map(item =>
              item.id === event.messageId
                ? { ...item, checkpoint: event.checkpoint }
                : item
            )
          );
        }
        return;
      }

      if (event.type === "checkpoint-reverted") {
        const revertedAt = new Date().toISOString();
        setMessages(previous =>
          previous.map(item => {
            if (!item.checkpoint) return item;
            const matches = event.messageId
              ? item.id === event.messageId
              : item.checkpoint.turnId === event.turnId;
            return matches
              ? { ...item, checkpoint: { ...item.checkpoint, revertedAt } }
              : item;
          })
        );
        return;
      }

      if (event.type === "run-completed") {
        setStreamingRunId(current => (current === event.runId ? null : current));
        if (typeof event.remainingDaily === "number") {
          const exhausted = event.remainingDaily <= 0;
          setStatus(previous => ({
            ...previous,
            remainingDaily: event.remainingDaily,
            available: !exhausted,
            ...(exhausted && previous.tier === "guest" ? { requiresSignIn: true } : {})
          }));
        }
        if (activeSessionRef.current === event.sessionId) {
          setMessages(previous => previous.map(item => (item.id === event.message.id ? event.message : item)));
        }
        if (scopeRef.current) {
          void refreshSessions(scopeRef.current, false);
        }
        return;
      }

      if (event.type === "run-cancelled") {
        setStreamingRunId(current => (current === event.runId ? null : current));
        if (activeSessionRef.current === event.sessionId) {
          setMessages(previous => previous.map(item => (item.id === event.message.id ? event.message : item)));
        }
        if (scopeRef.current) {
          void refreshSessions(scopeRef.current, false);
        }
        return;
      }

      if (event.type === "run-error") {
        setStreamingRunId(current => (current === event.runId ? null : current));
        if (event.code === "quota_exceeded" || event.requiresSignIn) {
          setStatus(previous => ({
            ...previous,
            available: event.code === "quota_exceeded" ? false : previous.available,
            ...(event.code === "quota_exceeded" ? { remainingDaily: 0 } : {}),
            ...(event.requiresSignIn ? { requiresSignIn: true } : {}),
            message: event.error
          }));
        }
        if (activeSessionRef.current === event.sessionId) {
          setMessages(previous => previous.map(item => (item.id === event.message.id ? event.message : item)));
        }
        if (scopeRef.current) {
          void refreshSessions(scopeRef.current, false);
        }
      }
    };

    return aiApi.onEvent(handleEvent);
  }, [aiApi, refreshSessions]);

  const selectSession = useCallback(async (sessionId: string): Promise<void> => {
    if (!aiApi || !scopeRef.current || streamingRunRef.current) return;
    setError(null);
    try {
      const loaded = await aiApi.getSession(scopeRef.current, sessionId);
      if (!loaded) return;
      setActiveSessionId(loaded.id);
      setMessages(loaded.messages);
    } catch (caught) {
      setError(readableError(caught, "Could not open the selected conversation."));
    }
  }, [aiApi]);

  const newSession = useCallback((): void => {
    if (streamingRunRef.current) return;
    setError(null);
    setActiveSessionId(null);
    setMessages([]);
  }, []);

  const deleteSession = useCallback(async (sessionId: string): Promise<void> => {
    if (!aiApi || !scopeRef.current || streamingRunRef.current) return;
    const currentScope = scopeRef.current;
    setError(null);
    try {
      await aiApi.deleteSession(currentScope, sessionId);
      const deletingActive = activeSessionRef.current === sessionId;
      await refreshSessions(currentScope, deletingActive);
    } catch (caught) {
      setError(readableError(caught, "Could not delete the conversation."));
    }
  }, [aiApi, refreshSessions]);

  const sendMessage = useCallback(async (rawPrompt: string, options: SendMessageOptions = {}): Promise<boolean> => {
    const prompt = rawPrompt.trim();
    if (!aiApi || !prompt || streamingRunRef.current || !status.available) return false;
    const targetScope = scopeRef.current || "default";
    setError(null);

    try {
      // Save any dirty editor buffer before Agent inspects or edits files on disk.
      if (beforeSendRef.current) {
        const ready = await beforeSendRef.current();
        if (!ready) {
          setError("Please resolve unsaved file changes before running AI Agent.");
          return false;
        }
      }

      let sessionId = activeSessionRef.current;
      if (!sessionId) {
        const created = await aiApi.createSession(targetScope);
        sessionId = created.id;
        activeSessionRef.current = created.id;
        setActiveSessionId(created.id);
      }

      const baseContext = contextRef.current;
      const mergedContext: AiContextSnapshot | undefined = baseContext
        ? {
            ...baseContext,
            ...(options.selection ? { selection: options.selection } : {}),
            ...(options.attachedFiles && options.attachedFiles.length > 0
              ? { attachedFiles: options.attachedFiles.map(filePath => ({ path: filePath })) }
              : {})
          }
        : undefined;

      const effectiveMode = options.modeOverride ?? modeRef.current;
      if (options.modeOverride && options.modeOverride !== modeRef.current) {
        setMode(options.modeOverride);
      }

      const { runId } = await aiApi.sendMessage({
        scope: targetScope,
        sessionId,
        prompt,
        mode: effectiveMode,
        ...(mergedContext ? { context: mergedContext } : {})
      });
      setStreamingRunId(runId);
      return true;
    } catch (caught) {
      setError(readableError(caught, "Could not send message to AI."));
      return false;
    }
  }, [aiApi, status.available]);

  const stop = useCallback(async (): Promise<void> => {
    if (!aiApi || !streamingRunRef.current) return;
    try {
      await aiApi.cancelRun(streamingRunRef.current);
    } catch {
      setStreamingRunId(null);
    }
  }, [aiApi]);

  const resolveApproval = useCallback(async (approvalId: string, approved: boolean, reason?: string): Promise<void> => {
    if (!aiApi || typeof aiApi.resolveApproval !== "function") return;
    setError(null);
    try {
      await aiApi.resolveApproval({
        approvalId,
        approved,
        ...(reason !== undefined ? { reason } : {})
      });
    } catch (caught) {
      setError(readableError(caught, "Could not submit your confirmation decision."));
    }
  }, [aiApi]);

  const resolveOutline = useCallback(async (decision: AiOutlineDecisionInput): Promise<void> => {
    if (!aiApi || typeof aiApi.resolveOutline !== "function") return;
    setError(null);
    try {
      await aiApi.resolveOutline(decision);
    } catch (caught) {
      setError(readableError(caught, "Could not submit your outline decision."));
    }
  }, [aiApi]);

  const updateSettings = useCallback(async (input: AiSettingsUpdateInput): Promise<boolean> => {
    if (!aiApi || typeof aiApi.updateSettings !== "function") return false;
    const saved = await aiApi.updateSettings(input);
    setSettings(saved);
    void refreshStatus();
    return true;
  }, [aiApi, refreshStatus]);

  const revertCheckpoint = useCallback(async (turnId: string, messageId?: string): Promise<void> => {
    if (!aiApi || typeof aiApi.revertCheckpoint !== "function" || !scopeRef.current || streamingRunRef.current) return;
    setError(null);
    setRevertingTurnId(turnId);
    try {
      await aiApi.revertCheckpoint(scopeRef.current, turnId, activeSessionRef.current ?? undefined, messageId);
    } catch (caught) {
      setError(readableError(caught, "Could not undo this turn."));
    } finally {
      setRevertingTurnId(current => (current === turnId ? null : current));
    }
  }, [aiApi]);

  return {
    connected: Boolean(aiApi),
    status,
    statusLoading,
    settings,
    sessions,
    activeSessionId,
    messages,
    streaming: streamingRunId !== null,
    revertingTurnId,
    mode,
    setMode,
    error,
    sendMessage,
    stop,
    newSession,
    selectSession,
    deleteSession,
    resolveApproval,
    resolveOutline,
    updateSettings,
    revertCheckpoint,
    refreshStatus,
    clearError: () => setError(null)
  };
}
