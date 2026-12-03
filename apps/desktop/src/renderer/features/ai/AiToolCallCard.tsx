import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FileText,
  Loader2,
  ShieldAlert
} from "lucide-react";
import { useState } from "react";
import type { AiToolCallRecord } from "@easy-latex/shared-types";
import { formatToolActivity, formatToolCallSummary } from "./aiActivityPresentation";
import { AiDiffView } from "./AiDiffView";

interface Props {
  toolCall: AiToolCallRecord;
  onOpenFile?: ((path: string, line?: number) => void) | undefined;
  onOpenPdf?: (() => void) | undefined;
}

function StatusIcon({ status }: { status: AiToolCallRecord["status"] }) {
  switch (status) {
    case "running":
      return <Loader2 className="ai-tool-icon ai-tool-icon-running spin" aria-hidden="true" />;
    case "awaiting-approval":
      return <ShieldAlert className="ai-tool-icon ai-tool-icon-pending" aria-hidden="true" />;
    case "error":
      return <CircleAlert className="ai-tool-icon ai-tool-icon-error" aria-hidden="true" />;
    default:
      return null;
  }
}

export function AiToolCallCard({ toolCall, onOpenFile, onOpenPdf }: Props) {
  const [diffOpen, setDiffOpen] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const hasDiff = Boolean(toolCall.diff && toolCall.diff.hunks.length > 0);
  const formatted = formatToolActivity(toolCall);
  const canJump = Boolean(
    onOpenFile &&
      formatted.filePath &&
      toolCall.diff?.kind !== "deleted" &&
      toolCall.name !== "delete_path"
  );
  const compileInfo = toolCall.compile;
  const compileDiagnostics = compileInfo?.diagnostics ?? [];
  const hasCompileDiagnostics = compileDiagnostics.length > 0;
  const canViewPdf = Boolean(onOpenPdf && compileInfo?.pdfUrl);
  const fileAccessibleName = formatted.fileName
    ? `${formatted.fileName}${formatted.fileLine ? `:${formatted.fileLine}` : ""}`
    : undefined;
  const showStaticFile = Boolean(
    !canJump &&
      formatted.fileName &&
      !formatted.subject.includes(formatted.fileName)
  );

  return (
    <div className={`ai-tool-card ai-tool-card-${toolCall.status}`}>
      <div className="ai-tool-row">
        <StatusIcon status={toolCall.status} />

        <div className="ai-tool-main" title={formatToolCallSummary(toolCall)}>
          {formatted.verb ? <span className="ai-tool-verb">{formatted.verb}</span> : null}
          {formatted.subject ? (
            <span className={formatted.verb ? "ai-tool-subject" : "ai-tool-summary"}>{formatted.subject}</span>
          ) : null}

          {canJump && formatted.filePath && formatted.fileName ? (
            <button
              type="button"
              className="ai-tool-file-link"
              aria-label={fileAccessibleName}
              onClick={() => onOpenFile?.(formatted.filePath!, formatted.fileLine)}
              title={`Open ${formatted.filePath}${formatted.fileLine ? `:${formatted.fileLine}` : ""}`}
            >
              {formatted.fileBadge ? (
                <span className={`ai-file-badge ai-file-badge-${formatted.fileBadge.tone}`} aria-hidden="true">
                  {formatted.fileBadge.label}
                </span>
              ) : null}
              <span className="ai-tool-filename">{formatted.fileName}</span>
              {formatted.fileLine ? (
                <span className="ai-tool-fileline">line {formatted.fileLine}</span>
              ) : null}
            </button>
          ) : showStaticFile && formatted.fileName ? (
            <span className="ai-tool-file-static">
              {formatted.fileBadge ? (
                <span className={`ai-file-badge ai-file-badge-${formatted.fileBadge.tone}`} aria-hidden="true">
                  {formatted.fileBadge.label}
                </span>
              ) : null}
              <span className="ai-tool-filename">{formatted.fileName}</span>
              {formatted.fileLine ? (
                <span className="ai-tool-fileline">line {formatted.fileLine}</span>
              ) : null}
            </span>
          ) : null}

          {formatted.statusNote ? (
            <span className={`ai-tool-note${formatted.isErrorNote ? " ai-tool-note-error" : ""}`}>
              · {formatted.statusNote}
            </span>
          ) : null}
        </div>

        <div className="ai-tool-actions">
          {canViewPdf ? (
            <button
              type="button"
              className="ai-tool-pdf-btn"
              onClick={onOpenPdf}
              title="Open PDF preview"
            >
              <FileText aria-hidden="true" />
              <span>View PDF</span>
            </button>
          ) : null}

          {hasCompileDiagnostics ? (
            <button
              type="button"
              className="ai-tool-diff-toggle"
              aria-expanded={diagOpen}
              onClick={() => setDiagOpen(prev => !prev)}
            >
              {diagOpen ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
              <span>Diagnostics</span>
            </button>
          ) : null}

          {hasDiff ? (
            <button
              type="button"
              className="ai-tool-diff-toggle"
              aria-expanded={diffOpen}
              onClick={() => setDiffOpen(prev => !prev)}
            >
              {diffOpen ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
              <span>View diff</span>
            </button>
          ) : null}
        </div>
      </div>

      {toolCall.warnings && toolCall.warnings.length > 0 ? (
        <div className="ai-tool-warnings" role="note">
          <AlertTriangle aria-hidden="true" />
          <div>
            {toolCall.warnings.map((warning, idx) => (
              <div key={idx}>{warning}</div>
            ))}
          </div>
        </div>
      ) : null}

      {diagOpen && hasCompileDiagnostics ? (
        <ul className="ai-compile-diag-list">
          {compileDiagnostics.slice(0, 8).map((diag, idx) => (
            <li key={`${diag.severity}-${diag.file ?? "build"}-${diag.line ?? 0}-${idx}`} className={`ai-compile-diag-${diag.severity}`}>
              {diag.file && onOpenFile ? (
                <button
                  type="button"
                  className="ai-approval-ref-link"
                  onClick={() => onOpenFile(diag.file!, diag.line)}
                >
                  {diag.file}{diag.line ? `:${diag.line}` : ""}
                </button>
              ) : diag.file ? (
                <code>{diag.file}{diag.line ? `:${diag.line}` : ""}</code>
              ) : null}
              <span>{diag.message}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {toolCall.status === "error" && toolCall.errorMessage && !compileInfo ? (
        <div className="ai-tool-error-note">{toolCall.errorMessage}</div>
      ) : null}

      {diffOpen && toolCall.diff ? (
        <div className="ai-tool-diff-body">
          <AiDiffView diff={toolCall.diff} onOpenFile={onOpenFile} />
        </div>
      ) : null}
    </div>
  );
}
