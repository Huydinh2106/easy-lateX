import { ArrowUp, CircleAlert, FileText, LogIn, RefreshCw, Sparkles, Square } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent } from "react";
import type { AiAgentMode, AiContextSnapshot, AiServiceStatus } from "@easy-latex/shared-types";

interface Props {
  draft: string;
  onDraftChange(value: string): void;
  onSend(): void;
  onStop(): void;
  onRetryStatus(): void;
  onSignIn?: (() => void) | undefined;
  connected: boolean;
  status: AiServiceStatus;
  statusLoading: boolean;
  streaming: boolean;
  mode: AiAgentMode;
  onModeChange(mode: AiAgentMode): void;
  error: string | null;
  context?: AiContextSnapshot | undefined;
  activeProviderLabel?: string | undefined;
}

export function AiComposer({
  draft,
  onDraftChange,
  onSend,
  onStop,
  onRetryStatus,
  onSignIn,
  connected,
  status,
  statusLoading,
  streaming,
  mode,
  onModeChange,
  error,
  context,
  activeProviderLabel
}: Props) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const canSend = connected && status.available && !streaming && draft.trim().length > 0;
  const activeFileName = context?.activeFilePath?.split("/").at(-1);
  const errorCount = context?.diagnostics?.filter(item => item.severity === "error").length ?? 0;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(168, Math.max(46, el.scrollHeight))}px`;
  }, [draft]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSend) onSend();
    }
  };

  const hasUnavailableAlert = Boolean(error) || !connected || (!statusLoading && !status.available);
  const primaryProvider = activeProviderLabel ?? status.configuredProviders[0] ?? "Free AI";
  const showLowQuota = connected && status.available && typeof status.remainingDaily === "number" && status.remainingDaily <= 5;

  let alertMessage = error ?? "";
  if (!alertMessage) {
    if (!connected) {
      alertMessage = "AI chat is not connected yet.";
    } else if (!statusLoading && !status.available) {
      alertMessage = status.message ?? "Easy LaTeX AI is currently unavailable.";
    }
  }

  return (
    <div className="ai-chat-composer">
      {hasUnavailableAlert ? (
        <div className="ai-composer-shelf ai-composer-shelf-alert" role="status">
          <span id="ai-connection-status" className="ai-shelf-text">
            <CircleAlert aria-hidden="true" />
            <span>{alertMessage}</span>
          </span>
          {connected && !statusLoading && !status.available ? (
            status.requiresSignIn && onSignIn ? (
              <button type="button" className="ai-shelf-action" onClick={onSignIn}>
                <LogIn aria-hidden="true" />
                <span>Sign in</span>
              </button>
            ) : (
              <button type="button" className="ai-shelf-action" onClick={onRetryStatus}>
                <RefreshCw aria-hidden="true" />
                <span>Retry</span>
              </button>
            )
          ) : null}
        </div>
      ) : activeFileName ? (
        <div className="ai-composer-shelf">
          <span id="ai-connection-status" className="ai-shelf-text">
            <FileText aria-hidden="true" />
            <span className="ai-shelf-file">{activeFileName}</span>
            {errorCount > 0 ? (
              <span className="ai-shelf-badge">{errorCount} {errorCount === 1 ? "error" : "errors"}</span>
            ) : null}
          </span>
        </div>
      ) : (
        <span id="ai-connection-status" className="sr-only">
          {statusLoading ? "Connecting to Easy LaTeX AI" : "Easy LaTeX AI ready"}
        </span>
      )}

      <div className="ai-composer-card">
        <textarea
          ref={textareaRef}
          aria-label="Message AI"
          aria-describedby="ai-connection-status"
          placeholder={
            mode === "agent"
              ? "Yêu cầu AI viết, sửa hoặc tái cấu trúc dự án LaTeX…"
              : "Đặt câu hỏi về LaTeX (chỉ hỏi đáp, không sửa tệp)…"
          }
          rows={2}
          value={draft}
          onChange={event => onDraftChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="ai-composer-footer">
          <div className="ai-composer-meta">
            <div className="ai-mode-switch" role="group" aria-label="AI mode">
              <button
                type="button"
                className="ai-mode-option"
                aria-pressed={mode === "agent"}
                disabled={streaming}
                title="Thực thi ngay trên tệp dự án kèm Diff và Hoàn tác"
                onClick={() => onModeChange("agent")}
              >
                Thực thi ngay
              </button>
              <button
                type="button"
                className="ai-mode-option"
                aria-pressed={mode === "ask"}
                disabled={streaming}
                title="Chỉ hỏi đáp, không chỉnh sửa tệp"
                onClick={() => onModeChange("ask")}
              >
                Chỉ hỏi đáp
              </button>
            </div>

            <span className="ai-model-pill" title="Easy LaTeX Free AI">
              <Sparkles aria-hidden="true" />
              <span>{statusLoading ? "Connecting…" : primaryProvider}</span>
              {connected && status.available ? <small>Free</small> : null}
            </span>
            {showLowQuota ? (
              <span className="ai-quota-pill">
                {status.remainingDaily} left today
              </span>
            ) : null}
          </div>

          <div className="ai-composer-actions">
            {streaming ? (
              <button
                className="ai-send-button ai-stop-button"
                type="button"
                aria-label="Stop response"
                title="Stop response"
                onClick={onStop}
              >
                <Square aria-hidden="true" />
              </button>
            ) : (
              <button
                className="ai-send-button"
                type="button"
                aria-label="Send message"
                disabled={!canSend}
                title={canSend ? "Send message" : status.available ? "Type a message to send" : "AI service is unavailable"}
                onClick={onSend}
              >
                <ArrowUp aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
