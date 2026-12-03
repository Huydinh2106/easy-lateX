import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, realpath, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Diagnostic, LatexEngine } from "@easy-latex/shared-types";

const IGNORED_DIRECTORIES = new Set([".git", ".easy-latex", "node_modules"]);
const IGNORED_BUILD_EXTENSIONS = new Set([
  ".aux",
  ".bbl",
  ".bcf",
  ".blg",
  ".fdb_latexmk",
  ".fls",
  ".lof",
  ".log",
  ".lot",
  ".out",
  ".run.xml",
  ".synctex.gz",
  ".toc"
]);
const MAX_FINGERPRINT_ENTRIES = 20_000;
const MAX_CACHED_LOG_BYTES = 512 * 1024;
const MAX_CACHED_DIAGNOSTICS = 200;
const MAX_COVER_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_PROJECTS = 50;
const DEFAULT_MAX_TOTAL_BYTES = 500 * 1024 * 1024;
const CACHE_KEY_PATTERN = /^[0-9a-f]{32}$/;

interface CachedBuildMetadata {
  version: 1;
  workspacePath: string;
  rootDocument: string;
  engine: LatexEngine;
  compiledAt: number;
  lastAccessedAt: number;
  success: boolean;
  duration: number;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  sourceFingerprint: string;
  synctexFile?: string;
  coverFile?: string;
  coverUpdatedAt?: number;
  coverCompiledAt?: number;
}

export interface SaveBuildCacheInput {
  workspacePath: string;
  rootDocument: string;
  engine: LatexEngine;
  pdfPath: string;
  synctexPath?: string;
  success: boolean;
  duration: number;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  log: string;
  compiledAt?: number;
}

export interface LoadedCachedBuild {
  cacheKey: string;
  pdfPath: string;
  synctexPath?: string;
  rootDocument: string;
  engine: LatexEngine;
  compiledAt: number;
  success: boolean;
  duration: number;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  log: string;
  stale: boolean;
  hasCover: boolean;
  hasFreshCover: boolean;
  coverUrl?: string;
}

export interface ProjectCacheSummary {
  coverUrl?: string;
  lastCompiledAt?: number;
  hasCachedPdf: boolean;
}

interface LegacyBuildCandidate {
  pdfPath: string;
  synctexPath?: string;
  rootDocument: string;
  compiledAt: number;
}

function extensionFor(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".synctex.gz")) return ".synctex.gz";
  if (lower.endsWith(".run.xml")) return ".run.xml";
  return path.extname(lower);
}

export function projectCacheKey(workspacePath: string): string {
  let resolved: string;
  try {
    resolved = realpathSync(workspacePath);
  } catch {
    resolved = path.resolve(workspacePath);
  }
  const normalized = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  return createHash("sha256").update(`local:${normalized}`).digest("hex").slice(0, 32);
}

function detectImageExtension(bytes: Uint8Array): "webp" | "png" | null {
  if (bytes.byteLength >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return "webp";
  }
  if (bytes.byteLength >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return "png";
  }
  return null;
}

async function atomicWriteBuffer(targetPath: string, data: Uint8Array | string): Promise<void> {
  const temporary = `${targetPath}.${randomUUID()}.tmp`;
  await writeFile(temporary, data);
  try {
    await rename(temporary, targetPath);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

async function atomicCopyFile(sourcePath: string, targetPath: string): Promise<void> {
  const temporary = `${targetPath}.${randomUUID()}.tmp`;
  await copyFile(sourcePath, temporary);
  try {
    await rename(temporary, targetPath);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

async function fileExistsNonEmpty(filePath: string): Promise<boolean> {
  return stat(filePath).then((info) => info.isFile() && info.size > 0).catch(() => false);
}

function isEngine(value: unknown): value is LatexEngine {
  return value === "pdflatex" || value === "xelatex" || value === "lualatex";
}

function coverUrlFor(cacheKey: string, updatedAt: number): string {
  return `easy-latex://cover/${cacheKey}?v=${updatedAt}`;
}

export class PreviewCacheManager {
  private readonly coverPaths = new Map<string, string>();
  private readonly maxProjects: number;
  private readonly maxTotalBytes: number;

  constructor(
    private readonly cacheRoot: string,
    options: { maxProjects?: number; maxTotalBytes?: number } = {}
  ) {
    this.maxProjects = options.maxProjects ?? DEFAULT_MAX_PROJECTS;
    this.maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  }

  getCacheRoot(): string {
    return this.cacheRoot;
  }

  runtimeSnapshotsDirectory(): string {
    return path.join(this.cacheRoot, ".runtime");
  }

  async saveBuild(input: SaveBuildCacheInput): Promise<{ compiledAt: number; cacheKey: string }> {
    const canonicalWorkspace = await realpath(input.workspacePath).catch(() => path.resolve(input.workspacePath));
    const key = projectCacheKey(canonicalWorkspace);
    const entryDir = path.join(this.cacheRoot, key);
    await mkdir(entryDir, { recursive: true });

    const compiledAt = input.compiledAt ?? Date.now();
    const pdfTarget = path.join(entryDir, "preview.pdf");
    await atomicCopyFile(input.pdfPath, pdfTarget);

    const existing = await this.readMetadata(entryDir);

    let synctexFile: string | undefined;
    if (input.synctexPath && await fileExistsNonEmpty(input.synctexPath)) {
      synctexFile = input.synctexPath.toLowerCase().endsWith(".gz") ? "preview.synctex.gz" : "preview.synctex";
      await atomicCopyFile(input.synctexPath, path.join(entryDir, synctexFile));
      const staleAlt = synctexFile === "preview.synctex.gz" ? "preview.synctex" : "preview.synctex.gz";
      await unlink(path.join(entryDir, staleAlt)).catch(() => undefined);
    } else {
      await Promise.all([
        unlink(path.join(entryDir, "preview.synctex.gz")).catch(() => undefined),
        unlink(path.join(entryDir, "preview.synctex")).catch(() => undefined)
      ]);
    }

    const logText = input.log.length > MAX_CACHED_LOG_BYTES
      ? input.log.slice(-MAX_CACHED_LOG_BYTES)
      : input.log;
    await atomicWriteBuffer(path.join(entryDir, "preview.log"), logText);

    const sourceFingerprint = await this.computeSourceFingerprint(canonicalWorkspace);
    const existingCoverPath = existing?.coverFile ? path.join(entryDir, existing.coverFile) : undefined;
    const hasExistingCover = existingCoverPath ? await fileExistsNonEmpty(existingCoverPath) : false;

    const metadata: CachedBuildMetadata = {
      version: 1,
      workspacePath: canonicalWorkspace,
      rootDocument: input.rootDocument,
      engine: input.engine,
      compiledAt,
      lastAccessedAt: compiledAt,
      success: input.success,
      duration: input.duration,
      errors: input.errors.slice(0, MAX_CACHED_DIAGNOSTICS),
      warnings: input.warnings.slice(0, MAX_CACHED_DIAGNOSTICS),
      sourceFingerprint,
      ...(synctexFile ? { synctexFile } : {}),
      ...(hasExistingCover && existing?.coverFile ? {
        coverFile: existing.coverFile,
        ...(existing.coverUpdatedAt !== undefined ? { coverUpdatedAt: existing.coverUpdatedAt } : {}),
        ...(existing.coverCompiledAt !== undefined ? { coverCompiledAt: existing.coverCompiledAt } : {})
      } : {})
    };
    await this.writeMetadata(entryDir, metadata);
    void this.prune(key).catch(() => undefined);
    return { compiledAt, cacheKey: key };
  }

  async loadBuild(workspacePath: string): Promise<LoadedCachedBuild | null> {
    const canonicalWorkspace = await realpath(workspacePath).catch(() => path.resolve(workspacePath));
    const key = projectCacheKey(canonicalWorkspace);
    const entryDir = path.join(this.cacheRoot, key);
    let metadata = await this.readMetadata(entryDir);
    const pdfPath = path.join(entryDir, "preview.pdf");

    if (!metadata || !await fileExistsNonEmpty(pdfPath)) {
      const legacy = await this.findLegacyBuild(canonicalWorkspace);
      if (!legacy) return null;
      await mkdir(entryDir, { recursive: true });
      await atomicCopyFile(legacy.pdfPath, pdfPath);
      let synctexFile: string | undefined;
      if (legacy.synctexPath && await fileExistsNonEmpty(legacy.synctexPath)) {
        synctexFile = legacy.synctexPath.toLowerCase().endsWith(".gz") ? "preview.synctex.gz" : "preview.synctex";
        await atomicCopyFile(legacy.synctexPath, path.join(entryDir, synctexFile));
      }
      metadata = {
        version: 1,
        workspacePath: canonicalWorkspace,
        rootDocument: legacy.rootDocument,
        engine: "pdflatex",
        compiledAt: legacy.compiledAt,
        lastAccessedAt: Date.now(),
        success: true,
        duration: 0,
        errors: [],
        warnings: [],
        sourceFingerprint: "",
        ...(synctexFile ? { synctexFile } : {})
      };
      await this.writeMetadata(entryDir, metadata);
    }

    const synctexCandidate = metadata.synctexFile ? path.join(entryDir, metadata.synctexFile) : undefined;
    const synctexPath = synctexCandidate && await fileExistsNonEmpty(synctexCandidate) ? synctexCandidate : undefined;
    const log = await readFile(path.join(entryDir, "preview.log"), "utf8").catch(() => "");
    const currentFingerprint = await this.computeSourceFingerprint(canonicalWorkspace);
    const stale = !metadata.sourceFingerprint || currentFingerprint !== metadata.sourceFingerprint;

    const coverCandidate = metadata.coverFile ? path.join(entryDir, metadata.coverFile) : undefined;
    const hasCover = Boolean(coverCandidate && await fileExistsNonEmpty(coverCandidate));
    const hasFreshCover = hasCover && metadata.coverCompiledAt === metadata.compiledAt;
    const coverUrl = hasCover && metadata.coverUpdatedAt !== undefined
      ? coverUrlFor(key, metadata.coverUpdatedAt)
      : undefined;
    if (hasCover && coverCandidate) {
      this.coverPaths.set(key, coverCandidate);
    }

    metadata.lastAccessedAt = Date.now();
    await this.writeMetadata(entryDir, metadata).catch(() => undefined);

    return {
      cacheKey: key,
      pdfPath,
      ...(synctexPath ? { synctexPath } : {}),
      rootDocument: metadata.rootDocument,
      engine: metadata.engine,
      compiledAt: metadata.compiledAt,
      success: metadata.success,
      duration: metadata.duration,
      errors: metadata.errors,
      warnings: metadata.warnings,
      log,
      stale,
      hasCover,
      hasFreshCover,
      ...(coverUrl ? { coverUrl } : {})
    };
  }

  async saveCover(workspacePath: string, imageBytes: Uint8Array, compiledAt?: number): Promise<string | null> {
    if (imageBytes.byteLength === 0 || imageBytes.byteLength > MAX_COVER_BYTES) {
      throw new Error("Cover image size is invalid");
    }
    const extension = detectImageExtension(imageBytes);
    if (!extension) {
      throw new Error("Cover image must be a valid WebP or PNG file");
    }
    const canonicalWorkspace = await realpath(workspacePath).catch(() => path.resolve(workspacePath));
    const key = projectCacheKey(canonicalWorkspace);
    const entryDir = path.join(this.cacheRoot, key);
    const metadata = await this.readMetadata(entryDir);
    if (!metadata || !await fileExistsNonEmpty(path.join(entryDir, "preview.pdf"))) {
      return null;
    }
    if (compiledAt !== undefined && compiledAt < metadata.compiledAt) {
      // Ignore stale cover captures from an older build.
      return metadata.coverFile && metadata.coverUpdatedAt !== undefined
        ? coverUrlFor(key, metadata.coverUpdatedAt)
        : null;
    }

    const updatedAt = Date.now();
    const coverFile = `cover-${updatedAt}.${extension}`;
    const coverPath = path.join(entryDir, coverFile);
    await atomicWriteBuffer(coverPath, imageBytes);

    const previousCoverFile = metadata.coverFile;
    metadata.coverFile = coverFile;
    metadata.coverUpdatedAt = updatedAt;
    metadata.coverCompiledAt = compiledAt ?? metadata.compiledAt;
    metadata.lastAccessedAt = updatedAt;
    await this.writeMetadata(entryDir, metadata);
    this.coverPaths.set(key, coverPath);

    if (previousCoverFile && previousCoverFile !== coverFile) {
      await unlink(path.join(entryDir, previousCoverFile)).catch(() => undefined);
    }
    return coverUrlFor(key, updatedAt);
  }

  async getProjectSummary(workspacePath: string): Promise<ProjectCacheSummary> {
    const canonicalWorkspace = await realpath(workspacePath).catch(() => path.resolve(workspacePath));
    const key = projectCacheKey(canonicalWorkspace);
    const entryDir = path.join(this.cacheRoot, key);
    const metadata = await this.readMetadata(entryDir);
    const pdfPath = path.join(entryDir, "preview.pdf");

    if (metadata && await fileExistsNonEmpty(pdfPath)) {
      const coverCandidate = metadata.coverFile ? path.join(entryDir, metadata.coverFile) : undefined;
      const hasCover = Boolean(coverCandidate && await fileExistsNonEmpty(coverCandidate));
      if (hasCover && coverCandidate) {
        this.coverPaths.set(key, coverCandidate);
      }
      const coverUrl = hasCover && metadata.coverUpdatedAt !== undefined
        ? coverUrlFor(key, metadata.coverUpdatedAt)
        : undefined;
      return {
        hasCachedPdf: true,
        lastCompiledAt: metadata.compiledAt,
        ...(coverUrl ? { coverUrl } : {})
      };
    }

    const legacy = await this.findLegacyBuild(canonicalWorkspace);
    if (legacy) {
      return {
        hasCachedPdf: true,
        lastCompiledAt: legacy.compiledAt
      };
    }

    return { hasCachedPdf: false };
  }

  async resolveCoverUrl(url: string): Promise<string | null> {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "easy-latex:" || parsed.hostname !== "cover") return null;
      const key = parsed.pathname.replace(/^\//, "");
      if (!CACHE_KEY_PATTERN.test(key)) return null;

      const remembered = this.coverPaths.get(key);
      if (remembered && await fileExistsNonEmpty(remembered)) {
        return remembered;
      }

      const entryDir = path.join(this.cacheRoot, key);
      const metadata = await this.readMetadata(entryDir);
      if (!metadata?.coverFile || metadata.coverFile.includes("/") || metadata.coverFile.includes("\\") || metadata.coverFile.includes("..")) {
        return null;
      }
      const candidate = path.join(entryDir, metadata.coverFile);
      if (!await fileExistsNonEmpty(candidate)) return null;
      const canonicalRoot = await realpath(this.cacheRoot);
      const canonicalFile = await realpath(candidate);
      const relative = path.relative(canonicalRoot, canonicalFile);
      if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
      this.coverPaths.set(key, canonicalFile);
      return canonicalFile;
    } catch {
      return null;
    }
  }

  async removeProject(workspacePath: string): Promise<void> {
    const canonicalWorkspace = await realpath(workspacePath).catch(() => path.resolve(workspacePath));
    const key = projectCacheKey(canonicalWorkspace);
    this.coverPaths.delete(key);
    await rm(path.join(this.cacheRoot, key), { recursive: true, force: true }).catch(() => undefined);
  }

  async computeSourceFingerprint(workspacePath: string): Promise<string> {
    const entries: string[] = [];
    const visit = async (directory: string, parentPath: string): Promise<void> => {
      let children;
      try {
        children = await readdir(directory, { withFileTypes: true });
      } catch {
        return;
      }
      children.sort((left, right) => left.name.localeCompare(right.name));
      for (const child of children) {
        if (entries.length >= MAX_FINGERPRINT_ENTRIES) return;
        if (child.isSymbolicLink()) continue;
        if (child.isDirectory() && IGNORED_DIRECTORIES.has(child.name)) continue;
        const relative = parentPath ? `${parentPath}/${child.name}` : child.name;
        const absolute = path.join(directory, child.name);
        if (child.isDirectory()) {
          await visit(absolute, relative);
        } else if (child.isFile() && !IGNORED_BUILD_EXTENSIONS.has(extensionFor(child.name))) {
          const info = await stat(absolute).catch(() => null);
          if (info) {
            entries.push(`${relative}\0${info.size}\0${Math.round(info.mtimeMs)}`);
          }
        }
      }
    };
    await visit(workspacePath, "");
    return createHash("sha256").update(entries.join("\n")).digest("hex");
  }

  private async findLegacyBuild(workspacePath: string): Promise<LegacyBuildCandidate | null> {
    const buildDir = path.join(workspacePath, ".easy-latex", "build");
    let children;
    try {
      children = await readdir(buildDir, { withFileTypes: true });
    } catch {
      return null;
    }

    let configuredRoot: string | undefined;
    try {
      const raw = JSON.parse(await readFile(path.join(workspacePath, ".easy-latex", "project.json"), "utf8")) as { rootDocument?: unknown };
      if (typeof raw.rootDocument === "string" && raw.rootDocument.trim()) {
        configuredRoot = raw.rootDocument.trim();
      }
    } catch {
      // Ignore missing or unreadable project metadata.
    }

    const candidates: Array<{ name: string; fullPath: string; mtimeMs: number }> = [];
    for (const child of children) {
      if (!child.isFile() || child.name.startsWith(".") || !child.name.toLowerCase().endsWith(".pdf")) continue;
      const fullPath = path.join(buildDir, child.name);
      const info = await stat(fullPath).catch(() => null);
      if (info && info.isFile() && info.size > 0) {
        candidates.push({ name: child.name, fullPath, mtimeMs: info.mtimeMs });
      }
    }
    if (candidates.length === 0) return null;

    let selected = candidates[0];
    if (configuredRoot) {
      const expectedName = `${path.basename(configuredRoot, path.extname(configuredRoot))}.pdf`.toLowerCase();
      selected = candidates.find((item) => item.name.toLowerCase() === expectedName)
        ?? candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
    } else {
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      selected = candidates[0];
    }
    if (!selected) return null;

    const baseName = path.basename(selected.name, path.extname(selected.name));
    const gzPath = path.join(buildDir, `${baseName}.synctex.gz`);
    const plainPath = path.join(buildDir, `${baseName}.synctex`);
    const synctexPath = await fileExistsNonEmpty(gzPath)
      ? gzPath
      : await fileExistsNonEmpty(plainPath)
        ? plainPath
        : undefined;

    return {
      pdfPath: selected.fullPath,
      ...(synctexPath ? { synctexPath } : {}),
      rootDocument: configuredRoot ?? `${baseName}.tex`,
      compiledAt: Math.round(selected.mtimeMs)
    };
  }

  private async readMetadata(entryDir: string): Promise<CachedBuildMetadata | null> {
    try {
      const raw = JSON.parse(await readFile(path.join(entryDir, "meta.json"), "utf8")) as Partial<CachedBuildMetadata>;
      if (
        raw.version !== 1
        || typeof raw.workspacePath !== "string"
        || typeof raw.rootDocument !== "string"
        || !isEngine(raw.engine)
        || typeof raw.compiledAt !== "number"
        || typeof raw.success !== "boolean"
        || typeof raw.duration !== "number"
        || !Array.isArray(raw.errors)
        || !Array.isArray(raw.warnings)
        || typeof raw.sourceFingerprint !== "string"
      ) {
        return null;
      }
      return {
        version: 1,
        workspacePath: raw.workspacePath,
        rootDocument: raw.rootDocument,
        engine: raw.engine,
        compiledAt: raw.compiledAt,
        lastAccessedAt: typeof raw.lastAccessedAt === "number" ? raw.lastAccessedAt : raw.compiledAt,
        success: raw.success,
        duration: raw.duration,
        errors: raw.errors,
        warnings: raw.warnings,
        sourceFingerprint: raw.sourceFingerprint,
        ...(typeof raw.synctexFile === "string" ? { synctexFile: raw.synctexFile } : {}),
        ...(typeof raw.coverFile === "string" ? { coverFile: raw.coverFile } : {}),
        ...(typeof raw.coverUpdatedAt === "number" ? { coverUpdatedAt: raw.coverUpdatedAt } : {}),
        ...(typeof raw.coverCompiledAt === "number" ? { coverCompiledAt: raw.coverCompiledAt } : {})
      };
    } catch {
      return null;
    }
  }

  private async writeMetadata(entryDir: string, metadata: CachedBuildMetadata): Promise<void> {
    await atomicWriteBuffer(path.join(entryDir, "meta.json"), `${JSON.stringify(metadata, null, 2)}\n`);
  }

  private async prune(protectedKey: string): Promise<void> {
    const entries = await readdir(this.cacheRoot, { withFileTypes: true }).catch(() => []);
    const records: Array<{ key: string; dir: string; lastAccessedAt: number; bytes: number }> = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || !CACHE_KEY_PATTERN.test(entry.name)) continue;
      const dir = path.join(this.cacheRoot, entry.name);
      const metadata = await this.readMetadata(dir);
      const files = await readdir(dir, { withFileTypes: true }).catch(() => []);
      let bytes = 0;
      for (const file of files) {
        if (!file.isFile()) continue;
        const info = await stat(path.join(dir, file.name)).catch(() => null);
        if (info) bytes += info.size;
      }
      records.push({
        key: entry.name,
        dir,
        lastAccessedAt: metadata?.lastAccessedAt ?? 0,
        bytes
      });
    }

    records.sort((a, b) => b.lastAccessedAt - a.lastAccessedAt);
    let totalBytes = 0;
    let keptCount = 0;
    for (const record of records) {
      const keep = record.key === protectedKey
        || (keptCount < this.maxProjects && totalBytes + record.bytes <= this.maxTotalBytes);
      if (keep) {
        totalBytes += record.bytes;
        keptCount++;
      } else {
        this.coverPaths.delete(record.key);
        await rm(record.dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }
}
