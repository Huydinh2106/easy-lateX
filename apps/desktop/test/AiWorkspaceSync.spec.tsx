// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiRunEvent, AppSettings, CompileResult, DesktopApi, FileChangeEvent, OpenProjectResult } from "@easy-latex/shared-types";
import { useWorkspaceController } from "../src/renderer/hooks/useWorkspaceController";

const pdfUrl = "easy-latex://pdf/11111111-1111-4111-8111-111111111111";
const project: OpenProjectResult = {
  project: { name: "report", workspacePath: "/report", rootDocument: "main.tex" },
  rootCandidates: ["main.tex"]
};
const compiled: CompileResult = {
  success: true,
  cancelled: false,
  pdfUrl,
  errors: [],
  warnings: [],
  duration: 10,
  engine: "pdflatex",
  rootDocument: "main.tex",
  log: ""
};
const settings = {
  compilerEngine: "pdflatex" as const,
  autoCompile: false,
  projectsDirectory: "/",
  explorerWidth: 232,
  pdfWidth: 520,
  problemsHeight: 220,
  recentProjects: [],
  collaborationApiUrl: ""
};

let fileChangeListener: ((event: FileChangeEvent) => void) | null = null;
let aiEventListener: ((event: AiRunEvent) => void) | null = null;

const api = {
  project: { current: vi.fn(), recent: vi.fn(), openRecent: vi.fn() },
  file: { list: vi.fn(), read: vi.fn(), write: vi.fn(), onChanged: vi.fn() },
  settings: { all: vi.fn() },
  git: { status: vi.fn() },
  compiler: { build: vi.fn(), cached: vi.fn(), cancel: vi.fn(), onEvent: vi.fn() },
  synctex: { forward: vi.fn(), inverse: vi.fn() },
  ai: { onEvent: vi.fn() }
};

beforeEach(() => {
  vi.resetAllMocks();
  fileChangeListener = null;
  aiEventListener = null;

  api.project.current.mockResolvedValue(project);
  api.project.recent.mockResolvedValue([]);
  api.file.list.mockResolvedValue([{ path: "main.tex", name: "main.tex", parentPath: "", kind: "file" }]);
  api.file.read.mockResolvedValue({ path: "main.tex", content: "Original content", modifiedAt: 100, size: 16 });
  api.file.onChanged.mockImplementation((cb: (event: FileChangeEvent) => void) => {
    fileChangeListener = cb;
    return () => { fileChangeListener = null; };
  });
  api.ai.onEvent.mockImplementation((cb: (event: AiRunEvent) => void) => {
    aiEventListener = cb;
    return () => { aiEventListener = null; };
  });
  api.settings.all.mockResolvedValue(settings);
  api.compiler.onEvent.mockReturnValue(() => {});
  api.compiler.cached.mockResolvedValue(null);
  api.compiler.build.mockResolvedValue(compiled);

  window.desktop = api as unknown as DesktopApi;
});

afterEach(cleanup);

describe("AI workspace synchronization", () => {
  it("keeps the AI-built PDF current through checkpoint notifications and watcher echoes", async () => {
    const view = renderHook(() => useWorkspaceController());
    await waitFor(() => expect(view.result.current.activeFile?.path).toBe("main.tex"));
    const turn = {runId: "run-1", sessionId: "sess-1"};
    const updated = {path: "main.tex", content: "Updated by AI", modifiedAt: 200, size: 13};
    api.file.read.mockResolvedValue(updated);
    api.file.list.mockResolvedValue([
      {...updated, kind: "file"},
      {path: "part.tex", kind: "file", modifiedAt: 200, size: 9}
    ]);
    await act(async () => {
      aiEventListener?.({
        ...turn, type: "compile-completed", messageId: "msg-1", result: compiled,
        summary: {success: true, cancelled: false, engine: "pdflatex", rootDocument: "main.tex",
          duration: 10, errorCount: 0, warningCount: 0, attempt: 1, maxRetries: 3, pdfUrl}
      });
      // The file notification may reach the editor before the final checkpoint.
      fileChangeListener?.({kind: "changed", path: "main.tex", source: "agent"});
      await Promise.resolve();
    });
    expect(view.result.current.content).toBe(updated.content);
    expect(view.result.current.pdfStale).toBe(false);
    await act(async () => {
      for (const path of ["main.tex", "part.tex"]) {
        aiEventListener?.({...turn, type: "file-mutated", compiledPdfUrl: pdfUrl, mutation: {path, kind: "modified"}});
      }
      await Promise.resolve();
    });
    expect(view.result.current.content).toBe(updated.content);
    expect(view.result.current.pdfStale).toBe(false);
    await act(async () => {
      fileChangeListener?.({kind: "rescan", source: "agent", changes: [
        {path: "main.tex", kind: "changed"}, {path: "part.tex", kind: "changed"}
      ]});
      await Promise.resolve();
    });
    expect(view.result.current.pdfStale).toBe(false);
    act(() => view.result.current.changeContent("A new user edit"));
    act(() => aiEventListener?.({...turn, type: "file-mutated", compiledPdfUrl: pdfUrl,
      mutation: {path: "main.tex", kind: "modified"}}));
    expect(view.result.current.content).toBe("A new user edit");
    expect(view.result.current.pdfStale).toBe(true);
  });

  it("does not ignore a checkpoint from another PDF", async () => {
    const view = renderHook(() => useWorkspaceController());
    await waitFor(() => expect(view.result.current.activeFile?.path).toBe("main.tex"));
    await act(() => view.result.current.compile());
    const turn = {runId: "run-1", sessionId: "sess-1"};
    act(() => aiEventListener?.({...turn, type: "file-mutated", compiledPdfUrl: "different-pdf",
      mutation: {path: "part.tex", kind: "modified"}}));
    expect(view.result.current.pdfStale).toBe(true);
  });

  it("reloads active file cleanly on AI file-mutated without false disk conflict, marks PDF stale, and updates config", async () => {
    const view = renderHook(() => useWorkspaceController());
    await waitFor(() => expect(view.result.current.activeFile?.path).toBe("main.tex"));
    await act(() => view.result.current.compile());
    expect(view.result.current.pdfStale).toBe(false);

    api.file.read.mockResolvedValue({ path: "main.tex", content: "Updated by AI", modifiedAt: 200, size: 13 });

    act(() => {
      aiEventListener?.({
        type: "file-mutated",
        runId: "run-1",
        sessionId: "sess-1",
        mutation: {
          path: "main.tex",
          kind: "modified",
          content: "Updated by AI",
          modifiedAt: 200,
          size: 13
        },
        projectConfig: { compilerEngine: "xelatex" }
      });
    });

    expect(view.result.current.content).toBe("Updated by AI");
    expect(view.result.current.saveState).toBe("saved");
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.pdfStale).toBe(true);
    expect(view.result.current.settings.compilerEngine).toBe("xelatex");

    // Delayed FileWatcher echo for the same AI edit must NOT trigger a conflict
    await act(async () => {
      fileChangeListener?.({ kind: "changed", path: "main.tex" });
      await Promise.resolve();
    });
    expect(view.result.current.saveState).toBe("saved");
    expect(view.result.current.error).toBeNull();
  });

  it("reloads restored content and engine on checkpoint-reverted and opens jumped lines", async () => {
    const view = renderHook(() => useWorkspaceController());
    await waitFor(() => expect(view.result.current.activeFile?.path).toBe("main.tex"));

    api.file.read.mockResolvedValueOnce({ path: "main.tex", content: "Restored original", modifiedAt: 300, size: 17 });
    act(() => {
      aiEventListener?.({
        type: "checkpoint-reverted",
        turnId: "run-1",
        result: {
          turnId: "run-1",
          restoredPaths: ["main.tex"],
          removedPaths: ["sections/new.tex"],
          rootDocument: "main.tex",
          compilerEngine: "pdflatex"
        }
      });
    });

    await waitFor(() => expect(view.result.current.content).toBe("Restored original"));
    expect(view.result.current.saveState).toBe("saved");
    expect(view.result.current.settings.compilerEngine).toBe("pdflatex");

    await act(() => view.result.current.openFileAtLine("main.tex", 12));
    expect(view.result.current.jumpTarget).toMatchObject({ path: "main.tex", line: 12 });
  });

  it("updates compileResult and diagnostics on AI compile-completed without jarring switch away from AI panel", async () => {
    const view = renderHook(() => useWorkspaceController());
    await waitFor(() => expect(view.result.current.activeFile?.path).toBe("main.tex"));
    expect(view.result.current.previewMode).toBe("ai");

    // 1. Intermediate failed compile updates diagnostics while staying on AI panel.
    act(() => {
      aiEventListener?.({
        type: "compile-completed",
        runId: "run-compile",
        sessionId: "sess-1",
        messageId: "msg-1",
        result: {
          success: false,
          cancelled: false,
          errors: [{ severity: "error", file: "main.tex", line: 4, message: "Undefined control sequence" }],
          warnings: [],
          duration: 450,
          engine: "pdflatex",
          rootDocument: "main.tex",
          log: "! Undefined control sequence."
        },
        summary: {
          success: false,
          cancelled: false,
          engine: "pdflatex",
          rootDocument: "main.tex",
          duration: 450,
          errorCount: 1,
          warningCount: 0,
          attempt: 1,
          maxRetries: 3
        }
      });
    });

    expect(view.result.current.previewMode).toBe("ai");
    expect(view.result.current.diagnostics).toHaveLength(1);
    expect(view.result.current.compileEvent.phase).toBe("failed");

    // 2. Retry compile succeeds -> updates PDF URL and clears errors while keeping user in AI panel.
    act(() => {
      aiEventListener?.({
        type: "compile-completed",
        runId: "run-compile",
        sessionId: "sess-1",
        messageId: "msg-1",
        result: compiled,
        summary: {
          success: true,
          cancelled: false,
          engine: "pdflatex",
          rootDocument: "main.tex",
          duration: 10,
          errorCount: 0,
          warningCount: 0,
          attempt: 2,
          maxRetries: 3,
          pdfUrl
        }
      });
    });

    expect(view.result.current.previewMode).toBe("ai");
    expect(view.result.current.compileResult?.pdfUrl).toBe(pdfUrl);
    expect(view.result.current.diagnostics).toHaveLength(0);
    expect(view.result.current.pdfStale).toBe(false);
    expect(view.result.current.compileEvent.phase).toBe("success");
  });

  it("preserves unsaved editor content on external batched FileWatcher changes and supports conflict resolution", async () => {
    const view = renderHook(() => useWorkspaceController());
    await waitFor(() => expect(view.result.current.activeFile?.path).toBe("main.tex"));

    // User has unsaved local edits
    act(() => {
      view.result.current.changeContent("Unsaved user edit");
    });
    expect(view.result.current.saveState).toBe("modified");

    // External tool modifies main.tex on disk via batched Chokidar FileChangeEvent
    api.file.read.mockResolvedValueOnce({
      path: "main.tex",
      content: "External disk edit",
      modifiedAt: 500,
      size: 18
    });

    await act(async () => {
      fileChangeListener?.({
        kind: "changed",
        path: "main.tex",
        source: "external",
        changes: [{ kind: "changed", path: "main.tex" }]
      });
      await Promise.resolve();
    });

    // Unsaved editor content must NEVER be silently overwritten
    await waitFor(() => expect(view.result.current.fileConflict).not.toBeNull());
    expect(view.result.current.content).toBe("Unsaved user edit");
    expect(view.result.current.saveState).toBe("conflict");
    expect(view.result.current.fileConflict?.diskContent).toBe("External disk edit");

    // Resolve with merge -> produces conflict markers with both versions
    act(() => {
      view.result.current.resolveFileConflict("merge");
    });
    expect(view.result.current.fileConflict).toBeNull();
    expect(view.result.current.saveState).toBe("modified");
    expect(view.result.current.content).toContain("Unsaved user edit");
    expect(view.result.current.content).toContain("External disk edit");
  });

  it("handles MCP navigate_pdf push events via window.desktop.editor", async () => {
    let navListener: ((event: { page: number }) => void) | null = null;
    (api as Record<string, unknown>).editor = {
      syncState: vi.fn().mockResolvedValue(undefined),
      onNavigatePdf: vi.fn((cb: (event: { page: number }) => void) => {
        navListener = cb;
        return () => { navListener = null; };
      })
    };

    const view = renderHook(() => useWorkspaceController());
    await waitFor(() => expect(view.result.current.activeFile?.path).toBe("main.tex"));

    act(() => {
      navListener?.({ page: 4 });
    });

    expect(view.result.current.previewMode).toBe("pdf");
    expect(view.result.current.pdfOpen).toBe(true);
    expect(view.result.current.pdfJumpTarget?.page).toBe(4);
  });

  it("syncs compilerEngine and autoCompile live when main process pushes settings:changed from AI tools", async () => {
    let settingsListener: ((next: AppSettings) => void) | null = null;
    (api.settings as Record<string, unknown>).onChanged = vi.fn((cb: (next: AppSettings) => void) => {
      settingsListener = cb;
      return () => { settingsListener = null; };
    });

    const view = renderHook(() => useWorkspaceController());
    await waitFor(() => expect(view.result.current.activeFile?.path).toBe("main.tex"));
    expect(view.result.current.settings.compilerEngine).toBe("pdflatex");
    expect(view.result.current.settings.autoCompile).toBe(false);

    act(() => {
      settingsListener?.({ ...settings, compilerEngine: "xelatex", autoCompile: true });
    });

    expect(view.result.current.settings.compilerEngine).toBe("xelatex");
    expect(view.result.current.settings.autoCompile).toBe(true);
    await act(() => view.result.current.compile());
    expect(api.compiler.build).toHaveBeenCalledWith({
      engine: "xelatex",
      rootDocument: "main.tex"
    });
  });
});
