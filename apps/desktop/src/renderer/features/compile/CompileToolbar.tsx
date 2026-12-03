import { FileText, MessageSquare } from "lucide-react";
import type { LatexEngine } from "@easy-latex/shared-types";
import type { MathfieldElement } from "mathlive";
import { useEffect, type ReactNode, type RefObject } from "react";
import { engineLabels } from "../../../latexEngines";
import logoUrl from "../../assets/easy-latex-logo.svg";
import type { PreviewMode } from "../../hooks/usePreviewPanel";
import type { DocumentEditorHandle } from "../editor/DocumentEditor";
import { inlineFontTextSelector } from "../editor/visual/inlineDom";
import { getCompileAction, type CompileControls } from "./PreviewCompileControls";
import { WorkspaceMenus } from "./WorkspaceMenus";

interface CompileToolbarProps {
  projectName: string;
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
  const macMenu = window.macMenu;
  const compileAction = getCompileAction(props.compile);
  const canLeave = !props.disabled && !compileAction.compiling;
  const canEdit = Boolean(props.editor && !props.editor.readOnly);
  const canSave = Boolean(props.onSave) && !props.disabled;
  const { label: compileLabel, disabled: compileDisabled } = compileAction;
  const { engine, problemsOpen } = props;
  const { autoCompile } = props.compile;

  useEffect(() => {
    if (!macMenu) return;
    void macMenu.update({ screen: "editor", canLeave, canSave, engine, autoCompile, compileLabel, compileDisabled, problemsOpen })
      .catch(error => console.error("Could not update the macOS menu", error));
  }, [macMenu, canLeave, canSave, engine, autoCompile, compileLabel, compileDisabled, problemsOpen]);

  useEffect(() => macMenu?.onCommand(command => {
    if (command === "undo" || command === "redo" || command === "selectAll") {
      const target = document.activeElement;
      const mathField = target?.closest<MathfieldElement>("math-field");
      if (mathField) {
        mathField.executeCommand(command);
        return;
      }
      const editor = props.editor?.ref.current;
      const focusedControl = target?.closest(`input, textarea, select, [role="dialog"], ${inlineFontTextSelector}`);
      const externalEditable = target?.closest("[contenteditable]:not([contenteditable=false])") && !target.closest(".editor-surface");
      if (!editor || focusedControl || externalEditable) document.execCommand(command);
      else if (canEdit || command === "selectAll") editor.runCommand(command);
      return;
    }

    if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    switch (command) {
      case "projects":
        if (canLeave) props.onShowProjects();
        break;
      case "save":
        if (canSave) props.onSave?.();
        break;
      case "compile":
        if (!compileDisabled) compileAction.run();
        break;
      case "toggleAutoCompile":
        props.compile.onSetAutoCompile(!props.compile.autoCompile);
        break;
      case "pdflatex":
      case "xelatex":
      case "lualatex":
        if (!compileAction.compiling) props.onSetEngine(command);
        break;
      case "pdf":
      case "ai":
        props.onPreviewModeChange(command);
        break;
      case "toggleProblems":
        props.onToggleProblems();
        break;
    }
  }), [macMenu, canEdit, canLeave, canSave, compileAction, compileDisabled, props]);

  return (
    <header className="app-topbar">
      <div className="project-identity">
        {macMenu ? (
          <WorkspaceMenus menus={[{
            label: props.projectName,
            trigger: <>
              <img className="project-title-mark" src={logoUrl} alt="" />
              <span className="project-title-text">{props.projectName}</span>
            </>,
            actions: [{ label: "Projects", disabled: !canLeave, run: props.onShowProjects }]
          }]} />
        ) : <>
          <button className="product-mark" type="button" onClick={props.onShowProjects} disabled={!canLeave}
            aria-label="Back to workspace" title="Back to workspace">
            <img src={logoUrl} alt="" />
          </button>
          <WorkspaceMenus menus={[
            { label: "File", actions: [
              { label: "Save", disabled: !props.onSave || Boolean(props.disabled), run: () => props.onSave?.() },
              ...(!props.previewOpen || props.previewMode !== "pdf" ? [compileAction] : []),
              { label: "Auto Compile", role: "menuitemcheckbox", checked: props.compile.autoCompile, run: () => props.compile.onSetAutoCompile(!props.compile.autoCompile) }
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
        </>}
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
