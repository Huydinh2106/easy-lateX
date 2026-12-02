import {
  AtSign,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  FileDiff,
  FileText,
  LogIn,
  RotateCcw,
  Sparkles
} from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type {
  AiChatMessage,
  AiCompileToolInfo,
  AiOutlineDecisionInput,
  AiTurnCheckpoint
} from "@easy-latex/shared-types";
import { renderMath } from "../editor/visual/mathPreview";
import { AiApprovalCard } from "./AiApprovalCard";
import { AiDiffView } from "./AiDiffView";
import { AiOutlineCard } from "./AiOutlineCard";
import { AiToolCallCard } from "./AiToolCallCard";

interface Props {
  messages: AiChatMessage[];
  streaming?: boolean | undefined;
  revertingTurnId?: string | null | undefined;
  onSignIn?: (() => void) | undefined;
  onOpenFile?: ((path: string, line?: number) => void) | undefined;
  onOpenPdf?: (() => void) | undefined;
  onResolveApproval?: ((approvalId: string, approved: boolean) => void) | undefined;
  onResolveOutline?: ((decision: AiOutlineDecisionInput) => void) | undefined;
  onRevertCheckpoint?: ((turnId: string, messageId: string) => void) | undefined;
}

type MarkdownBlock =
  | { type: "code"; language: string; content: string }
  | { type: "math"; content: string }
  | { type: "heading"; level: number; content: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "paragraph"; content: string };

function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";

    if (/^\s*```/.test(line)) {
      const language = line.replace(/^\s*```/, "").trim();
      const codeLines: string[] = [];
      index++;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index] ?? "")) {
        codeLines.push(lines[index] ?? "");
        index++;
      }
      if (index < lines.length) index++;
      blocks.push({ type: "code", language, content: codeLines.join("\n") });
      continue;
    }

    if (/^\s*\$\$\s*$/.test(line)) {
      const mathLines: string[] = [];
      index++;
      while (index < lines.length && !/^\s*\$\$\s*$/.test(lines[index] ?? "")) {
        mathLines.push(lines[index] ?? "");
        index++;
      }
      if (index < lines.length) index++;
      blocks.push({ type: "math", content: `$$${mathLines.join("\n")}$$` });
      continue;
    }

    if (/^\s*$/.test(line)) {
      index++;
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line.trim());
    if (headingMatch) {
      blocks.push({ type: "heading", level: headingMatch[1]!.length, content: headingMatch[2]! });
      index++;
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index] ?? "")) {
        items.push((lines[index] ?? "").replace(/^\s*[-*+]\s+/, ""));
        index++;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index] ?? "")) {
        items.push((lines[index] ?? "").replace(/^\s*\d+\.\s+/, ""));
        index++;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    const paragraphLines: string[] = [];
    while (
      index < lines.length &&
      !/^\s*$/.test(lines[index] ?? "") &&
      !/^\s*```/.test(lines[index] ?? "") &&
      !/^\s*\$\$\s*$/.test(lines[index] ?? "") &&
      !/^(#{1,4})\s+/.test((lines[index] ?? "").trim()) &&
      !/^\s*[-*+]\s+/.test(lines[index] ?? "") &&
      !/^\s*\d+\.\s+/.test(lines[index] ?? "")
    ) {
      paragraphLines.push(lines[index] ?? "");
      index++;
    }
    if (paragraphLines.length > 0) {
      blocks.push({ type: "paragraph", content: paragraphLines.join("\n") });
    }
  }

  return blocks;
}

function MathSpan({ source, display = false }: { source: string; display?: boolean }) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    setRendered(renderMath(host, source, display));
  }, [source, display]);

  return (
    <span className={display ? "ai-math-display" : "ai-math-inline"}>
      <span ref={hostRef} hidden={!rendered} />
      {!rendered ? <code className="ai-inline-code">{source}</code> : null}
    </span>
  );
}

function renderInline(text: string): ReactNode[] {
  const tokens: ReactNode[] = [];
  const pattern = /(`[^`\n]+`|\$\$[^$\n]+\$\$|\$[^$\n]+\$|\\\([^)]+\\\)|\*\*[^*]+\*\*|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(<Fragment key={key++}>{text.slice(lastIndex, match.index)}</Fragment>);
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      tokens.push(<code key={key++} className="ai-inline-code">{token.slice(1, -1)}</code>);
    } else if (token.startsWith("$$") || token.startsWith("$") || token.startsWith("\\(")) {
      tokens.push(<MathSpan key={key++} source={token} display={token.startsWith("$$")} />);
    } else if (token.startsWith("**") && token.endsWith("**")) {
      tokens.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      tokens.push(<em key={key++}>{token.slice(1, -1)}</em>);
    } else {
      tokens.push(<Fragment key={key++}>{token}</Fragment>);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    tokens.push(<Fragment key={key++}>{text.slice(lastIndex)}</Fragment>);
  }
  return tokens;
}

function CodeBlock({ language, content }: { language: string; content: string }) {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    void navigator.clipboard?.writeText(content).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }).catch(() => undefined);
  };

  return (
    <div className="ai-code-block">
      <div className="ai-code-header">
        <span>{language || "latex"}</span>
        <button type="button" className="ai-code-copy" onClick={copy} aria-label="Copy code">
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre><code>{content}</code></pre>
    </div>
  );
}

function MarkdownContent({ content }: { content: string }) {
  const blocks = parseMarkdownBlocks(content);
  return (
    <div className="ai-markdown">
      {blocks.map((block, index) => {
        if (block.type === "code") {
          return <CodeBlock key={index} language={block.language} content={block.content} />;
        }
        if (block.type === "math") {
          return <MathSpan key={index} source={block.content} display />;
        }
        if (block.type === "heading") {
          return <p key={index} className={`ai-heading ai-heading-${block.level}`}>{renderInline(block.content)}</p>;
        }
        if (block.type === "list") {
          const Tag = block.ordered ? "ol" : "ul";
          return (
            <Tag key={index} className="ai-list">
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>{renderInline(item)}</li>
              ))}
            </Tag>
          );
        }
        return (
          <p key={index} className="ai-paragraph">
            {block.content.split("\n").map((line, lineIndex, all) => (
              <Fragment key={lineIndex}>
                {renderInline(line)}
                {lineIndex < all.length - 1 ? <br /> : null}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function TurnCheckpointSummary({
  checkpoint,
  compileSummary,
  messageId,
  streaming,
  reverting,
  onOpenFile,
  onOpenPdf,
  onRevert
}: {
  checkpoint: AiTurnCheckpoint;
  compileSummary?: AiCompileToolInfo | undefined;
  messageId: string;
  streaming: boolean;
  reverting: boolean;
  onOpenFile?: ((path: string, line?: number) => void) | undefined;
  onOpenPdf?: (() => void) | undefined;
  onRevert?: ((turnId: string, messageId: string) => void) | undefined;
}) {
  const [showDiffs, setShowDiffs] = useState(false);
  const diffs = checkpoint.changes.map(change => change.diff).filter((item): item is NonNullable<typeof item> => Boolean(item));
  const totalAdded = checkpoint.changes.reduce((sum, item) => sum + item.addedLines, 0);
  const totalRemoved = checkpoint.changes.reduce((sum, item) => sum + item.removedLines, 0);
  const isReverted = Boolean(checkpoint.revertedAt);
  const canViewPdf = Boolean(onOpenPdf && compileSummary?.pdfUrl && !isReverted);

  const label = checkpoint.changes.length > 0
    ? `Đã thay đổi ${checkpoint.changes.length} tệp`
    : "Đã cập nhật cấu hình dự án";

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
              <span>Xem PDF</span>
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
              <span>{showDiffs ? "Ẩn Diff" : "Xem Diff"}</span>
            </button>
          ) : null}
          {onRevert ? (
            isReverted ? (
              <span className="ai-checkpoint-reverted-badge">Đã hoàn tác</span>
            ) : (
              <button
                type="button"
                className="ai-checkpoint-action ai-checkpoint-undo"
                disabled={streaming || reverting}
                onClick={() => onRevert(checkpoint.turnId, messageId)}
              >
                <RotateCcw aria-hidden="true" />
                <span>{reverting ? "Đang hoàn tác…" : "Hoàn tác lượt này"}</span>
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
                title={`Mở ${change.path}`}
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

export function AiMessageList({
  messages,
  streaming = false,
  revertingTurnId = null,
  onSignIn,
  onOpenFile,
  onOpenPdf,
  onResolveApproval,
  onResolveOutline,
  onRevertCheckpoint
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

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
        const showStandalonePdfBar = !hasCheckpointBar && Boolean(onOpenPdf && message.compileSummary?.pdfUrl);

        return (
          <article
            key={message.id}
            className={`ai-message ai-message-${message.role}${message.status === "error" ? " ai-message-error" : ""}`}
          >
            {message.role === "user" ? (
              <>
                {(message.selectionLabel || (message.attachedFiles && message.attachedFiles.length > 0)) ? (
                  <div className="ai-user-context-tags">
                    {message.selectionLabel ? (
                      <span className="ai-user-context-tag">
                        <Sparkles aria-hidden="true" />
                        <span>{message.selectionLabel}</span>
                      </span>
                    ) : null}
                    {message.attachedFiles?.map(file => (
                      <span key={file} className="ai-user-context-tag">
                        <AtSign aria-hidden="true" />
                        <span>{file}</span>
                      </span>
                    ))}
                  </div>
                ) : null}
                <div className="ai-message-bubble">{message.content}</div>
              </>
            ) : (
              <div className="ai-message-body">
                {message.toolCalls && message.toolCalls.length > 0 ? (
                  <div className="ai-tool-list" aria-label="Agent workspace actions">
                    {message.toolCalls.map(toolCall => (
                      <AiToolCallCard
                        key={toolCall.id}
                        toolCall={toolCall}
                        onOpenFile={onOpenFile}
                        onOpenPdf={onOpenPdf}
                      />
                    ))}
                  </div>
                ) : null}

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
                        onDecision={(approvalId, approved) => onResolveApproval?.(approvalId, approved)}
                        onOpenFile={onOpenFile}
                      />
                    ))}
                  </div>
                ) : null}

                {message.content ? (
                  <MarkdownContent content={message.content} />
                ) : message.status === "streaming" && (!message.toolCalls || message.toolCalls.length === 0) && !message.outline ? (
                  <p className="ai-thinking" role="status">Thinking…</p>
                ) : null}

                {hasCheckpointBar && message.checkpoint ? (
                  <TurnCheckpointSummary
                    checkpoint={message.checkpoint}
                    compileSummary={message.compileSummary}
                    messageId={message.id}
                    streaming={streaming}
                    reverting={revertingTurnId === message.checkpoint.turnId}
                    onOpenFile={onOpenFile}
                    onOpenPdf={onOpenPdf}
                    onRevert={onRevertCheckpoint}
                  />
                ) : showStandalonePdfBar ? (
                  <div className="ai-checkpoint-bar">
                    <div className="ai-checkpoint-top">
                      <div className="ai-checkpoint-summary">
                        <FileText aria-hidden="true" />
                        <span>
                          {message.compileSummary?.success
                            ? `PDF đã sẵn sàng (${message.compileSummary.engine})`
                            : `PDF được tạo kèm ${message.compileSummary?.errorCount ?? 0} lỗi`}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="ai-checkpoint-action ai-checkpoint-pdf"
                        onClick={onOpenPdf}
                      >
                        <FileText aria-hidden="true" />
                        <span>Xem PDF</span>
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

                <footer className="ai-message-meta">
                  {message.status === "streaming" ? <span>Generating…</span> : null}
                  {message.status === "cancelled" ? <span>Stopped</span> : null}
                  {message.providerLabel ? <span>{message.providerLabel}</span> : null}
                </footer>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
