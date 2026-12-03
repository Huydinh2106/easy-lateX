import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FileDiff,
  FileText,
  Folder,
  LogIn,
  Maximize2,
  Paperclip,
  RotateCcw,
  Sparkles
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  AiChatMessage,
  AiCompileToolInfo,
  AiOutlineDecisionInput,
  AiTurnCheckpoint
} from "@easy-latex/shared-types";
import {
  buildActivityHeadline,
  filterVisibleToolCalls,
  formatActivityDuration
} from "./aiActivityPresentation";
import { AiApprovalCard } from "./AiApprovalCard";
import { AiDiffView } from "./AiDiffView";
import { AiImageLightbox, type AiPreviewImage } from "./AiImageLightbox";
import { AiMarkdown } from "./AiMarkdown";
import { AiOutlineCard } from "./AiOutlineCard";
import { AiToolCallCard } from "./AiToolCallCard";

interface Props {
  messages: AiChatMessage[];
  streaming?: boolean | undefined;
  revertingTurnId?: string | null | undefined;
  acceptingTurnId?: string | null | undefined;
  acceptedTurnIds?: string[] | undefined;
  onSignIn?: (() => void) | undefined;
  onOpenFile?: ((path: string, line?: number) => void) | undefined;
  onOpenPdf?: (() => void) | undefined;
  onPreviewImage?: ((images: AiPreviewImage[], index: number) => void) | undefined;
  onResolveApproval?: ((approvalId: string, approved: boolean, optionId?: string) => void) | undefined;
  onResolveOutline?: ((decision: AiOutlineDecisionInput) => void) | undefined;
  onRevertCheckpoint?: ((turnId: string, messageId: string) => void) | undefined;
  onAcceptCheckpoint?: ((turnId: string) => void) | undefined;
}

function TurnCheckpointSummary({
  checkpoint,
  compileSummary,
  messageId,
  streaming,
  reverting,
  accepting,
  accepted,
  onOpenFile,
  onOpenPdf,
  onRevert,
  onAccept
}: {
  checkpoint: AiTurnCheckpoint;
  compileSummary?: AiCompileToolInfo | undefined;
  messageId: string;
  streaming: boolean;
  reverting: boolean;
  accepting: boolean;
  accepted: boolean;
  onOpenFile?: ((path: string, line?: number) => void) | undefined;
  onOpenPdf?: (() => void) | undefined;
  onRevert?: ((turnId: string, messageId: string) => void) | undefined;
  onAccept?: ((turnId: string) => void) | undefined;
}) {
  const [showDiffs, setShowDiffs] = useState(false);
  const diffs = checkpoint.changes.map(change => change.diff).filter((item): item is NonNullable<typeof item> => Boolean(item));
  const totalAdded = checkpoint.changes.reduce((sum, item) => sum + item.addedLines, 0);
  const totalRemoved = checkpoint.changes.reduce((sum, item) => sum + item.removedLines, 0);
  const isReverted = Boolean(checkpoint.revertedAt);
  const canViewPdf = Boolean(onOpenPdf && compileSummary?.pdfUrl && !isReverted);

  const label = checkpoint.changes.length > 0
    ? `Changed ${checkpoint.changes.length} ${checkpoint.changes.length === 1 ? "file" : "files"}`
    : "Updated project configuration";

  return (
    <div className={`ai-checkpoint-bar${isReverted ? " ai-checkpoint-reverted" : ""}`}>
      <div className="ai-checkpoint-top">
        <div className="ai-checkpoint-summary">
          <FileDiff aria-hidden="true" />
          <span>{label}</span>
          {totalAdded > 0 ? <span className="ai-stat-add">+{totalAdded}</span> : null}
          {totalRemoved > 0 ? <span className="ai-stat-remove">-{totalRemoved}</span> : null}
        </div>
        <div className="ai-checkpoint-actions">
          {canViewPdf ? (
            <button
              type="button"
              className="ai-checkpoint-action ai-checkpoint-pdf"
              onClick={onOpenPdf}
            >
              <FileText aria-hidden="true" />
              <span>View PDF</span>
            </button>
          ) : null}
          {diffs.length > 0 ? (
            <button
              type="button"
              className="ai-checkpoint-action"
              aria-expanded={showDiffs}
              onClick={() => setShowDiffs(prev => !prev)}
            >
              {showDiffs ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
              <span>{showDiffs ? "Hide diff" : "View diff"}</span>
            </button>
          ) : null}
          {onAccept && !isReverted ? (
            accepted ? (
              <span className="ai-checkpoint-accepted-badge">Accepted</span>
            ) : (
              <button
                type="button"
                className="ai-checkpoint-action"
                disabled={streaming || reverting || accepting}
                onClick={() => onAccept(checkpoint.turnId)}
              >
                <Check aria-hidden="true" />
                <span>{accepting ? "Saving…" : "Accept"}</span>
              </button>
            )
          ) : null}
          {onRevert ? (
            isReverted ? (
              <span className="ai-checkpoint-reverted-badge">Reverted</span>
            ) : (
              <button
                type="button"
                className="ai-checkpoint-action ai-checkpoint-undo"
                disabled={streaming || reverting}
                onClick={() => onRevert(checkpoint.turnId, messageId)}
              >
                <RotateCcw aria-hidden="true" />
                <span>{reverting ? "Reverting…" : "Undo turn"}</span>
              </button>
            )
          ) : null}
        </div>
      </div>

      {checkpoint.changes.length > 0 ? (
        <div className="ai-checkpoint-files">
          {checkpoint.changes.map(change => {
            const canOpen = Boolean(onOpenFile) && change.kind !== "deleted" && !isReverted;
            const text = change.oldPath ? `${change.oldPath} → ${change.path}` : change.path;
            return canOpen ? (
              <button
                key={`${change.kind}:${change.path}`}
                type="button"
                className={`ai-checkpoint-file ai-checkpoint-file-${change.kind}`}
                onClick={() => onOpenFile?.(change.path, change.diff?.hunks[0]?.newStart ?? 1)}
                title={`Open ${change.path}`}
              >
                <span>{text}</span>
              </button>
            ) : (
              <span
                key={`${change.kind}:${change.path}`}
                className={`ai-checkpoint-file ai-checkpoint-file-${change.kind}`}
              >
                {text}
              </span>
            );
          })}
        </div>
      ) : null}

      {showDiffs && diffs.length > 0 ? (
        <div className="ai-checkpoint-diffs">
          {diffs.map(diff => (
            <AiDiffView key={`${diff.kind}:${diff.path}`} diff={diff} onOpenFile={isReverted ? undefined : onOpenFile} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function TurnActivityDrawer({
  message,
  onOpenFile,
  onOpenPdf
}: {
  message: AiChatMessage;
  onOpenFile?: ((path: string, line?: number) => void) | undefined;
  onOpenPdf?: (() => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const isStreaming = message.status === "streaming";
  const hasThinking = Boolean(message.thinking?.trim());
  const plan = message.plan ?? [];
  const toolCalls = filterVisibleToolCalls(message.toolCalls ?? []);
  const hasDetails = hasThinking || plan.length > 0 || toolCalls.length > 0;
  const hasReply = message.content.trim().length > 0;

  const startRef = useRef<number | null>(null);
  const [liveElapsedMs, setLiveElapsedMs] = useState<number>(0);

  useEffect(() => {
    if (!isStreaming) return undefined;
    if (startRef.current === null) {
      const parsed = Date.parse(message.createdAt);
      const now = Date.now();
      startRef.current = Number.isFinite(parsed) && parsed <= now && now - parsed < 3_600_000 ? parsed : now;
    }
    const tick = () => {
      if (startRef.current !== null) {
        setLiveElapsedMs(Math.max(0, Date.now() - startRef.current));
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [isStreaming, message.createdAt]);

  if (!hasDetails && (!isStreaming || hasReply || Boolean(message.outline))) {
    return null;
  }

  const headline = buildActivityHeadline(message, isStreaming);
  const durationLabel = formatActivityDuration(
    message.durationMs ?? (isStreaming ? liveElapsedMs : liveElapsedMs > 0 ? liveElapsedMs : undefined)
  );

  if (!hasDetails) {
    return (
      <div className="ai-activity is-streaming">
        <div className="ai-activity-status" role="status">
          <span className="ai-activity-label">{headline}</span>
          {durationLabel ? <span className="ai-activity-duration">{durationLabel}</span> : null}
        </div>
      </div>
    );
  }

  return (
    <div className={`ai-activity${expanded ? " is-expanded" : ""}${isStreaming ? " is-streaming" : ""}`}>
      <button
        type="button"
        className="ai-activity-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(prev => !prev)}
      >
        <span className="ai-activity-label">{headline}</span>
        {durationLabel ? <span className="ai-activity-duration">{durationLabel}</span> : null}
        <span className="ai-activity-chevron" aria-hidden="true">
          {expanded ? <ChevronDown /> : <ChevronRight />}
        </span>
      </button>

      {expanded ? (
        <div className="ai-activity-body" role="region" aria-label="Agent activity details">
          {toolCalls.length > 0 ? (
            <div className="ai-tool-list" aria-label="Agent workspace actions">
              {toolCalls.map(toolCall => (
                <AiToolCallCard
                  key={toolCall.id}
                  toolCall={toolCall}
                  onOpenFile={onOpenFile}
                  onOpenPdf={onOpenPdf}
                />
              ))}
            </div>
          ) : null}

          {plan.length > 0 ? (
            <div className="ai-plan-card" aria-label="Agent plan">
              <div className="ai-plan-title">Plan</div>
              <ul className="ai-plan-list">
                {plan.map((entry, idx) => (
                  <li key={entry.id ?? idx} className={`ai-plan-item ai-plan-status-${entry.status}`}>
                    <span className="ai-plan-dot" aria-hidden="true" />
                    <span>{entry.content}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {hasThinking && message.thinking ? (
            <details className="ai-thinking-block">
              <summary>Reasoning</summary>
              <pre className="ai-thinking-content">{message.thinking}</pre>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function AiMessageList({
  messages,
  streaming = false,
  revertingTurnId = null,
  acceptingTurnId = null,
  acceptedTurnIds = [],
  onSignIn,
  onOpenFile,
  onOpenPdf,
  onPreviewImage,
  onResolveApproval,
  onResolveOutline,
  onRevertCheckpoint,
  onAcceptCheckpoint
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const [localPreview, setLocalPreview] = useState<{ images: AiPreviewImage[]; index: number } | null>(null);

  const openImagePreview = (images: AiPreviewImage[], index: number) => {
    if (onPreviewImage) {
      onPreviewImage(images, index);
    } else {
      setLocalPreview({ images, index });
    }
  };

  const handleScroll = () => {
    const node = containerRef.current;
    if (!node) return;
    const distanceFromBottom = node.scrollHeight - node.scrollTop - node.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 48;
  };

  useEffect(() => {
    const node = containerRef.current;
    if (node && stickToBottomRef.current) {
      node.scrollTop = node.scrollHeight;
    }
  }, [messages]);

  return (
    <div
      ref={containerRef}
      className="ai-chat-messages"
      role="log"
      aria-label="AI conversation"
      aria-live="polite"
      onScroll={handleScroll}
    >
      {messages.map(message => {
        const hasCheckpointBar = Boolean(
          message.checkpoint && (message.checkpoint.changes.length > 0 || message.checkpoint.configChanged)
        );
        const effectiveCompileSummary =
          message.compileSummary ??
          [...(message.toolCalls ?? [])].reverse().find(tc => tc.compile?.pdfUrl)?.compile;
        const showStandalonePdfBar = !hasCheckpointBar && Boolean(onOpenPdf && effectiveCompileSummary?.pdfUrl);

        return (
          <article
            key={message.id}
            className={`ai-message ai-message-${message.role}${message.status === "error" ? " ai-message-error" : ""}`}
          >
            {message.role === "user" ? (
              <>
                {(() => {
                  const userImages = (message.attachments ?? []).filter(
                    (att): att is NonNullable<typeof message.attachments>[number] & { dataBase64: string } =>
                      att.kind === "image" && Boolean(att.dataBase64)
                  );
                  const previewItems: AiPreviewImage[] = userImages.map(img => ({
                    id: img.id,
                    name: img.name,
                    mimeType: img.mimeType,
                    src: `data:${img.mimeType};base64,${img.dataBase64}`,
                    size: img.size
                  }));
                  const userFiles = (message.attachments ?? []).filter(att => att.kind === "file");
                  const hasTags = Boolean(
                    message.selectionLabel ||
                      (message.attachedFiles && message.attachedFiles.length > 0) ||
                      userFiles.length > 0
                  );
                  return (
                    <>
                      {previewItems.length > 0 ? (
                        <div className="ai-user-image-grid" aria-label="Attached images">
                          {previewItems.map((img, index) => (
                            <button
                              key={img.id}
                              type="button"
                              className="ai-user-image-btn"
                              aria-label={`View image ${img.name}`}
                              title={`View ${img.name}`}
                              onClick={() => openImagePreview(previewItems, index)}
                            >
                              <img
                                className="ai-user-image-thumb"
                                src={img.src}
                                alt={img.name}
                                draggable={false}
                              />
                              <span className="ai-user-image-zoom-hint" aria-hidden="true">
                                <Maximize2 />
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : null}
                      {hasTags ? (
                        <div className="ai-user-context-tags">
                          {message.selectionLabel ? (
                            <span className="ai-user-context-tag">
                              <Sparkles aria-hidden="true" />
                              <span>{message.selectionLabel}</span>
                            </span>
                          ) : null}
                          {message.attachedFiles?.map(file => (
                            <span key={file} className="ai-user-context-tag">
                              {file.endsWith("/") ? <Folder aria-hidden="true" /> : <FileText aria-hidden="true" />}
                              <span>{file}</span>
                            </span>
                          ))}
                          {userFiles.map(file => (
                            <span key={file.id} className="ai-user-context-tag">
                              <Paperclip aria-hidden="true" />
                              <span>{file.name}</span>
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </>
                  );
                })()}
                {message.content.trim().length > 0 ? (
                  <div className="ai-message-bubble">{message.content}</div>
                ) : null}
              </>
            ) : (
              <div className="ai-message-body">
                <TurnActivityDrawer
                  message={message}
                  onOpenFile={onOpenFile}
                  onOpenPdf={onOpenPdf}
                />

                {message.outline ? (
                  <div className="ai-approval-list">
                    <AiOutlineCard
                      outline={message.outline}
                      onDecision={decision => onResolveOutline?.(decision)}
                    />
                  </div>
                ) : null}

                {message.approvals && message.approvals.length > 0 ? (
                  <div className="ai-approval-list">
                    {message.approvals.map(approval => (
                      <AiApprovalCard
                        key={approval.id}
                        approval={approval}
                        onDecision={(approvalId, approved, optionId) => onResolveApproval?.(approvalId, approved, optionId)}
                        onOpenFile={onOpenFile}
                      />
                    ))}
                  </div>
                ) : null}

                {message.content ? (
                  <AiMarkdown content={message.content} streaming={message.status === "streaming"} />
                ) : null}

                {hasCheckpointBar && message.checkpoint ? (
                  <TurnCheckpointSummary
                    checkpoint={message.checkpoint}
                    compileSummary={effectiveCompileSummary}
                    messageId={message.id}
                    streaming={streaming}
                    reverting={revertingTurnId === message.checkpoint.turnId}
                    accepting={acceptingTurnId === message.checkpoint.turnId}
                    accepted={acceptedTurnIds.includes(message.checkpoint.turnId)}
                    onOpenFile={onOpenFile}
                    onOpenPdf={onOpenPdf}
                    onRevert={onRevertCheckpoint}
                    onAccept={onAcceptCheckpoint}
                  />
                ) : showStandalonePdfBar ? (
                  <div className="ai-checkpoint-bar">
                    <div className="ai-checkpoint-top">
                      <div className="ai-checkpoint-summary">
                        <FileText aria-hidden="true" />
                        <span>
                          {effectiveCompileSummary?.success
                            ? `PDF ready (${effectiveCompileSummary.engine})`
                            : `PDF built with ${effectiveCompileSummary?.errorCount ?? 0} ${(effectiveCompileSummary?.errorCount ?? 0) === 1 ? "error" : "errors"}`}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="ai-checkpoint-action ai-checkpoint-pdf"
                        onClick={onOpenPdf}
                      >
                        <FileText aria-hidden="true" />
                        <span>View PDF</span>
                      </button>
                    </div>
                  </div>
                ) : null}

                {message.status === "error" && message.errorMessage ? (
                  <div className="ai-inline-alert" role="alert">
                    <CircleAlert aria-hidden="true" />
                    <div>
                      <span>{message.errorMessage}</span>
                      {message.requiresSignIn && onSignIn ? (
                        <button type="button" className="button button-secondary ai-signin-cta" onClick={onSignIn}>
                          <LogIn aria-hidden="true" />
                          <span>Sign in free</span>
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {message.status === "cancelled" || message.providerLabel ? (
                  <footer className="ai-message-meta">
                    {message.status === "cancelled" ? <span>Stopped</span> : null}
                    {message.providerLabel ? <span>{message.providerLabel}</span> : null}
                  </footer>
                ) : null}
              </div>
            )}
          </article>
        );
      })}
      {!onPreviewImage && localPreview ? (
        <AiImageLightbox
          images={localPreview.images}
          initialIndex={localPreview.index}
          onClose={() => setLocalPreview(null)}
        />
      ) : null}
    </div>
  );
}
