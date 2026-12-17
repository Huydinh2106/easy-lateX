import { AccountDialog } from "./features/account/AccountDialog";
import { useAccountController } from "./hooks/useAccountController";
import { WorkspaceFrame } from "./components/WorkspaceFrame";
import type { AiContextSnapshot, AiSelectionContext } from "@easy-latex/shared-types";
import type { AiPendingAttachment, AiQuickActionRequest } from "./features/ai/AiChatPanel";
import { CircleAlert, FileText, Info, Users, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { SaveStatus } from "./components/SaveStatus";
import { CompileToolbar } from "./features/compile/CompileToolbar";
import { getCompileAction } from "./features/compile/PreviewCompileControls";
import { ProjectDashboard } from "./features/dashboard/ProjectDashboard";
import { DocumentEditor, type DocumentEditorHandle } from "./features/editor/DocumentEditor";
import { ImageViewer } from "./features/editor/ImageViewer";
import { useProjectSources } from "./features/editor/visual/useProjectSources";
import { ProjectExplorer } from "./features/project/ProjectExplorer";
import { useWorkspaceController } from "./hooks/useWorkspaceController";
import { useDocumentOutline } from "./hooks/useDocumentOutline";
import { isImageFilePath } from "../shared/constants/files";

export function App() {
  const workspace = useWorkspaceController();
  const rootPath = workspace.projectResult?.project.rootDocument;
  const visualSources = useProjectSources(rootPath, workspace.projectResult?.project.workspacePath, workspace.files);
  const auth = useAccountController();
  const editorRef = useRef<DocumentEditorHandle>(null);
  const [cursorLine, setCursorLine] = useState(1);
  const [notice, setNotice] = useState<string | null>(null);
  const [projectSidebarCollapsed, setProjectSidebarCollapsed] = useState(false);
  const [visualMode, setVisualMode] = useState(false);
  const [selectedCodePath, setSelectedCodePath] = useState<string>();
  const [pendingAiSelection, setPendingAiSelection] = useState<AiSelectionContext | null>(null);
  const [aiSelectionNonce, setAiSelectionNonce] = useState(0);
  const [pendingAiAttachment, setPendingAiAttachment] = useState<AiPendingAttachment | null>(null);
  const [pendingAiQuickAction, setPendingAiQuickAction] = useState<AiQuickActionRequest | null>(null);

  const projectName = workspace.projectResult?.project.name;
  const workspacePath = workspace.projectResult?.project.workspacePath;
  useEffect(() => {
    setVisualMode(false);
    setSelectedCodePath(undefined);
    setPendingAiSelection(null);
    setPendingAiAttachment(null);
    setPendingAiQuickAction(null);
  }, [workspacePath]);
  useEffect(() => {
    if (window.macMenu) document.title = projectName ?? "Easy LaTeX";
  }, [projectName]);

  useEffect(() => {
    const target = workspace.jumpTarget;
    if (target && target.path === workspace.activeFile?.path) editorRef.current?.jumpTo(target.line, target.column);
  }, [workspace.activeFile?.path, workspace.jumpTarget]);

  useEffect(() => setCursorLine(1), [workspace.activeFile?.path]);

  useEffect(() => {
    if (!workspace.activeFile) {
      setVisualMode(false);
      setSelectedCodePath(undefined);
    }
  }, [workspace.activeFile]);

  const handleVisualModeChange = useCallback((active: boolean) => {
    setVisualMode(active);
    if (!active) setSelectedCodePath(undefined);
  }, []);

  const handlePdfPageInfoChange = useCallback(
    (info: { currentPage: number; pageCount: number }) => {
      if (typeof workspace.syncEditorMeta === "function") {
        workspace.syncEditorMeta({ pdfCurrentPage: info.currentPage, pdfPageCount: info.pageCount });
      }
    },
    [workspace.syncEditorMeta]
  );

  useEffect(() => {
    if (typeof workspace.syncEditorMeta !== "function") return;
    workspace.syncEditorMeta({
      cursorLine,
      selection: pendingAiSelection
        ? {
            path: pendingAiSelection.path,
            startLine: pendingAiSelection.startLine,
            endLine: pendingAiSelection.endLine,
            text: pendingAiSelection.text,
            ...(pendingAiSelection.sourceMode ? { sourceMode: pendingAiSelection.sourceMode } : {})
          }
        : null
    });
  }, [cursorLine, pendingAiSelection, workspace.syncEditorMeta]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const outline = useDocumentOutline(rootPath, workspace.activeFile?.path, workspace.content);

  const dismissError = () => {
    workspace.clearError();
    auth.clearError();
  };
  const authDialog = auth.authOpen ? (
    <AccountDialog state={auth.account} onChanged={auth.changed} onClose={auth.closeAuth} />
  ) : null;

  if (!workspace.projectResult) {
    return <>
      <ProjectDashboard
        account={auth.account.account}
        sessionPersistence={auth.account.sessionPersistence}
        busy={auth.busy || auth.authOpen}
        sidebarCollapsed={projectSidebarCollapsed}
        onToggleSidebar={() => setProjectSidebarCollapsed(collapsed => !collapsed)}
        onSignIn={() => auth.requireAccount()}
        onSignOut={() => void auth.signOut()}
        recentProjects={workspace.recentProjects}
        projectsDirectory={workspace.settings.projectsDirectory}
        error={workspace.error ?? auth.error}
        onCreateProject={workspace.createProject}
        onChooseProjectsDirectory={workspace.chooseProjectsDirectory}
        onOpenProject={workspace.openProject}
        onOpenRecent={workspace.openRecentProject}
        onForgetRecent={workspace.forgetRecentProject}
        onProjectCoverSaved={workspace.setProjectCoverUrl}
        onDismissError={dismissError}
      />
      {authDialog}
    </>;
  }

  const project = workspace.projectResult.project;
  const toggleProblems = () => workspace.setProblemsOpen(open => !open);
  const compileControls = {
    event: workspace.compileEvent,
    hasRoot: Boolean(project.rootDocument),
    autoCompile: Boolean(workspace.settings.autoCompile),
    onCompile: () => void workspace.compile(),
    onCancel: () => void workspace.cancelCompile(),
    onSetAutoCompile: (enabled: boolean) => void workspace.setAutoCompile(enabled)
  };
  const aiContext: AiContextSnapshot = {
    workspaceScope: project.workspacePath,
    projectName: project.name,
    rootDocument: project.rootDocument,
    compilerEngine: workspace.settings.compilerEngine,
    autoCompile: Boolean(workspace.settings.autoCompile),
    activeFilePath: workspace.activeFile?.path ?? workspace.activeImage?.path,
    activeFileContent: workspace.activeFile ? workspace.content : undefined,
    cursorLine,
    diagnostics: workspace.diagnostics,
    projectFiles: workspace.files.filter(entry => entry.kind === "file").map(entry => entry.path),
    projectDirectories: workspace.files.filter(entry => entry.kind === "directory").map(entry => entry.path)
  };
  const handleEditSelectionWithAi = (selection: AiSelectionContext) => {
    setPendingAiSelection(selection);
    setAiSelectionNonce(nonce => nonce + 1);
    workspace.setPreviewMode("ai");
  };
  const handleAddEntryToAi = (entry: { path: string; kind: "file" | "directory" }) => {
    setPendingAiAttachment({ id: Date.now(), path: entry.path, kind: entry.kind });
    workspace.setPreviewMode("ai");
  };
  const handleFixCompileWithAi = () => {
    setPendingAiQuickAction({ id: Date.now(), kind: "fix-compile" });
    workspace.setPreviewMode("ai");
  };
  const pendingCodePath = visualMode && selectedCodePath && workspace.files.some(entry => entry.kind === "file" && entry.path === selectedCodePath)
    ? selectedCodePath
    : undefined;
  return <WorkspaceFrame key={project.workspacePath} settings={workspace.settings} onResize={workspace.resizePanel} pdfOpen={workspace.pdfOpen}
    compile={compileControls}
    previewMode={workspace.previewMode}
    aiContext={aiContext}
    aiAccountId={auth.account.account?.id ?? null}
    aiAccountName={auth.account.account?.displayName ?? null}
    aiPendingSelection={pendingAiSelection}
    aiSelectionNonce={aiSelectionNonce}
    onAiClearSelection={() => setPendingAiSelection(null)}
    aiPendingAttachment={pendingAiAttachment}
    onAiConsumeAttachment={() => setPendingAiAttachment(null)}
    aiPendingQuickAction={pendingAiQuickAction}
    onAiConsumeQuickAction={() => setPendingAiQuickAction(null)}
    onAiBeforeSend={workspace.save}
    onAiOpenFile={(path, line) => void workspace.openFileAtLine(path, line)}
    onAiOpenPdf={() => workspace.setPreviewMode("pdf")}
    onOpenAi={() => workspace.setPreviewMode("ai")}
    onAiFixCompileErrors={handleFixCompileWithAi}
    onAiSignIn={() => auth.requireAccount()}
    pdfUrl={workspace.compileResult?.pdfUrl} pdfStale={workspace.pdfStale} pdfHasErrors={Boolean(workspace.compileResult?.errors.length)} onClosePdf={() => { workspace.setPdfOpen(false); workspace.setPdfJumpTarget(null); }}
    onInverseSync={(input) => void workspace.syncFromPdf(input)}
    onPdfPageInfoChange={handlePdfPageInfoChange}
    pdfJumpTarget={workspace.pdfJumpTarget}
    problemsOpen={workspace.problemsOpen} diagnostics={workspace.diagnostics} log={workspace.compileResult?.log ?? ""}
    onToggleProblems={toggleProblems} onSelectDiagnostic={diagnostic => void workspace.selectDiagnostic(diagnostic)}
    overlay={<>
      {authDialog}
      {workspace.fileConflict ? (
        <div className="toast toast-conflict" role="alert">
          <CircleAlert />
          <span>File <code>{workspace.fileConflict.path}</code> changed on disk. Your unsaved editor content was preserved.</span>
          <div className="toast-actions">
            <button type="button" className="button button-secondary" onClick={() => workspace.resolveFileConflict("keep-mine")}>Keep Mine</button>
            <button type="button" className="button button-secondary" onClick={() => workspace.resolveFileConflict("reload-disk")}>Reload Disk</button>
            <button type="button" className="button button-secondary" onClick={() => workspace.resolveFileConflict("merge")}>Merge</button>
          </div>
        </div>
      ) : workspace.error || auth.error ? (
        <div className="toast toast-error" role="alert">
          <CircleAlert />
          <span>{workspace.error ?? auth.error}</span>
          <button type="button" onClick={dismissError} aria-label="Dismiss"><X /></button>
        </div>
      ) : notice ? (
        <div className="toast toast-info" role="status">
          <Info />
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss"><X /></button>
        </div>
      ) : null}
    </>}
    toolbar={
      <CompileToolbar
        projectName={project.name}
        engine={workspace.settings.compilerEngine}
        compile={compileControls}
        previewOpen={workspace.pdfOpen}
        previewMode={workspace.previewMode}
        problemsOpen={workspace.problemsOpen}
        editor={workspace.activeFile ? {ref: editorRef} : undefined}
        disabled={auth.busy}
        actions={<>
          <SaveStatus saveState={workspace.saveState} />
          <button className="button button-secondary topbar-collaborate" type="button" aria-label="Collaborate" title="Collaboration is coming soon"
            onClick={() => setNotice("Collaboration is coming soon.")}><Users aria-hidden="true" /><span>Collaborate</span></button>
        </>}
        onShowProjects={() => { setNotice(null); void workspace.showProjects(); }}
        onSave={workspace.activeFile ? () => void workspace.save({ triggerAutoCompile: true }) : undefined}
        onSetEngine={(engine) => void workspace.setEngine(engine)}
        onPreviewModeChange={workspace.setPreviewMode}
        onToggleProblems={toggleProblems}
      />}
    explorer={<ProjectExplorer
          projectName={project.name}
          files={workspace.files}
          selectedPath={pendingCodePath ?? workspace.activeFile?.path ?? workspace.activeImage?.path}
          rootDocument={project.rootDocument}
          onSetRoot={workspace.setRoot}
          rootChangeDisabled={getCompileAction(compileControls).compiling}
          outlineFilePath={workspace.activeFile?.path}
          outlineItems={outline.items}
          outlineProjectRoot={outline.projectRoot}
          outlineActiveLine={cursorLine}
          outlineActiveVisualOffset={outline.activeVisualOffset}
          onOpen={(path) => {
            if (visualMode && workspace.activeFile && !isImageFilePath(path)) setSelectedCodePath(path);
            else void workspace.openFile(path);
          }}
          onCreateFile={workspace.createFile}
          onCreateDirectory={workspace.createDirectory}
          onMove={workspace.movePath}
          onRemove={workspace.removePath}
          onImportFiles={workspace.importFiles}
          onImportFolder={workspace.importFolder}
          onImportDropped={workspace.importDropped}
          onSelectOutline={(item) => editorRef.current?.jumpToOutline(item)}
          onAddToAi={handleAddEntryToAi}
        />}
    >
      <div className="editor-surface">
              {workspace.activeImage ? (
                <ImageViewer image={workspace.activeImage} />
              ) : workspace.activeFile ? (
                <DocumentEditor
                  ref={editorRef}
                  path={workspace.activeFile.path}
                  value={workspace.content}
                  diagnostics={workspace.diagnostics}
                  projectFiles={workspace.files.filter(entry => entry.kind === 'file').map(entry => entry.path)}
                  onOpenProjectFile={workspace.openFile}
                  selectedCodePath={pendingCodePath}
                  onVisualModeChange={handleVisualModeChange}
                  visualRoot={rootPath}
                  visualSources={visualSources}
                  visualMediaWorkspace={project.workspacePath}
                  visualLayoutLog={workspace.compileResult?.success && workspace.compileResult.rootDocument === rootPath ? workspace.compileResult.log : undefined}
                  onChange={workspace.changeContent}
                  onSave={() => void workspace.save({ triggerAutoCompile: true })}
                  onCursorLineChange={setCursorLine}
                  onProjectOutlineChange={outline.setProject}
                  onVisualOutlineOffsetChange={outline.setVisualOffset}
                  onSyncToPdf={(line, column, file) => void workspace.syncToPdf(line ?? cursorLine, column, file)}
                  onEditSelectionWithAi={handleEditSelectionWithAi}
                />
              ) : (
                <div className="editor-empty"><FileText /><strong>Select a file</strong><span>Choose a LaTeX source or image from the project explorer.</span></div>
              )}
      </div>
    </WorkspaceFrame>;
}
