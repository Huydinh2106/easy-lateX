import { ArrowDown, ArrowUp, Check, FileText, ListTree, Plus, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import type {
  AiOutlineDecisionInput,
  AiOutlineProposal,
  AiOutlineSection,
  AiOutlineSectionLevel,
  LatexEngine
} from "@easy-latex/shared-types";

interface Props {
  outline: AiOutlineProposal;
  onDecision(decision: AiOutlineDecisionInput): void;
}

const LEVEL_LABELS: Record<AiOutlineSectionLevel, string> = {
  chapter: "Chương",
  section: "Mục lớn",
  subsection: "Tiểu mục"
};

export function AiOutlineCard({ outline, onDecision }: Props) {
  const [title, setTitle] = useState(outline.title);
  const [summary, setSummary] = useState(outline.summary ?? "");
  const [engine, setEngine] = useState<LatexEngine | "">(outline.compilerEngine ?? "");
  const [sections, setSections] = useState<AiOutlineSection[]>(outline.sections);
  const [userNote, setUserNote] = useState(outline.userNote ?? "");

  useEffect(() => {
    setTitle(outline.title);
    setSummary(outline.summary ?? "");
    setEngine(outline.compilerEngine ?? "");
    setSections(outline.sections);
    setUserNote(outline.userNote ?? "");
  }, [outline]);

  const isPending = outline.status === "pending";
  const validSections = sections.filter(section => section.title.trim().length > 0);
  const canApprove = isPending && title.trim().length > 0 && validSections.length > 0;

  const updateSection = (index: number, patch: Partial<AiOutlineSection>) => {
    setSections(previous => previous.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  };

  const moveSection = (index: number, direction: -1 | 1) => {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= sections.length) return;
    setSections(previous => {
      const copy = [...previous];
      const [moved] = copy.splice(index, 1);
      if (moved) copy.splice(nextIndex, 0, moved);
      return copy;
    });
  };

  const removeSection = (index: number) => {
    setSections(previous => previous.filter((_, idx) => idx !== index));
  };

  const addSection = () => {
    setSections(previous => [
      ...previous,
      {
        id: `sec-${Date.now()}-${previous.length + 1}`,
        level: "section",
        title: ""
      }
    ]);
  };

  const handleApprove = () => {
    if (!canApprove) return;
    onDecision({
      outlineId: outline.id,
      approved: true,
      title: title.trim(),
      ...(summary.trim() ? { summary: summary.trim() } : {}),
      ...(engine ? { compilerEngine: engine } : {}),
      ...(outline.targetFiles ? { targetFiles: outline.targetFiles } : {}),
      sections: validSections.map((sec, idx) => ({
        id: sec.id || `sec-${idx + 1}`,
        level: sec.level,
        title: sec.title.trim(),
        ...(sec.notes?.trim() ? { notes: sec.notes.trim() } : {})
      })),
      ...(userNote.trim() ? { userNote: userNote.trim() } : {})
    });
  };

  const handleCancel = () => {
    onDecision({
      outlineId: outline.id,
      approved: false
    });
  };

  return (
    <section
      className={`ai-outline-card ai-outline-status-${outline.status}`}
      aria-label={`Dàn ý đề xuất: ${outline.title}`}
    >
      <div className="ai-outline-header">
        <span className="ai-outline-icon" aria-hidden="true">
          <ListTree />
        </span>
        <div className="ai-outline-heading">
          <span className="ai-outline-kicker">Dàn ý đề xuất</span>
          {isPending ? (
            <input
              type="text"
              className="ai-outline-title-input"
              aria-label="Tiêu đề tài liệu"
              value={title}
              onChange={event => setTitle(event.target.value)}
              placeholder="Nhập tiêu đề báo cáo…"
            />
          ) : (
            <strong className="ai-outline-title-text">{outline.title}</strong>
          )}
        </div>
        {!isPending ? (
          <span className={`ai-approval-result ai-approval-result-${outline.status}`}>
            {outline.status === "approved" ? "Đã duyệt" : "Đã hủy"}
          </span>
        ) : null}
      </div>

      {isPending ? (
        <div className="ai-outline-meta-row">
          <label className="ai-outline-engine-label">
            <span>Trình biên dịch</span>
            <select
              aria-label="Trình biên dịch đề xuất"
              value={engine}
              onChange={event => setEngine(event.target.value as LatexEngine | "")}
            >
              <option value="">Giữ mặc định</option>
              <option value="pdflatex">pdfLaTeX</option>
              <option value="xelatex">XeLaTeX</option>
              <option value="lualatex">LuaLaTeX</option>
            </select>
          </label>
          {outline.targetFiles && outline.targetFiles.length > 0 ? (
            <div className="ai-outline-files" aria-label="Tệp dự kiến">
              {outline.targetFiles.map(file => (
                <span key={file} className="ai-outline-file-chip">
                  <FileText aria-hidden="true" />
                  <span>{file}</span>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <>
          {outline.summary ? <p className="ai-outline-summary">{outline.summary}</p> : null}
          {(outline.compilerEngine || (outline.targetFiles && outline.targetFiles.length > 0)) ? (
            <div className="ai-outline-files">
              {outline.compilerEngine ? (
                <span className="ai-outline-file-chip">{outline.compilerEngine}</span>
              ) : null}
              {outline.targetFiles?.map(file => (
                <span key={file} className="ai-outline-file-chip">
                  <FileText aria-hidden="true" />
                  <span>{file}</span>
                </span>
              ))}
            </div>
          ) : null}
        </>
      )}

      {isPending && summary ? (
        <p className="ai-outline-summary">{summary}</p>
      ) : null}

      <ol className="ai-outline-sections">
        {sections.map((section, index) => (
          <li
            key={section.id}
            className={`ai-outline-section ai-outline-level-${section.level}`}
          >
            {isPending ? (
              <div className="ai-outline-section-edit">
                <div className="ai-outline-section-top">
                  <select
                    className="ai-outline-level-select"
                    aria-label={`Cấp mục ${index + 1}`}
                    value={section.level}
                    onChange={event => updateSection(index, { level: event.target.value as AiOutlineSectionLevel })}
                  >
                    <option value="chapter">{LEVEL_LABELS.chapter}</option>
                    <option value="section">{LEVEL_LABELS.section}</option>
                    <option value="subsection">{LEVEL_LABELS.subsection}</option>
                  </select>
                  <input
                    type="text"
                    className="ai-outline-section-title"
                    aria-label={`Tên mục ${index + 1}`}
                    value={section.title}
                    onChange={event => updateSection(index, { title: event.target.value })}
                    placeholder="Tên đề mục…"
                  />
                  <div className="ai-outline-section-controls">
                    <button
                      type="button"
                      className="ai-outline-icon-btn"
                      aria-label={`Đưa mục ${index + 1} lên trên`}
                      title="Lên trên"
                      disabled={index === 0}
                      onClick={() => moveSection(index, -1)}
                    >
                      <ArrowUp aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="ai-outline-icon-btn"
                      aria-label={`Đưa mục ${index + 1} xuống dưới`}
                      title="Xuống dưới"
                      disabled={index === sections.length - 1}
                      onClick={() => moveSection(index, 1)}
                    >
                      <ArrowDown aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="ai-outline-icon-btn ai-outline-icon-danger"
                      aria-label={`Xóa mục ${index + 1}`}
                      title="Xóa mục"
                      disabled={sections.length <= 1}
                      onClick={() => removeSection(index)}
                    >
                      <Trash2 aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  className="ai-outline-section-notes"
                  aria-label={`Ghi chú mục ${index + 1}`}
                  value={section.notes ?? ""}
                  onChange={event => updateSection(index, { notes: event.target.value })}
                  placeholder="Ý chính / ghi chú cho mục này (tùy chọn)…"
                />
              </div>
            ) : (
              <div className="ai-outline-section-readonly">
                <span className="ai-outline-level-tag">{LEVEL_LABELS[section.level]}</span>
                <div>
                  <strong>{section.title}</strong>
                  {section.notes ? <p>{section.notes}</p> : null}
                </div>
              </div>
            )}
          </li>
        ))}
      </ol>

      {isPending ? (
        <>
          <div className="ai-outline-add-row">
            <button type="button" className="ai-checkpoint-action" onClick={addSection}>
              <Plus aria-hidden="true" />
              <span>Thêm mục</span>
            </button>
          </div>
          <label className="ai-outline-note-field">
            <span>Ghi chú thêm khi viết bản nháp (tùy chọn)</span>
            <input
              type="text"
              value={userNote}
              onChange={event => setUserNote(event.target.value)}
              placeholder="Ví dụ: Viết ngắn gọn, thêm bảng tổng hợp ở mục 3…"
            />
          </label>
          <div className="ai-approval-footer">
            <button
              type="button"
              className="button button-primary ai-approval-btn"
              disabled={!canApprove}
              onClick={handleApprove}
            >
              <Check aria-hidden="true" />
              <span>Duyệt &amp; Tạo bản nháp</span>
            </button>
            <button
              type="button"
              className="button button-secondary ai-approval-btn"
              onClick={handleCancel}
            >
              <X aria-hidden="true" />
              <span>Hủy</span>
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}
