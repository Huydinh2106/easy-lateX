import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CompilerRuntimeStatus } from "@easy-latex/shared-types";
import { syncManagedTeXLiveFonts } from "./TeXLiveFontRegistry";
import type { MissingTeXResource } from "./TeXLiveMissingPackageDetector";
import {
  buildManagedTeXLiveEnv,
  buildPortableInstallProfile,
  COMPACT_CORE_PACKAGES,
  MANAGED_TEXLIVE_YEAR,
  READY_MARKER_FILENAME,
  resolveCoreFormatPaths,
  resolveInstallTlPerl,
  resolveManagedCachePaths,
  resolveTeXLiveArch,
  resolveTeXLiveExecutable,
  resolveTlmgrInvocation
} from "./TeXLivePaths";
import {
  downloadFileToPath,
  isLikelyNetworkError,
  loadCachedPackageCatalog,
  parseTlpdbSummary,
  resolveMatchingTeXLiveRepository,
  resolveResourcesFromCatalog,
  TeXLiveCancelledError,
  TeXLiveNetworkError,
  VALID_TEXLIVE_PACKAGE_NAME,
  type LocalTlpdbSummary,
  type ResolvedTeXLiveRepository,
  type TeXLivePackageCatalog
} from "./TeXLiveRepository";

interface ReadyMarker {
  schemaVersion: 1;
  texLiveYear: string;
  architecture: string;
  bootstrappedAt: number;
  repositoryUrl?: string;
}

export interface TeXLiveOperationOptions {
  signal?: AbortSignal;
  onStatus?: (message: string, detail?: string) => void;
  onLog?: (chunk: string) => void;
}

export interface InstallMissingResult {
  installedPackages: string[];
  unresolvedResources: MissingTeXResource[];
  log: string;
}

export interface TeXLiveManagerOptions {
  rootDirectory: string;
  seedDirectory?: string;
  texLiveYear?: string;
  repositoryOverride?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  /** Optional custom resolver for deterministic unit testing. */
  resolveRepository?: (args: {
    expectedYear: string;
    minScriptsRevision: number;
    preferredRepositoryUrl?: string;
    excludeUrls?: ReadonlySet<string>;
    signal?: AbortSignal;
  }) => Promise<ResolvedTeXLiveRepository>;
  /** Optional custom tlmgr executor for deterministic unit testing. */
  runTlmgr?: (args: string[], options: TeXLiveOperationOptions) => Promise<{ exitCode: number | null; output: string }>;
}

function killProcessTree(child: ChildProcess, platform: NodeJS.Platform): void {
  if (!child.pid) return;
  if (platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
      shell: false,
      windowsHide: true,
      stdio: "ignore"
    });
    killer.unref();
    try {
      child.kill();
    } catch {
      // Ignore already exited process.
    }
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // Ignore already exited process.
    }
  }
  const timer = setTimeout(() => {
    if (!child.pid || child.exitCode !== null) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore already exited process.
      }
    }
  }, 1500);
  timer.unref();
}

export function spawnCancellableProcess(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    signal?: AbortSignal;
    onOutput?: (chunk: string) => void;
    maxOutputChars?: number;
  }
): Promise<{ exitCode: number | null; output: string; cancelled: boolean }> {
  const platform = options.platform ?? process.platform;
  const maxOutputChars = options.maxOutputChars ?? 2 * 1024 * 1024;

  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      resolve({ exitCode: null, output: "", cancelled: true });
      return;
    }

    const child = spawn(command, args, {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      env: options.env,
      detached: platform !== "win32",
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });

    let output = "";
    let cancelled = false;

    const append = (chunk: Buffer): void => {
      const text = chunk.toString("utf8");
      if (output.length < maxOutputChars) {
        output += text.slice(0, maxOutputChars - output.length);
      }
      options.onOutput?.(text);
    };

    const onAbort = (): void => {
      cancelled = true;
      killProcessTree(child, platform);
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.once("error", (error) => {
      options.signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.once("close", (code) => {
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ exitCode: code, output, cancelled });
    });
  });
}

function isTlmgrStaleOrCrossReleaseOutput(output: string): boolean {
  return /(?:seems to be older than the local installation|older than remote repository|newer than remote repository|Cross release updates|not match|mismatch)/i.test(
    output
  );
}

function isTlmgrNetworkFailureOutput(output: string): boolean {
  return /(?:TLPDB::from_file could not|cannot setup TLPDB|Maybe the repository setting should be changed|downloading did not succeed|download failed|Connection refused|cannot contact|could not connect|Could not resolve host|Connection timed out|Failed to connect|Cannot load TeX Live database|TLDownload|Unable to download|No such host|Network is unreachable|Temporary failure in name resolution|transfer failed|curl.*failed|LWP failed)/i.test(
    output
  );
}

/**
 * Manages Easy LaTeX's compact, self-contained local TeX Live installation.
 *
 * - Runs completely isolated inside Easy LaTeX's app data directory (never relies on Docker or host TeX).
 * - Shared across all projects in Easy LaTeX.
 * - Bootstraps automatically on first Compile (or seeds offline from a bundled compact seed if present).
 * - Resolves and installs missing packages on demand strictly from a matching-version TeX Live repository.
 * - Works 100% offline for documents whose packages are already installed.
 */
export class TeXLiveManager {
  readonly rootDirectory: string;
  readonly seedDirectory: string | undefined;
  readonly texLiveYear: string;
  readonly repositoryOverride: string | undefined;
  readonly platform: NodeJS.Platform;
  readonly arch: string;

  private readonly customResolveRepository: TeXLiveManagerOptions["resolveRepository"];
  private readonly customRunTlmgr: TeXLiveManagerOptions["runTlmgr"];
  private mutationQueue: Promise<unknown> = Promise.resolve();
  private cachedCatalog: TeXLivePackageCatalog | null = null;
  private lastVerifiedRepositoryUrl: string | undefined;

  constructor(options: TeXLiveManagerOptions) {
    this.rootDirectory = path.resolve(options.rootDirectory);
    this.seedDirectory = options.seedDirectory ? path.resolve(options.seedDirectory) : undefined;
    this.texLiveYear = options.texLiveYear ?? MANAGED_TEXLIVE_YEAR;
    this.repositoryOverride = options.repositoryOverride?.trim() || undefined;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.customResolveRepository = options.resolveRepository;
    this.customRunTlmgr = options.runTlmgr;
  }

  getEnvironment(): NodeJS.ProcessEnv {
    return buildManagedTeXLiveEnv(this.rootDirectory, {
      platform: this.platform,
      arch: this.arch
    });
  }

  getExecutablePath(tool: Parameters<typeof resolveTeXLiveExecutable>[1]): string {
    return resolveTeXLiveExecutable(this.rootDirectory, tool, this.platform, this.arch);
  }

  async ensureRuntimeCacheDirectories(): Promise<void> {
    const paths = resolveManagedCachePaths(this.rootDirectory, this.platform);
    await Promise.all([
      mkdir(paths.homeDir, { recursive: true }),
      mkdir(paths.tmpDir, { recursive: true }),
      mkdir(paths.fontCacheDir, { recursive: true })
    ]);
  }

  async getLocalSummary(dir: string = this.rootDirectory): Promise<LocalTlpdbSummary> {
    const tlpdbPath = path.join(dir, "tlpkg", "texlive.tlpdb");
    try {
      const content = await readFile(tlpdbPath, "utf8");
      return parseTlpdbSummary(content, this.texLiveYear);
    } catch {
      return {
        releaseYear: this.texLiveYear,
        revision: 0,
        scriptsRevision: 0,
        installedPackages: new Set<string>()
      };
    }
  }

  private async readReadyMarker(): Promise<ReadyMarker | null> {
    try {
      const raw = JSON.parse(await readFile(path.join(this.rootDirectory, READY_MARKER_FILENAME), "utf8")) as Partial<ReadyMarker>;
      if (
        raw.schemaVersion === 1 &&
        typeof raw.texLiveYear === "string" &&
        typeof raw.architecture === "string" &&
        typeof raw.bootstrappedAt === "number"
      ) {
        return raw as ReadyMarker;
      }
      return null;
    } catch {
      return null;
    }
  }

  private async writeReadyMarker(year: string, repositoryUrl?: string): Promise<void> {
    const marker: ReadyMarker = {
      schemaVersion: 1,
      texLiveYear: year,
      architecture: resolveTeXLiveArch(this.platform, this.arch),
      bootstrappedAt: Date.now(),
      ...(repositoryUrl ? { repositoryUrl } : {})
    };
    await writeFile(path.join(this.rootDirectory, READY_MARKER_FILENAME), `${JSON.stringify(marker, null, 2)}\n`, "utf8");
  }

  private checkEnginesPresent(): CompilerRuntimeStatus["engines"] {
    return {
      pdflatex: existsSync(this.getExecutablePath("pdflatex")),
      xelatex: existsSync(this.getExecutablePath("xelatex")),
      lualatex: existsSync(this.getExecutablePath("lualatex")),
      bibtex: existsSync(this.getExecutablePath("bibtex")),
      biber: existsSync(this.getExecutablePath("biber")),
      latexmk: existsSync(this.getExecutablePath("latexmk")),
      tlmgr: existsSync(this.getExecutablePath("tlmgr"))
    };
  }

  private isCoreInstalledLocally(): boolean {
    const engines = this.checkEnginesPresent();
    return (
      engines.pdflatex &&
      engines.xelatex &&
      engines.lualatex &&
      engines.bibtex &&
      engines.biber &&
      engines.latexmk &&
      engines.tlmgr
    );
  }

  private hasCoreFormatsLocally(dir: string = this.rootDirectory): boolean {
    return resolveCoreFormatPaths(dir).every((fmtPath) => existsSync(fmtPath));
  }

  async getStatus(): Promise<CompilerRuntimeStatus> {
    const engines = this.checkEnginesPresent();
    const marker = await this.readReadyMarker();
    const summary = await this.getLocalSummary();
    const architecture = resolveTeXLiveArch(this.platform, this.arch);
    const corePresent = this.isCoreInstalledLocally();
    const formatsPresent = this.hasCoreFormatsLocally();
    const installed = Boolean(
      corePresent && formatsPresent && (marker?.architecture === architecture || summary.installedPackages.size > 0)
    );
    const repositoryUrl = this.lastVerifiedRepositoryUrl ?? marker?.repositoryUrl ?? summary.repositoryUrl;

    return {
      runtime: "managed-texlive",
      installed,
      offlineReady: installed,
      texLiveYear: summary.releaseYear || marker?.texLiveYear || this.texLiveYear,
      architecture,
      installedPackageCount: summary.installedPackages.size,
      engines,
      ...(repositoryUrl ? { repositoryUrl } : {})
    };
  }

  /**
   * Ensures the compact managed TeX Live runtime is installed and ready.
   * - If already installed locally with built formats -> returns immediately with ZERO network calls.
   * - If a bundled seed exists -> copies it locally (works offline!).
   * - If binaries exist but core `.fmt` formats are missing -> self-heals offline from the seed or `fmtutil-sys`.
   * - Otherwise -> bootstraps portable TeX Live from the matching-version TeX Live repository.
   */
  async ensureReady(options: TeXLiveOperationOptions = {}): Promise<void> {
    if (this.isCoreInstalledLocally() && this.hasCoreFormatsLocally()) {
      const marker = await this.readReadyMarker();
      if (marker && marker.architecture === resolveTeXLiveArch(this.platform, this.arch)) {
        await this.ensureRuntimeCacheDirectories();
        return;
      }
    }

    return this.enqueueMutation(async () => {
      if (options.signal?.aborted) throw new TeXLiveCancelledError();
      const architecture = resolveTeXLiveArch(this.platform, this.arch);
      const existingMarker = await this.readReadyMarker();
      if (this.isCoreInstalledLocally() && this.hasCoreFormatsLocally() && existingMarker?.architecture === architecture) {
        await this.ensureRuntimeCacheDirectories();
        return;
      }

      const hasValidSeed = Boolean(
        this.seedDirectory &&
          this.seedDirectory !== this.rootDirectory &&
          existsSync(path.join(this.seedDirectory, "tlpkg", "texlive.tlpdb")) &&
          this.hasCoreFormatsLocally(this.seedDirectory)
      );

      // 1. Offline-first: seed from bundled compact TeX Live directory if not yet installed,
      //    or when repairing a broken format-less installation whose packages are a subset of the seed.
      let shouldSeedFromBundle = hasValidSeed && !this.isCoreInstalledLocally();
      if (!shouldSeedFromBundle && hasValidSeed && !this.hasCoreFormatsLocally() && this.seedDirectory) {
        const [localSummary, seedSummary] = await Promise.all([
          this.getLocalSummary(this.rootDirectory),
          this.getLocalSummary(this.seedDirectory)
        ]);
        const localIsSubsetOfSeed = [...localSummary.installedPackages].every((pkg) =>
          seedSummary.installedPackages.has(pkg)
        );
        if (localIsSubsetOfSeed) {
          shouldSeedFromBundle = true;
        }
      }

      if (shouldSeedFromBundle && this.seedDirectory) {
        options.onStatus?.(`Preparing built-in TeX Live ${this.texLiveYear}…`, "Preparing TeX Live…");
        const parentDir = path.dirname(this.rootDirectory);
        await mkdir(parentDir, { recursive: true });
        const stagingDir = path.join(parentDir, `.texlive-seed-${String(process.pid)}-${String(Date.now())}`);
        try {
          await cp(this.seedDirectory, stagingDir, {
            recursive: true,
            force: true,
            verbatimSymlinks: true
          });
          await rm(this.rootDirectory, { recursive: true, force: true });
          await rename(stagingDir, this.rootDirectory);
        } catch (error) {
          await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
          throw error;
        }
        await this.hardenTexmfConfig();
        await this.ensureRuntimeCacheDirectories();
        await syncManagedTeXLiveFonts(this.rootDirectory, this.getEnvironment(), {
          platform: this.platform,
          arch: this.arch,
          invalidateLuaOtfCache: true
        });
        const summary = await this.getLocalSummary();
        await this.writeReadyMarker(summary.releaseYear || this.texLiveYear, summary.repositoryUrl);
        return;
      }

      // 2. If binaries already exist (e.g. pre-populated root or previous install missing `.fmt` files),
      //    self-heal missing formats and finalize cleanly offline.
      if (this.isCoreInstalledLocally()) {
        await this.hardenTexmfConfig();
        await this.ensureRuntimeCacheDirectories();
        if (!this.hasCoreFormatsLocally()) {
          options.onStatus?.(`Rebuilding TeX Live ${this.texLiveYear} format files…`, "Building TeX formats…");
          await this.rebuildFormats(options);
        }
        await syncManagedTeXLiveFonts(this.rootDirectory, this.getEnvironment(), {
          platform: this.platform,
          arch: this.arch,
          invalidateLuaOtfCache: true
        });
        const summary = await this.getLocalSummary();
        await this.writeReadyMarker(summary.releaseYear || this.texLiveYear, summary.repositoryUrl);
        return;
      }

      // 3. First-time bootstrap from matching-version TeX Live repository.
      await this.bootstrapCompactTeXLive(options);
    });
  }

  /**
   * Resolves missing TeX resources against the matching-version TeX Live catalog,
   * downloads and installs any missing TeX Live packages into the shared managed tree,
   * and updates font registries.
   */
  async installMissingResources(
    resources: readonly MissingTeXResource[],
    options: TeXLiveOperationOptions = {}
  ): Promise<InstallMissingResult> {
    if (resources.length === 0) {
      return { installedPackages: [], unresolvedResources: [], log: "" };
    }

    return this.enqueueMutation(async () => {
      if (options.signal?.aborted) throw new TeXLiveCancelledError();

      const localSummary = await this.getLocalSummary();
      const targetYear = localSummary.releaseYear || this.texLiveYear;
      let catalog = await this.getOrLoadCatalog(targetYear, localSummary.scriptsRevision, options);

      let resolution = resolveResourcesFromCatalog(catalog, resources, localSummary.installedPackages);

      // If catalog was loaded from an older local cache and didn't know a resource, refresh once if online.
      if (resolution.packagesToInstall.length === 0 && resolution.unresolved.length > 0 && !this.repositoryOverride) {
        const ageMs = Date.now() - catalog.builtAt;
        if (ageMs > 7 * 24 * 60 * 60 * 1000) {
          try {
            const refreshed = await this.resolveRepositoryInternal(targetYear, localSummary.scriptsRevision, options.signal);
            this.cachedCatalog = refreshed.catalog;
            this.lastVerifiedRepositoryUrl = refreshed.url;
            catalog = refreshed.catalog;
            resolution = resolveResourcesFromCatalog(catalog, resources, localSummary.installedPackages);
          } catch (error) {
            if (error instanceof TeXLiveCancelledError) throw error;
            // Keep cached catalog decision when offline.
          }
        }
      }

      const packagesToInstall = resolution.packagesToInstall.filter((pkg) => VALID_TEXLIVE_PACKAGE_NAME.test(pkg));
      if (packagesToInstall.length === 0) {
        return {
          installedPackages: [],
          unresolvedResources: resolution.unresolved,
          log: ""
        };
      }

      const previewLabel =
        packagesToInstall.length <= 3
          ? packagesToInstall.join(", ")
          : `${packagesToInstall.slice(0, 2).join(", ")} +${packagesToInstall.length - 2}`;
      options.onStatus?.(
        `Installing missing TeX Live packages: ${packagesToInstall.join(", ")}…`,
        `Installing ${previewLabel}…`
      );

      const installOutcome = await this.installPackagesWithFailover(packagesToInstall, targetYear, localSummary.scriptsRevision, options);

      const afterSummary = await this.getLocalSummary();
      const newlyPresent = packagesToInstall.filter(
        (pkg) => afterSummary.installedPackages.has(pkg) && !localSummary.installedPackages.has(pkg)
      );
      const actuallyInstalled =
        newlyPresent.length > 0
          ? newlyPresent
          : installOutcome.succeeded && this.customRunTlmgr
            ? packagesToInstall
            : [];

      if (actuallyInstalled.length > 0) {
        await syncManagedTeXLiveFonts(this.rootDirectory, this.getEnvironment(), {
          platform: this.platform,
          arch: this.arch,
          invalidateLuaOtfCache: true
        });
        if (this.isCoreInstalledLocally()) {
          await this.writeReadyMarker(targetYear, this.lastVerifiedRepositoryUrl).catch(() => undefined);
        }
      }

      return {
        installedPackages: actuallyInstalled,
        unresolvedResources: resolution.unresolved,
        log: installOutcome.log
      };
    });
  }

  private async getOrLoadCatalog(
    targetYear: string,
    minScriptsRevision: number,
    options: TeXLiveOperationOptions
  ): Promise<TeXLivePackageCatalog> {
    if (this.cachedCatalog && this.cachedCatalog.year === targetYear) {
      return this.cachedCatalog;
    }
    const diskCatalog = await loadCachedPackageCatalog(this.rootDirectory, targetYear);
    if (diskCatalog) {
      this.cachedCatalog = diskCatalog;
      if (!this.lastVerifiedRepositoryUrl) this.lastVerifiedRepositoryUrl = diskCatalog.repositoryUrl;
      return diskCatalog;
    }

    options.onStatus?.(`Fetching TeX Live ${targetYear} package index…`, "Updating package index…");
    try {
      const resolved = await this.resolveRepositoryInternal(targetYear, minScriptsRevision, options.signal);
      this.cachedCatalog = resolved.catalog;
      this.lastVerifiedRepositoryUrl = resolved.url;
      return resolved.catalog;
    } catch (error) {
      if (error instanceof TeXLiveCancelledError) throw error;
      if (error instanceof TeXLiveNetworkError) throw error;
      if (isLikelyNetworkError(error)) {
        throw new TeXLiveNetworkError(
          `Internet connection required to look up missing TeX Live ${targetYear} packages.`,
          [],
          { cause: error }
        );
      }
      throw error;
    }
  }

  private async installPackagesWithFailover(
    packages: readonly string[],
    targetYear: string,
    minScriptsRevision: number,
    options: TeXLiveOperationOptions
  ): Promise<{ succeeded: boolean; log: string }> {
    const triedUrls = new Set<string>();
    const marker = await this.readReadyMarker();
    let repoUrl = this.repositoryOverride ?? this.lastVerifiedRepositoryUrl ?? marker?.repositoryUrl;
    let combinedLog = "";

    for (let attempt = 0; attempt < 3; attempt++) {
      if (options.signal?.aborted) throw new TeXLiveCancelledError();

      if (!repoUrl || triedUrls.has(repoUrl)) {
        try {
          const resolved = await this.resolveRepositoryInternal(targetYear, minScriptsRevision, options.signal, triedUrls);
          repoUrl = resolved.url;
          this.cachedCatalog = resolved.catalog;
          this.lastVerifiedRepositoryUrl = resolved.url;
        } catch (error) {
          if (error instanceof TeXLiveCancelledError) throw error;
          throw new TeXLiveNetworkError(
            `Internet connection required to download missing LaTeX package(s): ${packages.join(", ")}.`,
            [...packages],
            { cause: error }
          );
        }
      }

      triedUrls.add(repoUrl);
      const tlmgrResult = await this.executeTlmgr(["--repository", repoUrl, "install", ...packages], options);
      combinedLog += `${tlmgrResult.output}\n`;

      if (tlmgrResult.exitCode === 0) {
        this.lastVerifiedRepositoryUrl = repoUrl;
        return { succeeded: true, log: combinedLog };
      }

      if (isTlmgrStaleOrCrossReleaseOutput(tlmgrResult.output)) {
        // Mirror is either out of sync or has moved to another TeX Live release year; try another matching mirror.
        repoUrl = undefined;
        continue;
      }

      if (isTlmgrNetworkFailureOutput(tlmgrResult.output)) {
        if (this.repositoryOverride) {
          throw new TeXLiveNetworkError(
            `Internet connection required to download missing LaTeX package(s): ${packages.join(", ")}.`,
            [...packages]
          );
        }
        repoUrl = undefined;
        continue;
      }

      // Non-network tlmgr error (e.g. a package not available in repo); stop retrying.
      return { succeeded: false, log: combinedLog };
    }

    throw new TeXLiveNetworkError(
      `Internet connection required to download missing LaTeX package(s): ${packages.join(", ")}.`,
      [...packages]
    );
  }

  private async bootstrapCompactTeXLive(options: TeXLiveOperationOptions): Promise<void> {
    options.onStatus?.(`Setting up compact TeX Live ${this.texLiveYear}…`, `Setting up TeX Live ${this.texLiveYear}…`);

    let resolvedRepo: ResolvedTeXLiveRepository;
    try {
      resolvedRepo = await this.resolveRepositoryInternal(this.texLiveYear, 0, options.signal);
    } catch (error) {
      if (error instanceof TeXLiveCancelledError) throw error;
      throw new TeXLiveNetworkError(
        `Internet connection required to download the TeX Live ${this.texLiveYear} compiler on first compile.`,
        [`TeX Live ${this.texLiveYear}`],
        { cause: error }
      );
    }

    this.cachedCatalog = resolvedRepo.catalog;
    this.lastVerifiedRepositoryUrl = resolvedRepo.url;

    await mkdir(this.rootDirectory, { recursive: true });
    await this.ensureRuntimeCacheDirectories();

    // Step 1: Install portable TeX Live infrastructure (`scheme-infraonly`) if `tlmgr` is not yet present.
    if (!existsSync(this.getExecutablePath("tlmgr"))) {
      await this.runInstallTlInfra(resolvedRepo.url, options);
    }

    await this.hardenTexmfConfig();

    // Configure portable options (no docs, no sources, no autobackups) so installs stay compact and fast.
    await this.executeTlmgr(["option", "repository", resolvedRepo.url], options).catch(() => undefined);
    await this.executeTlmgr(["option", "docfiles", "0"], options).catch(() => undefined);
    await this.executeTlmgr(["option", "srcfiles", "0"], options).catch(() => undefined);
    await this.executeTlmgr(["option", "autobackup", "0"], options).catch(() => undefined);

    // Step 2: Install the compact core engine set (pdfLaTeX, XeLaTeX, LuaLaTeX, BibTeX, Biber, latexmk, SyncTeX).
    const localSummary = await this.getLocalSummary();
    const availableInCatalog = new Set(resolvedRepo.catalog.packages);
    const neededCore = COMPACT_CORE_PACKAGES.filter(
      (pkg) => !localSummary.installedPackages.has(pkg) && (availableInCatalog.size === 0 || availableInCatalog.has(pkg))
    );

    if (neededCore.length > 0) {
      options.onStatus?.(
        `Installing compact TeX Live ${this.texLiveYear} engines (pdfLaTeX, XeLaTeX, LuaLaTeX, BibTeX, Biber)…`,
        "Installing TeX Live engines…"
      );
      await this.installPackagesWithFailover(neededCore, this.texLiveYear, localSummary.scriptsRevision, options);
    }

    await this.hardenTexmfConfig();
    await syncManagedTeXLiveFonts(this.rootDirectory, this.getEnvironment(), {
      platform: this.platform,
      arch: this.arch,
      invalidateLuaOtfCache: true
    });

    if (!this.isCoreInstalledLocally()) {
      throw new Error(`TeX Live ${this.texLiveYear} setup completed, but required compiler binaries are missing.`);
    }

    if (!this.hasCoreFormatsLocally()) {
      options.onStatus?.(`Building TeX Live ${this.texLiveYear} format files…`, "Building TeX formats…");
      await this.rebuildFormats(options);
    }

    if (!this.hasCoreFormatsLocally()) {
      throw new Error(`TeX Live ${this.texLiveYear} setup completed, but required engine format files are missing.`);
    }

    await this.writeReadyMarker(this.texLiveYear, this.lastVerifiedRepositoryUrl ?? resolvedRepo.url);
  }

  private async rebuildFormats(options: TeXLiveOperationOptions): Promise<void> {
    const fmtutilExe = this.getExecutablePath("fmtutil-sys");
    if (!existsSync(fmtutilExe)) return;
    await this.ensureRuntimeCacheDirectories();
    const result = await spawnCancellableProcess(
      fmtutilExe,
      ["--no-error-if-no-engine=luametatex,luajithbtex,luajittex,mfluajit", "--all"],
      {
        env: this.getEnvironment(),
        platform: this.platform,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.onLog ? { onOutput: options.onLog } : {})
      }
    );
    if (result.cancelled) throw new TeXLiveCancelledError();
    if (result.exitCode !== 0 && !this.hasCoreFormatsLocally()) {
      throw new Error(`Failed to rebuild TeX Live format files (exit ${String(result.exitCode)}): ${result.output.slice(-1000)}`);
    }
  }

  /**
   * Ensures every package in `COMPACT_CORE_PACKAGES` is installed into an already-bootstrapped
   * TeX Live tree (used by `compiler:prepare` / `compiler:bundle` when updating the preinstalled set).
   */
  async syncCorePackages(options: TeXLiveOperationOptions = {}): Promise<string[]> {
    await this.ensureReady(options);
    return this.enqueueMutation(async () => {
      if (options.signal?.aborted) throw new TeXLiveCancelledError();
      const localSummary = await this.getLocalSummary();
      const targetYear = localSummary.releaseYear || this.texLiveYear;
      const missingCore = COMPACT_CORE_PACKAGES.filter((pkg) => !localSummary.installedPackages.has(pkg));
      if (missingCore.length === 0) return [];

      const resolvedRepo = await this.resolveRepositoryInternal(
        targetYear,
        localSummary.scriptsRevision,
        options.signal
      );
      this.cachedCatalog = resolvedRepo.catalog;
      this.lastVerifiedRepositoryUrl = resolvedRepo.url;
      const availableInCatalog = new Set(resolvedRepo.catalog.packages);
      const toInstall = missingCore.filter((pkg) => availableInCatalog.size === 0 || availableInCatalog.has(pkg));
      if (toInstall.length === 0) return [];

      options.onStatus?.(
        `Installing ${String(toInstall.length)} preinstalled TeX Live ${targetYear} package(s)…`,
        "Installing LaTeX packages…"
      );
      await this.installPackagesWithFailover(toInstall, targetYear, localSummary.scriptsRevision, options);
      await this.hardenTexmfConfig();
      await syncManagedTeXLiveFonts(this.rootDirectory, this.getEnvironment(), {
        platform: this.platform,
        arch: this.arch,
        invalidateLuaOtfCache: true
      });
      await this.writeReadyMarker(targetYear, this.lastVerifiedRepositoryUrl ?? resolvedRepo.url);
      return toInstall;
    });
  }

  private async runInstallTlInfra(repositoryUrl: string, options: TeXLiveOperationOptions): Promise<void> {
    const { cacheDir } = resolveManagedCachePaths(this.rootDirectory);
    const stagingDir = path.join(cacheDir, `install-tl-${process.pid}-${Date.now()}`);
    const installerDir = path.join(stagingDir, "installer");
    await mkdir(installerDir, { recursive: true });

    try {
      const archiveName = this.platform === "win32" ? "install-tl.zip" : "install-tl-unx.tar.gz";
      const archivePath = path.join(stagingDir, archiveName);
      options.onStatus?.(`Downloading TeX Live ${this.texLiveYear} installer…`, "Downloading TeX Live…");

      const archiveUrl = `${repositoryUrl.replace(/\/+$/, "")}/${archiveName}`;
      if (archiveUrl.startsWith("file://") || path.isAbsolute(archiveUrl)) {
        const localSource = archiveUrl.startsWith("file://") ? new URL(archiveUrl).pathname : archiveUrl;
        await cp(localSource, archivePath);
      } else {
        try {
          await downloadFileToPath(archiveUrl, archivePath, {
            timeoutMs: 120_000,
            ...(options.signal ? { signal: options.signal } : {})
          });
        } catch (error) {
          if (error instanceof TeXLiveCancelledError) throw error;
          throw new TeXLiveNetworkError(
            `Internet connection required to download the TeX Live ${this.texLiveYear} installer.`,
            [`TeX Live ${this.texLiveYear}`],
            { cause: error }
          );
        }
      }

      if (options.signal?.aborted) throw new TeXLiveCancelledError();

      // Extract installer archive cleanly without shell invocation.
      const extractArgs =
        this.platform === "win32"
          ? ["-xf", archivePath, "-C", installerDir, "--strip-components=1"]
          : ["-xzf", archivePath, "-C", installerDir, "--strip-components=1"];
      const tarExe = this.platform === "win32" ? "tar.exe" : "/usr/bin/tar";
      const tarCommand = this.platform === "win32" || existsSync(tarExe) ? tarExe : "tar";
      const extractResult = await spawnCancellableProcess(tarCommand, extractArgs, {
        env: process.env,
        platform: this.platform,
        ...(options.signal ? { signal: options.signal } : {})
      });
      if (extractResult.cancelled) throw new TeXLiveCancelledError();
      if (extractResult.exitCode !== 0) {
        throw new Error(`Could not extract TeX Live installer: ${extractResult.output.trim()}`);
      }

      const profilePath = path.join(stagingDir, "texlive.profile");
      await writeFile(profilePath, buildPortableInstallProfile(this.rootDirectory, this.platform), "utf8");

      const perlExecutable = resolveInstallTlPerl(installerDir, this.platform);
      const installScript = path.join(installerDir, "install-tl");
      options.onStatus?.(`Initializing TeX Live ${this.texLiveYear} runtime…`, "Initializing TeX Live…");

      const installEnv: NodeJS.ProcessEnv = {
        ...process.env,
        TEXLIVE_INSTALL_ENV_NOCHECK: "1"
      };
      const installResult = await spawnCancellableProcess(
        perlExecutable,
        [installScript, "-no-gui", "-profile", profilePath, "-repository", repositoryUrl],
        {
          cwd: installerDir,
          env: installEnv,
          platform: this.platform,
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.onLog ? { onOutput: options.onLog } : {})
        }
      );
      if (installResult.cancelled) throw new TeXLiveCancelledError();
      if (installResult.exitCode !== 0) {
        if (isTlmgrNetworkFailureOutput(installResult.output)) {
          throw new TeXLiveNetworkError(
            `Internet connection required to complete TeX Live ${this.texLiveYear} setup.`,
            [`TeX Live ${this.texLiveYear}`]
          );
        }
        throw new Error(`TeX Live installer failed (exit ${String(installResult.exitCode)}): ${installResult.output.slice(-1000)}`);
      }
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async hardenTexmfConfig(): Promise<void> {
    const texmfCnfPath = path.join(this.rootDirectory, "texmf.cnf");
    let current = "";
    try {
      current = await readFile(texmfCnfPath, "utf8");
    } catch {
      current = [
        "TEXMFLOCAL = $SELFAUTOPARENT/texmf-local",
        "TEXMFHOME = $TEXMFLOCAL",
        "TEXMFVAR = $TEXMFSYSVAR",
        "TEXMFCONFIG = $TEXMFSYSCONFIG",
        ""
      ].join("\n");
    }

    const directives: Array<[string, string]> = [
      ["shell_escape", "0"],
      ["openout_any", "p"],
      ["max_print_line", "1000"]
    ];

    let updated = current;
    for (const [key, value] of directives) {
      const pattern = new RegExp(`^\\s*${key}\\s*=.*$`, "m");
      if (pattern.test(updated)) {
        updated = updated.replace(pattern, `${key} = ${value}`);
      } else {
        updated = `${updated.trimEnd()}\n${key} = ${value}\n`;
      }
    }

    if (updated !== current) {
      await writeFile(texmfCnfPath, updated, "utf8");
    }
  }

  private async resolveRepositoryInternal(
    expectedYear: string,
    minScriptsRevision: number,
    signal?: AbortSignal,
    excludeUrls?: ReadonlySet<string>
  ): Promise<ResolvedTeXLiveRepository> {
    if (this.customResolveRepository) {
      return this.customResolveRepository({
        expectedYear,
        minScriptsRevision,
        ...(this.lastVerifiedRepositoryUrl ? { preferredRepositoryUrl: this.lastVerifiedRepositoryUrl } : {}),
        ...(excludeUrls ? { excludeUrls } : {}),
        ...(signal ? { signal } : {})
      });
    }
    return resolveMatchingTeXLiveRepository({
      rootDir: this.rootDirectory,
      expectedYear,
      minScriptsRevision,
      ...(this.repositoryOverride ? { repositoryOverride: this.repositoryOverride } : {}),
      ...(this.lastVerifiedRepositoryUrl ? { preferredRepositoryUrl: this.lastVerifiedRepositoryUrl } : {}),
      ...(excludeUrls ? { excludeUrls } : {}),
      platform: this.platform,
      arch: this.arch,
      ...(signal ? { signal } : {})
    });
  }

  private async executeTlmgr(
    args: string[],
    options: TeXLiveOperationOptions
  ): Promise<{ exitCode: number | null; output: string }> {
    if (this.customRunTlmgr) {
      return this.customRunTlmgr(args, options);
    }
    await this.ensureRuntimeCacheDirectories();
    const { command, prefixArgs } = resolveTlmgrInvocation(this.rootDirectory, this.platform, this.arch);
    const result = await spawnCancellableProcess(command, [...prefixArgs, ...args], {
      env: this.getEnvironment(),
      platform: this.platform,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onLog ? { onOutput: options.onLog } : {})
    });
    if (result.cancelled) throw new TeXLiveCancelledError();
    return { exitCode: result.exitCode, output: result.output };
  }

  private enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
    const next = this.mutationQueue.catch(() => undefined).then(task);
    this.mutationQueue = next.catch(() => undefined);
    return next;
  }
}
