import { History, Settings, SquarePen, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import type {
  AiAttachedFileContext,
  AiContextSnapshot,
  AiMessageAttachment,
  AiPdfSelectionContext,
  AiSelectionContext
} from "@easy-latex/shared-types";
import logoUrl from "../../assets/easy-latex-logo.svg";
import { AiComposer } from "./AiComposer";
import { AiImageLightbox, type AiPreviewImage } from "./AiImageLightbox";
import { AiMessageList } from "./AiMessageList";
import { AiQuotaRings } from "./AiQuotaRings";
import { AiSettingsDialog } from "./AiSettingsDialog";
import { useAiAgentController } from "./useAiAgentController";

export interface AiQuickActionRequest {
  id: number;
  kind: "fix-compile";
}

export interface AiPendingAttachment {
  id: number;
  path: string;
  kind: "file" | "directory";
}

export interface PdfEditHandle {
  send(instruction: string, selection: AiPdfSelectionContext, isCurrent: () => boolean): Promise<string>;
}

export interface AiChatPanelProps {
  pdfEditRef?: Ref<PdfEditHandle> | undefined;
  context?: AiContextSnapshot | undefined;
  accountId?: string | null | undefined;
  accountName?: string | null | undefined;
  hidden?: boolean;
  pendingSelection?: AiSelectionContext | null | undefined;
  selectionNonce?: number | undefined;
  onClearSelection?: (() => void) | undefined;
  pendingAttachment?: AiPendingAttachment | null | undefined;
  onConsumeAttachment?: (() => void) | undefined;
  pendingQuickAction?: AiQuickActionRequest | null | undefined;
  onConsumeQuickAction?: (() => void) | undefined;
  onBeforeSend?: (() => Promise<boolean> | boolean) | undefined;
  onOpenFile?: ((path: string, line?: number) => void) | undefined;
  onOpenPdf?: (() => void) | undefined;
  onSignIn?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
}

function buildHomeGreeting(accountName?: string | null, hasSessions = false): string {
  const displayName = accountName?.trim();
  if (displayName) {
    return `Welcome back, ${displayName}. Where should we pick up?`;
  }
  if (hasSessions) {
    return "Welcome back. Where should we pick up?";
  }
  return "Welcome to Easy LaTeX. Where should we start?";
}

function formatRelativeTime(iso: string): string {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  return `${months}mo`;
}

export function AiChatPanel({
  pdfEditRef,
  context,
  accountId,
  accountName,
  hidden = false,
  pendingSelection = null,
  selectionNonce,
  onClearSelection,
  pendingAttachment = null,
  onConsumeAttachment,
  pendingQuickAction = null,
  onConsumeQuickAction,
  onBeforeSend,
  onOpenFile,
  onOpenPdf,
  onSignIn,
  onClose
}: AiChatPanelProps) {
  const [draft, setDraft] = useState("");
  const [attachedFiles, setAttachedFiles] = useState<AiAttachedFileContext[]>([]);
  const [attachments, setAttachments] = useState<AiMessageAttachment[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [imagePreview, setImagePreview] = useState<{ images: AiPreviewImage[]; index: number } | null>(null);
  const [localFocusNonce, setLocalFocusNonce] = useState(0);
  const historyId = useId();
  const historyControl = useRef<HTMLDivElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const historyPopup = useRef<HTMLElement>(null);
  const lastHandledQuickActionId = useRef<number>(0);
  const lastHandledAttachmentId = useRef<number>(0);
  const controller = useAiAgentController({ context, accountId, beforeSend: onBeforeSend });

  useImperativeHandle(pdfEditRef, () => ({
    async send(instruction, selection, isCurrent) {
      if (!instruction.trim()) throw new Error("Describe the change you want to make.");
      if (controller.statusLoading) throw new Error("AI is connecting. Try again in a moment.");
      if (!controller.status.available) {
        throw new Error(controller.status.message || "AI is unavailable. Open AI chat to check your connection or sign in.");
      }
      const page = selection.endPage === selection.page ? String(selection.page) : `${selection.page}–${selection.endPage}`;
      const runId = await controller.sendMessage(`PDF p. ${page} · ${instruction.trim()}`, {
        pdfEdit: { selection, isCurrent }
      });
      if (!runId) throw new Error("AI is busy. Wait for the current action to finish and try again.");
      return runId;
    }
  }), [controller.sendMessage, controller.status, controller.statusLoading]);

  const inActiveThread = controller.messages.length > 0;
  const activeSession = controller.sessions.find(item => item.id === controller.activeSessionId);
  const lastProviderLabel = [...controller.messages]
    .reverse()
    .find(item => item.role === "assistant" && item.providerLabel)?.providerLabel;
  const recentPrompts = useMemo(
    () => controller.messages.filter(item => item.role === "user" && item.content.trim().length > 0).map(item => item.content),
    [controller.messages]
  );

  const openSettings = useCallback(() => {
    setHistoryOpen(false);
    controller.clearError();
    void controller.refreshAgents();
    void controller.refreshQuotas(false);
    setSettingsOpen(true);
  }, [controller]);

  const homeGreeting = buildHomeGreeting(accountName, controller.sessions.length > 0);
  const scope = context?.workspaceScope ?? "";

  const { refreshQuotas, streaming } = controller;
  useEffect(() => {
    if (hidden || streaming) return;
    void refreshQuotas();
  }, [hidden, streaming, accountId, refreshQuotas]);

  useEffect(() => {
    setAttachedFiles([]);
    setAttachments([]);
    setImagePreview(null);
  }, [scope]);

  useEffect(() => {
    setImagePreview(null);
  }, [controller.activeSessionId]);

  useEffect(() => {
    if (!pendingAttachment || pendingAttachment.id === lastHandledAttachmentId.current) return;
    lastHandledAttachmentId.current = pendingAttachment.id;
    onConsumeAttachment?.();
    const cleanPath = pendingAttachment.path.replace(/\/+$/, "");
    setAttachedFiles(prev =>
      prev.some(item => item.path.replace(/\/+$/, "") === cleanPath)
        ? prev
        : [...prev, { path: cleanPath, kind: pendingAttachment.kind }]
    );
    setLocalFocusNonce(n => n + 1);
  }, [pendingAttachment, onConsumeAttachment]);

  useEffect(() => {
    if (hidden) {
      setHistoryOpen(false);
      setSettingsOpen(false);
      setImagePreview(null);
    }
  }, [hidden]);

  useEffect(() => {
    if (!historyOpen || hidden) return;
    historyPopup.current?.focus({ preventScroll: true });
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !historyControl.current?.contains(event.target)) {
        setHistoryOpen(false);
      }
    };
    window.addEventListener("pointerdown", dismissOutside, true);
    return () => window.removeEventListener("pointerdown", dismissOutside, true);
  }, [historyOpen, hidden]);

  const closeHistory = () => {
    historyButton.current?.focus();
    setHistoryOpen(false);
  };

  const handleSend = async () => {
    if (!draft.trim() && attachments.length === 0) return;
    setHistoryOpen(false);
    const sent = await controller.sendMessage(draft, {
      selection: pendingSelection,
      attachedFiles,
      attachments
    });
    if (sent) {
      setDraft("");
      setAttachedFiles([]);
      setAttachments([]);
      onClearSelection?.();
    }
  };

  const handleFixCompileErrors = useCallback(async () => {
    if (controller.streaming || !controller.status.available) return;
    setHistoryOpen(false);
    const errorCount = context?.diagnostics?.filter(item => item.severity === "error").length ?? 0;
    const prompt = errorCount > 0
      ? `Read the ${errorCount} current compilation ${errorCount === 1 ? "error" : "errors"} in this project, fix the related LaTeX issues, and recompile to verify the PDF output.`
      : "Check the project for any compilation errors, fix any LaTeX issues found, and recompile to generate the PDF.";
    await controller.sendMessage(prompt, {
      attachedFiles
    });
    setAttachedFiles([]);
  }, [attachedFiles, context?.diagnostics, controller]);

  useEffect(() => {
    if (!pendingQuickAction || pendingQuickAction.id === lastHandledQuickActionId.current) return;
    if (controller.statusLoading) return;
    lastHandledQuickActionId.current = pendingQuickAction.id;
    onConsumeQuickAction?.();
    if (pendingQuickAction.kind === "fix-compile") {
      void handleFixCompileErrors();
    }
  }, [pendingQuickAction, controller.statusLoading, onConsumeQuickAction, handleFixCompileErrors]);

  const handleOpenSession = (sessionId: string) => {
    closeHistory();
    void controller.selectSession(sessionId);
  };

  const handleNewChat = () => {
    setHistoryOpen(false);
    controller.newSession();
  };

  return (
    <section className="ai-chat-panel" aria-label="AI chat">
      <header className="ai-panel-header">
        {inActiveThread ? (
          <span className="ai-panel-title" title={activeSession?.title ?? "Conversation"}>
            {activeSession?.title ?? "Conversation"}
          </span>
        ) : null}

        <div className="ai-header-actions">
          {!hidden && (
            <AiQuotaRings
              agents={controller.agents}
              quotas={controller.quotas}
              status={controller.status}
              loading={controller.quotasLoading}
              streaming={streaming}
              onOpenSettings={openSettings}
            />
          )}
          {controller.connected ? (
            <div
              ref={historyControl}
              onBlur={event => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setHistoryOpen(false);
              }}
              onKeyDown={event => {
                if (event.key !== "Escape" || !historyOpen) return;
                event.preventDefault();
                event.stopPropagation();
                closeHistory();
              }}
            >
              <button
                ref={historyButton}
                type="button"
                className="ai-header-button"
                aria-label="Conversation history"
                aria-haspopup="dialog"
                aria-expanded={historyOpen}
                aria-controls={historyOpen ? historyId : undefined}
                title="Conversation history"
                disabled={controller.streaming}
                onClick={() => setHistoryOpen(previous => !previous)}
              >
                <History aria-hidden="true" />
              </button>
              {historyOpen && !hidden ? (
                <section ref={historyPopup} className="ai-history-popup" id={historyId} role="dialog" aria-labelledby={`${historyId}-title`} tabIndex={-1}>
                  <h2 className="ai-history-title" id={`${historyId}-title`}>Conversation history</h2>
                  {controller.sessions.length ? (
                    <ul className="ai-recent-list">
                      {controller.sessions.map(session => (
                        <li key={session.id} className="ai-recent-item">
                          <button
                            type="button"
                            className="ai-recent-row"
                            aria-current={session.id === controller.activeSessionId ? "true" : undefined}
                            title={session.title}
                            disabled={controller.streaming}
                            onClick={() => handleOpenSession(session.id)}
                          >
                            <span className="ai-recent-title">{session.title}</span>
                            <span className="ai-recent-time">{formatRelativeTime(session.updatedAt)}</span>
                          </button>
                          <button
                            type="button"
                            className="ai-recent-delete"
                            aria-label={`Delete ${session.title}`}
                            title="Delete conversation"
                            disabled={controller.streaming}
                            onClick={() => {
                              historyPopup.current?.focus({ preventScroll: true });
                              void controller.deleteSession(session.id);
                            }}
                          >
                            <Trash2 aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ai-history-empty">No conversations in this project yet.</p>
                  )}
                </section>
              ) : null}
            </div>
          ) : null}
          {controller.connected ? (
            <button
              type="button"
              className="ai-header-button"
              aria-label="New conversation"
              title="New conversation"
              disabled={controller.streaming}
              onClick={handleNewChat}
            >
              <SquarePen aria-hidden="true" />
            </button>
          ) : null}
          {controller.connected ? (
            <button
              type="button"
              className="ai-header-button"
              aria-label="AI settings"
              aria-haspopup="dialog"
              title="AI settings"
              disabled={controller.streaming}
              onClick={() => openSettings()}
            >
              <Settings aria-hidden="true" />
            </button>
          ) : null}
          {onClose ? (
            <button
              className="ai-header-button preview-close"
              type="button"
              onClick={onClose}
              aria-label="Close preview panel"
              title="Close preview panel"
            >
              <X aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </header>

      {inActiveThread ? (
        <AiMessageList
          messages={controller.messages}
          streaming={controller.streaming}
          revertingTurnId={controller.revertingTurnId}
          acceptingTurnId={controller.acceptingTurnId}
          acceptedTurnIds={controller.acceptedTurnIds}
          onSignIn={onSignIn}
          onOpenFile={onOpenFile}
          onOpenPdf={onOpenPdf}
          onPreviewImage={(images, index) => setImagePreview({ images, index })}
          onResolveApproval={(approvalId, approved, optionId) => void controller.resolveApproval(approvalId, approved, optionId)}
          onResolveOutline={decision => void controller.resolveOutline(decision)}
          onRevertCheckpoint={(turnId, messageId) => void controller.revertCheckpoint(turnId, messageId)}
          onAcceptCheckpoint={
            typeof window !== "undefined" && typeof window.desktop?.ai?.acceptCheckpoint === "function"
              ? (turnId) => void controller.acceptCheckpoint(turnId)
              : undefined
          }
        />
      ) : (
        <div className="ai-home-body">
          <div className="ai-home-center">
            <img
              className="ai-home-logo"
              src={logoUrl}
              alt=""
              aria-hidden="true"
              draggable={false}
            />
            <h2 className="ai-home-greeting">{homeGreeting}</h2>
          </div>
        </div>
      )}

      <AiComposer
        draft={draft}
        onDraftChange={value => {
          setDraft(value);
          if (controller.error) controller.clearError();
        }}
        onSend={() => void handleSend()}
        onStop={() => void controller.stop()}
        onRetryStatus={() => void controller.refreshStatus()}
        onFixCompileErrors={() => void handleFixCompileErrors()}
        onSignIn={onSignIn}
        onOpenSettings={openSettings}
        connected={controller.connected}
        status={controller.status}
        statusLoading={controller.statusLoading}
        streaming={controller.streaming}
        permissionMode={controller.permissionMode}
        permissionChanging={controller.permissionChanging}
        onSetPermissionMode={controller.canSetPermissionMode ? (mode, acknowledged) => void controller.setPermissionMode(mode, acknowledged) : undefined}
        agents={controller.agents}
        activeAgentId={controller.activeAgentId}
        modelDiscoveries={controller.modelDiscoveries}
        modelCatalogLoading={controller.modelCatalogLoading}
        modelSelecting={controller.modelSelecting}
        onOpenModelCatalog={() => void controller.refreshModelCatalog()}
        onSelectModel={(agentId, modelId, thinkingLevel) => void controller.selectModel(agentId, modelId, thinkingLevel)}
        onSetConfigOption={(agentId, configId, value) => void controller.setConfigOption(agentId, configId, value)}
        error={controller.error}
        context={context}
        activeProviderLabel={lastProviderLabel}
        providerSource={controller.settings.providerSource}
        selection={pendingSelection}
        onClearSelection={onClearSelection}
        attachedFiles={attachedFiles}
        onRemoveAttachedFile={filePath =>
          setAttachedFiles(prev => prev.filter(item => item.path.replace(/\/+$/, "") !== filePath.replace(/\/+$/, "")))
        }
        attachments={attachments}
        onAddAttachments={next => setAttachments(prev => [...prev, ...next])}
        onRemoveAttachment={id => setAttachments(prev => prev.filter(item => item.id !== id))}
        onPreviewImage={(images, index) => setImagePreview({ images, index })}
        recentPrompts={recentPrompts}
        focusNonce={(selectionNonce ?? 0) + localFocusNonce}
      />

      {settingsOpen && !hidden ? (
        <AiSettingsDialog
          agents={controller.agents}
          serviceStatus={controller.status}
          quotas={controller.quotas}
          quotasLoading={controller.quotasLoading}
          installingAgentId={controller.installingAgentId}
          authenticatingAgentId={controller.authenticatingAgentId}
          externalError={controller.error}
          onRefreshQuotas={force => void controller.refreshQuotas(force)}
          onInstallRuntime={controller.installRuntime}
          onLoginAgent={controller.loginAgent}
          onSetAgentApiKey={controller.setAgentApiKey}
          onLogoutAgent={controller.logoutAgent}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}

      {imagePreview && !hidden ? (
        <AiImageLightbox
          images={imagePreview.images}
          initialIndex={imagePreview.index}
          onClose={() => setImagePreview(null)}
        />
      ) : null}
    </section>
  );
}
