import { History, Settings, SquarePen, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { AiContextSnapshot, AiSelectionContext } from "@easy-latex/shared-types";
import logoUrl from "../../assets/easy-latex-logo.svg";
import { AiComposer } from "./AiComposer";
import { AiMessageList } from "./AiMessageList";
import { AiSettingsDialog } from "./AiSettingsDialog";
import { useAiAgentController } from "./useAiAgentController";

export interface AiQuickActionRequest {
  id: number;
  kind: "fix-compile";
}

export interface AiChatPanelProps {
  context?: AiContextSnapshot | undefined;
  accountId?: string | null | undefined;
  accountName?: string | null | undefined;
  hidden?: boolean;
  pendingSelection?: AiSelectionContext | null | undefined;
  selectionNonce?: number | undefined;
  onClearSelection?: (() => void) | undefined;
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
  context,
  accountId,
  accountName,
  hidden = false,
  pendingSelection = null,
  selectionNonce,
  onClearSelection,
  pendingQuickAction = null,
  onConsumeQuickAction,
  onBeforeSend,
  onOpenFile,
  onOpenPdf,
  onSignIn,
  onClose
}: AiChatPanelProps) {
  const [draft, setDraft] = useState("");
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const historyId = useId();
  const historyControl = useRef<HTMLDivElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const historyPopup = useRef<HTMLElement>(null);
  const lastHandledQuickActionId = useRef<number>(0);
  const controller = useAiAgentController({ context, accountId, beforeSend: onBeforeSend });

  const inActiveThread = controller.messages.length > 0;
  const activeSession = controller.sessions.find(item => item.id === controller.activeSessionId);
  const lastProviderLabel = [...controller.messages]
    .reverse()
    .find(item => item.role === "assistant" && item.providerLabel)?.providerLabel;

  const homeGreeting = buildHomeGreeting(accountName, controller.sessions.length > 0);
  const scope = context?.workspaceScope ?? "";

  useEffect(() => {
    setAttachedFiles([]);
  }, [scope]);

  useEffect(() => {
    if (hidden) {
      setHistoryOpen(false);
      setSettingsOpen(false);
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
    if (!draft.trim()) return;
    setHistoryOpen(false);
    const sent = await controller.sendMessage(draft, {
      selection: pendingSelection,
      attachedFiles
    });
    if (sent) {
      setDraft("");
      setAttachedFiles([]);
      onClearSelection?.();
    }
  };

  const handleFixCompileErrors = useCallback(async () => {
    if (controller.streaming || !controller.status.available) return;
    setHistoryOpen(false);
    const errorCount = context?.diagnostics?.filter(item => item.severity === "error").length ?? 0;
    const prompt = errorCount > 0
      ? `Hãy đọc ${errorCount} lỗi biên dịch hiện tại trong dự án, sửa các lỗi LaTeX liên quan và biên dịch lại để kiểm tra kết quả PDF.`
      : "Hãy kiểm tra lỗi biên dịch hiện tại trong dự án, sửa lỗi LaTeX nếu có và biên dịch lại để tạo PDF.";
    await controller.sendMessage(prompt, {
      modeOverride: "agent",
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
                    <p className="ai-history-empty">Chưa có lịch sử trò chuyện nào trong dự án này.</p>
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
              title="Cài đặt AI"
              disabled={controller.streaming}
              onClick={() => {
                setHistoryOpen(false);
                setSettingsOpen(true);
              }}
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
          onSignIn={onSignIn}
          onOpenFile={onOpenFile}
          onOpenPdf={onOpenPdf}
          onResolveApproval={(approvalId, approved) => void controller.resolveApproval(approvalId, approved)}
          onResolveOutline={decision => void controller.resolveOutline(decision)}
          onRevertCheckpoint={(turnId, messageId) => void controller.revertCheckpoint(turnId, messageId)}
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
        connected={controller.connected}
        status={controller.status}
        statusLoading={controller.statusLoading}
        streaming={controller.streaming}
        mode={controller.mode}
        onModeChange={controller.setMode}
        error={controller.error}
        context={context}
        activeProviderLabel={lastProviderLabel}
        providerSource={controller.settings.providerSource}
        selection={pendingSelection}
        onClearSelection={onClearSelection}
        attachedFiles={attachedFiles}
        onAttachFile={filePath => setAttachedFiles(prev => (prev.includes(filePath) ? prev : [...prev, filePath]))}
        onRemoveAttachedFile={filePath => setAttachedFiles(prev => prev.filter(item => item !== filePath))}
        focusNonce={selectionNonce}
      />

      {settingsOpen && !hidden ? (
        <AiSettingsDialog
          settings={controller.settings}
          onSave={controller.updateSettings}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}
    </section>
  );
}
