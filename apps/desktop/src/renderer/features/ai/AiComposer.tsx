import {
  ArrowUp,
  AtSign,
  CircleAlert,
  FileText,
  LogIn,
  RefreshCw,
  Sparkles,
  Square,
  Wrench,
  X
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type {
  AiAgentMode,
  AiContextSnapshot,
  AiProviderSource,
  AiSelectionContext,
  AiServiceStatus
} from "@easy-latex/shared-types";

interface Props {
  draft: string;
  onDraftChange(value: string): void;
  onSend(): void;
  onStop(): void;
  onRetryStatus(): void;
  onFixCompileErrors?: (() => void) | undefined;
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
  providerSource?: AiProviderSource | undefined;
  selection?: AiSelectionContext | null | undefined;
  onClearSelection?: (() => void) | undefined;
  attachedFiles: string[];
  onAttachFile(path: string): void;
  onRemoveAttachedFile(path: string): void;
  focusNonce?: number | undefined;
}

const MAX_SUGGESTIONS = 8;

function detectMentionToken(text: string, caret: number): { start: number; end: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)@([^\s]*)$/.exec(before);
  if (!match) return null;
  const query = match[1] ?? "";
  const start = caret - query.length - 1;
  return { start, end: caret, query };
}

export function AiComposer({
  draft,
  onDraftChange,
  onSend,
  onStop,
  onRetryStatus,
  onFixCompileErrors,
  onSignIn,
  connected,
  status,
  statusLoading,
  streaming,
  mode,
  onModeChange,
  error,
  context,
  activeProviderLabel,
  providerSource = "gateway",
  selection,
  onClearSelection,
  attachedFiles,
  onAttachFile,
  onRemoveAttachedFile,
  focusNonce
}: Props) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionRange, setMentionRange] = useState<{ start: number; end: number } | null>(null);
  const [pickerManualOpen, setPickerManualOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(0);

  const canSend = connected && status.available && !streaming && draft.trim().length > 0;
  const activeFileName = context?.activeFilePath?.split("/").at(-1);
  const errorCount = context?.diagnostics?.filter(item => item.severity === "error").length ?? 0;
  const projectFiles = context?.projectFiles ?? [];

  const filePickerOpen = !streaming && projectFiles.length > 0 && (mentionQuery !== null || pickerManualOpen);
  const filterQuery = (mentionQuery ?? "").trim().toLowerCase();

  const fileSuggestions = useMemo(() => {
    if (!filePickerOpen) return [];
    return projectFiles
      .filter(filePath => !attachedFiles.includes(filePath))
      .filter(filePath => !filterQuery || filePath.toLowerCase().includes(filterQuery))
      .slice(0, MAX_SUGGESTIONS);
  }, [filePickerOpen, projectFiles, attachedFiles, filterQuery]);

  useEffect(() => {
    setHighlightIndex(0);
  }, [filterQuery, filePickerOpen]);

  useEffect(() => {
    if (focusNonce) {
      textareaRef.current?.focus();
    }
  }, [focusNonce]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(168, Math.max(46, el.scrollHeight))}px`;
  }, [draft]);

  const selectSuggestedFile = (filePath: string) => {
    onAttachFile(filePath);
    if (mentionRange) {
      const next = `${draft.slice(0, mentionRange.start)}${draft.slice(mentionRange.end)}`.replace(/\s{2,}/g, " ");
      onDraftChange(next);
    }
    setMentionQuery(null);
    setMentionRange(null);
    setPickerManualOpen(false);
    textareaRef.current?.focus();
  };

  const handleTextChange = (nextValue: string, selectionStart: number) => {
    onDraftChange(nextValue);
    const mention = detectMentionToken(nextValue, selectionStart);
    if (mention) {
      setMentionQuery(mention.query);
      setMentionRange({ start: mention.start, end: mention.end });
      setPickerManualOpen(false);
    } else {
      setMentionQuery(null);
      setMentionRange(null);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (filePickerOpen && fileSuggestions.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setHighlightIndex(prev => (prev + 1) % fileSuggestions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setHighlightIndex(prev => (prev - 1 + fileSuggestions.length) % fileSuggestions.length);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMentionQuery(null);
        setMentionRange(null);
        setPickerManualOpen(false);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        const picked = fileSuggestions[highlightIndex] ?? fileSuggestions[0];
        if (picked) selectSuggestedFile(picked);
        return;
      }
    } else if (filePickerOpen && event.key === "Escape") {
      event.preventDefault();
      setMentionQuery(null);
      setMentionRange(null);
      setPickerManualOpen(false);
      return;
    }

    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSend) onSend();
    }
  };

  const hasUnavailableAlert = Boolean(error) || !connected || (!statusLoading && !status.available);
  const primaryProvider = activeProviderLabel ?? status.configuredProviders[0] ?? "Free AI";
  const providerBadge = providerSource === "gateway"
    ? "Free"
    : providerSource === "ollama"
      ? "Local"
      : "BYOK";
  const showLowQuota = providerSource === "gateway" && connected && status.available && typeof status.remainingDaily === "number" && status.remainingDaily <= 5;
  const canQuickFixCompile = Boolean(onFixCompileErrors && errorCount > 0 && connected && status.available && !streaming);

  let alertMessage = error ?? "";
  if (!alertMessage) {
    if (!connected) {
      alertMessage = "AI chat is not connected yet.";
    } else if (!statusLoading && !status.available) {
      alertMessage = status.message ?? "Easy LaTeX AI is currently unavailable.";
    }
  }

  const selectionSummary = selection
    ? (selection.label ?? `${selection.path.split("/").at(-1)}:${selection.startLine}${selection.endLine > selection.startLine ? `-${selection.endLine}` : ""}`)
    : null;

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
      ) : activeFileName || errorCount > 0 ? (
        <div className="ai-composer-shelf">
          <span id="ai-connection-status" className="ai-shelf-text">
            {activeFileName ? (
              <>
                <FileText aria-hidden="true" />
                <span className="ai-shelf-file">{activeFileName}</span>
              </>
            ) : null}
            {errorCount > 0 ? (
              <span className="ai-shelf-badge">{errorCount} {errorCount === 1 ? "error" : "errors"}</span>
            ) : null}
          </span>
          {canQuickFixCompile ? (
            <button
              type="button"
              className="ai-shelf-action ai-fix-compile-btn"
              onClick={onFixCompileErrors}
              title="Nhờ AI đọc lỗi biên dịch, tự sửa và biên dịch lại"
            >
              <Wrench aria-hidden="true" />
              <span>Sửa lỗi biên dịch</span>
            </button>
          ) : null}
        </div>
      ) : (
        <span id="ai-connection-status" className="sr-only">
          {statusLoading ? "Connecting to Easy LaTeX AI" : "Easy LaTeX AI ready"}
        </span>
      )}

      {(selectionSummary || attachedFiles.length > 0) ? (
        <div className="ai-context-chips" aria-label="Ngữ cảnh đính kèm">
          {selectionSummary ? (
            <span className="ai-context-chip ai-context-chip-selection" title={selection?.text.slice(0, 200)}>
              <Sparkles aria-hidden="true" />
              <span>Vùng chọn: {selectionSummary}</span>
              {onClearSelection ? (
                <button
                  type="button"
                  className="ai-context-chip-remove"
                  aria-label="Bỏ chọn vùng văn bản"
                  onClick={onClearSelection}
                >
                  <X aria-hidden="true" />
                </button>
              ) : null}
            </span>
          ) : null}
          {attachedFiles.map(filePath => (
            <span key={filePath} className="ai-context-chip" title={filePath}>
              <AtSign aria-hidden="true" />
              <span>{filePath}</span>
              <button
                type="button"
                className="ai-context-chip-remove"
                aria-label={`Gỡ tệp ${filePath}`}
                onClick={() => onRemoveAttachedFile(filePath)}
              >
                <X aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {filePickerOpen ? (
        <div className="ai-mention-popover" role="listbox" aria-label="Đính kèm tệp dự án">
          <div className="ai-mention-header">
            <span>Đính kèm tệp dự án (@tệp)</span>
            <button
              type="button"
              className="ai-mention-close"
              aria-label="Đóng danh sách tệp"
              onClick={() => {
                setMentionQuery(null);
                setMentionRange(null);
                setPickerManualOpen(false);
              }}
            >
              <X aria-hidden="true" />
            </button>
          </div>
          {fileSuggestions.length > 0 ? (
            <ul className="ai-mention-list">
              {fileSuggestions.map((filePath, idx) => (
                <li key={filePath}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={idx === highlightIndex}
                    className={`ai-mention-option${idx === highlightIndex ? " is-highlighted" : ""}`}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => selectSuggestedFile(filePath)}
                  >
                    <FileText aria-hidden="true" />
                    <span>{filePath}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ai-mention-empty">Không tìm thấy tệp phù hợp.</p>
          )}
        </div>
      ) : null}

      <div className="ai-composer-card">
        <textarea
          ref={textareaRef}
          aria-label="Message AI"
          aria-describedby="ai-connection-status"
          placeholder={
            selectionSummary
              ? `Nhập yêu cầu chỉnh sửa cho ${selectionSummary}…`
              : mode === "outline"
                ? "Mô tả báo cáo cần viết — AI sẽ lập dàn ý để bạn chỉnh và duyệt trước…"
                : mode === "agent"
                  ? "Yêu cầu AI viết, sửa hoặc biên dịch dự án LaTeX (gõ @ để đính kèm tệp)…"
                  : "Đặt câu hỏi về LaTeX (chỉ hỏi đáp, không sửa tệp)…"
          }
          rows={2}
          value={draft}
          onChange={event => handleTextChange(event.target.value, event.target.selectionStart)}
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
                title="Thực thi ngay trên tệp dự án kèm Diff, tự biên dịch và Hoàn tác"
                onClick={() => onModeChange("agent")}
              >
                Thực thi ngay
              </button>
              <button
                type="button"
                className="ai-mode-option"
                aria-pressed={mode === "outline"}
                disabled={streaming}
                title="Lập dàn ý để bạn xem, chỉnh sửa và duyệt trước khi tạo bản nháp"
                onClick={() => onModeChange("outline")}
              >
                Duyệt dàn ý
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

            {projectFiles.length > 0 ? (
              <button
                type="button"
                className="ai-attach-file-btn"
                aria-label="Đính kèm tệp (@)"
                aria-expanded={filePickerOpen}
                title="Đính kèm tệp dự án (@tệp)"
                disabled={streaming}
                onClick={() => {
                  setMentionQuery(null);
                  setMentionRange(null);
                  setPickerManualOpen(prev => !prev);
                }}
              >
                <AtSign aria-hidden="true" />
              </button>
            ) : null}

            <span className="ai-model-pill" title="Easy LaTeX AI Provider">
              <Sparkles aria-hidden="true" />
              <span>{statusLoading ? "Connecting…" : primaryProvider}</span>
              {connected && status.available ? <small>{providerBadge}</small> : null}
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
