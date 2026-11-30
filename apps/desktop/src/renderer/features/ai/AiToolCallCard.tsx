import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Loader2,
  ShieldAlert
} from "lucide-react";
import { useState } from "react";
import type { AiToolCallRecord } from "@easy-latex/shared-types";
import { AiDiffView } from "./AiDiffView";

interface Props {
  toolCall: AiToolCallRecord;
  onOpenFile?: ((path: string, line?: number) => void) | undefined;
}

function StatusIcon({ status }: { status: AiToolCallRecord["status"] }) {
  switch (status) {
    case "running":
      return <Loader2 className="ai-tool-icon ai-tool-icon-running spin" aria-hidden="true" />;
    case "awaiting-approval":
      return <ShieldAlert className="ai-tool-icon ai-tool-icon-pending" aria-hidden="true" />;
    case "completed":
      return <CheckCircle2 className="ai-tool-icon ai-tool-icon-done" aria-hidden="true" />;
    case "rejected":
      return <Ban className="ai-tool-icon ai-tool-icon-rejected" aria-hidden="true" />;
    case "error":
      return <CircleAlert className="ai-tool-icon ai-tool-icon-error" aria-hidden="true" />;
  }
}

export function AiToolCallCard({ toolCall, onOpenFile }: Props) {
  const [diffOpen, setDiffOpen] = useState(false);
  const hasDiff = Boolean(toolCall.diff && toolCall.diff.hunks.length > 0);
  const canJump = Boolean(onOpenFile && toolCall.targetPath && toolCall.diff?.kind !== "deleted" && toolCall.name !== "delete_path");

  return (
    <div className={`ai-tool-card ai-tool-card-${toolCall.status}`}>
      <div className="ai-tool-row">
        <StatusIcon status={toolCall.status} />
        <span className="ai-tool-summary" title={toolCall.summary}>
          {toolCall.summary}
        </span>

        {canJump && toolCall.targetPath ? (
          <button
            type="button"
            className="ai-tool-file-link"
            onClick={() => onOpenFile?.(toolCall.targetPath!, toolCall.targetLine)}
            title={`Mở ${toolCall.targetPath}${toolCall.targetLine ? `:${toolCall.targetLine}` : ""}`}
          >
            {toolCall.targetPath.split("/").at(-1)}
            {toolCall.targetLine ? `:${toolCall.targetLine}` : ""}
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
            <span>Xem Diff</span>
          </button>
        ) : null}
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

      {toolCall.status === "error" && toolCall.errorMessage ? (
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
