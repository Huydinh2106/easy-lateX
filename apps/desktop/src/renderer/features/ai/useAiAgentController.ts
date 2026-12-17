import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AiAgentId,
  AiAgentMode,
  AiAgentModelDiscovery,
  AiAgentQuotaSummary,
  AiAgentSummary,
  AiApprovalRequest,
  AiAttachedFileContext,
  AiChatMessage,
  AiContextSnapshot,
  AiMessageAttachment,
  AiOutlineDecisionInput,
  AiPdfSelectionContext,
  AiPermissionMode,
  AiRunEvent,
  AiSelectionContext,
  AiServiceStatus,
  AiSessionSummary,
  AiSettings,
  AiSettingsUpdateInput,
  AiToolCallRecord
} from "@easy-latex/shared-types";
import { canDiscoverAgentModels } from "./aiAgentAvailability";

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
  maxCompileRetries: 10,
  providerSource: "gateway"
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
  selection?: AiSelectionContext | null | undefined;
  pdfEdit?: { selection: AiPdfSelectionContext; isCurrent: () => boolean };
  attachedFiles?: Array<string | AiAttachedFileContext> | undefined;
  attachments?: AiMessageAttachment[] | undefined;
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
  const [agents, setAgents] = useState<AiAgentSummary[]>([]);
  const [quotas, setQuotas] = useState<Partial<Record<AiAgentId, AiAgentQuotaSummary>>>({});
  const [quotasLoading, setQuotasLoading] = useState(false);
  const [activeAgentId, setActiveAgentId] = useState<AiAgentId>("builtin");
  const [modelDiscoveries, setModelDiscoveries] = useState<Partial<Record<AiAgentId, AiAgentModelDiscovery>>>({});
  const [modelCatalogLoading, setModelCatalogLoading] = useState(false);
  const [modelSelecting, setModelSelecting] = useState(false);
  const [permissionMode, setPermissionModeState] = useState<AiPermissionMode>("agent");
  const [permissionChanging, setPermissionChanging] = useState(false);
  const [installingAgentId, setInstallingAgentId] = useState<AiAgentId | null>(null);
  const [authenticatingAgentId, setAuthenticatingAgentId] = useState<AiAgentId | null>(null);
  const [sessions, setSessions] = useState<AiSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [streamingRunId, setStreamingRunId] = useState<string | null>(null);
  const [revertingTurnId, setRevertingTurnId] = useState<string | null>(null);
  const [acceptingTurnId, setAcceptingTurnId] = useState<string | null>(null);
  const [acceptedTurnIds, setAcceptedTurnIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const activeSessionRef = useRef<string | null>(null);
  activeSessionRef.current = activeSessionId;
  const activeAgentRef = useRef<AiAgentId>(activeAgentId);
  activeAgentRef.current = activeAgentId;
  const modelRequestIds = useRef(new Map<AiAgentId, number>());
  const catalogLoadingRef = useRef(false);
  const selectingModelForAgentRef = useRef<AiAgentId | null>(null);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const contextRef = useRef(context);
  contextRef.current = context;
  const beforeSendRef = useRef(beforeSend);
  beforeSendRef.current = beforeSend;
  const streamingRunRef = useRef<string | null>(null);
  streamingRunRef.current = streamingRunId;
  const permissionModeRef = useRef<AiPermissionMode>(permissionMode);
  permissionModeRef.current = permissionMode;
  const permissionChangingRef = useRef(false);
  const sendingRef = useRef(false);

  const refreshAgents = useCallback(async (): Promise<AiAgentSummary[] | undefined> => {
    if (!aiApi || typeof aiApi.listAgents !== "function") return;
    try {
      const list = await aiApi.listAgents();
      setAgents(list);
      if (list.length > 0 && !list.some(agent => agent.id === activeAgentRef.current)) {
        const fallback = list[0]!.id;
        activeAgentRef.current = fallback;
        setActiveAgentId(fallback);
      }
      return list;
    } catch {
      // Keep previous list on transient error.
      return undefined;
    }
  }, [aiApi]);

  const refreshQuotas = useCallback(async (force = false): Promise<void> => {
    if (!aiApi || typeof aiApi.getAgentQuotas !== "function") return;
    setQuotasLoading(true);
    try {
      const next = await aiApi.getAgentQuotas(force ? { force: true } : undefined);
      setQuotas(next);
      void refreshAgents();
    } catch {
      // Keep last known quota snapshot on transient errors.
    } finally {
      setQuotasLoading(false);
    }
  }, [aiApi, refreshAgents]);

  const refreshModels = useCallback(async (agentId: AiAgentId): Promise<void> => {
    if (!aiApi?.listModels || selectingModelForAgentRef.current === agentId) return;
    const requestId = (modelRequestIds.current.get(agentId) ?? 0) + 1;
    modelRequestIds.current.set(agentId, requestId);
    try {
      const discovered = await aiApi.listModels(agentId);
      if (requestId === modelRequestIds.current.get(agentId) && discovered.agentId === agentId) {
        setModelDiscoveries(previous => ({ ...previous, [agentId]: discovered }));
        void refreshAgents();
      }
    } catch {
      // Keep the last catalog on transient discovery errors.
    }
  }, [aiApi, refreshAgents]);

  const refreshModelCatalog = useCallback(async (): Promise<void> => {
    if (!aiApi?.listModels || catalogLoadingRef.current) return;
    catalogLoadingRef.current = true;
    setModelCatalogLoading(true);
    try {
      const latestAgents = await refreshAgents() ?? agents;
      await Promise.all(latestAgents.filter(canDiscoverAgentModels).map(agent => refreshModels(agent.id)));
    } finally {
      catalogLoadingRef.current = false;
      setModelCatalogLoading(false);
    }
  }, [aiApi, agents, refreshAgents, refreshModels]);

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
      if (next.activeAgentId) {
        setActiveAgentId(next.activeAgentId);
        activeAgentRef.current = next.activeAgentId;
      }
      if (next.permissionMode) {
        setPermissionModeState(next.permissionMode);
      }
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
      if (loaded.activeAgentId) {
        setActiveAgentId(loaded.activeAgentId);
        activeAgentRef.current = loaded.activeAgentId;
      }
      if (loaded.permissionMode) {
        setPermissionModeState(loaded.permissionMode);
      }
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
    void refreshAgents();
  }, [refreshStatus, refreshAgents, accountId]);

  useEffect(() => {
    void refreshSettings();
  }, [refreshSettings]);

  const activeAgentAvailable = agents.some(agent => agent.id === activeAgentId && canDiscoverAgentModels(agent));
  useEffect(() => {
    if (activeAgentAvailable) void refreshModels(activeAgentId);
  }, [activeAgentAvailable, activeAgentId, refreshModels]);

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

      if (event.type === "thinking-delta") {
        if (activeSessionRef.current === event.sessionId) {
          setMessages(previous =>
            previous.map(item =>
              item.id === event.messageId ? { ...item, thinking: (item.thinking ?? "") + event.delta } : item
            )
          );
        }
        return;
      }

      if (event.type === "plan-updated") {
        if (activeSessionRef.current === event.sessionId) {
          setMessages(previous =>
            previous.map(item =>
              item.id === event.messageId ? { ...item, plan: event.plan } : item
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
        void refreshAgents();
        void refreshModels(activeAgentRef.current);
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
        void refreshAgents();
        void refreshModels(activeAgentRef.current);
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
  }, [aiApi, refreshAgents, refreshModels, refreshSessions]);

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

  const sendMessage = useCallback(async (rawPrompt: string, options: SendMessageOptions = {}): Promise<string | null> => {
    const prompt = rawPrompt.trim();
    const attachments = options.attachments ?? [];
    if (!aiApi || (!prompt && attachments.length === 0) || streamingRunRef.current || selectingModelForAgentRef.current || permissionChangingRef.current || sendingRef.current || !status.available) return null;
    const targetScope = scopeRef.current || "default";
    const checkPdfEdit = () => {
      if (!options.pdfEdit) return;
      if (contextRef.current?.workspaceScope !== targetScope || !options.pdfEdit.isCurrent()) {
        throw new Error("The PDF selection changed. Select the passage again.");
      }
      if (permissionModeRef.current === "ask") {
        throw new Error("Ask mode is read-only. Switch to Agent mode in AI chat to edit the document.");
      }
    };
    sendingRef.current = true;
    setError(null);

    try {
      checkPdfEdit();
      // Save any dirty editor buffer before Agent inspects or edits files on disk.
      if (beforeSendRef.current) {
        const ready = await beforeSendRef.current();
        checkPdfEdit();
        if (!ready) throw new Error("Please resolve unsaved file changes before running AI Agent.");
      }

      let sessionId = activeSessionRef.current;
      if (!sessionId) {
        const created = await aiApi.createSession(targetScope);
        checkPdfEdit();
        sessionId = created.id;
        activeSessionRef.current = created.id;
        setActiveSessionId(created.id);
      }

      const baseContext = contextRef.current;
      const mergedContext: AiContextSnapshot | undefined = baseContext
        ? {
            ...baseContext,
            ...(options.selection ? { selection: options.selection } : {}),
            ...(options.pdfEdit ? { pdfSelection: options.pdfEdit.selection } : {}),
            ...(options.attachedFiles && options.attachedFiles.length > 0
              ? {
                  attachedFiles: options.attachedFiles.map(item =>
                    typeof item === "string"
                      ? { path: item }
                      : { path: item.path, ...(item.kind ? { kind: item.kind } : {}) }
                  )
                }
              : {})
          }
        : undefined;

      const effectiveMode: AiAgentMode =
        permissionModeRef.current === "ask"
          ? "ask"
          : permissionModeRef.current === "full-access"
            ? "full-access"
            : "agent";

      const { runId } = await aiApi.sendMessage({
        scope: targetScope,
        sessionId,
        prompt,
        ...(typeof aiApi.listAgents === "function" ? { agentId: activeAgentRef.current } : {}),
        mode: effectiveMode,
        ...(mergedContext ? { context: mergedContext } : {}),
        ...(attachments.length > 0 ? { attachments } : {})
      });
      streamingRunRef.current = runId;
      setStreamingRunId(runId);
      return runId;
    } catch (caught) {
      const message = readableError(caught, "Could not send message to AI.");
      if (options.pdfEdit) throw new Error(message);
      setError(message);
      return null;
    } finally {
      sendingRef.current = false;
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

  const resolveApproval = useCallback(async (
    approvalId: string,
    approved: boolean,
    optionId?: string,
    reason?: string
  ): Promise<void> => {
    if (!aiApi || typeof aiApi.resolveApproval !== "function") return;
    setError(null);
    try {
      await aiApi.resolveApproval({
        approvalId,
        approved,
        ...(optionId !== undefined ? { optionId } : {}),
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
    if (saved.activeAgentId) {
      setActiveAgentId(saved.activeAgentId);
      activeAgentRef.current = saved.activeAgentId;
    }
    if (saved.permissionMode) {
      setPermissionModeState(saved.permissionMode);
    }
    await Promise.all([refreshStatus(), refreshAgents()]);
    if (saved.activeAgentId) {
      void refreshModels(saved.activeAgentId);
    }
    return true;
  }, [aiApi, refreshAgents, refreshModels, refreshStatus]);

  const selectAgent = useCallback(async (agentId: AiAgentId): Promise<void> => {
    if (!aiApi || streamingRunRef.current || selectingModelForAgentRef.current || permissionChangingRef.current) return;
    setError(null);
    setActiveAgentId(agentId);
    activeAgentRef.current = agentId;
    try {
      if (typeof aiApi.updateSettings === "function") {
        const saved = await aiApi.updateSettings({ activeAgentId: agentId });
        setSettings(saved);
      }
      await Promise.all([refreshStatus(), refreshAgents(), refreshModels(agentId)]);
    } catch (caught) {
      setError(readableError(caught, "Could not switch AI agent."));
    }
  }, [aiApi, refreshAgents, refreshModels, refreshStatus]);

  const selectModel = useCallback(async (agentId: AiAgentId, modelId: string, thinkingLevel?: string): Promise<void> => {
    if (!aiApi?.selectModel || streamingRunRef.current || selectingModelForAgentRef.current || permissionChangingRef.current) return;
    selectingModelForAgentRef.current = agentId;
    setModelSelecting(true);
    modelRequestIds.current.set(agentId, (modelRequestIds.current.get(agentId) ?? 0) + 1);
    setError(null);
    try {
      const discovered = await aiApi.selectModel(agentId, modelId, thinkingLevel);
      setModelDiscoveries(previous => ({ ...previous, [agentId]: discovered }));
      if (agentId !== activeAgentRef.current) {
        const saved = await aiApi.updateSettings({ activeAgentId: agentId });
        activeAgentRef.current = agentId;
        setActiveAgentId(agentId);
        setSettings(saved);
      }
      await Promise.all([refreshSettings(), refreshStatus(), refreshAgents()]);
    } catch (caught) {
      setError(readableError(caught, "Could not switch AI model."));
    } finally {
      selectingModelForAgentRef.current = null;
      setModelSelecting(false);
    }
  }, [aiApi, refreshAgents, refreshSettings, refreshStatus]);

  const setConfigOption = useCallback(async (agentId: AiAgentId, configId: string, value: string | boolean): Promise<void> => {
    if (!aiApi?.setConfigOption || streamingRunRef.current || selectingModelForAgentRef.current) return;
    setError(null);
    try {
      const updated = await aiApi.setConfigOption(agentId, configId, value);
      if (updated.length === 0) return;
      setModelDiscoveries(previous => {
        const discovered = previous[agentId];
        return discovered ? { ...previous, [agentId]: { ...discovered, configOptions: updated } } : previous;
      });
    } catch (caught) {
      setError(readableError(caught, "Could not update agent configuration option."));
    }
  }, [aiApi]);

  const installRuntime = useCallback(async (agentId: AiAgentId): Promise<void> => {
    if (!aiApi || typeof aiApi.installRuntime !== "function") return;
    setError(null);
    setInstallingAgentId(agentId);
    try {
      const result = await aiApi.installRuntime(agentId, true);
      if (result.state === "error" && result.message) {
        setError(result.message);
      }
      await Promise.all([refreshAgents(), refreshStatus()]);
      if (agentId === activeAgentRef.current) {
        await refreshModels(agentId);
      }
    } catch (caught) {
      setError(readableError(caught, "Could not install agent runtime."));
    } finally {
      setInstallingAgentId(current => (current === agentId ? null : current));
    }
  }, [aiApi, refreshAgents, refreshModels, refreshStatus]);

  const loginAgent = useCallback(async (agentId: AiAgentId, methodId?: string): Promise<void> => {
    if (!aiApi || typeof aiApi.loginAgent !== "function") return;
    setError(null);
    setAuthenticatingAgentId(agentId);
    try {
      const res = await aiApi.loginAgent(agentId, methodId);
      if (!res.authenticated && res.message) {
        setError(res.message);
      }
      await Promise.all([refreshAgents(), refreshStatus()]);
      if (res.authenticated || agentId === activeAgentRef.current) {
        await refreshModels(agentId);
      }
      void refreshQuotas(true);
    } catch (caught) {
      setError(readableError(caught, "Could not authenticate AI agent."));
    } finally {
      setAuthenticatingAgentId(current => (current === agentId ? null : current));
    }
  }, [aiApi, refreshAgents, refreshModels, refreshQuotas, refreshStatus]);

  const setAgentApiKey = useCallback(async (agentId: AiAgentId, apiKey: string | null): Promise<void> => {
    if (!aiApi || typeof aiApi.setAgentApiKey !== "function") return;
    setError(null);
    setAuthenticatingAgentId(agentId);
    try {
      await aiApi.setAgentApiKey(agentId, apiKey);
      await Promise.all([refreshAgents(), refreshStatus()]);
      if (Boolean(apiKey?.trim()) || agentId === activeAgentRef.current) {
        await refreshModels(agentId);
      }
      void refreshQuotas(true);
    } catch (caught) {
      setError(readableError(caught, "Could not save agent API key."));
    } finally {
      setAuthenticatingAgentId(current => (current === agentId ? null : current));
    }
  }, [aiApi, refreshAgents, refreshModels, refreshQuotas, refreshStatus]);

  const logoutAgent = useCallback(async (agentId: AiAgentId): Promise<void> => {
    if (!aiApi || typeof aiApi.logoutAgent !== "function") return;
    setError(null);
    setAuthenticatingAgentId(agentId);
    try {
      await aiApi.logoutAgent(agentId);
      setModelDiscoveries(previous => {
        if (!(agentId in previous)) return previous;
        const next = { ...previous };
        delete next[agentId];
        return next;
      });
      setQuotas(previous => {
        if (!(agentId in previous)) return previous;
        const next = { ...previous };
        delete next[agentId];
        return next;
      });
      await Promise.all([refreshAgents(), refreshStatus()]);
      void refreshQuotas(true);
    } catch (caught) {
      setError(readableError(caught, "Could not sign out of AI agent."));
    } finally {
      setAuthenticatingAgentId(current => (current === agentId ? null : current));
    }
  }, [aiApi, refreshAgents, refreshQuotas, refreshStatus]);

  const setPermissionMode = useCallback(async (
    nextMode: AiPermissionMode,
    fullAccessAcknowledged?: boolean
  ): Promise<void> => {
    if (!aiApi?.setPermissionMode || streamingRunRef.current || sendingRef.current || selectingModelForAgentRef.current || permissionChangingRef.current) return;
    permissionChangingRef.current = true;
    setPermissionChanging(true);
    setError(null);
    try {
      const applied = await aiApi.setPermissionMode(nextMode, {
        agentId: activeAgentRef.current,
        ...(fullAccessAcknowledged ? { fullAccessAcknowledged: true } : {})
      });
      setPermissionModeState(applied);
      permissionModeRef.current = applied;
      await Promise.all([refreshSettings(), refreshStatus()]);
    } catch (caught) {
      setError(readableError(caught, "Could not change permission mode."));
    } finally {
      permissionChangingRef.current = false;
      setPermissionChanging(false);
    }
  }, [aiApi, refreshSettings, refreshStatus]);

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

  const acceptCheckpoint = useCallback(async (turnId: string): Promise<void> => {
    if (!aiApi || typeof aiApi.acceptCheckpoint !== "function" || !scopeRef.current || streamingRunRef.current) return;
    setError(null);
    setAcceptingTurnId(turnId);
    try {
      await aiApi.acceptCheckpoint(scopeRef.current, turnId);
      setAcceptedTurnIds(prev => (prev.includes(turnId) ? prev : [...prev, turnId]));
    } catch (caught) {
      setError(readableError(caught, "Could not accept this checkpoint."));
    } finally {
      setAcceptingTurnId(current => (current === turnId ? null : current));
    }
  }, [aiApi]);

  return {
    connected: Boolean(aiApi),
    status,
    statusLoading,
    settings,
    agents,
    quotas,
    quotasLoading,
    activeAgentId,
    modelDiscoveries,
    modelCatalogLoading,
    modelSelecting,
    permissionMode,
    permissionChanging,
    canSetPermissionMode: typeof aiApi?.setPermissionMode === "function",
    installingAgentId,
    authenticatingAgentId,
    sessions,
    activeSessionId,
    messages,
    streaming: streamingRunId !== null,
    revertingTurnId,
    acceptingTurnId,
    acceptedTurnIds,
    error,
    sendMessage,
    stop,
    newSession,
    selectSession,
    deleteSession,
    resolveApproval,
    resolveOutline,
    updateSettings,
    selectAgent,
    selectModel,
    setConfigOption,
    installRuntime,
    loginAgent,
    setAgentApiKey,
    logoutAgent,
    setPermissionMode,
    revertCheckpoint,
    acceptCheckpoint,
    refreshStatus,
    refreshAgents,
    refreshQuotas,
    refreshModelCatalog,
    clearError: () => setError(null)
  };
}
