// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  FileChangeEvent,
  FileContent,
  ImageFileContent,
  OpenProjectResult
} from "@easy-latex/shared-types";
import { ImageViewer } from "../src/renderer/features/editor/ImageViewer";
import { useWorkspaceController } from "../src/renderer/hooks/useWorkspaceController";
import { App } from "../src/renderer/App";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kL7sAAAAASUVORK5CYII=";
const PNG_DATA_URL_V2 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAQAAAD415z0AAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const sampleImage: ImageFileContent = {
  path: "figures/architecture.png",
  mimeType: "image/png",
  dataUrl: PNG_DATA_URL,
  modifiedAt: 100,
  size: 2048
};

describe("ImageViewer component", () => {
  afterEach(cleanup);

  it("renders the image centered with metadata, zoom controls, and error recovery", () => {
    const { rerender } = render(<ImageViewer image={sampleImage} />);

    expect(screen.getByText("architecture.png")).toBeInTheDocument();
    expect(screen.getByText("2.0 KB · PNG")).toBeInTheDocument();
    const img = screen.getByRole("img", { name: "architecture.png" });
    expect(img).toHaveAttribute("src", PNG_DATA_URL);

    Object.defineProperty(img, "naturalWidth", { configurable: true, value: 800 });
    Object.defineProperty(img, "naturalHeight", { configurable: true, value: 600 });
    fireEvent.load(img);
    expect(screen.getByText("800 × 600 · 2.0 KB · PNG")).toBeInTheDocument();

    // Zoom in, actual size, fit, and double-click toggle
    const zoomIn = screen.getByRole("button", { name: "Zoom in" });
    const zoomOut = screen.getByRole("button", { name: "Zoom out" });
    const fitBtn = screen.getByRole("button", { name: "Fit image to view" });
    const actualBtn = screen.getByRole("button", { name: "Actual size" });

    expect(fitBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(zoomIn);
    expect(fitBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("125%")).toBeInTheDocument();
    expect(img).toHaveStyle({ width: "1000px", height: "750px" });

    fireEvent.click(actualBtn);
    expect(actualBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("100%")).toBeInTheDocument();

    fireEvent.click(zoomOut);
    expect(screen.getByText("75%")).toBeInTheDocument();

    fireEvent.click(fitBtn);
    expect(fitBtn).toHaveAttribute("aria-pressed", "true");

    // Preserve zoom on same-path reload, reset zoom on path change
    fireEvent.click(zoomIn);
    expect(screen.getByText("125%")).toBeInTheDocument();
    rerender(<ImageViewer image={{ ...sampleImage, dataUrl: PNG_DATA_URL_V2, modifiedAt: 200 }} />);
    expect(screen.getByText("125%")).toBeInTheDocument();

    rerender(<ImageViewer image={{ ...sampleImage, path: "figures/other.png" }} />);
    expect(screen.getByRole("button", { name: "Fit image to view" })).toHaveAttribute("aria-pressed", "true");

    // Error state & recovery
    const nextImg = screen.getByRole("img", { name: "other.png" });
    fireEvent.error(nextImg);
    expect(screen.getByRole("alert")).toHaveTextContent(/Could not display image/i);
    rerender(<ImageViewer image={{ ...sampleImage, path: "figures/other.png", dataUrl: PNG_DATA_URL_V2 }} />);
    expect(screen.getByRole("img", { name: "other.png" })).toBeInTheDocument();
  });
});

describe("Workspace image preview workflow", () => {
  const project: OpenProjectResult = {
    project: { name: "Paper", workspacePath: "/paper", rootDocument: "main.tex" },
    rootCandidates: ["main.tex"]
  };
  const settings = {
    compilerEngine: "pdflatex" as const,
    projectsDirectory: "/",
    explorerWidth: 232,
    pdfWidth: 520,
    problemsHeight: 220,
    recentProjects: [],
    collaborationApiUrl: ""
  };

  let fileChangeListener: ((event: FileChangeEvent) => void) | null = null;

  const api = {
    auth: {
      state: vi.fn(),
      configure: vi.fn(),
      signIn: vi.fn(),
      signInWithGoogle: vi.fn(),
      signUp: vi.fn(),
      resetPassword: vi.fn(),
      updatePassword: vi.fn(),
      cancel: vi.fn(),
      signOut: vi.fn()
    },
    project: {
      current: vi.fn(),
      recent: vi.fn(),
      openRecent: vi.fn(),
      saveCover: vi.fn(),
      cachedPdfForCover: vi.fn()
    },
    file: {
      list: vi.fn(),
      read: vi.fn(),
      readImage: vi.fn(),
      write: vi.fn(),
      move: vi.fn(),
      remove: vi.fn(),
      onChanged: vi.fn()
    },
    settings: { all: vi.fn() },
    git: { status: vi.fn() },
    compiler: { build: vi.fn(), cached: vi.fn(), cancel: vi.fn(), onEvent: vi.fn() },
    synctex: { forward: vi.fn(), inverse: vi.fn() },
    ai: {
      status: vi.fn(),
      listSessions: vi.fn(),
      getSession: vi.fn(),
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      sendMessage: vi.fn(),
      cancelRun: vi.fn(),
      onEvent: vi.fn()
    }
  };

  const mainTex: FileContent = {
    path: "main.tex",
    content: "\\documentclass{article}\n\\begin{document}\nHello world.\n\\end{document}",
    modifiedAt: 100,
    size: 68
  };

  beforeEach(() => {
    vi.resetAllMocks();
    fileChangeListener = null;

    api.auth.state.mockResolvedValue({ configured: true, googleEnabled: false, account: null, recovery: false });
    api.project.current.mockResolvedValue(project);
    api.project.recent.mockResolvedValue([]);
    api.project.saveCover.mockResolvedValue(null);
    api.project.cachedPdfForCover.mockResolvedValue(null);
    api.file.list.mockResolvedValue([
      { path: "figures", name: "figures", parentPath: "", kind: "directory" },
      { path: "figures/architecture.png", name: "architecture.png", parentPath: "figures", kind: "file", size: 2048, modifiedAt: 100 },
      { path: "main.tex", name: "main.tex", parentPath: "", kind: "file", size: mainTex.size, modifiedAt: 100 }
    ]);
    api.file.read.mockResolvedValue(mainTex);
    api.file.readImage.mockResolvedValue(sampleImage);
    api.file.write.mockResolvedValue({ path: "main.tex", modifiedAt: 150, size: 75 });
    api.file.move.mockResolvedValue({ paths: ["figures/diagram.png"] });
    api.file.remove.mockResolvedValue({ paths: ["figures/diagram.png"] });
    api.file.onChanged.mockImplementation((cb: (event: FileChangeEvent) => void) => {
      fileChangeListener = cb;
      return () => { fileChangeListener = null; };
    });
    api.settings.all.mockResolvedValue(settings);
    api.git.status.mockResolvedValue({ available: true, isRepository: false });
    api.compiler.onEvent.mockReturnValue(() => {});
    api.compiler.cached.mockResolvedValue(null);
    api.ai.status.mockResolvedValue({ available: false, configuredProviders: [], quota: null });
    api.ai.listSessions.mockResolvedValue([]);
    api.ai.onEvent.mockReturnValue(() => {});

    Object.defineProperty(window, "desktop", { value: api, configurable: true });
  });

  afterEach(cleanup);

  it("saves dirty text edits before opening an image, reloads on disk change, handles rename/delete, and switches back to text", async () => {
    const view = renderHook(() => useWorkspaceController());
    await waitFor(() => expect(view.result.current.activeFile?.path).toBe("main.tex"));

    act(() => {
      view.result.current.changeContent("Edited main content");
    });
    expect(view.result.current.saveState).toBe("modified");

    await act(async () => {
      const opened = await view.result.current.openFile("figures/architecture.png");
      expect(opened).toBe(true);
    });

    expect(api.file.write).toHaveBeenCalledWith({
      path: "main.tex",
      content: "Edited main content",
      expectedModifiedAt: 100
    });
    expect(api.file.readImage).toHaveBeenCalledWith("figures/architecture.png");
    expect(view.result.current.activeFile).toBeNull();
    expect(view.result.current.activeImage).toEqual(sampleImage);

    // Live reload when image changes externally on disk
    const updatedImage: ImageFileContent = {
      ...sampleImage,
      dataUrl: PNG_DATA_URL_V2,
      modifiedAt: 250,
      size: 4096
    };
    api.file.readImage.mockResolvedValueOnce(updatedImage);
    await act(async () => {
      fileChangeListener?.({
        kind: "changed",
        path: "figures/architecture.png",
        changes: [{ kind: "changed", path: "figures/architecture.png" }]
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(view.result.current.activeImage?.dataUrl).toBe(PNG_DATA_URL_V2));

    // Rename active image updates activeImage path
    const renamedImage: ImageFileContent = { ...updatedImage, path: "figures/diagram.png" };
    api.file.readImage.mockResolvedValueOnce(renamedImage);
    await act(async () => {
      await view.result.current.movePath("figures/architecture.png", "figures/diagram.png");
    });
    expect(view.result.current.activeImage?.path).toBe("figures/diagram.png");

    // Deleting active image clears it
    await act(async () => {
      await view.result.current.removePath("figures/diagram.png");
    });
    expect(view.result.current.activeImage).toBeNull();

    // Switching back to main.tex works cleanly
    await act(async () => {
      await view.result.current.openFile("main.tex");
    });
    expect(view.result.current.activeFile?.path).toBe("main.tex");
    expect(view.result.current.activeImage).toBeNull();
  });

  it("displays an image in the center panel when clicked in ProjectExplorer, including from Visual Mode", async () => {
    Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
    render(<App />);

    await waitFor(() => expect(screen.getByLabelText("Editing main.tex")).toBeInTheDocument());

    // Enter Visual Mode first to verify clicking an image still shows it in the center
    const visualSwitch = screen.getByRole("switch", { name: "Visual mode" });
    fireEvent.click(visualSwitch);
    expect(visualSwitch).toBeChecked();

    const imageRow = screen.getByRole("treeitem", { name: "architecture.png" });
    fireEvent.click(imageRow);

    const previewImg = await screen.findByRole("img", { name: "architecture.png" });
    expect(previewImg).toHaveAttribute("src", PNG_DATA_URL);
    expect(imageRow).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByLabelText("Editing main.tex")).not.toBeInTheDocument();

    // Clicking back on main.tex restores the text editor
    const texRow = screen.getByRole("treeitem", { name: /main\.tex/ });
    fireEvent.click(texRow);
    await waitFor(() => expect(screen.getByLabelText("Editing main.tex")).toBeInTheDocument());
    expect(screen.queryByRole("img", { name: "architecture.png" })).not.toBeInTheDocument();
  });
});
