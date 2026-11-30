import { FileText, MessageSquare } from "lucide-react";
import type { LatexEngine } from "@easy-latex/shared-types";
import type { ReactNode, RefObject } from "react";
import logoUrl from "../../assets/easy-latex-logo.svg";
import type { PreviewMode } from "../../hooks/usePreviewPanel";
import type { DocumentEditorHandle } from "../editor/DocumentEditor";
import { getCompileAction, type CompileControls } from "./PreviewCompileControls";
import { WorkspaceMenus } from "./WorkspaceMenus";

const engineLabels: Record<LatexEngine, string> = {
  pdflatex: "pdfLaTeX",
  xelatex: "XeLaTeX",
  lualatex: "LuaLaTeX"
};

interface CompileToolbarProps {
  engine: LatexEngine;
  compile: CompileControls;
  previewOpen: boolean;
  previewMode: PreviewMode;
  problemsOpen: boolean;
  editor?: { ref: RefObject<DocumentEditorHandle | null>; readOnly?: boolean } | undefined;
  onShowProjects(): void;
  onSave?: (() => void) | undefined;
  onSetEngine(engine: LatexEngine): void;
  onPreviewModeChange(mode: PreviewMode): void;
  onToggleProblems(): void;
  actions?: ReactNode;
  disabled?: boolean;
}

export function CompileToolbar(props: CompileToolbarProps) {
  const compileAction = getCompileAction(props.compile);
  const canLeave = !props.disabled && !compileAction.compiling;
  const canEdit = Boolean(props.editor && !props.editor.readOnly);
  return (
    <header className="app-topbar">
      <div className="project-identity">
        <button className="product-mark" type="button" onClick={props.onShowProjects} disabled={!canLeave}
          aria-label="Back to workspace" title="Back to workspace">
          <img src={logoUrl} alt="" />
        </button>
        <WorkspaceMenus menus={[
          { label: "File", actions: [
            { label: "Save", disabled: !props.onSave || Boolean(props.disabled), run: () => props.onSave?.() },
            ...(!props.previewOpen || props.previewMode !== "pdf" ? [compileAction] : [])
          ] },
          { label: "Edit", actions: [
            { label: "Undo", disabled: !canEdit, run: () => props.editor?.ref.current?.runCommand("undo") },
            { label: "Redo", disabled: !canEdit, run: () => props.editor?.ref.current?.runCommand("redo") }
          ], choiceGroup: {
            label: "LaTeX engine",
            actions: Object.entries(engineLabels).map(([engine, label]) => ({
              label,
              checked: engine === props.engine,
              disabled: compileAction.compiling,
              run: () => props.onSetEngine(engine as LatexEngine)
            }))
          } },
          { label: "Selection", actions: [
            { label: "Select All", disabled: !props.editor, run: () => props.editor?.ref.current?.runCommand("selectAll") }
          ] },
          { label: "View", actions: [
            { label: "PDF Preview", run: () => props.onPreviewModeChange("pdf") },
            { label: "AI Chat", run: () => props.onPreviewModeChange("ai") },
            { label: props.problemsOpen ? "Hide Problems" : "Show Problems", run: props.onToggleProblems }
          ] }
        ]} />
      </div>
      <div className="topbar-actions">
        {props.actions}
        <button className="document-mode-switch" type="button" role="switch" aria-label="AI mode" aria-checked={props.previewMode === "ai"}
          title={props.previewMode === "ai" ? "Switch to PDF preview" : "Switch to AI chat"}
          onClick={() => props.onPreviewModeChange(props.previewMode === "pdf" ? "ai" : "pdf")}>
          <span className="document-mode-thumb" aria-hidden="true" />
          <span className="document-mode-label" aria-hidden="true"><FileText />PDF</span>
          <span className="document-mode-label" aria-hidden="true"><MessageSquare />AI</span>
        </button>
      </div>
    </header>
  );
}
