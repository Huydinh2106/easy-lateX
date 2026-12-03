import { existsSync } from "node:fs";
import { access, readFile, realpath, rm, stat } from "node:fs/promises";
import path from "node:path";
import { parseLatexLog } from "@easy-latex/latex";
import type { CompilerRuntimeStatus, Diagnostic, LatexEngine } from "@easy-latex/shared-types";
import type { CompilerBackend, CompilerOutput, CompilerRequest } from "./CompilerBackend";
import {
  detectMissingTeXResources,
  extractDeclaredSourceResources,
  type MissingTeXResource
} from "./texlive/TeXLiveMissingPackageDetector";
import { spawnCancellableProcess, type TeXLiveManager } from "./texlive/TeXLiveManager";
import { TeXLiveCancelledError, TeXLiveNetworkError } from "./texlive/TeXLiveRepository";

const ENGINE_FLAG: Record<LatexEngine, string> = {
  pdflatex: "-pdf",
  xelatex: "-xelatex",
  lualatex: "-lualatex"
};

const MAX_LOG_CHARACTERS = 5 * 1024 * 1024;
const MAX_AUTO_INSTALL_ROUNDS = 6;
const DEFAULT_COMPILE_TIMEOUT_MS = 5 * 60 * 1000;

export function buildLatexmkArguments(
  engine: LatexEngine,
  outputDirectory: string,
  rootDocument: string
): string[] {
  return [
    ENGINE_FLAG[engine],
    // Clean cached auxiliary state before rebuilding: -g alone can rerun
    // BibTeX on a stale, invalid .aux before LaTeX regenerates it. Preview PDFs
    // are separately snapshotted by ArtifactRegistry and survive this cleanup.
    "-gg",
    "-f",
    "-interaction=nonstopmode",
    "-file-line-error",
    "-synctex=1",
    "-no-shell-escape",
    `-outdir=${outputDirectory}`,
    rootDocument
  ];
}

function isInsideDirectory(rootDir: string, targetPath: string): boolean {
  const relative = path.relative(rootDir, targetPath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function formatOfflineErrorMessage(missingPackages: readonly string[]): string {
  if (missingPackages.length === 0) {
    return "Internet connection required to download missing LaTeX packages. Connect to the internet and compile again; your latest PDF preview has been kept.";
  }
  const listed =
    missingPackages.length <= 4
      ? missingPackages.join(", ")
      : `${missingPackages.slice(0, 4).join(", ")} (+${missingPackages.length - 4} more)`;
  return `Internet connection required to download missing LaTeX package(s): ${listed}. Connect to the internet and compile again; your latest PDF preview has been kept.`;
}

function resourceKey(resource: MissingTeXResource): string {
  return `${resource.kind}:${resource.name.toLowerCase()}`;
}

export interface LocalTeXLiveCompilerOptions {
  compileTimeoutMs?: number;
  maxAutoInstallRounds?: number;
  /** Optional custom latexmk runner for deterministic unit tests. */
  runLatexmk?: (args: {
    executable: string;
    args: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
    onOutput: (chunk: string) => void;
  }) => Promise<{ exitCode: number | null; output: string; cancelled: boolean }>;
}

/**
 * Local native LaTeX compiler backed by Easy LaTeX's compact, app-managed TeX Live.
 *
 * - Runs `latexmk` directly on the machine using isolated, verified app-managed binaries (no Docker).
 * - Supports pdfLaTeX, XeLaTeX, LuaLaTeX, BibTeX, Biber, and SyncTeX.
 * - Strictly disables shell escape (`-no-shell-escape`, `shell_escape=f`) and restricts writes (`openout_any=p`).
 * - Automatically detects missing packages/fonts, downloads them from the matching-version TeX Live
 *   repository into the shared managed tree, and recompiles seamlessly.
 * - Compiles fully offline when all required packages are already installed, and preserves the last
 *   good PDF with a clear network-required diagnostic when offline downloads are needed.
 */
export class LocalTeXLiveCompiler implements CompilerBackend {
  private activeAbortController: AbortController | null = null;
  private cancelled = false;
  private readonly compileTimeoutMs: number;
  private readonly maxAutoInstallRounds: number;
  private readonly customRunLatexmk: LocalTeXLiveCompilerOptions["runLatexmk"];

  constructor(
    private readonly texLive: TeXLiveManager,
    options: LocalTeXLiveCompilerOptions = {}
  ) {
    this.compileTimeoutMs = options.compileTimeoutMs ?? DEFAULT_COMPILE_TIMEOUT_MS;
    this.maxAutoInstallRounds = options.maxAutoInstallRounds ?? MAX_AUTO_INSTALL_ROUNDS;
    this.customRunLatexmk = options.runLatexmk;
  }

  status(): Promise<CompilerRuntimeStatus> {
    return this.texLive.getStatus();
  }

  async compile(request: CompilerRequest): Promise<CompilerOutput> {
    if (this.activeAbortController) {
      throw new Error("A LaTeX compilation is already running");
    }

    const started = performance.now();
    const controller = new AbortController();
    this.activeAbortController = controller;
    this.cancelled = false;

    const timeoutHandle = setTimeout(() => {
      if (!this.cancelled) {
        controller.abort(new Error(`Compilation timed out after ${Math.round(this.compileTimeoutMs / 1000)}s`));
      }
    }, this.compileTimeoutMs);
    timeoutHandle.unref?.();

    let accumulatedLog = "";
    const appendLog = (text: string): void => {
      if (!text) return;
      if (accumulatedLog.length < MAX_LOG_CHARACTERS) {
        accumulatedLog += text.slice(0, MAX_LOG_CHARACTERS - accumulatedLog.length);
      }
    };

    try {
      const { canonicalWorkspace, canonicalOutput, compileTarget, rootAbsolutePath } = await this.validatePaths(request);

      const rootBase = path.basename(compileTarget, path.extname(compileTarget));
      const pdfPath = path.join(canonicalOutput, `${rootBase}.pdf`);
      const synctexPath = path.join(canonicalOutput, `${rootBase}.synctex.gz`);
      const synctexPlainPath = path.join(canonicalOutput, `${rootBase}.synctex`);
      const logPath = path.join(canonicalOutput, `${rootBase}.log`);
      const bibLogPath = path.join(canonicalOutput, `${rootBase}.blg`);
      const bcfPath = path.join(canonicalOutput, `${rootBase}.bcf`);
      const bblPath = path.join(canonicalOutput, `${rootBase}.bbl`);

      // Step 1: Ensure app-managed TeX Live is ready (instant & offline when already installed).
      try {
        await this.texLive.ensureReady({
          signal: controller.signal,
          ...(request.onStatus ? { onStatus: request.onStatus } : {}),
          onLog: (chunk) => {
            appendLog(chunk);
            request.onOutput(chunk);
          }
        });
      } catch (caught) {
        if (this.cancelled || caught instanceof TeXLiveCancelledError) {
          return this.buildCancelledOutput(started, accumulatedLog);
        }
        if (caught instanceof TeXLiveNetworkError) {
          const missing = caught.missingPackages.length > 0 ? caught.missingPackages : [`TeX Live ${this.texLive.texLiveYear}`];
          return this.buildOfflineOutput(started, accumulatedLog, missing, caught.message);
        }
        throw caught;
      }

      const installedPackages: string[] = [];
      const installedPackageSet = new Set<string>();
      const attemptedResourceKeys = new Set<string>();
      let scannedSourcePredeclarations = false;

      for (let round = 0; round <= this.maxAutoInstallRounds; round++) {
        if (this.cancelled || controller.signal.aborted) {
          return this.buildCancelledOutput(started, accumulatedLog);
        }

        // Clean working build artifacts so failed passes never reuse stale files.
        await Promise.all(
          [pdfPath, synctexPath, synctexPlainPath, logPath, bibLogPath, bcfPath, bblPath].map((file) =>
            rm(file, { force: true }).catch(() => undefined)
          )
        );

        await this.texLive.ensureRuntimeCacheDirectories();

        if (round === 0) {
          request.onStatus?.(`Compiling with ${request.engine}…`);
        } else {
          request.onStatus?.("Recompiling with installed packages…", "Recompiling…");
        }

        const latexmkExe = this.texLive.getExecutablePath("latexmk");
        const latexmkArgs = buildLatexmkArguments(request.engine, canonicalOutput, compileTarget);
        const env = this.texLive.getEnvironment();

        let passOutput = "";
        const passResult = await this.executeLatexmk({
          executable: latexmkExe,
          args: latexmkArgs,
          cwd: canonicalWorkspace,
          env,
          signal: controller.signal,
          onOutput: (chunk) => {
            if (passOutput.length < MAX_LOG_CHARACTERS) {
              passOutput += chunk.slice(0, MAX_LOG_CHARACTERS - passOutput.length);
            }
            request.onOutput(chunk);
          }
        });

        if (this.cancelled || passResult.cancelled) {
          appendLog(passOutput);
          return this.buildCancelledOutput(started, accumulatedLog);
        }

        const fileLog = await readFile(logPath, "utf8").catch(() => "");
        const bibliographyLog = await readFile(bibLogPath, "utf8").catch(() => "");
        const passCombinedLog = `${passOutput}\n${fileLog}\n${bibliographyLog}`.slice(0, MAX_LOG_CHARACTERS);
        const hasPdf = await stat(pdfPath).then((info) => info.isFile() && info.size > 0).catch(() => false);
        const resolvedSyncTeX = (await access(synctexPath).then(() => synctexPath).catch(() => undefined))
          ?? (await access(synctexPlainPath).then(() => synctexPlainPath).catch(() => undefined));
        const success = passResult.exitCode === 0 && hasPdf;

        // Detect missing TeX Live packages/fonts whenever the pass failed.
        const missingFromLog = success ? [] : detectMissingTeXResources(passCombinedLog);
        const unseenLogMissing = missingFromLog.filter((item) => !attemptedResourceKeys.has(resourceKey(item)));

        if (!success && round < this.maxAutoInstallRounds && unseenLogMissing.length > 0) {
          const batchCandidates: MissingTeXResource[] = [...unseenLogMissing];

          // Batch-discover any other declared TeX Live packages in the root document on the first
          // missing-package failure so multi-package documents install in a single tlmgr transaction.
          if (!scannedSourcePredeclarations) {
            scannedSourcePredeclarations = true;
            const declared = await this.readDeclaredMissingResources(rootAbsolutePath, canonicalWorkspace);
            for (const item of declared) {
              const key = resourceKey(item);
              if (!attemptedResourceKeys.has(key) && !batchCandidates.some((existing) => resourceKey(existing) === key)) {
                batchCandidates.push(item);
              }
            }
          }

          for (const item of batchCandidates) {
            attemptedResourceKeys.add(resourceKey(item));
          }

          try {
            const installResult = await this.texLive.installMissingResources(batchCandidates, {
              signal: controller.signal,
              ...(request.onStatus ? { onStatus: request.onStatus } : {}),
              onLog: (chunk) => {
                appendLog(chunk);
                request.onOutput(chunk);
              }
            });
            if (installResult.log) {
              appendLog(`\n--- Easy LaTeX TeX Live Package Manager ---\n${installResult.log}\n`);
            }
            if (installResult.installedPackages.length > 0) {
              for (const pkg of installResult.installedPackages) {
                if (!installedPackageSet.has(pkg)) {
                  installedPackageSet.add(pkg);
                  installedPackages.push(pkg);
                }
              }
              continue;
            }
          } catch (caught) {
            if (this.cancelled || caught instanceof TeXLiveCancelledError) {
              return this.buildCancelledOutput(started, `${accumulatedLog}\n${passCombinedLog}`);
            }
            if (caught instanceof TeXLiveNetworkError) {
              const missing =
                caught.missingPackages.length > 0
                  ? caught.missingPackages
                  : unseenLogMissing.map((item) => item.name);
              const existingDiagnostics = parseLatexLog(passCombinedLog);
              return this.buildOfflineOutput(
                started,
                `${accumulatedLog}\n${passCombinedLog}`,
                missing,
                formatOfflineErrorMessage(missing),
                existingDiagnostics.errors,
                existingDiagnostics.warnings
              );
            }
            throw caught;
          }
        }

        // Build final result for this pass.
        const fullLog = accumulatedLog ? `${accumulatedLog}\n${passCombinedLog}`.slice(-MAX_LOG_CHARACTERS) : passCombinedLog;
        const diagnostics = parseLatexLog(success && fileLog ? fileLog : passCombinedLog);
        if (!success && diagnostics.errors.length === 0) {
          diagnostics.errors.push({
            severity: "error",
            message: `Compilation failed (exit code ${String(passResult.exitCode)}). See the technical log for details.`
          });
        }

        return {
          success,
          cancelled: false,
          exitCode: passResult.exitCode,
          duration: Math.round(performance.now() - started),
          log: fullLog,
          ...(hasPdf ? { pdfPath } : {}),
          ...(resolvedSyncTeX ? { synctexPath: resolvedSyncTeX } : {}),
          errors: diagnostics.errors,
          warnings: diagnostics.warnings,
          ...(installedPackages.length > 0 ? { installedPackages } : {})
        };
      }

      return {
        success: false,
        cancelled: false,
        exitCode: 1,
        duration: Math.round(performance.now() - started),
        log: accumulatedLog,
        errors: [
          {
            severity: "error",
            message: "Compilation failed after automatic package installation attempts. See the technical log for details."
          }
        ],
        warnings: [],
        ...(installedPackages.length > 0 ? { installedPackages } : {})
      };
    } finally {
      clearTimeout(timeoutHandle);
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }

  cancel(): Promise<boolean> {
    const controller = this.activeAbortController;
    if (!controller) return Promise.resolve(false);
    this.cancelled = true;
    controller.abort(new TeXLiveCancelledError());
    return Promise.resolve(true);
  }

  private async validatePaths(request: CompilerRequest): Promise<{
    canonicalWorkspace: string;
    canonicalOutput: string;
    compileTarget: string;
    rootAbsolutePath: string;
  }> {
    const canonicalWorkspace = await realpath(request.workspacePath);
    const canonicalOutput = await realpath(request.outputDirectory);

    const rawRoot = request.rootDocument.trim();
    if (!rawRoot || rawRoot.includes("\0")) {
      throw new Error("Root document path is invalid");
    }

    if (path.isAbsolute(rawRoot)) {
      const canonicalTarget = await realpath(rawRoot);
      const inWorkspace = isInsideDirectory(canonicalWorkspace, canonicalTarget);
      const inOutput = isInsideDirectory(canonicalOutput, canonicalTarget);
      if (!inWorkspace && !inOutput) {
        throw new Error("Root document is outside the active workspace and build directory");
      }
      const compileTarget = inWorkspace
        ? path.relative(canonicalWorkspace, canonicalTarget)
        : canonicalTarget;
      return {
        canonicalWorkspace,
        canonicalOutput,
        compileTarget,
        rootAbsolutePath: canonicalTarget
      };
    }

    const candidate = path.resolve(canonicalWorkspace, rawRoot);
    const canonicalTarget = await realpath(candidate);
    if (!isInsideDirectory(canonicalWorkspace, canonicalTarget)) {
      throw new Error("Root document escapes the active project workspace");
    }
    return {
      canonicalWorkspace,
      canonicalOutput,
      compileTarget: path.relative(canonicalWorkspace, canonicalTarget),
      rootAbsolutePath: canonicalTarget
    };
  }

  private async readDeclaredMissingResources(
    rootAbsolutePath: string,
    workspacePath: string
  ): Promise<MissingTeXResource[]> {
    try {
      const content = await readFile(rootAbsolutePath, "utf8");
      const declared = extractDeclaredSourceResources(content);
      return declared.filter((item) => {
        if (item.kind !== "file") return true;
        // Skip files that exist directly in the project workspace (custom local .sty/.cls/.bst).
        return !existsSync(path.join(workspacePath, item.name));
      });
    } catch {
      return [];
    }
  }

  private executeLatexmk(args: {
    executable: string;
    args: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
    onOutput: (chunk: string) => void;
  }): Promise<{ exitCode: number | null; output: string; cancelled: boolean }> {
    if (this.customRunLatexmk) {
      return this.customRunLatexmk(args);
    }
    return spawnCancellableProcess(args.executable, args.args, {
      cwd: args.cwd,
      env: args.env,
      platform: this.texLive.platform,
      signal: args.signal,
      onOutput: args.onOutput,
      maxOutputChars: MAX_LOG_CHARACTERS
    });
  }

  private buildCancelledOutput(started: number, log: string): CompilerOutput {
    return {
      success: false,
      cancelled: true,
      exitCode: null,
      duration: Math.round(performance.now() - started),
      log: log.slice(-MAX_LOG_CHARACTERS),
      errors: [],
      warnings: []
    };
  }

  private buildOfflineOutput(
    started: number,
    log: string,
    missingPackages: string[],
    message: string,
    extraErrors: Diagnostic[] = [],
    warnings: Diagnostic[] = []
  ): CompilerOutput {
    const errors: Diagnostic[] = [{ severity: "error", message }];
    for (const err of extraErrors) {
      if (err.message !== message) errors.push(err);
    }
    return {
      success: false,
      cancelled: false,
      exitCode: 1,
      duration: Math.round(performance.now() - started),
      log: log.slice(-MAX_LOG_CHARACTERS),
      // Deliberately omit pdfPath and synctexPath so the previous successful PDF preview is preserved.
      offlineRequired: true,
      missingPackages,
      errors,
      warnings
    };
  }
}
