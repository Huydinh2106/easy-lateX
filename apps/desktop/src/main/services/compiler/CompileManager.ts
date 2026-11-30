import path from "node:path";
import type { CachedCompileResult, CompileEvent, CompileOptions, CompileResult, LatexEngine } from "@easy-latex/shared-types";
import type { ArtifactRegistry } from "./ArtifactRegistry";
import type { CompilerBackend } from "./CompilerBackend";
import type { PreviewCacheManager } from "./PreviewCacheManager";
import type { FileManager } from "../filesystem/FileManager";
import type { SettingsManager } from "../settings/SettingsManager";
import type { SyncTeXManager } from "../synctex/SyncTeXManager";
import type { WorkspaceManager } from "../workspace/WorkspaceManager";

type Listener = (event: CompileEvent) => void;

export class CompileManager {
  private active: Promise<CompileResult> | null = null;
  private lastResult: { workspacePath: string; result: CompileResult } | null = null;
  private readonly listeners = new Set<Listener>();

  constructor(
    private readonly backend: CompilerBackend,
    private readonly workspace: WorkspaceManager,
    private readonly files: FileManager,
    private readonly settings: SettingsManager,
    private readonly artifacts: ArtifactRegistry,
    private readonly synctex?: SyncTeXManager,
    private readonly previewCache?: PreviewCacheManager
  ) {}

  build(options: CompileOptions = {}): Promise<CompileResult> {
    if (this.active) throw new Error("A LaTeX compilation is already running");
    const task = this.run(options);
    this.active = task;
    const clear = (): void => {
      if (this.active === task) this.active = null;
    };
    void task.then(clear, clear);
    return task;
  }

  async loadCached(): Promise<CachedCompileResult | null> {
    if (!this.previewCache) return null;
    const current = this.workspace.current();
    if (!current) return null;
    const cached = await this.previewCache.loadBuild(current.project.workspacePath);
    if (!cached) return null;
    const pdfUrl = await this.artifacts.registerPdf(cached.pdfPath, path.dirname(cached.pdfPath));
    if (cached.synctexPath) {
      await this.synctex?.registerArtifact(pdfUrl, cached.synctexPath, current.project.workspacePath).catch(() => undefined);
    }
    const cachedResult: CachedCompileResult = {
      success: cached.success,
      cancelled: false,
      pdfUrl,
      compiledAt: cached.compiledAt,
      errors: cached.errors,
      warnings: cached.warnings,
      duration: cached.duration,
      engine: cached.engine,
      rootDocument: cached.rootDocument,
      log: cached.log,
      stale: cached.stale,
      hasCover: cached.hasFreshCover
    };
    this.lastResult = { workspacePath: current.project.workspacePath, result: cachedResult };
    return cachedResult;
  }

  getLastResult(): CompileResult | null {
    const current = this.workspace.current();
    if (!current || !this.lastResult || this.lastResult.workspacePath !== current.project.workspacePath) {
      return null;
    }
    return structuredClone(this.lastResult.result);
  }

  async cancel(): Promise<boolean> {
    if (!this.active) return false;
    this.emit({ phase: "cancelling", message: "Cancelling compilation" });
    return this.backend.cancel();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async run(options: CompileOptions): Promise<CompileResult> {
    const current = this.workspace.current();
    if (!current) throw new Error("Open a project folder first");
    const rootDocument = this.workspace.requireRootDocument(options.rootDocument);
    await this.files.resolveExistingFile(rootDocument);
    const configuredEngine = await this.settings.get("compilerEngine");
    const engine: LatexEngine = options.engine ?? configuredEngine;
    const outputDirectory = await this.files.ensureInternalDirectory(".easy-latex/build");
    this.emit({ phase: "starting", message: `Starting ${engine}` });
    const started = performance.now();
    const output = await this.backend.compile({
      workspacePath: current.project.workspacePath,
      outputDirectory,
      rootDocument,
      engine,
      onOutput: () => this.emit({ phase: "running", message: "Compiling", elapsed: Math.round(performance.now() - started) })
    });
    const compiledAt = Date.now();
    const pdfUrl = !output.cancelled && output.pdfPath ? await this.artifacts.registerPdf(output.pdfPath, outputDirectory) : undefined;
    if (pdfUrl && output.synctexPath) {
      // The working SyncTeX file is overwritten or removed by the next build.
      // Freeze it beside the displayed PDF before allowing another build.
      await this.synctex?.registerArtifact(pdfUrl, output.synctexPath, current.project.workspacePath).catch(() => undefined);
    }
    if (!output.cancelled && output.pdfPath && this.previewCache) {
      await this.previewCache.saveBuild({
        workspacePath: current.project.workspacePath,
        rootDocument,
        engine,
        pdfPath: output.pdfPath,
        ...(output.synctexPath ? { synctexPath: output.synctexPath } : {}),
        success: output.success,
        duration: output.duration,
        errors: output.errors,
        warnings: output.warnings,
        log: output.log,
        compiledAt
      }).catch(() => undefined);
    }
    const result: CompileResult = {
      success: output.success,
      cancelled: output.cancelled,
      ...(pdfUrl ? { pdfUrl, compiledAt } : {}),
      errors: output.errors,
      warnings: output.warnings,
      duration: output.duration,
      engine,
      rootDocument,
      log: output.log
    };
    if (!output.cancelled) {
      this.lastResult = { workspacePath: current.project.workspacePath, result };
    }
    this.emit({
      phase: output.cancelled ? "cancelled" : output.success ? "success" : "failed",
      message: output.cancelled ? "Compilation cancelled" : output.success ? "PDF updated" : pdfUrl ? "PDF updated with errors" : "Compilation failed",
      elapsed: output.duration
    });
    return result;
  }

  private emit(event: CompileEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
