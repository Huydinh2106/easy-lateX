import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { AiContextSnapshot, AiSelectionContext, AppSettings, Diagnostic } from "@easy-latex/shared-types";
import { PanelResizer } from "./PanelResizer";
import { getPanelLayout } from "./panelLayout";
import { PdfViewer, type PdfViewerJumpTarget } from "../features/pdf/PdfViewer";
import { ProblemsPanel } from "../features/problems/ProblemsPanel";
import { AiChatPanel, type AiPendingAttachment, type AiQuickActionRequest, type PdfEditHandle } from "../features/ai/AiChatPanel";
import { PreviewCompileControls, type CompileControls } from "../features/compile/PreviewCompileControls";
import type { PreviewMode } from "../hooks/usePreviewPanel";

export type PanelSettings = Pick<AppSettings, "explorerWidth" | "pdfWidth" | "problemsHeight">;
interface Props {
  toolbar: ReactNode;
  explorer: ReactNode;
  children: ReactNode;
  compile: CompileControls;
  overlay?: ReactNode;
  settings: PanelSettings;
  onResize(key: keyof PanelSettings, value: number, persist: boolean): void;
  pdfOpen: boolean;
  previewMode: PreviewMode;
  pdfUrl?: string | undefined;
  pdfStale: boolean;
  pdfHasErrors: boolean;
  onClosePdf(): void;
  onInverseSync?(input: { page: number; x: number; y: number }): void;
  onPdfPageInfoChange?(info: { currentPage: number; pageCount: number }): void;
  pdfJumpTarget?: PdfViewerJumpTarget | null;
  problemsOpen: boolean;
  diagnostics: Diagnostic[];
  log: string;
  onToggleProblems(): void;
  onSelectDiagnostic(diagnostic: Diagnostic): void;
  aiContext?: AiContextSnapshot | undefined;
  aiAccountId?: string | null | undefined;
  aiAccountName?: string | null | undefined;
  aiPendingSelection?: AiSelectionContext | null | undefined;
  aiSelectionNonce?: number | undefined;
  onAiClearSelection?: (() => void) | undefined;
  aiPendingAttachment?: AiPendingAttachment | null | undefined;
  onAiConsumeAttachment?: (() => void) | undefined;
  aiPendingQuickAction?: AiQuickActionRequest | null | undefined;
  onAiConsumeQuickAction?: (() => void) | undefined;
  onAiBeforeSend?: (() => Promise<boolean> | boolean) | undefined;
  onAiOpenFile?: ((path: string, line?: number) => void) | undefined;
  onAiOpenPdf?: (() => void) | undefined;
  onOpenAi?: (() => void) | undefined;
  onAiFixCompileErrors?: (() => void) | undefined;
  onAiSignIn?: (() => void) | undefined;
}

export function WorkspaceFrame(props: Props) {
  const layout = useRef<HTMLDivElement>(null);
  const pdfEditRef = useRef<PdfEditHandle>(null);
  const [size, setSize] = useState(() => ({width: window.innerWidth, height: window.innerHeight}));
  useLayoutEffect(() => {
    const element = layout.current;
    if (!element) return;
    if (element.clientWidth && element.clientHeight) setSize({width: element.clientWidth, height: element.clientHeight});
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({width: entry.contentRect.width, height: entry.contentRect.height});
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const panels = getPanelLayout(props.settings, size, props.pdfOpen);
  return <div className={`app-shell${props.pdfOpen ? " pdf-visible" : ""}${panels.pdfOverlay ? " pdf-overlay" : ""}${props.problemsOpen ? " problems-visible" : ""}`}
    style={{"--explorer-width": `${panels.explorerWidth}px`, "--pdf-width": `${panels.pdfWidth}px`, "--problems-height": `${panels.problemsHeight}px`} as CSSProperties}>
    {props.toolbar}
    <div className="sr-only" role="status">{props.compile.event.message}</div>
    <div className="workspace-layout" ref={layout}>
      {props.explorer}
      <PanelResizer label="Resize project explorer" orientation="vertical" value={panels.explorerWidth} minimum={180} maximum={panels.explorerMaximum} defaultValue={232}
        onChange={(value, persist) => props.onResize("explorerWidth", value, persist)} />
      <main className="editor-workspace">
        <section className="editor-panel" aria-label="Document editor">{props.children}</section>
        {props.problemsOpen ? <PanelResizer label="Resize Problems panel" orientation="horizontal" direction={-1} value={panels.problemsHeight} minimum={120} maximum={panels.problemsMaximum} defaultValue={220}
          onChange={(value, persist) => props.onResize("problemsHeight", value, persist)} /> : null}
        <ProblemsPanel diagnostics={props.diagnostics} log={props.log} open={props.problemsOpen} onToggle={props.onToggleProblems} onSelect={props.onSelectDiagnostic} onFixWithAi={props.onAiFixCompileErrors}/>
      </main>
      {props.pdfOpen ? <>
        <PanelResizer label="Resize preview panel" className="pdf-resizer" orientation="vertical" direction={-1} value={panels.pdfWidth} minimum={360} maximum={panels.pdfMaximum} defaultValue={520}
          onChange={(value, persist) => props.onResize("pdfWidth", value, persist)} />
        <section className="preview-panel" aria-label="Document preview and AI">
          <div className="preview-content" hidden={props.previewMode !== "pdf"}>
            <PdfViewer
              url={props.pdfUrl}
              stale={props.pdfStale}
              hasCompileErrors={props.pdfHasErrors}
              onClose={props.onClosePdf}
              projectFiles={props.aiContext?.projectFiles}
              onOpenAi={props.onOpenAi}
              onEditWithAi={props.aiContext ? async (selection, instruction, isCurrent) => {
                if (!pdfEditRef.current) throw new Error("Open AI chat to connect an agent.");
                return pdfEditRef.current.send(instruction, selection, isCurrent);
              } : undefined}
              onInverseSync={props.onInverseSync}
              onPageInfoChange={props.onPdfPageInfoChange}
              jumpTarget={props.pdfJumpTarget}
              toolbarAction={<PreviewCompileControls {...props.compile} />}
            />
          </div>
          <div className="preview-content preview-ai-content" hidden={props.previewMode !== "ai"}>
            <AiChatPanel context={props.aiContext} accountId={props.aiAccountId} accountName={props.aiAccountName}
              pdfEditRef={pdfEditRef}
              hidden={props.previewMode !== "ai"}
              pendingSelection={props.aiPendingSelection}
              selectionNonce={props.aiSelectionNonce}
              onClearSelection={props.onAiClearSelection}
              pendingAttachment={props.aiPendingAttachment}
              onConsumeAttachment={props.onAiConsumeAttachment}
              pendingQuickAction={props.aiPendingQuickAction}
              onConsumeQuickAction={props.onAiConsumeQuickAction}
              onBeforeSend={props.onAiBeforeSend} onOpenFile={props.onAiOpenFile}
              onOpenPdf={props.onAiOpenPdf}
              onSignIn={props.onAiSignIn} onClose={props.onClosePdf} />
          </div>
        </section>
      </> : null}
    </div>
    {props.overlay}
  </div>;
}
