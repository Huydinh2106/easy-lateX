import type { AiFileDiff } from "@easy-latex/shared-types";

interface Props {
  diff: AiFileDiff;
  onOpenFile?: ((path: string, line?: number) => void) | undefined;
}

const KIND_LABELS: Record<AiFileDiff["kind"], string> = {
  created: "Tạo mới",
  modified: "Chỉnh sửa",
  deleted: "Xóa",
  renamed: "Đổi tên"
};

export function AiDiffView({ diff, onOpenFile }: Props) {
  const firstLine = diff.hunks[0]?.newStart || diff.hunks[0]?.oldStart || 1;
  const canOpen = Boolean(onOpenFile) && diff.kind !== "deleted";

  return (
    <div className="ai-diff-view" role="region" aria-label={`Diff ${diff.path}`}>
      <div className="ai-diff-header">
        <div className="ai-diff-title">
          <span className={`ai-diff-kind ai-diff-kind-${diff.kind}`}>{KIND_LABELS[diff.kind]}</span>
          {canOpen ? (
            <button
              type="button"
              className="ai-diff-path-link"
              onClick={() => onOpenFile?.(diff.path, firstLine)}
              title={`Mở ${diff.path}`}
            >
              {diff.oldPath ? `${diff.oldPath} → ${diff.path}` : diff.path}
            </button>
          ) : (
            <span className="ai-diff-path">
              {diff.oldPath ? `${diff.oldPath} → ${diff.path}` : diff.path}
            </span>
          )}
        </div>
        <div className="ai-diff-stats" aria-label={`Added ${diff.addedLines}, removed ${diff.removedLines}`}>
          {diff.addedLines > 0 ? <span className="ai-stat-add">+{diff.addedLines}</span> : null}
          {diff.removedLines > 0 ? <span className="ai-stat-remove">-{diff.removedLines}</span> : null}
        </div>
      </div>

      {diff.hunks.length > 0 ? (
        <div className="ai-diff-body">
          {diff.hunks.map((hunk, hunkIdx) => (
            <div key={hunkIdx} className="ai-diff-hunk">
              {diff.hunks.length > 1 || hunk.oldStart > 1 || hunk.newStart > 1 ? (
                <div className="ai-diff-hunk-header">
                  @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
                </div>
              ) : null}
              <div className="ai-diff-lines">
                {hunk.lines.map((line, lineIdx) => (
                  <div key={lineIdx} className={`ai-diff-line ai-diff-line-${line.type}`}>
                    <span className="ai-diff-ln" aria-hidden="true">
                      {line.oldLineNumber ?? ""}
                    </span>
                    <span className="ai-diff-ln" aria-hidden="true">
                      {line.newLineNumber ?? ""}
                    </span>
                    <span className="ai-diff-sign" aria-hidden="true">
                      {line.type === "add" ? "+" : line.type === "remove" ? "-" : " "}
                    </span>
                    <span className="ai-diff-code">{line.content || " "}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {diff.truncated ? (
            <div className="ai-diff-truncated">Một phần diff dài đã được rút gọn để giữ khung chat gọn gàng.</div>
          ) : null}
        </div>
      ) : (
        <div className="ai-diff-empty">Không có thay đổi nội dung văn bản.</div>
      )}
    </div>
  );
}
