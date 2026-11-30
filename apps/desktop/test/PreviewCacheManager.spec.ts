import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArtifactRegistry } from "../src/main/services/compiler/ArtifactRegistry";
import { CompileManager } from "../src/main/services/compiler/CompileManager";
import type { CompilerBackend, CompilerRequest } from "../src/main/services/compiler/CompilerBackend";
import { PreviewCacheManager, projectCacheKey } from "../src/main/services/compiler/PreviewCacheManager";
import { FileManager } from "../src/main/services/filesystem/FileManager";
import { FileWatcher } from "../src/main/services/filesystem/FileWatcher";
import { SettingsManager } from "../src/main/services/settings/SettingsManager";
import { SyncTeXManager } from "../src/main/services/synctex/SyncTeXManager";
import { WorkspaceManager } from "../src/main/services/workspace/WorkspaceManager";

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const VALID_WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
const mapping = (page: number) => `SyncTeX Version:1\nInput:1:/workspace/main.tex\nOutput:pdf\nMagnification:1000\nUnit:1\nX Offset:0\nY Offset:0\nContent:\n{${page}\nh1,5:6578176,13156352:6578176,657817,131563\n}\nPostamble:\n`;

describe("PreviewCacheManager and cached build reload", () => {
  let rootDir: string;
  let cacheDir: string;
  let projectDir: string;
  let watcher: FileWatcher;

  beforeEach(async () => {
    rootDir = await mkdtemp(path.join(os.tmpdir(), "easy-latex-preview-cache-"));
    cacheDir = path.join(rootDir, "preview-cache");
    projectDir = path.join(rootDir, "paper");
    await mkdir(projectDir, { recursive: true });
    await writeFile(path.join(projectDir, "main.tex"), "\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n");
    watcher = new FileWatcher();
  });

  afterEach(async () => {
    watcher.stop();
    await rm(rootDir, { recursive: true, force: true });
  });

  it("restores cached PDF, SyncTeX, and freshness across a fresh CompileManager instance without recompiling", async () => {
    const files = new FileManager();
    const settings = new SettingsManager(path.join(rootDir, "settings.json"), path.join(rootDir, "projects"));
    await settings.load();
    const previewCache = new PreviewCacheManager(cacheDir);
    const artifacts = new ArtifactRegistry(previewCache.runtimeSnapshotsDirectory());
    const workspace = new WorkspaceManager(files, watcher, settings, previewCache, artifacts);
    await workspace.openPath(projectDir);

    const build = vi.fn<CompilerBackend["compile"]>(async (request: CompilerRequest) => {
      await mkdir(request.outputDirectory, { recursive: true });
      const pdfPath = path.join(request.outputDirectory, "main.pdf");
      const synctexPath = path.join(request.outputDirectory, "main.synctex.gz");
      await writeFile(pdfPath, "%PDF-1.7 compiled body");
      await writeFile(synctexPath, gzipSync(mapping(3)));
      return {
        success: true,
        cancelled: false,
        exitCode: 0,
        duration: 420,
        log: "LaTeX build log",
        pdfPath,
        synctexPath,
        errors: [],
        warnings: [{ severity: "warning", message: "Overfull hbox", file: "main.tex", line: 3 }]
      };
    });

    const synctex1 = new SyncTeXManager(workspace, files);
    const compiler1 = new CompileManager({ compile: build, cancel: vi.fn() }, workspace, files, settings, artifacts, synctex1, previewCache);
    const built = await compiler1.build();
    expect(built.pdfUrl).toBeDefined();
    expect(built.compiledAt).toBeDefined();

    // Simulate restarting the app with fresh in-memory registries.
    const artifacts2 = new ArtifactRegistry(previewCache.runtimeSnapshotsDirectory());
    const synctex2 = new SyncTeXManager(workspace, files);
    const compiler2 = new CompileManager({ compile: vi.fn(), cancel: vi.fn() }, workspace, files, settings, artifacts2, synctex2, previewCache);

    const cached = await compiler2.loadCached();
    expect(cached).not.toBeNull();
    expect(cached?.stale).toBe(false);
    expect(cached?.hasCover).toBe(false);
    expect(cached?.warnings).toHaveLength(1);
    expect(cached?.log).toBe("LaTeX build log");
    expect(await readFile(artifacts2.resolve(cached!.pdfUrl!)!, "utf8")).toBe("%PDF-1.7 compiled body");
    expect((await synctex2.forward({ pdfUrl: cached!.pdfUrl!, file: "main.tex", line: 5 })).page).toBe(3);

    // Modifying a source file marks the cached preview as stale on next load.
    await writeFile(path.join(projectDir, "main.tex"), "\\documentclass{article}\n\\begin{document}\nEdited content\n\\end{document}\n");
    const staleCached = await compiler2.loadCached();
    expect(staleCached?.stale).toBe(true);
  });

  it("saves and resolves valid cover images, rejects invalid bytes, and cleans cache on forgetRecent", async () => {
    const files = new FileManager();
    const settings = new SettingsManager(path.join(rootDir, "settings.json"), path.join(rootDir, "projects"));
    await settings.load();
    const previewCache = new PreviewCacheManager(cacheDir);
    const artifacts = new ArtifactRegistry(previewCache.runtimeSnapshotsDirectory());
    const workspace = new WorkspaceManager(files, watcher, settings, previewCache, artifacts);
    await workspace.openPath(projectDir);

    const samplePdf = path.join(rootDir, "sample.pdf");
    await writeFile(samplePdf, "%PDF-1.7");
    const saved = await previewCache.saveBuild({
      workspacePath: projectDir,
      rootDocument: "main.tex",
      engine: "pdflatex",
      pdfPath: samplePdf,
      success: true,
      duration: 100,
      errors: [],
      warnings: [],
      log: ""
    });

    await expect(workspace.saveCover({ workspacePath: projectDir, imageBytes: new Uint8Array([1, 2, 3, 4]) })).rejects.toThrow(/WebP or PNG/);

    const coverUrl = await workspace.saveCover({ workspacePath: projectDir, imageBytes: VALID_WEBP, compiledAt: saved.compiledAt });
    expect(coverUrl).toMatch(/^easy-latex:\/\/cover\/[0-9a-f]{32}\?v=\d+$/);

    const resolvedCover = await previewCache.resolveCoverUrl(coverUrl!);
    expect(resolvedCover).not.toBeNull();
    expect(new Uint8Array(await readFile(resolvedCover!))).toEqual(VALID_WEBP);
    expect(await previewCache.resolveCoverUrl("easy-latex://cover/../../etc/passwd")).toBeNull();

    const recents = await workspace.recent();
    expect(recents[0]?.coverUrl).toBe(coverUrl);
    expect(recents[0]?.hasCachedPdf).toBe(true);

    // Forgetting the recent project cleans up its preview cache entry.
    await workspace.forgetRecent(projectDir);
    expect(await previewCache.resolveCoverUrl(coverUrl!)).toBeNull();
  });

  it("auto-migrates an existing legacy .easy-latex/build PDF when no centralized cache exists yet", async () => {
    const legacyBuildDir = path.join(projectDir, ".easy-latex", "build");
    await mkdir(legacyBuildDir, { recursive: true });
    await writeFile(path.join(projectDir, ".easy-latex", "project.json"), JSON.stringify({ rootDocument: "main.tex" }));
    await writeFile(path.join(legacyBuildDir, "main.pdf"), "%PDF-1.7 legacy output");
    await writeFile(path.join(legacyBuildDir, "main.synctex.gz"), gzipSync(mapping(2)));

    const previewCache = new PreviewCacheManager(cacheDir);
    const summary = await previewCache.getProjectSummary(projectDir);
    expect(summary.hasCachedPdf).toBe(true);
    expect(summary.coverUrl).toBeUndefined();

    const loaded = await previewCache.loadBuild(projectDir);
    expect(loaded).not.toBeNull();
    expect(loaded?.stale).toBe(true);
    expect(loaded?.rootDocument).toBe("main.tex");
    expect(loaded?.synctexPath).toBeDefined();
    expect(await readFile(loaded!.pdfPath, "utf8")).toBe("%PDF-1.7 legacy output");

    const pngCoverUrl = await previewCache.saveCover(projectDir, VALID_PNG, loaded!.compiledAt);
    expect(pngCoverUrl).toContain(projectCacheKey(projectDir));
  });
});
