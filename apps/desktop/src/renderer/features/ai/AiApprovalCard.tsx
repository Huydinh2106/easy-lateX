import { AlertTriangle, Check, ChevronDown, ChevronRight, FilePenLine, FileWarning, ShieldCheck, Trash2, X } from "lucide-react";
import { useState } from "react";
import type { AiApprovalRequest } from "@easy-latex/shared-types";
import { AiDiffView } from "./AiDiffView";

interface Props {
  approval: AiApprovalRequest;
  onDecision(approvalId: string, approved: boolean, optionId?: string): void;
  onOpenFile?: ((path: string, line?: number) => void) | undefined;
}

export function AiApprovalCard({ approval, onDecision, onOpenFile }: Props) {
  const [diffOpen, setDiffOpen] = useState(approval.kind === "large-overwrite" || approval.kind === "edit-approval");
  const isDelete = approval.kind === "delete-path";
  const isEdit = approval.kind === "edit-approval";
  const isPending = approval.status === "pending";

  return (
    <section
      className={`ai-approval-card ai-approval-${approval.kind} ai-approval-status-${approval.status}`}
      aria-label={approval.title}
    >
      <div className="ai-approval-header">
        <span className="ai-approval-icon" aria-hidden="true">
          {isDelete ? <Trash2 /> : isEdit ? <FilePenLine /> : <AlertTriangle />}
        </span>
        <div className="ai-approval-heading">
          <strong>{approval.title}</strong>
          <div className="ai-approval-badges">
            <code className="ai-approval-path">{approval.targetPath}</code>
            {approval.isDirectory && typeof approval.affectedFileCount === "number" ? (
              <span className="ai-approval-badge">
                Folder · {approval.affectedFileCount} {approval.affectedFileCount === 1 ? "file" : "files"}
              </span>
            ) : null}
            {approval.isRootDocument ? (
              <span className="ai-approval-badge ai-approval-badge-danger">
                Root document
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <p className="ai-approval-description">{approval.description}</p>

      {approval.references && approval.references.length > 0 ? (
        <div className="ai-approval-refs" role="note">
          <div className="ai-approval-refs-title">
            <FileWarning aria-hidden="true" />
            <span>Referenced in ({approval.references.length}):</span>
          </div>
          <ul>
            {approval.references.map((ref, idx) => (
              <li key={`${ref.file}:${ref.line}:${idx}`}>
                {onOpenFile ? (
                  <button
                    type="button"
                    className="ai-approval-ref-link"
                    onClick={() => onOpenFile(ref.file, ref.line)}
                  >
                    {ref.file}:{ref.line}
                  </button>
                ) : (
                  <code>{ref.file}:{ref.line}</code>
                )}
                <span className="ai-approval-ref-cmd">
                  \{ref.command}&#123;{ref.target}&#125;
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {isDelete ? (
        <p className="ai-approval-backup-note">
          <ShieldCheck aria-hidden="true" />
          <span>A backup snapshot is saved automatically before deletion so you can undo in one click.</span>
        </p>
      ) : null}

      {approval.diff && approval.diff.hunks.length > 0 ? (
        <div className="ai-approval-diff-section">
          <button
            type="button"
            className="ai-tool-diff-toggle"
            aria-expanded={diffOpen}
            onClick={() => setDiffOpen(prev => !prev)}
          >
            {diffOpen ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
            <span>{diffOpen ? "Hide diff" : "View diff"}</span>
          </button>
          {diffOpen ? <AiDiffView diff={approval.diff} onOpenFile={onOpenFile} /> : null}
        </div>
      ) : null}

      <div className="ai-approval-footer">
        {isPending ? (
          approval.permissionOptions && approval.permissionOptions.length > 0 ? (
            <>
              {approval.permissionOptions.map(option => {
                const isAllow = option.kind === "allow_once" || option.kind === "allow_always";
                return (
                  <button
                    key={option.optionId}
                    type="button"
                    className={`button ${isAllow ? (isDelete ? "button-danger" : "button-primary") : "button-secondary"} ai-approval-btn`}
                    onClick={() => onDecision(approval.id, isAllow, option.optionId)}
                  >
                    {isAllow ? <Check aria-hidden="true" /> : <X aria-hidden="true" />}
                    <span>{option.name}</span>
                  </button>
                );
              })}
            </>
          ) : (
            <>
              <button
                type="button"
                className={`button ${isDelete ? "button-danger" : "button-primary"} ai-approval-btn`}
                onClick={() => onDecision(approval.id, true)}
              >
                <Check aria-hidden="true" />
                <span>Approve</span>
              </button>
              <button
                type="button"
                className="button button-secondary ai-approval-btn"
                onClick={() => onDecision(approval.id, false)}
              >
                <X aria-hidden="true" />
                <span>Reject</span>
              </button>
            </>
          )
        ) : (
          <span className={`ai-approval-result ai-approval-result-${approval.status}`}>
            {approval.status === "approved" ? "Approved" : "Rejected"}
          </span>
        )}
      </div>
    </section>
  );
}
