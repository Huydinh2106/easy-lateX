import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AppSettings,
  CompileEvent,
  CompileResult,
  Diagnostic,
  FileContent,
  FileEntry,
  LatexEngine,
  OpenProjectResult,
  RecentProject,
  SyncTeXInverseInput
} from "@easy-latex/shared-types";
import type { SaveState } from "../components/SaveStatus";
import { preserveLastPdf } from "../features/compile/preserveCompileResult";
import type { PdfViewerJumpTarget } from "../features/pdf/PdfViewer";
import { renderPdfCover } from "../features/pdf/renderPdfCover";
import { usePreviewPanel } from "./usePreviewPanel";

const idleCompileEvent: CompileEvent = { phase: "idle", message: "Ready to compile" };
const defaultSettings: AppSettings = {
  compilerEngine: "pdflatex",
  projectsDirectory: "",
  explorerWidth: 232,
  pdfWidth: 520,
  problemsHeight: 220,
  recentProjects: [],
  collaborationApiUrl: ''
};

const EDITABLE_FILE_PATTERN = /\.(?:tex|bib|sty|cls|bst|ltx|md|txt)$/i;

function readableError(caught: unknown, fallback: string): string {
  if (!(caught instanceof Error)) return fallback;
  return caught.message.replace(/^Error invoking remote method '[^']+': Error: /, "");
}

function isSameOrDescendant(value: string, ancestor: string): boolean {
  return value === ancestor || value.startsWith(`${ancestor}/`);
}

function remapDescendantPath(value: string, source: string, target: string): string {
  if (value === source) return target;
  return value.startsWith(`${source}/`) ? `${target}${value.slice(source.length)}` : value;
}

export interface JumpTarget {
  path: string;
  line: number;
  column?: number;
  nonce: number;
}

export function useWorkspaceController() {
  const [projectResult, setProjectResult] = useState<OpenProjectResult | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [activeFile, setActiveFile] = useState<FileContent | null>(null);
  const [content, setContent] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [compileEvent, setCompileEvent] = useState<CompileEvent>(idleCompileEvent);
  const [compileResult, setCompileResult] = useState<CompileResult | null>(null);
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const { pdfOpen, setPdfOpen, previewMode, setPreviewMode } = usePreviewPanel();
  const [pdfStale, setPdfStale] = useState(false);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [jumpTarget, setJumpTarget] = useState<JumpTarget | null>(null);
  const [pdfJumpTarget, setPdfJumpTarget] = useState<PdfViewerJumpTarget | null>(null);

  const activeFileRef = useRef<FileContent | null>(null);
  const contentRef = useRef("");
  const dirtyRef = useRef(false);
  const savingRef = useRef<{ path: string; content: string } | null>(null);
  const inFlightSaveRef = useRef<Promise<boolean> | null>(null);
  const agentMutatedPathsRef = useRef<Map<string, number>>(new Map());
  const loadingSequence = useRef(0);
  const watcherSequence = useRef(0);
  const projectGeneration = useRef(0);
  const buildSequence = useRef(0);
  const previewGeneration = useRef(0);
  const navigationSequence = useRef(0);
  const compileResultRef = useRef<CompileResult | null>(null);
  const activeCompilation = useRef<{ project: number; build: number } | null>(null);
  const pendingCoverSave = useRef<Promise<void> | null>(null);
  activeFileRef.current = activeFile;
  contentRef.current = content;

  const setProjectCoverUrl = useCallback((workspacePath: string, coverUrl: string): void => {
    setRecentProjects((previous) => previous.map((project) => (
      project.workspacePath === workspacePath ? { ...project, coverUrl } : project
    )));
  }, []);

  const captureProjectCover = useCallback((workspacePath: string, pdfUrl: string, compiledAt?: number): void => {
    if (typeof window.desktop.project.saveCover !== "function") return;
    const task = (async () => {
      const imageBytes = await renderPdfCover(pdfUrl);
      if (!imageBytes || imageBytes.byteLength === 0) return;
      const coverUrl = await window.desktop.project.saveCover({
        workspacePath,
        imageBytes,
        ...(compiledAt !== undefined ? { compiledAt } : {})
      });
      if (coverUrl) setProjectCoverUrl(workspacePath, coverUrl);
    })().catch(() => undefined);
    const tracked = task.finally(() => {
      if (pendingCoverSave.current === tracked) pendingCoverSave.current = null;
    });
    pendingCoverSave.current = tracked;
  }, [setProjectCoverUrl]);

  const resetPreview = useCallback(() => {
    compileResultRef.current = null;
    previewGeneration.current++;
    navigationSequence.current++;
    setCompileResult(null);
    setPdfJumpTarget(null);
    setPdfStale(false);
  }, []);

  const refreshFiles = useCallback(async (): Promise<FileEntry[]> => {
    const generation = projectGeneration.current;
    const next = await window.desktop.file.list();
    if (generation === projectGeneration.current) setFiles(next);
    return next;
  }, []);

  const refreshRecentProjects = useCallback(async (): Promise<RecentProject[]> => {
    const recent = await window.desktop.project.recent();
    setRecentProjects(recent);
    return recent;
  }, []);

  const loadFile = useCallback(async (filePath: string): Promise<FileContent> => {
    const sequence = ++loadingSequence.current;
    const loaded = await window.desktop.file.read(filePath);
    if (sequence !== loadingSequence.current) return loaded;
    setActiveFile(loaded);
    activeFileRef.current = loaded;
    setContent(loaded.content);
    contentRef.current = loaded.content;
    dirtyRef.current = false;
    setSaveState("saved");
    setError(null);
    return loaded;
  }, []);

  const save = useCallback((): Promise<boolean> => {
    const pending = inFlightSaveRef.current;
    if (!pending && (!activeFileRef.current || !dirtyRef.current)) return Promise.resolve(true);
    const generation = projectGeneration.current;
    const loadSeq = loadingSequence.current;
    const queuedPath = activeFileRef.current?.path;

    const execute = async (): Promise<boolean> => {
      if (pending) {
        const previousOk = await pending;
        if (!previousOk) return false;
      }
      if (generation !== projectGeneration.current || loadSeq !== loadingSequence.current) return false;
      const file = activeFileRef.current;
      if (!file || (queuedPath && file.path !== queuedPath)) return false;
      if (!dirtyRef.current) return true;
      const savedContent = contentRef.current;
      savingRef.current = { path: file.path, content: savedContent };
      setSaveState("saving");
      try {
        const result = await window.desktop.file.write({ path: file.path, content: savedContent, expectedModifiedAt: file.modifiedAt });
        const next = { ...file, modifiedAt: result.modifiedAt, size: result.size, content: savedContent };
        if (activeFileRef.current?.path === file.path && generation === projectGeneration.current && loadSeq === loadingSequence.current) {
          setActiveFile(next);
          activeFileRef.current = next;
          if (contentRef.current === savedContent) {
            dirtyRef.current = false;
            setSaveState("saved");
          } else {
            dirtyRef.current = true;
            setSaveState("modified");
          }
        }
        await refreshFiles();
        return true;
      } catch (caught) {
        const message = readableError(caught, "Could not save the file");
        setError(message);
        setSaveState(/changed on disk/i.test(message) ? "conflict" : "failed");
        return false;
      } finally {
        if (savingRef.current?.path === file.path && savingRef.current.content === savedContent) {
          savingRef.current = null;
        }
      }
    };

    const current = execute().finally(() => {
      if (inFlightSaveRef.current === current) inFlightSaveRef.current = null;
    });
    inFlightSaveRef.current = current;
    return current;
  }, [refreshFiles]);

  const openFile = useCallback(async (filePath: string): Promise<boolean> => {
    if (filePath === activeFileRef.current?.path) return true;
    if (dirtyRef.current && !await save()) return false;
    try {
      await loadFile(filePath);
      return true;
    } catch (caught) {
      setError(readableError(caught, "Could not open the file"));
      return false;
    }
  }, [loadFile, save]);

  const hydrateProject = useCallback(async (result: OpenProjectResult): Promise<void> => {
    const generation = ++projectGeneration.current;
    buildSequence.current++;
    activeCompilation.current = null;
    loadingSequence.current++;
    resetPreview();
    setProjectResult(result);
    setPreviewMode("ai");
    const tree = await refreshFiles();
    if (generation !== projectGeneration.current) return;
    const first = tree.find((entry) => entry.kind === "file" && entry.path === result.project.rootDocument)
      ?? tree.find((entry) => entry.kind === "file" && entry.path.toLowerCase().endsWith(".tex"))
      ?? tree.find((entry) => entry.kind === "file");
    if (first) await loadFile(first.path);
    else {
      setActiveFile(null);
      setContent("");
    }
    if (generation !== projectGeneration.current) return;
    setCompileEvent(idleCompileEvent);
    setError(null);
    const [loadedSettings, cachedBuild] = await Promise.all([
      window.desktop.settings.all(),
      typeof window.desktop.compiler.cached === "function"
        ? window.desktop.compiler.cached().catch(() => null)
        : Promise.resolve(null),
      refreshRecentProjects()
    ]);
    if (generation !== projectGeneration.current) return;
    setSettings(loadedSettings);
    if (cachedBuild?.pdfUrl) {
      compileResultRef.current = cachedBuild;
      setCompileResult(cachedBuild);
      setPdfStale(cachedBuild.stale);
      setPdfOpen(true);
      if (!cachedBuild.hasCover) {
        captureProjectCover(result.project.workspacePath, cachedBuild.pdfUrl, cachedBuild.compiledAt);
      }
    }
  }, [captureProjectCover, loadFile, refreshFiles, refreshRecentProjects, resetPreview, setPdfOpen, setPreviewMode]);

  const openProject = useCallback(async (): Promise<void> => {
    if (dirtyRef.current && !await save()) return;
    try {
      const result = await window.desktop.project.open();
      if (result) await hydrateProject(result);
    } catch (caught) {
      setError(readableError(caught, "Could not open the project folder"));
    }
  }, [hydrateProject, save]);

  const createProject = useCallback(async (name: string): Promise<boolean> => {
    if (dirtyRef.current && !await save()) return false;
    setError(null);
    try {
      const result = await window.desktop.project.create(name);
      await hydrateProject(result);
      return true;
    } catch (caught) {
      setError(readableError(caught, "Could not create the project"));
      return false;
    }
  }, [hydrateProject, save]);

  const chooseProjectsDirectory = useCallback(async (): Promise<string | null> => {
    try {
      const selected = await window.desktop.project.chooseProjectsDirectory();
      if (selected) setSettings((current) => ({ ...current, projectsDirectory: selected }));
      setError(null);
      return selected;
    } catch (caught) {
      setError(readableError(caught, "Could not change the default projects folder"));
      return null;
    }
  }, []);

  const openRecentProject = useCallback(async (workspacePath: string): Promise<boolean> => {
    if (dirtyRef.current && !await save()) return false;
    setError(null);
    try {
      const result = await window.desktop.project.openRecent(workspacePath);
      await hydrateProject(result);
      return true;
    } catch (caught) {
      setError(readableError(caught, "Could not open the recent project"));
      await refreshRecentProjects().catch(() => undefined);
      return false;
    }
  }, [hydrateProject, refreshRecentProjects, save]);

  const showProjects = useCallback(async (): Promise<void> => {
    const previousGeneration = projectGeneration.current;
    if (dirtyRef.current && !await save()) return;
    if (previousGeneration !== projectGeneration.current) return;
    const generation = ++projectGeneration.current;
    buildSequence.current++;
    activeCompilation.current = null;
    resetPreview();
    const compiling = ["starting", "running", "cancelling"].includes(compileEvent.phase);
    if (compiling) await window.desktop.compiler.cancel().catch(() => false);
    if (generation !== projectGeneration.current) return;
    loadingSequence.current += 1;
    activeFileRef.current = null;
    contentRef.current = "";
    dirtyRef.current = false;
    setProjectResult(null);
    setFiles([]);
    setActiveFile(null);
    setContent("");
    setCompileEvent(idleCompileEvent);
    setPdfOpen(false);
    setProblemsOpen(false);
    setError(null);
    if (pendingCoverSave.current) {
      await Promise.race([
        pendingCoverSave.current,
        new Promise<void>((resolve) => { setTimeout(resolve, 600); })
      ]);
    }
    await refreshRecentProjects().catch((caught: unknown) => setError(readableError(caught, "Could not refresh recent projects")));
  }, [compileEvent.phase, refreshRecentProjects, save, resetPreview, setPdfOpen]);

  const forgetRecentProject = useCallback(async (workspacePath: string): Promise<void> => {
    try {
      setRecentProjects(await window.desktop.project.forgetRecent(workspacePath));
      setError(null);
    } catch (caught) {
      setError(readableError(caught, "Could not remove the project from recents"));
    }
  }, []);

  useEffect(() => {
    const generation = projectGeneration.current;
    void Promise.all([window.desktop.settings.all(), window.desktop.project.current(), window.desktop.project.recent()]).then(async ([loadedSettings, current, recent]) => {
      if (generation !== projectGeneration.current) return;
      setSettings(loadedSettings);
      setRecentProjects(recent);
      if (current) await hydrateProject(current);
    }).catch((caught: unknown) => setError(readableError(caught, "Application startup failed")));
  }, [hydrateProject]);

  useEffect(() => window.desktop.compiler.onEvent(event => {
    const active = activeCompilation.current;
    if (active?.project === projectGeneration.current && active.build === buildSequence.current) setCompileEvent(event);
  }), []);

  useEffect(() => window.desktop.file.onChanged((event) => {
    if (!projectResult) return;
    void refreshFiles().catch(() => undefined);
    const current = activeFileRef.current;
    if (!current || (event.path && event.path !== current.path)) return;
    const generation = projectGeneration.current;
    const openSequence = loadingSequence.current;
    const sequence = ++watcherSequence.current;
    const targetPath = current.path;
    void window.desktop.file.read(targetPath).then((loaded) => {
      if (generation !== projectGeneration.current || openSequence !== loadingSequence.current || sequence !== watcherSequence.current) return;
      const active = activeFileRef.current;
      if (!active || active.path !== targetPath) return;
      // Ignore self-write watcher echoes so saving followed immediately by Undo/typing never triggers a false conflict or overwrites unsaved edits.
      if (Math.abs(loaded.modifiedAt - active.modifiedAt) <= 0.5 && loaded.content === active.content) return;
      if (savingRef.current?.path === targetPath && loaded.content === savingRef.current.content) return;
      const agentMutatedAt = agentMutatedPathsRef.current.get(targetPath);
      const isRecentAgentMutation = agentMutatedAt !== undefined && Date.now() - agentMutatedAt < 3000;
      if (dirtyRef.current && !isRecentAgentMutation) {
        setSaveState("conflict");
        setError("The active file changed on disk. Your unsaved editor content was preserved.");
        return;
      }
      setActiveFile(loaded);
      activeFileRef.current = loaded;
      setContent(loaded.content);
      contentRef.current = loaded.content;
      dirtyRef.current = false;
      setSaveState("saved");
      setError(null);
    }).catch(() => undefined);
  }), [projectResult, refreshFiles]);

  useEffect(() => {
    const aiApi = window.desktop.ai;
    if (!aiApi?.onEvent) return undefined;
    return aiApi.onEvent((event) => {
      if (!projectResult) return;
      const generation = projectGeneration.current;
      const now = Date.now();

      if (event.type === "file-mutated") {
        const { mutation, projectConfig } = event;
        agentMutatedPathsRef.current.set(mutation.path, now);
        if (mutation.oldPath) agentMutatedPathsRef.current.set(mutation.oldPath, now);
        void refreshFiles().catch(() => undefined);
        setPdfStale(Boolean(compileResultRef.current?.pdfUrl));

        if (projectConfig?.compilerEngine) {
          setSettings((previous) => ({ ...previous, compilerEngine: projectConfig.compilerEngine! }));
        }
        if (projectConfig?.rootDocument !== undefined || mutation.kind === "renamed" || mutation.kind === "deleted") {
          void window.desktop.project.current().then((current) => {
            if (current && generation === projectGeneration.current) setProjectResult(current);
          }).catch(() => undefined);
        }

        const current = activeFileRef.current;
        if (mutation.kind === "modified" || mutation.kind === "created") {
          if (current && current.path === mutation.path) {
            if (typeof mutation.content === "string") {
              const updated: FileContent = {
                path: current.path,
                content: mutation.content,
                modifiedAt: mutation.modifiedAt ?? current.modifiedAt,
                size: mutation.size ?? mutation.content.length
              };
              setActiveFile(updated);
              activeFileRef.current = updated;
              setContent(updated.content);
              contentRef.current = updated.content;
              dirtyRef.current = false;
              setSaveState("saved");
              setError(null);
            } else {
              void loadFile(mutation.path).catch(() => undefined);
            }
          }
        } else if (mutation.kind === "renamed" && mutation.oldPath) {
          if (current && isSameOrDescendant(current.path, mutation.oldPath)) {
            const nextPath = remapDescendantPath(current.path, mutation.oldPath, mutation.path);
            if (EDITABLE_FILE_PATTERN.test(nextPath)) {
              void loadFile(nextPath).catch(() => undefined);
            } else {
              loadingSequence.current += 1;
              activeFileRef.current = null;
              contentRef.current = "";
              dirtyRef.current = false;
              setActiveFile(null);
              setContent("");
              setSaveState("saved");
            }
          }
        } else if (mutation.kind === "deleted") {
          if (current && isSameOrDescendant(current.path, mutation.path)) {
            loadingSequence.current += 1;
            activeFileRef.current = null;
            contentRef.current = "";
            dirtyRef.current = false;
            setActiveFile(null);
            setContent("");
            setSaveState("saved");
          }
        }
        return;
      }

      if (event.type === "compile-completed") {
        // Keep the user in the AI panel during self-fix loops; update PDF/diagnostics silently in the background.
        const { result } = event;
        const next = preserveLastPdf(compileResultRef.current, result);
        if (next.pdfUrl !== compileResultRef.current?.pdfUrl) {
          previewGeneration.current++;
          navigationSequence.current++;
          setPdfJumpTarget(null);
        }
        compileResultRef.current = next;
        setCompileResult(next);
        setPdfStale(Boolean(next.pdfUrl && (!result.pdfUrl || dirtyRef.current)));
        setCompileEvent({
          phase: result.cancelled ? "cancelled" : result.success ? "success" : "failed",
          message: result.cancelled
            ? "Compilation cancelled"
            : result.success
              ? "PDF updated"
              : result.pdfUrl
                ? "PDF updated with errors"
                : "Compilation failed",
          elapsed: result.duration
        });
        if (result.pdfUrl && !result.cancelled) {
          captureProjectCover(projectResult.project.workspacePath, result.pdfUrl, result.compiledAt);
        }
        return;
      }

      if (event.type === "checkpoint-reverted") {
        const { result } = event;
        for (const p of result.restoredPaths) agentMutatedPathsRef.current.set(p, now);
        for (const p of result.removedPaths) agentMutatedPathsRef.current.set(p, now);
        void refreshFiles().catch(() => undefined);
        setPdfStale(Boolean(compileResultRef.current?.pdfUrl));

        if (result.compilerEngine) {
          setSettings((previous) => ({ ...previous, compilerEngine: result.compilerEngine! }));
        }
        void window.desktop.project.current().then((current) => {
          if (current && generation === projectGeneration.current) setProjectResult(current);
        }).catch(() => undefined);

        const current = activeFileRef.current;
        if (current) {
          const activeWasRemoved = result.removedPaths.some((removed) => isSameOrDescendant(current.path, removed));
          if (activeWasRemoved) {
            if (result.rootDocument && result.rootDocument !== current.path && EDITABLE_FILE_PATTERN.test(result.rootDocument)) {
              void loadFile(result.rootDocument).catch(() => {
                if (generation !== projectGeneration.current) return;
                loadingSequence.current += 1;
                activeFileRef.current = null;
                contentRef.current = "";
                dirtyRef.current = false;
                setActiveFile(null);
                setContent("");
                setSaveState("saved");
              });
            } else {
              loadingSequence.current += 1;
              activeFileRef.current = null;
              contentRef.current = "";
              dirtyRef.current = false;
              setActiveFile(null);
              setContent("");
              setSaveState("saved");
            }
          } else if (result.restoredPaths.includes(current.path)) {
            void loadFile(current.path).catch(() => undefined);
          }
        }
      }
    });
  }, [captureProjectCover, loadFile, projectResult, refreshFiles]);

  const changeContent = useCallback((value: string): void => {
    setContent(value);
    contentRef.current = value;
    dirtyRef.current = true;
    setSaveState("modified");
    setPdfStale(Boolean(compileResult?.pdfUrl));
    setError(null);
  }, [compileResult?.pdfUrl]);

  const compile = useCallback(async (): Promise<void> => {
    if (!projectResult?.project.rootDocument) {
      setError("Right-click a .tex file in the project tree and select Set as Main Document before compiling.");
      return;
    }
    const generation = projectGeneration.current;
    const build = ++buildSequence.current;
    if (!await save() || generation !== projectGeneration.current || build !== buildSequence.current) return;
    const compilation = { project: generation, build };
    activeCompilation.current = compilation;
    setPdfOpen(true);
    setError(null);
    try {
      const result = await window.desktop.compiler.build({
        engine: settings.compilerEngine,
        rootDocument: projectResult.project.rootDocument
      });
      if (generation !== projectGeneration.current || build !== buildSequence.current) return;
      const next = preserveLastPdf(compileResultRef.current, result);
      if (next.pdfUrl !== compileResultRef.current?.pdfUrl) {
        previewGeneration.current++;
        navigationSequence.current++;
        setPdfJumpTarget(null);
      }
      compileResultRef.current = next;
      setCompileResult(next);
      setPdfStale(Boolean(next.pdfUrl && (!result.pdfUrl || dirtyRef.current)));
      setProblemsOpen(result.errors.length > 0 || result.warnings.length > 0);
      if (result.pdfUrl) {
        captureProjectCover(projectResult.project.workspacePath, result.pdfUrl, result.compiledAt);
      }
    } catch (caught) {
      if (generation !== projectGeneration.current || build !== buildSequence.current) return;
      const message = readableError(caught, "Compilation could not start");
      setError(message);
      setCompileEvent({ phase: "failed", message });
    } finally { if (activeCompilation.current === compilation) activeCompilation.current = null; }
  }, [captureProjectCover, projectResult, save, setPdfOpen, settings.compilerEngine]);

  const cancelCompile = useCallback(async (): Promise<void> => {
    try { await window.desktop.compiler.cancel(); }
    catch (caught) { setError(readableError(caught, "Could not cancel compilation")); }
  }, []);

  const setRoot = useCallback(async (rootDocument: string): Promise<void> => {
    const generation = projectGeneration.current;
    setError(null);
    try {
      const project = await window.desktop.project.setRoot(rootDocument);
      if (generation !== projectGeneration.current) return;
      setProjectResult((current) => current?.project.workspacePath === project.workspacePath ? { ...current, project } : current);
    } catch (caught) {
      if (generation === projectGeneration.current) setError(readableError(caught, "Could not set the main document"));
    }
  }, []);

  const createFile = useCallback(async (filePath: string): Promise<string | null> => {
    setError(null);
    try {
      const created = await window.desktop.file.create(filePath);
      await refreshFiles();
      if (EDITABLE_FILE_PATTERN.test(created.path)) await loadFile(created.path);
      return created.path;
    } catch (caught) {
      setError(readableError(caught, "Could not create the file"));
      return null;
    }
  }, [loadFile, refreshFiles]);

  const createDirectory = useCallback(async (directoryPath: string): Promise<string | null> => {
    setError(null);
    try {
      const result = await window.desktop.file.createDirectory(directoryPath);
      await refreshFiles();
      return result.paths[0] ?? null;
    } catch (caught) {
      setError(readableError(caught, "Could not create the folder"));
      return null;
    }
  }, [refreshFiles]);

  const movePath = useCallback(async (sourcePath: string, targetPath: string): Promise<string | null> => {
    const currentFile = activeFileRef.current;
    const movesActiveFile = Boolean(currentFile && isSameOrDescendant(currentFile.path, sourcePath));
    if (movesActiveFile && dirtyRef.current && !await save()) return null;
    setError(null);
    try {
      const result = await window.desktop.file.move({ sourcePath, targetPath });
      const movedPath = result.paths[0] ?? targetPath;
      const [currentProject] = await Promise.all([window.desktop.project.current(), refreshFiles()]);
      if (currentProject) setProjectResult(currentProject);
      if (currentFile && movesActiveFile) {
        const nextActivePath = remapDescendantPath(currentFile.path, sourcePath, movedPath);
        if (EDITABLE_FILE_PATTERN.test(nextActivePath)) await loadFile(nextActivePath);
        else {
          loadingSequence.current += 1;
          activeFileRef.current = null;
          contentRef.current = "";
          dirtyRef.current = false;
          setActiveFile(null);
          setContent("");
          setSaveState("saved");
        }
      }
      return movedPath;
    } catch (caught) {
      setError(readableError(caught, "Could not move or rename the item"));
      return null;
    }
  }, [loadFile, refreshFiles, save]);

  const removePath = useCallback(async (relativePath: string): Promise<boolean> => {
    const currentFile = activeFileRef.current;
    const removesActiveFile = Boolean(currentFile && isSameOrDescendant(currentFile.path, relativePath));
    setError(null);
    try {
      await window.desktop.file.remove(relativePath);
      if (removesActiveFile) {
        loadingSequence.current += 1;
        activeFileRef.current = null;
        contentRef.current = "";
        dirtyRef.current = false;
        setActiveFile(null);
        setContent("");
        setSaveState("saved");
      }
      const [currentProject] = await Promise.all([window.desktop.project.current(), refreshFiles()]);
      if (currentProject) setProjectResult(currentProject);
      return true;
    } catch (caught) {
      setError(readableError(caught, "Could not delete the item"));
      return false;
    }
  }, [refreshFiles]);

  const importFiles = useCallback(async (destinationDirectory: string): Promise<string[]> => {
    setError(null);
    try {
      const result = await window.desktop.file.importFiles(destinationDirectory);
      if (result.paths.length > 0) await refreshFiles();
      return result.paths;
    } catch (caught) {
      setError(readableError(caught, "Could not add the selected files"));
      return [];
    }
  }, [refreshFiles]);

  const importFolder = useCallback(async (destinationDirectory: string): Promise<string[]> => {
    setError(null);
    try {
      const result = await window.desktop.file.importFolder(destinationDirectory);
      if (result.paths.length > 0) await refreshFiles();
      return result.paths;
    } catch (caught) {
      setError(readableError(caught, "Could not add the selected folder"));
      return [];
    }
  }, [refreshFiles]);

  const importDropped = useCallback(async (droppedFiles: File[], destinationDirectory: string): Promise<string[]> => {
    setError(null);
    try {
      const sourcePaths = [...new Set(droppedFiles.map((file) => window.desktop.file.pathForDroppedFile(file)).filter(Boolean))];
      if (sourcePaths.length === 0) return [];
      const result = await window.desktop.file.importDropped(sourcePaths, destinationDirectory);
      if (result.paths.length > 0) await refreshFiles();
      return result.paths;
    } catch (caught) {
      setError(readableError(caught, "Could not add the dropped files or folders"));
      return [];
    }
  }, [refreshFiles]);

  const setEngine = useCallback(async (engine: LatexEngine): Promise<void> => {
    try {
      const saved = await window.desktop.settings.set("compilerEngine", engine);
      setSettings((previous) => ({ ...previous, compilerEngine: saved.compilerEngine }));
    }
    catch (caught) { setError(readableError(caught, "Could not save compiler settings")); }
  }, []);

  const resizePanel = useCallback((key: "explorerWidth" | "pdfWidth" | "problemsHeight", value: number, persist: boolean): void => {
    setSettings((previous) => ({ ...previous, [key]: value }));
    if (persist) {
      // Persist only at the end of a gesture; late replies must not undo a newer drag.
      void window.desktop.settings.set(key, value).catch((caught: unknown) => {
        setError(readableError(caught, "Could not save panel sizes"));
      });
    }
  }, []);

  const selectDiagnostic = useCallback(async (diagnostic: Diagnostic): Promise<void> => {
    if (!diagnostic.file || !diagnostic.line) return;
    const match = files.find((entry) => entry.kind === "file" && entry.path === diagnostic.file)
      ?? files.find((entry) => entry.kind === "file" && (diagnostic.file?.endsWith(`/${entry.path}`) || entry.path.endsWith(`/${diagnostic.file}`)))
      ?? files.find((entry) => entry.kind === "file" && entry.path.split("/").pop() === diagnostic.file?.split("/").pop());
    if (!match || !await openFile(match.path)) return;
    setJumpTarget({ path: match.path, line: diagnostic.line, ...(diagnostic.column ? { column: diagnostic.column } : {}), nonce: Date.now() });
  }, [files, openFile]);

  const openFileAtLine = useCallback(async (filePath: string, line?: number): Promise<void> => {
    if (!await openFile(filePath)) return;
    if (line !== undefined && line >= 1) {
      setJumpTarget({ path: filePath, line, nonce: Date.now() });
    }
  }, [openFile]);

  const syncToPdf = useCallback(async (line?: number, column?: number, file?: string): Promise<void> => {
    const activePath = activeFileRef.current?.path;
    if (!activePath) {
      setError("Open a LaTeX source file to jump to PDF");
      return;
    }
    const pdfUrl = compileResultRef.current?.pdfUrl;
    if (!pdfUrl) { setError("Compile the document before jumping to PDF"); return; }
    const generation = projectGeneration.current, preview = previewGeneration.current;
    const navigation = ++navigationSequence.current;
    const targetLine = line ?? 1;
    try {
      const result = await window.desktop.synctex.forward({
        pdfUrl,
        file: file ?? activePath,
        line: targetLine,
        ...(column !== undefined ? { column } : {})
      });
      if (generation !== projectGeneration.current || preview !== previewGeneration.current || navigation !== navigationSequence.current || pdfUrl !== compileResultRef.current?.pdfUrl || activePath !== activeFileRef.current?.path) return;
      if (result.available && result.page && result.x !== undefined && result.y !== undefined) {
        setPdfOpen(true);
        setPdfJumpTarget({
          page: result.page,
          x: result.x,
          y: result.y,
          nonce: navigation
        });
      } else if (result.reason) {
        setError(result.reason);
      }
    } catch (caught) {
      if (generation !== projectGeneration.current || preview !== previewGeneration.current || navigation !== navigationSequence.current) return;
      setError(readableError(caught, "Could not jump to PDF"));
    }
  }, []);

  const syncFromPdf = useCallback(async (input: SyncTeXInverseInput): Promise<void> => {
    const pdfUrl = compileResultRef.current?.pdfUrl;
    if (!pdfUrl) { setError("Compile the document before jumping to source"); return; }
    const generation = projectGeneration.current, preview = previewGeneration.current;
    const navigation = ++navigationSequence.current;
    try {
      const result = await window.desktop.synctex.inverse({ ...input, pdfUrl });
      if (generation !== projectGeneration.current || preview !== previewGeneration.current || navigation !== navigationSequence.current || pdfUrl !== compileResultRef.current?.pdfUrl) return;
      if (result.available && result.file && result.line) {
        const targetPath = result.file;
        const match = files.find((entry) => entry.kind === "file" && entry.path === targetPath)
          ?? files.find((entry) => entry.kind === "file" && (targetPath.endsWith(`/${entry.path}`) || entry.path.endsWith(`/${targetPath}`)))
          ?? files.find((entry) => entry.kind === "file" && entry.path.split("/").pop() === targetPath.split("/").pop());
        const fileToOpen = match?.path ?? targetPath;
        if (fileToOpen !== activeFileRef.current?.path) {
          const opened = await openFile(fileToOpen);
          if (!opened || generation !== projectGeneration.current || preview !== previewGeneration.current || navigation !== navigationSequence.current) return;
        }
        setJumpTarget({
          path: fileToOpen,
          line: result.line,
          ...(result.column !== undefined ? { column: result.column } : {}),
          nonce: Date.now()
        });
      } else if (result.reason) {
        setError(result.reason);
      }
    } catch (caught) {
      if (generation !== projectGeneration.current || preview !== previewGeneration.current || navigation !== navigationSequence.current) return;
      setError(readableError(caught, "Could not jump to source"));
    }
  }, [files, openFile]);

  const diagnostics = useMemo(() => compileResult ? [...compileResult.errors, ...compileResult.warnings] : [], [compileResult]);

  return {
    projectResult,
    recentProjects,
    files,
    activeFile,
    content,
    saveState,
    compileEvent,
    compileResult,
    diagnostics,
    settings,
    pdfOpen,
    previewMode,
    setPreviewMode,
    pdfStale,
    problemsOpen,
    error,
    jumpTarget,
    pdfJumpTarget,
    openProject,
    createProject,
    chooseProjectsDirectory,
    openRecentProject,
    forgetRecentProject,
    showProjects,
    openFile,
    openFileAtLine,
    createFile,
    createDirectory,
    movePath,
    removePath,
    importFiles,
    importFolder,
    importDropped,
    save,
    changeContent,
    compile,
    cancelCompile,
    setRoot,
    setEngine,
    resizePanel,
    selectDiagnostic,
    syncToPdf,
    syncFromPdf,
    setPdfJumpTarget,
    setPdfOpen,
    setProblemsOpen,
    setProjectCoverUrl,
    clearError: () => setError(null)
  };
}
