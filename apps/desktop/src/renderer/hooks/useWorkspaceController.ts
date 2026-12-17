import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AppSettings,
  CompileEvent,
  CompileResult,
  Diagnostic,
  EditorSyncSnapshot,
  FileChangeItem,
  FileContent,
  FileEntry,
  ImageFileContent,
  LatexEngine,
  OpenProjectResult,
  RecentProject,
  SyncTeXInverseInput
} from "@easy-latex/shared-types";
import { EDITABLE_FILE_PATTERN, isImageFilePath } from "../../shared/constants/files";
import type { SaveState } from "../components/SaveStatus";
import { preserveLastPdf } from "../features/compile/preserveCompileResult";
import type { PdfViewerJumpTarget } from "../features/pdf/PdfViewer";
import { renderPdfCover } from "../features/pdf/renderPdfCover";
import { usePreviewPanel } from "./usePreviewPanel";

export const AUTO_SAVE_DELAY_MS = 1000;
export const AUTO_COMPILE_DELAY_MS = 1200;

const idleCompileEvent: CompileEvent = { phase: "idle", message: "Ready to compile" };
const defaultSettings: AppSettings = {
  compilerEngine: "pdflatex",
  autoCompile: false,
  projectsDirectory: "",
  explorerWidth: 232,
  pdfWidth: 520,
  problemsHeight: 220,
  recentProjects: [],
  collaborationApiUrl: ''
};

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

function isPreviewInput(path: string): boolean {
  return EDITABLE_FILE_PATTERN.test(path) || isImageFilePath(path);
}

function matchesCompiledVersion(inputs: FileEntry[] | null, file: FileContent | ImageFileContent): boolean {
  const entry = inputs?.find(item => item.path === file.path);
  return !!entry && entry.modifiedAt === file.modifiedAt && entry.size === file.size;
}

// Watcher batches can arrive after a build has already included those writes.
// The open file is checked separately against its actual contents.
function otherInputsChanged(changes: FileChangeItem[], activePath: string | undefined,
  compiled: FileEntry[] | null, current: FileEntry[] | null): boolean {
  const rescan = changes.some(change => change.kind === "rescan" || change.kind === "dir-deleted");
  const paths = new Set(changes.flatMap(({ path }) => path && path !== activePath && isPreviewInput(path) ? [path] : []));
  if (!rescan && !paths.size) return false;
  if (!compiled || !current) return true;
  const index = (files: FileEntry[]) => new Map(files.filter(file =>
    file.kind === "file" && file.path !== activePath && isPreviewInput(file.path)
  ).map(file => [file.path, file]));
  const before = index(compiled), after = index(current);
  if (rescan) {
    for (const path of before.keys()) paths.add(path);
    for (const path of after.keys()) paths.add(path);
  }
  for (const path of paths) {
    const old = before.get(path), next = after.get(path);
    if (!old && !next) {
      if (changes.some(change => change.path === path && change.kind !== "deleted")) return true;
    } else if (!old || !next || old.modifiedAt !== next.modifiedAt || old.size !== next.size) return true;
  }
  return false;
}

export interface JumpTarget {
  path: string;
  line: number;
  column?: number;
  nonce: number;
}

export interface FileConflictState {
  path: string;
  diskContent: string;
  diskModifiedAt: number;
  diskSize: number;
  editorContent: string;
}

export interface EditorMetaSyncInput {
  cursorLine?: number | undefined;
  cursorColumn?: number | undefined;
  selection?: EditorSyncSnapshot["selection"] | null | undefined;
  pdfCurrentPage?: number | undefined;
  pdfPageCount?: number | undefined;
}

export function useWorkspaceController() {
  const [projectResult, setProjectResult] = useState<OpenProjectResult | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [activeFile, setActiveFile] = useState<FileContent | null>(null);
  const [activeImage, setActiveImage] = useState<ImageFileContent | null>(null);
  const [content, setContent] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [fileConflict, setFileConflict] = useState<FileConflictState | null>(null);
  const [editorMeta, setEditorMeta] = useState<EditorMetaSyncInput>({});
  const [compileEvent, setCompileEvent] = useState<CompileEvent>(idleCompileEvent);
  const [compileResult, setCompileResult] = useState<CompileResult | null>(null);
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const { pdfOpen, setPdfOpen, previewMode, setPreviewMode } = usePreviewPanel();
  const [pdfStale, setPdfStale] = useState(false);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [jumpTarget, setJumpTarget] = useState<JumpTarget | null>(null);
  const [pdfJumpTarget, setPdfJumpTarget] = useState<PdfViewerJumpTarget | null>(null);

  const projectResultRef = useRef<OpenProjectResult | null>(null);
  const fileConflictRef = useRef<FileConflictState | null>(null);
  const pdfStaleRef = useRef(false);
  const compilerEngineRef = useRef<LatexEngine>(defaultSettings.compilerEngine);
  const autoCompileRef = useRef(false);
  const autoCompileTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingAutoCompileRef = useRef(false);
  const compileRef = useRef<(options?: { automatic?: boolean }) => Promise<void>>(() => Promise.resolve());
  const activeFileRef = useRef<FileContent | null>(null);
  const activeImageRef = useRef<ImageFileContent | null>(null);
  const contentRef = useRef("");
  const dirtyRef = useRef(false);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
  const latestFiles = useRef<FileEntry[]>([]);
  const compiledFiles = useRef<Promise<FileEntry[] | null> | null>(null);
  const activeCompilation = useRef<{ project: number; build: number } | null>(null);
  const pendingCoverSave = useRef<Promise<void> | null>(null);
  projectResultRef.current = projectResult;
  fileConflictRef.current = fileConflict;
  pdfStaleRef.current = pdfStale;
  compilerEngineRef.current = settings.compilerEngine;
  autoCompileRef.current = Boolean(settings.autoCompile);
  activeFileRef.current = activeFile;
  activeImageRef.current = activeImage;
  contentRef.current = content;

  const clearAutoCompileTimer = useCallback((): void => {
    if (autoCompileTimerRef.current !== null) {
      clearTimeout(autoCompileTimerRef.current);
      autoCompileTimerRef.current = null;
    }
  }, []);

  const scheduleAutoCompile = useCallback((delayMs = AUTO_COMPILE_DELAY_MS): void => {
    if (!autoCompileRef.current) return;
    if (!projectResultRef.current?.project.rootDocument) return;
    if (fileConflictRef.current) return;
    if (activeCompilation.current) {
      pendingAutoCompileRef.current = true;
      return;
    }
    clearAutoCompileTimer();
    const generation = projectGeneration.current;
    autoCompileTimerRef.current = setTimeout(() => {
      autoCompileTimerRef.current = null;
      if (!autoCompileRef.current) return;
      if (generation !== projectGeneration.current) return;
      if (!projectResultRef.current?.project.rootDocument) return;
      if (fileConflictRef.current) return;
      if (activeCompilation.current) {
        pendingAutoCompileRef.current = true;
        return;
      }
      void compileRef.current({ automatic: true });
    }, delayMs);
  }, [clearAutoCompileTimer]);

  useEffect(() => () => clearAutoCompileTimer(), [clearAutoCompileTimer]);

  useEffect(() => {
    if (!settings.autoCompile) {
      clearAutoCompileTimer();
      pendingAutoCompileRef.current = false;
    }
  }, [clearAutoCompileTimer, settings.autoCompile]);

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
    compiledFiles.current = null;
    previewGeneration.current++;
    navigationSequence.current++;
    setCompileResult(null);
    setPdfJumpTarget(null);
    setPdfStale(false);
  }, []);

  const refreshFiles = useCallback(async (): Promise<FileEntry[]> => {
    const generation = projectGeneration.current;
    const next = await window.desktop.file.list();
    if (generation === projectGeneration.current) {
      latestFiles.current = next;
      setFiles(next);
    }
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
    setActiveImage(null);
    activeImageRef.current = null;
    setActiveFile(loaded);
    activeFileRef.current = loaded;
    setContent(loaded.content);
    contentRef.current = loaded.content;
    dirtyRef.current = false;
    setFileConflict(null);
    setSaveState("saved");
    setError(null);
    return loaded;
  }, []);

  const loadImage = useCallback(async (filePath: string): Promise<ImageFileContent> => {
    const sequence = ++loadingSequence.current;
    const loaded = await window.desktop.file.readImage(filePath);
    if (sequence !== loadingSequence.current) return loaded;
    setActiveFile(null);
    activeFileRef.current = null;
    setContent("");
    contentRef.current = "";
    dirtyRef.current = false;
    setFileConflict(null);
    setSaveState("saved");
    setActiveImage(loaded);
    activeImageRef.current = loaded;
    setError(null);
    return loaded;
  }, []);

  const clearAutoSaveTimer = useCallback(() => {
    if (autoSaveTimerRef.current !== null) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearAutoSaveTimer, [clearAutoSaveTimer]);

  const save = useCallback((options?: { triggerAutoCompile?: boolean }): Promise<boolean> => {
    clearAutoSaveTimer();
    const shouldTriggerAutoCompile = Boolean(options?.triggerAutoCompile);
    const pending = inFlightSaveRef.current;
    if (!pending && (!activeFileRef.current || !dirtyRef.current)) {
      if (shouldTriggerAutoCompile && autoCompileRef.current && (pdfStaleRef.current || !compileResultRef.current?.pdfUrl)) {
        scheduleAutoCompile(0);
      }
      return Promise.resolve(true);
    }
    const generation = projectGeneration.current;
    const loadSeq = loadingSequence.current;
    const queuedPath = activeFileRef.current?.path;

    const execute = async (): Promise<boolean> => {
      if (pending) {
        const previousOk = await pending;
        if (!previousOk) return false;
      }
      if (generation !== projectGeneration.current || loadSeq !== loadingSequence.current || fileConflictRef.current) return false;
      const file = activeFileRef.current;
      if (!file || (queuedPath && file.path !== queuedPath)) return false;
      if (!dirtyRef.current) {
        if (shouldTriggerAutoCompile && autoCompileRef.current && (pdfStaleRef.current || !compileResultRef.current?.pdfUrl)) {
          scheduleAutoCompile(0);
        }
        return true;
      }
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
        if (shouldTriggerAutoCompile && autoCompileRef.current) {
          scheduleAutoCompile(0);
        }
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
  }, [clearAutoSaveTimer, refreshFiles, scheduleAutoCompile]);

  const scheduleAutoSave = useCallback(() => {
    clearAutoSaveTimer();
    if (!activeFileRef.current || fileConflictRef.current) return;
    const generation = projectGeneration.current;
    const loadSeq = loadingSequence.current;
    autoSaveTimerRef.current = setTimeout(() => {
      autoSaveTimerRef.current = null;
      if (generation !== projectGeneration.current || loadSeq !== loadingSequence.current) return;
      if (dirtyRef.current && !fileConflictRef.current) void save();
    }, AUTO_SAVE_DELAY_MS);
  }, [clearAutoSaveTimer, save]);

  const openFile = useCallback(async (filePath: string): Promise<boolean> => {
    if (filePath === activeFileRef.current?.path || filePath === activeImageRef.current?.path) return true;
    if (dirtyRef.current && !await save()) return false;
    try {
      if (isImageFilePath(filePath)) await loadImage(filePath);
      else await loadFile(filePath);
      return true;
    } catch (caught) {
      setError(readableError(caught, "Could not open the file"));
      return false;
    }
  }, [loadFile, loadImage, save]);

  const hydrateProject = useCallback(async (result: OpenProjectResult): Promise<void> => {
    clearAutoCompileTimer();
    pendingAutoCompileRef.current = false;
    const generation = ++projectGeneration.current;
    buildSequence.current++;
    activeCompilation.current = null;
    loadingSequence.current++;
    activeImageRef.current = null;
    setActiveImage(null);
    resetPreview();
    projectResultRef.current = result;
    setProjectResult(result);
    setPreviewMode("ai");
    const tree = await refreshFiles();
    if (generation !== projectGeneration.current) return;
    const first = tree.find((entry) => entry.kind === "file" && entry.path === result.project.rootDocument)
      ?? tree.find((entry) => entry.kind === "file" && entry.path.toLowerCase().endsWith(".tex"))
      ?? tree.find((entry) => entry.kind === "file" && EDITABLE_FILE_PATTERN.test(entry.path))
      ?? tree.find((entry) => entry.kind === "file" && isImageFilePath(entry.path));
    if (first) {
      if (isImageFilePath(first.path)) await loadImage(first.path);
      else await loadFile(first.path);
    } else {
      setActiveFile(null);
      activeFileRef.current = null;
      setActiveImage(null);
      activeImageRef.current = null;
      setContent("");
      contentRef.current = "";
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
    compilerEngineRef.current = loadedSettings.compilerEngine;
    autoCompileRef.current = Boolean(loadedSettings.autoCompile);
    setSettings(loadedSettings);
    if (cachedBuild?.pdfUrl) {
      compiledFiles.current = Promise.resolve(tree);
      compileResultRef.current = cachedBuild;
      setCompileResult(cachedBuild);
      setPdfStale(cachedBuild.stale);
      pdfStaleRef.current = cachedBuild.stale;
      setPdfOpen(true);
      if (!cachedBuild.hasCover) {
        captureProjectCover(result.project.workspacePath, cachedBuild.pdfUrl, cachedBuild.compiledAt);
      }
    }
    if (loadedSettings.autoCompile && result.project.rootDocument && (!cachedBuild?.pdfUrl || cachedBuild.stale)) {
      scheduleAutoCompile(0);
    }
  }, [captureProjectCover, clearAutoCompileTimer, loadFile, loadImage, refreshFiles, refreshRecentProjects, resetPreview, scheduleAutoCompile, setPdfOpen, setPreviewMode]);

  const openProject = useCallback(async (): Promise<void> => {
    if (dirtyRef.current && !await save()) return;
    try {
      const result = await window.desktop.project.open();
      if (result) await hydrateProject(result);
    } catch (caught) {
      setError(readableError(caught, "Could not open the project folder"));
    }
  }, [hydrateProject, save]);

  const createProject = useCallback(async (name: string, templateId?: string): Promise<boolean> => {
    if (dirtyRef.current && !await save()) return false;
    setError(null);
    try {
      const result = await window.desktop.project.create(name, templateId);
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
    clearAutoCompileTimer();
    pendingAutoCompileRef.current = false;
    const generation = ++projectGeneration.current;
    buildSequence.current++;
    activeCompilation.current = null;
    resetPreview();
    const compiling = ["starting", "running", "cancelling"].includes(compileEvent.phase);
    if (compiling) await window.desktop.compiler.cancel().catch(() => false);
    if (generation !== projectGeneration.current) return;
    loadingSequence.current += 1;
    activeFileRef.current = null;
    activeImageRef.current = null;
    contentRef.current = "";
    dirtyRef.current = false;
    setProjectResult(null);
    setFiles([]);
    setActiveFile(null);
    setActiveImage(null);
    setContent("");
    setFileConflict(null);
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
  }, [clearAutoCompileTimer, compileEvent.phase, refreshRecentProjects, save, resetPreview, setPdfOpen]);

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

  useEffect(() => {
    const onSettingsChanged = window.desktop.settings?.onChanged;
    if (typeof onSettingsChanged !== "function") return undefined;
    return onSettingsChanged((nextSettings) => {
      compilerEngineRef.current = nextSettings.compilerEngine;
      autoCompileRef.current = Boolean(nextSettings.autoCompile);
      setSettings(nextSettings);
    });
  }, []);

  useEffect(() => window.desktop.file.onChanged((event) => {
    if (!projectResult) return;
    const filesOnDisk = refreshFiles().catch(() => null);

    const changes = event.changes && event.changes.length > 0
      ? event.changes
      : [{ kind: event.kind, ...(event.path ? { path: event.path } : {}) }];

    const generation = projectGeneration.current;
    const preview = compileResultRef.current;
    const invalidate = (autoCompile = true) => {
      if (generation !== projectGeneration.current || preview !== compileResultRef.current) return;
      if (preview?.pdfUrl) setPdfStale(true);
      if (autoCompile && event.source !== "agent") scheduleAutoCompile(AUTO_COMPILE_DELAY_MS);
    };
    const current = activeFileRef.current;
    const currentImage = activeImageRef.current;
    const activePath = current?.path ?? currentImage?.path;
    void Promise.all([compiledFiles.current, filesOnDisk]).then(([before, after]) => {
      if (otherInputsChanged(changes, activePath, before, after)) invalidate();
    });
    if (currentImage) {
      const imageDeleted = changes.some((item) =>
        (item.kind === "deleted" || item.kind === "dir-deleted") && item.path && isSameOrDescendant(currentImage.path, item.path)
      );
      if (imageDeleted) {
        loadingSequence.current += 1;
        activeImageRef.current = null;
        setActiveImage(null);
        invalidate();
        return;
      }

      const imageTouched = changes.some((item) =>
        item.kind === "rescan" || !item.path || item.path === currentImage.path
      );
      if (!imageTouched) return;

      const openSequence = loadingSequence.current;
      const sequence = ++watcherSequence.current;
      const targetPath = currentImage.path;
      void Promise.all([window.desktop.file.readImage(targetPath), compiledFiles.current]).then(([loaded, inputs]) => {
        if (generation !== projectGeneration.current || openSequence !== loadingSequence.current || sequence !== watcherSequence.current) return;
        const active = activeImageRef.current;
        if (!active || active.path !== targetPath) return;
        if (loaded.dataUrl === active.dataUrl) return;
        setActiveImage(loaded);
        activeImageRef.current = loaded;
        setError(null);
        if (active.modifiedAt === loaded.modifiedAt || !matchesCompiledVersion(inputs, loaded)) invalidate();
      }).catch(() => invalidate(false));
      return;
    }

    if (!current) return;

    const activeDeleted = changes.some((item) =>
      (item.kind === "deleted" || item.kind === "dir-deleted") && item.path && isSameOrDescendant(current.path, item.path)
    );
    if (activeDeleted) {
      clearAutoSaveTimer();
      invalidate(!dirtyRef.current);
      if (dirtyRef.current) {
        setSaveState("conflict");
        setError("The active file was removed on disk. Your unsaved editor content was preserved.");
      } else {
        loadingSequence.current += 1;
        activeFileRef.current = null;
        contentRef.current = "";
        dirtyRef.current = false;
        setActiveFile(null);
        setContent("");
        fileConflictRef.current = null;
        setFileConflict(null);
        setSaveState("saved");
      }
      return;
    }

    const activeTouched = changes.some((item) =>
      item.kind === "rescan" || !item.path || item.path === current.path
    );
    if (!activeTouched) return;

    const openSequence = loadingSequence.current;
    const sequence = ++watcherSequence.current;
    const targetPath = current.path;
    void Promise.all([window.desktop.file.read(targetPath), compiledFiles.current]).then(([loaded, inputs]) => {
      if (generation !== projectGeneration.current || openSequence !== loadingSequence.current || sequence !== watcherSequence.current) return;
      const active = activeFileRef.current;
      if (!active || active.path !== targetPath) return;
      // Ignore self-write watcher echoes so saving followed immediately by Undo/typing never triggers a false conflict or overwrites unsaved edits.
      if (savingRef.current?.path === targetPath && loaded.content === savingRef.current.content) return;
      if (loaded.content === active.content) {
        // A timestamp-only touch still changes the version expected by the next save.
        if (loaded.modifiedAt !== active.modifiedAt) {
          activeFileRef.current = loaded;
          setActiveFile(loaded);
        }
        return;
      }
      const agentMutatedAt = agentMutatedPathsRef.current.get(targetPath);
      const isRecentAgentMutation = agentMutatedAt !== undefined && Date.now() - agentMutatedAt < 3000;
      // The editor may still show the pre-agent version when the first watcher
      // notification arrives after the agent's successful build.
      const includedInPreview = active.modifiedAt !== loaded.modifiedAt && matchesCompiledVersion(inputs, loaded);
      if (!includedInPreview) invalidate(!isRecentAgentMutation && !dirtyRef.current);
      if (dirtyRef.current) {
        clearAutoSaveTimer();
        const conflict: FileConflictState = {
          path: targetPath,
          diskContent: loaded.content,
          diskModifiedAt: loaded.modifiedAt,
          diskSize: loaded.size,
          editorContent: contentRef.current
        };
        fileConflictRef.current = conflict;
        setFileConflict(conflict);
        setSaveState("conflict");
        setError("The active file changed on disk. Your unsaved editor content was preserved.");
        return;
      }
      setActiveFile(loaded);
      activeFileRef.current = loaded;
      setContent(loaded.content);
      contentRef.current = loaded.content;
      dirtyRef.current = false;
      fileConflictRef.current = null;
      setFileConflict(null);
      setSaveState("saved");
      setError(null);
    }).catch(() => invalidate(false));
  }), [clearAutoSaveTimer, projectResult, refreshFiles, scheduleAutoCompile]);

  const resolveFileConflict = useCallback((action: "keep-mine" | "reload-disk" | "merge"): void => {
    const conflict = fileConflictRef.current;
    if (!conflict) return;
    const active = activeFileRef.current;
    fileConflictRef.current = null;
    setFileConflict(null);
    if (!active || active.path !== conflict.path) return;

    if (action === "reload-disk") {
      const loaded: FileContent = {
        path: conflict.path,
        content: conflict.diskContent,
        modifiedAt: conflict.diskModifiedAt,
        size: conflict.diskSize
      };
      setActiveFile(loaded);
      activeFileRef.current = loaded;
      setContent(conflict.diskContent);
      contentRef.current = conflict.diskContent;
      dirtyRef.current = false;
      setSaveState("saved");
      setError(null);
      scheduleAutoCompile(AUTO_COMPILE_DELAY_MS);
      return;
    }

    if (action === "merge") {
      const merged = [
        "<<<<<<< Editor (unsaved)",
        conflict.editorContent,
        "=======",
        conflict.diskContent,
        ">>>>>>> Disk"
      ].join("\n");
      const updated: FileContent = { ...active, modifiedAt: conflict.diskModifiedAt };
      setActiveFile(updated);
      activeFileRef.current = updated;
      setContent(merged);
      contentRef.current = merged;
      dirtyRef.current = true;
      setSaveState("modified");
      setError(null);
      return;
    }

    // keep-mine: acknowledge latest disk mtime while preserving unsaved editor text.
    const updated: FileContent = { ...active, modifiedAt: conflict.diskModifiedAt };
    setActiveFile(updated);
    activeFileRef.current = updated;
    dirtyRef.current = true;
    setSaveState("modified");
    setError(null);
    scheduleAutoSave();
    scheduleAutoCompile(AUTO_COMPILE_DELAY_MS);
  }, [scheduleAutoCompile, scheduleAutoSave]);

  const syncEditorMeta = useCallback((patch: EditorMetaSyncInput): void => {
    setEditorMeta((previous) => {
      const nextCursorLine = patch.cursorLine !== undefined ? patch.cursorLine : previous.cursorLine;
      const nextCursorColumn = patch.cursorColumn !== undefined ? patch.cursorColumn : previous.cursorColumn;
      const nextSelection = patch.selection !== undefined ? patch.selection : previous.selection;
      const nextPdfPage = patch.pdfCurrentPage !== undefined ? patch.pdfCurrentPage : previous.pdfCurrentPage;
      const nextPdfCount = patch.pdfPageCount !== undefined ? patch.pdfPageCount : previous.pdfPageCount;
      if (
        nextCursorLine === previous.cursorLine &&
        nextCursorColumn === previous.cursorColumn &&
        nextSelection === previous.selection &&
        nextPdfPage === previous.pdfCurrentPage &&
        nextPdfCount === previous.pdfPageCount
      ) {
        return previous;
      }
      return {
        cursorLine: nextCursorLine,
        cursorColumn: nextCursorColumn,
        selection: nextSelection,
        pdfCurrentPage: nextPdfPage,
        pdfPageCount: nextPdfCount
      };
    });
  }, []);

  useEffect(() => {
    const editorApi = window.desktop.editor;
    if (!editorApi || typeof editorApi.syncState !== "function") return;
    const timer = setTimeout(() => {
      const activeDoc = activeFile
        ? {
            path: activeFile.path,
            content,
            dirty: dirtyRef.current,
            modifiedAt: activeFile.modifiedAt,
            ...(editorMeta.cursorLine !== undefined ? { cursorLine: editorMeta.cursorLine } : {}),
            ...(editorMeta.cursorColumn !== undefined ? { cursorColumn: editorMeta.cursorColumn } : {})
          }
        : undefined;
      const snapshot: EditorSyncSnapshot = {
        ...(projectResult?.project.workspacePath ? { workspacePath: projectResult.project.workspacePath } : {}),
        ...(activeDoc ? { activeDocument: activeDoc } : {}),
        openDocuments: activeDoc ? [activeDoc] : [],
        ...(editorMeta.selection ? { selection: editorMeta.selection } : {}),
        pdf: {
          ...(compileResult?.pdfUrl ? { pdfUrl: compileResult.pdfUrl } : {}),
          currentPage: editorMeta.pdfCurrentPage ?? 1,
          pageCount: editorMeta.pdfPageCount ?? 0
        }
      };
      void editorApi.syncState(snapshot).catch(() => undefined);
    }, 100);
    return () => clearTimeout(timer);
  }, [
    projectResult?.project.workspacePath,
    activeFile,
    content,
    saveState,
    compileResult?.pdfUrl,
    editorMeta
  ]);

  useEffect(() => {
    const editorApi = window.desktop.editor;
    if (!editorApi || typeof editorApi.onNavigatePdf !== "function") return undefined;
    return editorApi.onNavigatePdf(({ page }) => {
      if (!Number.isFinite(page) || page < 1) return;
      setPdfOpen(true);
      setPreviewMode("pdf");
      setPdfJumpTarget({
        page: Math.floor(page),
        x: 0,
        y: 0,
        nonce: ++navigationSequence.current
      });
    });
  }, [setPdfOpen, setPreviewMode]);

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
        const alreadyCompiled = event.compiledPdfUrl && event.compiledPdfUrl === compileResultRef.current?.pdfUrl;
        if (!alreadyCompiled && compileResultRef.current?.pdfUrl) setPdfStale(true);

        if (projectConfig?.compilerEngine) {
          setSettings((previous) => ({ ...previous, compilerEngine: projectConfig.compilerEngine! }));
        }
        if (projectConfig?.rootDocument !== undefined || mutation.kind === "renamed" || mutation.kind === "deleted") {
          void window.desktop.project.current().then((current) => {
            if (current && generation === projectGeneration.current) setProjectResult(current);
          }).catch(() => undefined);
        }

        const current = activeFileRef.current;
        const currentImage = activeImageRef.current;
        if (mutation.kind === "modified" || mutation.kind === "created") {
          if (currentImage && currentImage.path === mutation.path) {
            void loadImage(mutation.path).catch(() => undefined);
          } else if (current && current.path === mutation.path && !(alreadyCompiled && dirtyRef.current)) {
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
          if (currentImage && isSameOrDescendant(currentImage.path, mutation.oldPath)) {
            const nextPath = remapDescendantPath(currentImage.path, mutation.oldPath, mutation.path);
            if (isImageFilePath(nextPath)) {
              void loadImage(nextPath).catch(() => undefined);
            } else if (EDITABLE_FILE_PATTERN.test(nextPath)) {
              void loadFile(nextPath).catch(() => undefined);
            } else {
              loadingSequence.current += 1;
              activeImageRef.current = null;
              setActiveImage(null);
            }
          } else if (current && isSameOrDescendant(current.path, mutation.oldPath)) {
            const nextPath = remapDescendantPath(current.path, mutation.oldPath, mutation.path);
            if (EDITABLE_FILE_PATTERN.test(nextPath)) {
              void loadFile(nextPath).catch(() => undefined);
            } else if (isImageFilePath(nextPath)) {
              void loadImage(nextPath).catch(() => undefined);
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
          if (currentImage && isSameOrDescendant(currentImage.path, mutation.path)) {
            loadingSequence.current += 1;
            activeImageRef.current = null;
            setActiveImage(null);
          } else if (current && isSameOrDescendant(current.path, mutation.path)) {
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
        if (result.pdfUrl) compiledFiles.current = refreshFiles().catch(() => null);
        compileResultRef.current = next;
        setCompileResult(next);
        setPdfStale(Boolean(next.pdfUrl && (!result.pdfUrl || dirtyRef.current)));
        setCompileEvent({
          phase: result.cancelled ? "cancelled" : result.success ? "success" : "failed",
          message: result.cancelled
            ? "Compilation cancelled"
            : result.offlineRequired
              ? "Internet connection required to download missing LaTeX packages"
              : result.success
                ? "PDF updated"
                : result.pdfUrl
                  ? "PDF updated with errors"
                  : "Compilation failed",
          ...(result.offlineRequired ? { offlineRequired: true } : {}),
          ...(result.missingPackages && result.missingPackages.length > 0
            ? { missingPackages: result.missingPackages }
            : {}),
          elapsed: result.duration
        });
        if (result.offlineRequired) {
          setError(
            result.errors[0]?.message ??
              "Internet connection required to download missing LaTeX packages. Your latest PDF preview has been kept."
          );
        }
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
        const currentImage = activeImageRef.current;
        if (currentImage) {
          const activeWasRemoved = result.removedPaths.some((removed) => isSameOrDescendant(currentImage.path, removed));
          if (activeWasRemoved) {
            loadingSequence.current += 1;
            activeImageRef.current = null;
            setActiveImage(null);
          } else if (result.restoredPaths.includes(currentImage.path)) {
            void loadImage(currentImage.path).catch(() => undefined);
          }
        } else if (current) {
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
  }, [captureProjectCover, loadFile, loadImage, projectResult, refreshFiles]);

  const changeContent = useCallback((value: string): void => {
    if (value === contentRef.current) return;
    setContent(value);
    contentRef.current = value;
    dirtyRef.current = true;
    setSaveState("modified");
    setPdfStale(Boolean(compileResult?.pdfUrl));
    setError(null);
    scheduleAutoSave();
    scheduleAutoCompile(AUTO_COMPILE_DELAY_MS);
  }, [compileResult?.pdfUrl, scheduleAutoCompile, scheduleAutoSave]);

  const compile = useCallback(async (options?: { automatic?: boolean }): Promise<void> => {
    const automatic = Boolean(options?.automatic);
    const activeProject = projectResultRef.current;
    if (!activeProject?.project.rootDocument) {
      if (!automatic) {
        setError("Right-click a .tex file in the project tree and select Set as Main Document before compiling.");
      }
      return;
    }
    if (automatic && activeCompilation.current) {
      pendingAutoCompileRef.current = true;
      return;
    }
    clearAutoCompileTimer();
    pendingAutoCompileRef.current = false;
    const generation = projectGeneration.current;
    const build = ++buildSequence.current;
    if (!await save() || generation !== projectGeneration.current || build !== buildSequence.current) return;
    const compilation = { project: generation, build };
    const inputs = latestFiles.current;
    activeCompilation.current = compilation;
    if (!automatic) {
      setPdfOpen(true);
      setError(null);
    }
    let wasCancelled = false;
    let buildThrew = false;
    let ranBuild = false;
    try {
      ranBuild = true;
      const result = await window.desktop.compiler.build({
        engine: compilerEngineRef.current,
        rootDocument: activeProject.project.rootDocument
      });
      if (generation !== projectGeneration.current || build !== buildSequence.current) return;
      wasCancelled = result.cancelled;
      const next = preserveLastPdf(compileResultRef.current, result);
      if (next.pdfUrl !== compileResultRef.current?.pdfUrl) {
        previewGeneration.current++;
        navigationSequence.current++;
        setPdfJumpTarget(null);
      }
      if (result.pdfUrl) compiledFiles.current = Promise.resolve(inputs);
      compileResultRef.current = next;
      setCompileResult(next);
      setCompileEvent({
        phase: result.cancelled ? "cancelled" : result.success ? "success" : "failed",
        message: result.cancelled
          ? "Compilation cancelled"
          : result.offlineRequired
            ? "Internet connection required to download missing LaTeX packages"
            : result.success
              ? "PDF updated"
              : result.pdfUrl
                ? "PDF updated with errors"
                : "Compilation failed",
        ...(result.offlineRequired ? { offlineRequired: true } : {}),
        ...(result.missingPackages && result.missingPackages.length > 0
          ? { missingPackages: result.missingPackages }
          : {}),
        elapsed: result.duration
      });
      const nextStale = Boolean(next.pdfUrl && (!result.pdfUrl || dirtyRef.current));
      setPdfStale(nextStale);
      pdfStaleRef.current = nextStale;
      if (result.offlineRequired) {
        setError(
          result.errors[0]?.message ??
            "Internet connection required to download missing LaTeX packages. Your latest PDF preview has been kept."
        );
      }
      if (!automatic) {
        setProblemsOpen(result.errors.length > 0 || result.warnings.length > 0);
      }
      if (result.pdfUrl && !result.cancelled) {
        captureProjectCover(activeProject.project.workspacePath, result.pdfUrl, result.compiledAt);
      }
    } catch (caught) {
      buildThrew = true;
      if (generation !== projectGeneration.current || build !== buildSequence.current) return;
      const message = readableError(caught, "Compilation could not start");
      if (automatic && /already running/i.test(message)) {
        return;
      }
      setError(message);
      setCompileEvent({ phase: "failed", message });
    } finally {
      if (activeCompilation.current === compilation) activeCompilation.current = null;
      if (
        ranBuild &&
        !buildThrew &&
        !wasCancelled &&
        generation === projectGeneration.current &&
        autoCompileRef.current &&
        (pendingAutoCompileRef.current || dirtyRef.current)
      ) {
        pendingAutoCompileRef.current = false;
        scheduleAutoCompile(AUTO_COMPILE_DELAY_MS);
      }
    }
  }, [captureProjectCover, clearAutoCompileTimer, save, scheduleAutoCompile, setPdfOpen]);
  compileRef.current = compile;

  const cancelCompile = useCallback(async (): Promise<void> => {
    clearAutoCompileTimer();
    pendingAutoCompileRef.current = false;
    try { await window.desktop.compiler.cancel(); }
    catch (caught) { setError(readableError(caught, "Could not cancel compilation")); }
  }, [clearAutoCompileTimer]);

  const setRoot = useCallback(async (rootDocument: string): Promise<void> => {
    const generation = projectGeneration.current;
    setError(null);
    try {
      const project = await window.desktop.project.setRoot(rootDocument);
      if (generation !== projectGeneration.current) return;
      setProjectResult((current) => {
        const next = current?.project.workspacePath === project.workspacePath ? { ...current, project } : current;
        projectResultRef.current = next;
        return next;
      });
      if (autoCompileRef.current && project.rootDocument) {
        scheduleAutoCompile(0);
      }
    } catch (caught) {
      if (generation === projectGeneration.current) setError(readableError(caught, "Could not set the main document"));
    }
  }, [scheduleAutoCompile]);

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
    const currentImage = activeImageRef.current;
    const movesActiveFile = Boolean(currentFile && isSameOrDescendant(currentFile.path, sourcePath));
    const movesActiveImage = Boolean(currentImage && isSameOrDescendant(currentImage.path, sourcePath));
    if (movesActiveFile && dirtyRef.current && !await save()) return null;
    setError(null);
    try {
      const result = await window.desktop.file.move({ sourcePath, targetPath });
      const movedPath = result.paths[0] ?? targetPath;
      const [currentProject] = await Promise.all([window.desktop.project.current(), refreshFiles()]);
      if (currentProject) setProjectResult(currentProject);
      if (currentImage && movesActiveImage) {
        const nextActivePath = remapDescendantPath(currentImage.path, sourcePath, movedPath);
        if (isImageFilePath(nextActivePath)) await loadImage(nextActivePath);
        else if (EDITABLE_FILE_PATTERN.test(nextActivePath)) await loadFile(nextActivePath);
        else {
          loadingSequence.current += 1;
          activeImageRef.current = null;
          setActiveImage(null);
        }
      } else if (currentFile && movesActiveFile) {
        const nextActivePath = remapDescendantPath(currentFile.path, sourcePath, movedPath);
        if (EDITABLE_FILE_PATTERN.test(nextActivePath)) await loadFile(nextActivePath);
        else if (isImageFilePath(nextActivePath)) await loadImage(nextActivePath);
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
      if (autoCompileRef.current) scheduleAutoCompile(AUTO_COMPILE_DELAY_MS);
      return movedPath;
    } catch (caught) {
      setError(readableError(caught, "Could not move or rename the item"));
      return null;
    }
  }, [loadFile, loadImage, refreshFiles, save, scheduleAutoCompile]);

  const removePath = useCallback(async (relativePath: string): Promise<boolean> => {
    const currentFile = activeFileRef.current;
    const currentImage = activeImageRef.current;
    const removesActiveFile = Boolean(currentFile && isSameOrDescendant(currentFile.path, relativePath));
    const removesActiveImage = Boolean(currentImage && isSameOrDescendant(currentImage.path, relativePath));
    setError(null);
    try {
      await window.desktop.file.remove(relativePath);
      if (removesActiveImage) {
        loadingSequence.current += 1;
        activeImageRef.current = null;
        setActiveImage(null);
      }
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
      if (currentProject) {
        projectResultRef.current = currentProject;
        setProjectResult(currentProject);
      }
      if (autoCompileRef.current) scheduleAutoCompile(AUTO_COMPILE_DELAY_MS);
      return true;
    } catch (caught) {
      setError(readableError(caught, "Could not delete the item"));
      return false;
    }
  }, [refreshFiles, scheduleAutoCompile]);

  const importFiles = useCallback(async (destinationDirectory: string): Promise<string[]> => {
    setError(null);
    try {
      const result = await window.desktop.file.importFiles(destinationDirectory);
      if (result.paths.length > 0) {
        await refreshFiles();
        if (autoCompileRef.current) scheduleAutoCompile(AUTO_COMPILE_DELAY_MS);
      }
      return result.paths;
    } catch (caught) {
      setError(readableError(caught, "Could not add the selected files"));
      return [];
    }
  }, [refreshFiles, scheduleAutoCompile]);

  const importFolder = useCallback(async (destinationDirectory: string): Promise<string[]> => {
    setError(null);
    try {
      const result = await window.desktop.file.importFolder(destinationDirectory);
      if (result.paths.length > 0) {
        await refreshFiles();
        if (autoCompileRef.current) scheduleAutoCompile(AUTO_COMPILE_DELAY_MS);
      }
      return result.paths;
    } catch (caught) {
      setError(readableError(caught, "Could not add the selected folder"));
      return [];
    }
  }, [refreshFiles, scheduleAutoCompile]);

  const importDropped = useCallback(async (droppedFiles: File[], destinationDirectory: string): Promise<string[]> => {
    setError(null);
    try {
      const sourcePaths = [...new Set(droppedFiles.map((file) => window.desktop.file.pathForDroppedFile(file)).filter(Boolean))];
      if (sourcePaths.length === 0) return [];
      const result = await window.desktop.file.importDropped(sourcePaths, destinationDirectory);
      if (result.paths.length > 0) {
        await refreshFiles();
        if (autoCompileRef.current) scheduleAutoCompile(AUTO_COMPILE_DELAY_MS);
      }
      return result.paths;
    } catch (caught) {
      setError(readableError(caught, "Could not add the dropped files or folders"));
      return [];
    }
  }, [refreshFiles, scheduleAutoCompile]);

  const setEngine = useCallback(async (engine: LatexEngine): Promise<void> => {
    try {
      const saved = await window.desktop.settings.set("compilerEngine", engine);
      compilerEngineRef.current = saved.compilerEngine;
      setSettings((previous) => ({ ...previous, compilerEngine: saved.compilerEngine }));
      if (autoCompileRef.current && projectResultRef.current?.project.rootDocument) {
        scheduleAutoCompile(0);
      }
    }
    catch (caught) { setError(readableError(caught, "Could not save compiler settings")); }
  }, [scheduleAutoCompile]);

  const setAutoCompile = useCallback(async (enabled: boolean): Promise<void> => {
    if (!enabled) {
      clearAutoCompileTimer();
      pendingAutoCompileRef.current = false;
    }
    try {
      const saved = await window.desktop.settings.set("autoCompile", enabled);
      const nextEnabled = Boolean(saved.autoCompile);
      autoCompileRef.current = nextEnabled;
      setSettings((previous) => ({ ...previous, autoCompile: nextEnabled }));
      if (nextEnabled) {
        const needsCompile = !compileResultRef.current?.pdfUrl || pdfStaleRef.current || dirtyRef.current;
        if (needsCompile && projectResultRef.current?.project.rootDocument) {
          scheduleAutoCompile(0);
        }
      }
    }
    catch (caught) { setError(readableError(caught, "Could not save auto-compile settings")); }
  }, [clearAutoCompileTimer, scheduleAutoCompile]);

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
    if (line !== undefined && line >= 1 && !isImageFilePath(filePath)) {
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
    activeImage,
    content,
    saveState,
    fileConflict,
    resolveFileConflict,
    syncEditorMeta,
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
    setAutoCompile,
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
