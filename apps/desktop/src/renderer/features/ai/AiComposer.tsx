import {
  ArrowUp,
  CircleAlert,
  FileText,
  Folder,
  LogIn,
  Paperclip,
  Plus,
  RefreshCw,
  Sparkles,
  Square,
  Wrench,
  X
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent
} from "react";
import type {
  AiAgentId,
  AiAgentModelDiscovery,
  AiAgentSummary,
  AiAttachedFileContext,
  AiContextSnapshot,
  AiMessageAttachment,
  AiPermissionMode,
  AiProviderSource,
  AiSelectionContext,
  AiServiceStatus
} from "@easy-latex/shared-types";
import {
  AI_ATTACHMENT_ACCEPT,
  MAX_AI_ATTACHMENTS,
  formatAttachmentSize,
  readAiAttachmentFiles
} from "./aiAttachments";
import { AiAgentModelPopover } from "./AiAgentModelPopover";
import type { AiPreviewImage } from "./AiImageLightbox";
import { AiPermissionPopover } from "./AiPermissionPopover";

interface Props {
  draft: string;
  onDraftChange(value: string): void;
  onSend(): void;
  onStop(): void;
  onRetryStatus(): void;
  onFixCompileErrors?: (() => void) | undefined;
  onSignIn?: (() => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
  connected: boolean;
  status: AiServiceStatus;
  statusLoading: boolean;
  streaming: boolean;
  permissionMode?: AiPermissionMode | undefined;
  permissionChanging?: boolean | undefined;
  onSetPermissionMode?: ((mode: AiPermissionMode, fullAccessAcknowledged?: boolean) => void) | undefined;
  agents?: AiAgentSummary[] | undefined;
  activeAgentId?: AiAgentId | undefined;
  modelDiscoveries?: Partial<Record<AiAgentId, AiAgentModelDiscovery>> | undefined;
  modelCatalogLoading?: boolean | undefined;
  modelSelecting?: boolean | undefined;
  onOpenModelCatalog?: (() => void) | undefined;
  onSelectModel?: ((agentId: AiAgentId, modelId: string, thinkingLevel?: string) => void) | undefined;
  onSetConfigOption?: ((agentId: AiAgentId, configId: string, value: string | boolean) => void) | undefined;
  error: string | null;
  context?: AiContextSnapshot | undefined;
  activeProviderLabel?: string | undefined;
  providerSource?: AiProviderSource | undefined;
  selection?: AiSelectionContext | null | undefined;
  onClearSelection?: (() => void) | undefined;
  attachedFiles: AiAttachedFileContext[];
  onRemoveAttachedFile(path: string): void;
  attachments: AiMessageAttachment[];
  onAddAttachments(items: AiMessageAttachment[]): void;
  onRemoveAttachment(id: string): void;
  onPreviewImage?: ((images: AiPreviewImage[], index: number) => void) | undefined;
  recentPrompts?: string[] | undefined;
  focusNonce?: number | undefined;
}

export function AiComposer({
  draft,
  onDraftChange,
  onSend,
  onStop,
  onRetryStatus,
  onFixCompileErrors,
  onSignIn,
  onOpenSettings,
  connected,
  status,
  statusLoading,
  streaming,
  permissionMode = "agent",
  permissionChanging = false,
  onSetPermissionMode,
  agents = [],
  activeAgentId,
  modelDiscoveries,
  modelCatalogLoading,
  modelSelecting = false,
  onOpenModelCatalog,
  onSelectModel,
  onSetConfigOption,
  error,
  context,
  activeProviderLabel,
  providerSource = "gateway",
  selection,
  onClearSelection,
  attachedFiles,
  onRemoveAttachedFile,
  attachments,
  onAddAttachments,
  onRemoveAttachment,
  onPreviewImage,
  recentPrompts = [],
  focusNonce
}: Props) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [processingUpload, setProcessingUpload] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  // Prompt history state (ArrowUp/ArrowDown navigation)
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const savedDraftRef = useRef<string>("");

  const canSend =
    connected &&
    status.available &&
    !streaming &&
    !modelSelecting &&
    !permissionChanging &&
    !processingUpload &&
    (draft.trim().length > 0 || attachments.length > 0);
  const errorCount = context?.diagnostics?.filter(item => item.severity === "error").length ?? 0;

  useEffect(() => {
    if (focusNonce) {
      textareaRef.current?.focus();
    }
  }, [focusNonce]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(176, Math.max(40, el.scrollHeight))}px`;
  }, [draft]);

  const processIncomingFiles = async (rawFiles: File[]) => {
    if (rawFiles.length === 0 || streaming) return;
    setAttachmentError(null);
    setProcessingUpload(true);
    try {
      const result = await readAiAttachmentFiles(rawFiles, attachments.length);
      if (result.added.length > 0) {
        onAddAttachments(result.added);
      }
      if (result.errors.length > 0) {
        setAttachmentError(result.errors[0] ?? null);
      }
    } catch (caught) {
      setAttachmentError(caught instanceof Error ? caught.message : "Could not attach selected file.");
    } finally {
      setProcessingUpload(false);
    }
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = "";
    if (selected.length > 0) {
      void processIncomingFiles(selected);
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    void processIncomingFiles(files);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (streaming) return;
    if (event.dataTransfer?.types?.includes("Files")) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      if (!dragOver) setDragOver(true);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return;
    }
    setDragOver(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (streaming) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) {
      void processIncomingFiles(files);
    }
  };

  const handleTextChange = (nextValue: string) => {
    onDraftChange(nextValue);
    setHistoryIndex(-1);
    if (attachmentError) setAttachmentError(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // 1. Prompt history cycling (ArrowUp when empty or browsing, ArrowDown while browsing)
    if (!streaming && recentPrompts.length > 0) {
      const el = event.currentTarget;
      const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
      const atEnd = el.selectionStart === draft.length && el.selectionEnd === draft.length;
      if (event.key === "ArrowUp" && (draft.length === 0 || (historyIndex >= 0 && atStart))) {
        event.preventDefault();
        if (historyIndex === -1) {
          savedDraftRef.current = draft;
          const lastIdx = recentPrompts.length - 1;
          setHistoryIndex(lastIdx);
          onDraftChange(recentPrompts[lastIdx] ?? "");
        } else if (historyIndex > 0) {
          const prevIdx = historyIndex - 1;
          setHistoryIndex(prevIdx);
          onDraftChange(recentPrompts[prevIdx] ?? "");
        }
        return;
      }
      if (event.key === "ArrowDown" && historyIndex >= 0 && atEnd) {
        event.preventDefault();
        if (historyIndex < recentPrompts.length - 1) {
          const nextIdx = historyIndex + 1;
          setHistoryIndex(nextIdx);
          onDraftChange(recentPrompts[nextIdx] ?? "");
        } else {
          setHistoryIndex(-1);
          onDraftChange(savedDraftRef.current);
        }
        return;
      }
    }

    // 2. Send on Enter
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSend) {
        setHistoryIndex(-1);
        setAttachmentError(null);
        onSend();
      }
    }
  };

  const effectiveError = attachmentError ?? error;
  const hasUnavailableAlert = Boolean(effectiveError) || !connected || (!statusLoading && !status.available);
  const primaryProvider = activeProviderLabel ?? status.configuredProviders[0] ?? "ACP Agent";
  const providerBadge = providerSource === "acp" ? "ACP" : "Free";
  const showLowQuota = providerSource === "gateway" && connected && status.available && typeof status.remainingDaily === "number" && status.remainingDaily <= 5;
  const canQuickFixCompile = Boolean(onFixCompileErrors && errorCount > 0 && connected && status.available && !streaming && !modelSelecting && !permissionChanging);
  const hasAcpAgents = agents.length > 0;
  const selectedAgentId = activeAgentId ?? status.activeAgentId ?? agents[0]?.id;
  const supportsFullAccess = agents.some(agent => agent.id === selectedAgentId && agent.capabilities.supportsFullAccessMode);

  let alertMessage = effectiveError ?? "";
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

  const showStatusRow = errorCount > 0;
  const showChipsRow = Boolean(selectionSummary || attachedFiles.length > 0 || attachments.length > 0);
  const showTopStrip = hasUnavailableAlert || showStatusRow || showChipsRow;

  const placeholder = selectionSummary
    ? `Ask AI to explain or edit ${selectionSummary}…`
    : "Ask anything, request edits, or attach images & files…";

  const attachLimitReached = attachments.length >= MAX_AI_ATTACHMENTS;

  return (
    <div className="ai-chat-composer">
      <div
        className={`ai-composer-card${dragOver ? " is-drag-over" : ""}`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={AI_ATTACHMENT_ACCEPT}
          className="sr-only"
          aria-label="Upload images or files"
          onChange={handleFileInputChange}
        />

        {showTopStrip ? (
          <div className={`ai-composer-top${hasUnavailableAlert ? " ai-composer-top-alert" : ""}`}>
            {hasUnavailableAlert ? (
              <div className="ai-composer-shelf-row" role="status">
                <span id="ai-connection-status" className="ai-shelf-text">
                  <CircleAlert aria-hidden="true" />
                  <span>{alertMessage}</span>
                </span>
                {attachmentError ? (
                  <button
                    type="button"
                    className="ai-shelf-action"
                    aria-label="Dismiss upload error"
                    onClick={() => setAttachmentError(null)}
                  >
                    <X aria-hidden="true" />
                  </button>
                ) : connected && !statusLoading && !status.available ? (
                  status.requiresSignIn && onSignIn && (!hasAcpAgents || selectedAgentId === "builtin") ? (
                    <div className="ai-shelf-action-group">
                      <button type="button" className="ai-shelf-action" onClick={onSignIn}>
                        <LogIn aria-hidden="true" />
                        <span>Sign in</span>
                      </button>
                      {hasAcpAgents && onOpenSettings ? (
                        <button type="button" className="ai-shelf-action" onClick={() => onOpenSettings()}>
                          <span>Agent settings</span>
                        </button>
                      ) : null}
                    </div>
                  ) : hasAcpAgents && onOpenSettings ? (
                    <div className="ai-shelf-action-group">
                      <button type="button" className="ai-shelf-action" onClick={() => onOpenSettings()}>
                        <span>Agent settings</span>
                      </button>
                      <button type="button" className="ai-shelf-action" onClick={onRetryStatus}>
                        <RefreshCw aria-hidden="true" />
                        <span>Retry</span>
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="ai-shelf-action" onClick={onRetryStatus}>
                      <RefreshCw aria-hidden="true" />
                      <span>Retry</span>
                    </button>
                  )
                ) : null}
              </div>
            ) : showStatusRow ? (
              <div className="ai-composer-shelf-row">
                <span className="ai-shelf-text">
                  {errorCount > 0 ? (
                    <span id="ai-connection-status" className="ai-shelf-badge">
                      {errorCount} {errorCount === 1 ? "error" : "errors"}
                    </span>
                  ) : null}
                </span>

                <div className="ai-shelf-action-group">
                  {canQuickFixCompile ? (
                    <button
                      type="button"
                      className="ai-shelf-action ai-fix-compile-btn"
                      aria-label="Fix errors"
                      onClick={onFixCompileErrors}
                      title="Ask AI to inspect compilation errors across the project, fix LaTeX issues, and recompile"
                    >
                      <Wrench aria-hidden="true" />
                      <span>
                        Fix<span className="ai-fix-label-long">{" "}errors</span>
                      </span>
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {showChipsRow ? (
              <div className="ai-context-chips" aria-label="Attached context">
                {selectionSummary ? (
                  <span className="ai-context-chip ai-context-chip-selection" title={selection?.text.slice(0, 200)}>
                    <Sparkles aria-hidden="true" />
                    <span>Selection: {selectionSummary}</span>
                    {onClearSelection ? (
                      <button
                        type="button"
                        className="ai-context-chip-remove"
                        aria-label="Clear selected text"
                        onClick={onClearSelection}
                      >
                        <X aria-hidden="true" />
                      </button>
                    ) : null}
                  </span>
                ) : null}
                {attachedFiles.map(item => {
                  const isDir = item.kind === "directory";
                  const display = isDir ? `${item.path.replace(/\/+$/, "")}/` : item.path;
                  return (
                    <span
                      key={`${item.kind ?? "file"}:${item.path}`}
                      className={`ai-context-chip${isDir ? " ai-context-chip-folder" : ""}`}
                      title={isDir ? `Folder: ${display}` : display}
                    >
                      {isDir ? <Folder aria-hidden="true" /> : <FileText aria-hidden="true" />}
                      <span>{display}</span>
                      <button
                        type="button"
                        className="ai-context-chip-remove"
                        aria-label={`Remove ${isDir ? "folder" : "file"} ${display}`}
                        onClick={() => onRemoveAttachedFile(item.path)}
                      >
                        <X aria-hidden="true" />
                      </button>
                    </span>
                  );
                })}
                {(() => {
                  const previewImages: AiPreviewImage[] = attachments
                    .filter(
                      (item): item is AiMessageAttachment & { dataBase64: string } =>
                        item.kind === "image" && Boolean(item.dataBase64)
                    )
                    .map(item => ({
                      id: item.id,
                      name: item.name,
                      mimeType: item.mimeType,
                      src: `data:${item.mimeType};base64,${item.dataBase64}`,
                      size: item.size
                    }));
                  return attachments.map(att =>
                    att.kind === "image" && att.dataBase64 ? (
                      <span
                        key={att.id}
                        className="ai-attachment-image-chip"
                        title={`${att.name} (${formatAttachmentSize(att.size)})`}
                      >
                        {onPreviewImage ? (
                          <button
                            type="button"
                            className="ai-attachment-thumb-btn"
                            aria-label={`View image ${att.name}`}
                            title={`View ${att.name} (${formatAttachmentSize(att.size)})`}
                            onClick={() => {
                              const idx = previewImages.findIndex(item => item.id === att.id);
                              if (idx >= 0) onPreviewImage(previewImages, idx);
                            }}
                          >
                            <img
                              className="ai-attachment-thumb"
                              src={`data:${att.mimeType};base64,${att.dataBase64}`}
                              alt={att.name}
                              draggable={false}
                            />
                          </button>
                        ) : (
                          <img
                            className="ai-attachment-thumb"
                            src={`data:${att.mimeType};base64,${att.dataBase64}`}
                            alt={att.name}
                          />
                        )}
                        <button
                          type="button"
                          className="ai-attachment-thumb-remove"
                          aria-label={`Remove image ${att.name}`}
                          onClick={() => onRemoveAttachment(att.id)}
                        >
                          <X aria-hidden="true" />
                        </button>
                      </span>
                    ) : (
                      <span
                        key={att.id}
                        className="ai-context-chip ai-attachment-file-chip"
                        title={`${att.name} (${formatAttachmentSize(att.size)})`}
                      >
                        <Paperclip aria-hidden="true" />
                        <span>{att.name}</span>
                        <span className="ai-attachment-file-size">{formatAttachmentSize(att.size)}</span>
                        <button
                          type="button"
                          className="ai-context-chip-remove"
                          aria-label={`Remove file ${att.name}`}
                          onClick={() => onRemoveAttachment(att.id)}
                        >
                          <X aria-hidden="true" />
                        </button>
                      </span>
                    )
                  );
                })()}
              </div>
            ) : null}
          </div>
        ) : null}

        {!hasUnavailableAlert && errorCount === 0 ? (
          <span id="ai-connection-status" className="sr-only">
            {statusLoading ? "Connecting to Easy LaTeX AI" : "Easy LaTeX AI ready"}
          </span>
        ) : null}

        <div className="ai-composer-input-wrap">
          <textarea
            ref={textareaRef}
            aria-label="Message AI"
            aria-describedby="ai-connection-status"
            placeholder={placeholder}
            rows={2}
            value={draft}
            onChange={event => handleTextChange(event.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
          />
        </div>

        <div className="ai-composer-footer">
          <div className="ai-composer-tools">
            <button
              type="button"
              className="ai-composer-icon-btn"
              aria-label="Attach image or file"
              title={
                attachLimitReached
                  ? `Maximum ${MAX_AI_ATTACHMENTS} attachments per message`
                  : "Attach images or files (or paste / drag & drop)"
              }
              disabled={streaming || processingUpload || attachLimitReached}
              onClick={() => fileInputRef.current?.click()}
            >
              <Plus aria-hidden="true" />
            </button>

            {hasAcpAgents ? (
              <AiAgentModelPopover
                agents={agents}
                activeAgentId={selectedAgentId}
                modelDiscoveries={modelDiscoveries}
                loading={modelCatalogLoading}
                selecting={modelSelecting}
                disabled={streaming || permissionChanging}
                onSelectModel={onSelectModel}
                onSetConfigOption={onSetConfigOption}
                onManageAgents={onOpenSettings ? () => onOpenSettings() : undefined}
                onOpen={onOpenModelCatalog}
              />
            ) : (
              <span className="ai-model-pill" title="Easy LaTeX AI Provider">
                <Sparkles aria-hidden="true" />
                <span>{statusLoading ? "Connecting…" : primaryProvider}</span>
                {connected && status.available ? <small>{providerBadge}</small> : null}
              </span>
            )}
          </div>

          <div className="ai-composer-actions">
            {showLowQuota ? (
              <span className="ai-quota-pill">
                {status.remainingDaily} left today
              </span>
            ) : null}

            {onSetPermissionMode ? (
              <AiPermissionPopover
                mode={permissionMode}
                supportsFullAccess={supportsFullAccess}
                disabled={streaming || modelSelecting || permissionChanging}
                onSelect={onSetPermissionMode}
              />
            ) : null}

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
                title={canSend ? "Send message (Enter)" : status.available ? "Type a message or attach a file to send" : "AI service is unavailable"}
                onClick={() => {
                  setHistoryIndex(-1);
                  setAttachmentError(null);
                  onSend();
                }}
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
