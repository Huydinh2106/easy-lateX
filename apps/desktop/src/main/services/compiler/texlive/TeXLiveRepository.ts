import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { normalizeFontLookupKey, type MissingTeXResource } from "./TeXLiveMissingPackageDetector";
import { MANAGED_TEXLIVE_YEAR, resolveBundledXzExecutable, resolveManagedCachePaths } from "./TeXLivePaths";

export const VALID_TEXLIVE_PACKAGE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

const CATALOG_SCHEMA_VERSION = 1;

const LIVE_TLNET_MIRRORS: readonly string[] = [
  "https://mirror.ctan.org/systems/texlive/tlnet",
  "https://mirrors.tuna.tsinghua.edu.cn/CTAN/systems/texlive/tlnet",
  "https://mirrors.rit.edu/CTAN/systems/texlive/tlnet",
  "https://ctan.math.illinois.edu/systems/texlive/tlnet",
  "https://ftp.tu-chemnitz.de/pub/tex/systems/texlive/tlnet"
];

export function getHistoricTeXLiveMirrors(year: string): string[] {
  return [
    `https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/${year}/tlnet-final`,
    `https://ftp.tu-chemnitz.de/pub/tug/historic/systems/texlive/${year}/tlnet-final`,
    `https://mirrors.tuna.tsinghua.edu.cn/tex-historic-archive/systems/texlive/${year}/tlnet-final`
  ];
}

const INDEXED_RUNFILE_EXTENSIONS = new Set([
  ".sty",
  ".cls",
  ".def",
  ".cfg",
  ".fd",
  ".clo",
  ".ldf",
  ".bbx",
  ".cbx",
  ".lbx",
  ".dbx",
  ".bst",
  ".tfm",
  ".mf",
  ".pfb",
  ".pfa",
  ".vf",
  ".enc",
  ".map",
  ".otf",
  ".ttf",
  ".ttc",
  ".tex",
  ".ltx",
  ".lua",
  ".dict",
  ".cmap",
  ".ist"
]);

const KNOWN_FONT_FAMILY_PACKAGES: Record<string, string> = {
  latinmodernroman: "lm",
  latinmodernsans: "lm",
  latinmodernmono: "lm",
  latinmodernmath: "lm-math",
  texgyretermes: "tex-gyre",
  texgyrepagella: "tex-gyre",
  texgyreheros: "tex-gyre",
  texgyrebonum: "tex-gyre",
  texgyreschola: "tex-gyre",
  texgyreadventor: "tex-gyre",
  texgyrecursor: "tex-gyre",
  texgyrechorus: "tex-gyre",
  texgyretermesmath: "tex-gyre-math",
  texgyrepagellamath: "tex-gyre-math",
  texgyrebonummath: "tex-gyre-math",
  texgyrescholamath: "tex-gyre-math",
  liberationserif: "liberation",
  liberationsans: "liberation",
  liberationmono: "liberation",
  notoserif: "noto",
  notosans: "noto",
  notosansmono: "noto",
  ebgaramond: "ebgaramond",
  firasans: "fira",
  firamono: "fira",
  charissil: "charis",
  dejavuserif: "dejavu",
  dejavusans: "dejavu",
  dejavusansmono: "dejavu",
  linuxlibertineo: "libertine",
  linuxbiolinumo: "libertine",
  stixtwotext: "stix2-otf",
  stixtwomath: "stix2-otf",
  newcomputermodern: "newcomputermodern"
};

export class TeXLiveNetworkError extends Error {
  readonly code = "NETWORK_UNAVAILABLE" as const;
  readonly missingPackages: string[];

  constructor(message: string, missingPackages: string[] = [], options?: ErrorOptions) {
    super(message, options);
    this.name = "TeXLiveNetworkError";
    this.missingPackages = missingPackages;
  }
}

export class TeXLiveVersionMismatchError extends Error {
  readonly code = "VERSION_MISMATCH" as const;
  readonly expectedYear: string;
  readonly remoteYear: string;

  constructor(repositoryUrl: string, expectedYear: string, remoteYear: string) {
    super(
      `TeX Live repository ${repositoryUrl} provides TeX Live ${remoteYear}, which does not match Easy LaTeX's managed TeX Live ${expectedYear}.`
    );
    this.name = "TeXLiveVersionMismatchError";
    this.expectedYear = expectedYear;
    this.remoteYear = remoteYear;
  }
}

export class TeXLiveCancelledError extends Error {
  readonly code = "CANCELLED" as const;

  constructor(message = "Compilation cancelled") {
    super(message);
    this.name = "TeXLiveCancelledError";
  }
}

export interface LocalTlpdbSummary {
  releaseYear: string;
  revision: number;
  scriptsRevision: number;
  installedPackages: Set<string>;
  repositoryUrl?: string;
}

export interface TeXLivePackageCatalog {
  schemaVersion: number;
  year: string;
  revision: number;
  scriptsRevision: number;
  repositoryUrl: string;
  builtAt: number;
  files: Record<string, string>;
  fonts: Record<string, string>;
  packages: string[];
}

export interface ResolvedTeXLiveRepository {
  url: string;
  year: string;
  revision: number;
  scriptsRevision: number;
  catalog: TeXLivePackageCatalog;
}

export function isLikelyNetworkError(error: unknown): boolean {
  if (error instanceof TeXLiveNetworkError) return true;
  if (!(error instanceof Error)) return false;
  const text = `${error.name} ${error.message} ${"code" in error ? String((error as { code?: unknown }).code) : ""} ${
    error.cause instanceof Error ? `${error.cause.name} ${error.cause.message}` : ""
  }`;
  return /(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|ERR_NETWORK|fetch failed|network|socket hang up|Unable to contact|could not connect|Cannot load TeX Live database|cannot contact|transfer closed|Could not resolve host|Connection timed out|Failed to connect|TLDownload)/i.test(
    text
  );
}

/**
 * Parses a TeX Live package database (`texlive.tlpdb`) to extract the release year,
 * global revision, `texlive-scripts` revision, configured location, and installed package set.
 */
export function parseTlpdbSummary(tlpdbText: string, fallbackYear = MANAGED_TEXLIVE_YEAR): LocalTlpdbSummary {
  let releaseYear = fallbackYear;
  let revision = 0;
  let scriptsRevision = 0;
  let repositoryUrl: string | undefined;
  const installedPackages = new Set<string>();

  let currentName = "";
  let currentCategory = "";

  for (const rawLine of tlpdbText.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) {
      currentName = "";
      currentCategory = "";
      continue;
    }
    if (line.startsWith("name ")) {
      currentName = line.slice(5).trim();
      currentCategory = "";
      if (currentName && !currentName.startsWith("00texlive.") && !currentName.includes(".")) {
        installedPackages.add(currentName);
      }
      continue;
    }
    if (line.startsWith("category ")) {
      currentCategory = line.slice(9).trim();
      if (currentCategory === "Scheme" || currentCategory === "Collection") {
        installedPackages.delete(currentName);
      }
      continue;
    }
    if (currentName === "00texlive.config" && line.startsWith("depend ")) {
      const dep = line.slice(7).trim();
      if (dep.startsWith("release/")) {
        const year = dep.slice("release/".length).trim();
        if (/^\d{4}$/.test(year)) releaseYear = year;
      } else if (dep.startsWith("revision/")) {
        const rev = Number(dep.slice("revision/".length).trim());
        if (Number.isFinite(rev)) revision = rev;
      }
      continue;
    }
    if (currentName === "00texlive.installation" && line.startsWith("depend opt_location:")) {
      const loc = line.slice("depend opt_location:".length).trim();
      if (loc) repositoryUrl = loc;
      continue;
    }
    if (currentName === "texlive-scripts" && line.startsWith("revision ")) {
      const rev = Number(line.slice(9).trim());
      if (Number.isFinite(rev)) scriptsRevision = rev;
    }
  }

  return {
    releaseYear,
    revision,
    scriptsRevision,
    installedPackages,
    ...(repositoryUrl ? { repositoryUrl } : {})
  };
}

function scoreFileOwner(packageName: string, filePath: string, fileBasename: string): number {
  const pkgLower = packageName.toLowerCase();
  const baseLower = fileBasename.toLowerCase();
  const stem = baseLower.replace(/\.[^.]+$/, "");
  const pathLower = filePath.toLowerCase();

  let score = 0;
  if (pkgLower === stem) score += 100;
  else if (baseLower.endsWith(".ldf") && pkgLower === `babel-${stem}`) score += 95;
  else if (baseLower.startsWith("tikzlibrary") && pkgLower === "pgf") score += 90;
  else if (baseLower === "vietnam.sty" && pkgLower === "vntex") score += 95;
  else if (pkgLower.startsWith(`${stem}-`) || stem.startsWith(`${pkgLower}-`)) score += 30;

  if (pathLower.includes("/tex/latex/")) score += 40;
  else if (pathLower.includes("/tex/xelatex/") || pathLower.includes("/tex/lualatex/")) score += 38;
  else if (pathLower.includes("/tex/generic/")) score += 32;
  else if (pathLower.includes("/bibtex/bst/")) score += 35;
  else if (pathLower.includes("/fonts/opentype/") || pathLower.includes("/fonts/truetype/")) score += 30;
  else if (pathLower.includes("/fonts/tfm/") || pathLower.includes("/fonts/type1/")) score += 25;

  // Demote specialized/legacy formats so standard LaTeX packages win collisions.
  if (/(?:\/context\/|\/tex4ht\/|\/platex\/|\/uplatex\/|\/jadetex\/|\/xmltex\/|\/omega\/|\/aleph\/|\/luajitlatex\/)/.test(pathLower)) {
    score -= 50;
  }
  if (/^(?:collection-|scheme-|texlive-)/.test(pkgLower)) {
    score -= 100;
  }

  return score;
}

function deriveFontKeysFromFilename(fileBasename: string): string[] {
  const stem = fileBasename.replace(/\.(?:otf|ttf|ttc)$/i, "");
  const stripped = stem
    .replace(/[-_]?(?:bolditalic|boldoblique|bold|italic|oblique|regular|roman|medium|light|semibold|extrabold|thin|black|condensed|book|display|text|caption|subhead)$/i, "")
    .replace(/\d+$/, "");
  const keys = new Set<string>();
  const fullKey = normalizeFontLookupKey(stem);
  const strippedKey = normalizeFontLookupKey(stripped);
  if (fullKey.length >= 3) keys.add(fullKey);
  if (strippedKey.length >= 3) keys.add(strippedKey);
  return [...keys];
}

/**
 * Builds a fast, compact filename + font -> TeX Live package catalog from raw `texlive.tlpdb` text.
 */
export function buildPackageCatalogFromTlpdb(
  tlpdbText: string,
  options: { repositoryUrl: string; fallbackYear?: string }
): TeXLivePackageCatalog {
  const summary = parseTlpdbSummary(tlpdbText, options.fallbackYear ?? MANAGED_TEXLIVE_YEAR);
  const files: Record<string, string> = {};
  const fileScores = new Map<string, number>();
  const fonts: Record<string, string> = { ...KNOWN_FONT_FAMILY_PACKAGES };
  const packages: string[] = [];
  const packageSet = new Set<string>();

  let currentName = "";
  let currentCategory = "";
  let inRunfiles = false;

  for (const rawLine of tlpdbText.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) {
      currentName = "";
      currentCategory = "";
      inRunfiles = false;
      continue;
    }
    if (line.startsWith("name ")) {
      currentName = line.slice(5).trim();
      currentCategory = "";
      inRunfiles = false;
      continue;
    }
    if (line.startsWith("category ")) {
      currentCategory = line.slice(9).trim();
      if (
        currentName &&
        !currentName.startsWith("00texlive.") &&
        !currentName.includes(".") &&
        currentCategory !== "Scheme" &&
        currentCategory !== "Collection" &&
        VALID_TEXLIVE_PACKAGE_NAME.test(currentName) &&
        !packageSet.has(currentName)
      ) {
        packageSet.add(currentName);
        packages.push(currentName);
      }
      continue;
    }
    if (line.startsWith("runfiles ")) {
      inRunfiles = true;
      continue;
    }
    if (!line.startsWith(" ")) {
      inRunfiles = false;
      continue;
    }
    if (!inRunfiles || !currentName || currentName.startsWith("00texlive.") || currentName.includes(".")) {
      continue;
    }
    if (currentCategory === "Scheme" || currentCategory === "Collection") {
      continue;
    }

    const relPath = line.trim();
    const slashIdx = relPath.lastIndexOf("/");
    const basename = slashIdx >= 0 ? relPath.slice(slashIdx + 1) : relPath;
    const dotIdx = basename.lastIndexOf(".");
    if (dotIdx <= 0) continue;
    const ext = basename.slice(dotIdx).toLowerCase();
    if (!INDEXED_RUNFILE_EXTENSIONS.has(ext)) continue;

    const baseKey = basename.toLowerCase();
    const score = scoreFileOwner(currentName, relPath, basename);
    const prevScore = fileScores.get(baseKey);
    if (prevScore === undefined || score > prevScore) {
      fileScores.set(baseKey, score);
      files[baseKey] = currentName;
    }

    if (ext === ".otf" || ext === ".ttf" || ext === ".ttc") {
      for (const fontKey of deriveFontKeysFromFilename(basename)) {
        if (!fonts[fontKey]) {
          fonts[fontKey] = currentName;
        }
      }
    }
  }

  return {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    year: summary.releaseYear,
    revision: summary.revision,
    scriptsRevision: summary.scriptsRevision,
    repositoryUrl: options.repositoryUrl,
    builtAt: Date.now(),
    files,
    fonts,
    packages
  };
}

/**
 * Resolves detected missing TeX resources (`.sty`, `.cls`, `.tfm`, `.bst`, OpenType fonts, etc.)
 * to concrete TeX Live package names that are NOT yet installed locally.
 */
export function resolveResourcesFromCatalog(
  catalog: TeXLivePackageCatalog,
  resources: readonly MissingTeXResource[],
  installedPackages: ReadonlySet<string>
): { packagesToInstall: string[]; unresolved: MissingTeXResource[] } {
  const availablePackages = new Set(catalog.packages);
  const resolved = new Set<string>();
  const unresolved: MissingTeXResource[] = [];

  for (const resource of resources) {
    let candidate: string | undefined;

    if (resource.kind === "package") {
      if (availablePackages.has(resource.name)) {
        candidate = resource.name;
      }
    } else if (resource.kind === "file") {
      const key = resource.name.toLowerCase();
      candidate = catalog.files[key];
      if (!candidate && key.endsWith(".sty")) {
        const stem = key.slice(0, -4);
        if (availablePackages.has(stem)) candidate = stem;
      } else if (!candidate && key.endsWith(".cls")) {
        const stem = key.slice(0, -4);
        if (availablePackages.has(stem)) candidate = stem;
      }
    } else if (resource.kind === "font") {
      const fontKey = normalizeFontLookupKey(resource.name);
      if (fontKey) {
        candidate = KNOWN_FONT_FAMILY_PACKAGES[fontKey] ?? catalog.fonts[fontKey];
        if (!candidate && fontKey.length >= 4) {
          // Prefix match for variant names like "TeX Gyre Termes Regular" -> "texgyretermes"
          for (const [knownKey, pkg] of Object.entries(KNOWN_FONT_FAMILY_PACKAGES)) {
            if (fontKey.startsWith(knownKey) || knownKey.startsWith(fontKey)) {
              candidate = pkg;
              break;
            }
          }
        }
        if (!candidate && fontKey.length >= 5) {
          for (const [catalogFontKey, pkg] of Object.entries(catalog.fonts)) {
            if (fontKey.startsWith(catalogFontKey) || catalogFontKey.startsWith(fontKey)) {
              candidate = pkg;
              break;
            }
          }
        }
      }
    }

    if (candidate && VALID_TEXLIVE_PACKAGE_NAME.test(candidate)) {
      if (!installedPackages.has(candidate)) {
        resolved.add(candidate);
      }
    } else {
      unresolved.push(resource);
    }
  }

  return {
    packagesToInstall: [...resolved],
    unresolved
  };
}

export async function loadCachedPackageCatalog(rootDir: string, expectedYear: string): Promise<TeXLivePackageCatalog | null> {
  const { remoteCatalogFile } = resolveManagedCachePaths(rootDir);
  try {
    const raw = JSON.parse(await readFile(remoteCatalogFile, "utf8")) as Partial<TeXLivePackageCatalog>;
    if (
      raw.schemaVersion !== CATALOG_SCHEMA_VERSION ||
      raw.year !== expectedYear ||
      typeof raw.repositoryUrl !== "string" ||
      !raw.files ||
      typeof raw.files !== "object" ||
      !raw.fonts ||
      typeof raw.fonts !== "object" ||
      !Array.isArray(raw.packages)
    ) {
      return null;
    }
    return raw as TeXLivePackageCatalog;
  } catch {
    return null;
  }
}

export async function saveCachedPackageCatalog(rootDir: string, catalog: TeXLivePackageCatalog): Promise<void> {
  const { cacheDir, remoteCatalogFile } = resolveManagedCachePaths(rootDir);
  await mkdir(cacheDir, { recursive: true });
  const tempFile = `${remoteCatalogFile}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempFile, JSON.stringify(catalog), "utf8");
  try {
    await rename(tempFile, remoteCatalogFile);
  } catch (error) {
    await unlink(tempFile).catch(() => undefined);
    throw error;
  }
}

async function decompressXzFile(
  xzExecutable: string,
  inputPath: string,
  signal?: AbortSignal
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(xzExecutable, ["-dc", inputPath], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const chunks: Buffer[] = [];
    let stderr = "";

    const onAbort = (): void => {
      child.kill("SIGKILL");
      reject(new TeXLiveCancelledError());
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString("utf8");
    });
    child.once("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.once("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        reject(new TeXLiveCancelledError());
        return;
      }
      if (code !== 0) {
        reject(new Error(`xz failed (${String(code)}): ${stderr.trim()}`));
        return;
      }
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
  const onParentAbort = (): void => controller.abort(signal?.reason ?? new TeXLiveCancelledError());
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      throw new TeXLiveCancelledError();
    }
    signal.addEventListener("abort", onParentAbort, { once: true });
  }
  try {
    return await fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": "EasyLaTeX-TeXLive/1.0" }
    });
  } catch (caught) {
    if (signal?.aborted) throw new TeXLiveCancelledError();
    throw caught;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onParentAbort);
  }
}

export async function downloadFileToPath(
  url: string,
  destinationPath: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<{ finalUrl: string }> {
  const response = await fetchWithTimeout(url, options.timeoutMs ?? 60_000, options.signal);
  if (!response.ok || !response.body) {
    throw new TeXLiveNetworkError(`HTTP ${response.status} while downloading ${url}`);
  }
  await mkdir(path.dirname(destinationPath), { recursive: true });
  const tempPath = `${destinationPath}.${process.pid}.${Date.now()}.part`;
  try {
    const nodeStream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
    await pipeline(nodeStream, createWriteStream(tempPath));
    await rename(tempPath, destinationPath);
    return { finalUrl: response.url || url };
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    if (options.signal?.aborted) throw new TeXLiveCancelledError();
    throw error;
  }
}

export interface RepositoryResolveOptions {
  rootDir: string;
  expectedYear: string;
  minScriptsRevision?: number;
  repositoryOverride?: string;
  preferredRepositoryUrl?: string;
  excludeUrls?: ReadonlySet<string>;
  platform?: NodeJS.Platform;
  arch?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function deriveRepositoryBaseFromTlpdbUrl(finalUrl: string): string {
  return trimTrailingSlash(finalUrl.replace(/\/tlpkg\/texlive\.tlpdb(?:\.xz)?$/i, ""));
}

async function readRemoteTlpdbFromUrl(
  baseUrl: string,
  rootDir: string,
  options: { platform?: NodeJS.Platform; arch?: string; signal?: AbortSignal; timeoutMs?: number }
): Promise<{ resolvedBaseUrl: string; tlpdbText: string }> {
  const cleanBase = trimTrailingSlash(baseUrl);
  const timeoutMs = options.timeoutMs ?? 20_000;

  // Support local filesystem TeX Live mirror (file:// or directory path) for tests & enterprise offline mirrors.
  if (cleanBase.startsWith("file://") || path.isAbsolute(cleanBase)) {
    const localDir = cleanBase.startsWith("file://") ? new URL(cleanBase).pathname : cleanBase;
    const plainPath = path.join(localDir, "tlpkg", "texlive.tlpdb");
    try {
      const text = await readFile(plainPath, "utf8");
      return { resolvedBaseUrl: cleanBase, tlpdbText: text };
    } catch {
      const xzExe = resolveBundledXzExecutable(rootDir, options.platform, options.arch);
      const xzPath = path.join(localDir, "tlpkg", "texlive.tlpdb.xz");
      if (!xzExe) throw new Error("xz decompressor is unavailable for local TeX Live mirror");
      const text = await decompressXzFile(xzExe, xzPath, options.signal);
      return { resolvedBaseUrl: cleanBase, tlpdbText: text };
    }
  }

  const xzExe = resolveBundledXzExecutable(rootDir, options.platform, options.arch);
  const { cacheDir } = resolveManagedCachePaths(rootDir);
  await mkdir(cacheDir, { recursive: true });

  if (xzExe) {
    const xzTemp = path.join(cacheDir, `probe-${process.pid}-${Date.now()}.tlpdb.xz`);
    try {
      const { finalUrl } = await downloadFileToPath(`${cleanBase}/tlpkg/texlive.tlpdb.xz`, xzTemp, {
        timeoutMs,
        ...(options.signal ? { signal: options.signal } : {})
      });
      const text = await decompressXzFile(xzExe, xzTemp, options.signal);
      return {
        resolvedBaseUrl: deriveRepositoryBaseFromTlpdbUrl(finalUrl),
        tlpdbText: text
      };
    } finally {
      await rm(xzTemp, { force: true }).catch(() => undefined);
    }
  }

  // Fallback to uncompressed texlive.tlpdb if xz isn't available yet (e.g. before initial infra install).
  const response = await fetchWithTimeout(`${cleanBase}/tlpkg/texlive.tlpdb`, timeoutMs, options.signal);
  if (!response.ok) {
    throw new TeXLiveNetworkError(`HTTP ${response.status} from TeX Live repository ${cleanBase}`);
  }
  const text = await response.text();
  return {
    resolvedBaseUrl: deriveRepositoryBaseFromTlpdbUrl(response.url || `${cleanBase}/tlpkg/texlive.tlpdb`),
    tlpdbText: text
  };
}

/**
 * Resolves a reachable TeX Live repository that strictly matches `expectedYear`
 * (automatically falling back from live CTAN `tlnet` to historic `tlnet-final`
 * archives when CTAN moves on to a newer annual release, and skipping stale mirrors
 * whose revision is older than the local TeX Live installation).
 */
export async function resolveMatchingTeXLiveRepository(
  options: RepositoryResolveOptions
): Promise<ResolvedTeXLiveRepository> {
  const { expectedYear, rootDir, minScriptsRevision = 0, excludeUrls } = options;
  const override = options.repositoryOverride?.trim();

  const tryCandidate = async (
    candidateUrl: string,
    strictYearError: boolean
  ): Promise<{ matched?: ResolvedTeXLiveRepository; wrongYear?: string; stale?: boolean }> => {
    const { resolvedBaseUrl, tlpdbText } = await readRemoteTlpdbFromUrl(candidateUrl, rootDir, {
      ...(options.platform ? { platform: options.platform } : {}),
      ...(options.arch ? { arch: options.arch } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {})
    });

    if (excludeUrls?.has(resolvedBaseUrl)) {
      return { stale: true };
    }

    const catalog = buildPackageCatalogFromTlpdb(tlpdbText, {
      repositoryUrl: resolvedBaseUrl,
      fallbackYear: expectedYear
    });

    if (catalog.year !== expectedYear) {
      if (strictYearError) {
        throw new TeXLiveVersionMismatchError(resolvedBaseUrl, expectedYear, catalog.year);
      }
      return { wrongYear: catalog.year };
    }

    if (minScriptsRevision > 0 && catalog.scriptsRevision > 0 && catalog.scriptsRevision < minScriptsRevision) {
      return { stale: true };
    }

    await saveCachedPackageCatalog(rootDir, catalog).catch(() => undefined);
    return {
      matched: {
        url: resolvedBaseUrl,
        year: catalog.year,
        revision: catalog.revision,
        scriptsRevision: catalog.scriptsRevision,
        catalog
      }
    };
  };

  if (override) {
    try {
      const outcome = await tryCandidate(override, true);
      if (outcome.matched) return outcome.matched;
      throw new TeXLiveNetworkError(`Configured TeX Live repository ${override} could not be used.`);
    } catch (error) {
      if (error instanceof TeXLiveVersionMismatchError || error instanceof TeXLiveCancelledError) throw error;
      throw new TeXLiveNetworkError(
        `Could not connect to TeX Live repository (${override}). Check your internet connection.`,
        [],
        { cause: error }
      );
    }
  }

  const liveCandidates: string[] = [];
  if (options.preferredRepositoryUrl && !excludeUrls?.has(trimTrailingSlash(options.preferredRepositoryUrl))) {
    liveCandidates.push(trimTrailingSlash(options.preferredRepositoryUrl));
  }
  for (const mirror of LIVE_TLNET_MIRRORS) {
    if (!liveCandidates.includes(mirror) && !excludeUrls?.has(mirror)) {
      liveCandidates.push(mirror);
    }
  }

  let detectedLiveDifferentYear = false;
  let lastError: unknown;

  for (const candidate of liveCandidates) {
    if (options.signal?.aborted) throw new TeXLiveCancelledError();
    try {
      const outcome = await tryCandidate(candidate, false);
      if (outcome.matched) return outcome.matched;
      if (outcome.wrongYear) {
        // Live CTAN tlnet has moved to another TeX Live release year -> switch to historic archive for expectedYear.
        detectedLiveDifferentYear = true;
        break;
      }
    } catch (error) {
      if (error instanceof TeXLiveCancelledError) throw error;
      lastError = error;
    }
  }

  // Try matching-year historic TeX Live archive mirrors (used automatically once a release year is frozen,
  // or if live mirrors were unreachable/stale).
  const historicCandidates = getHistoricTeXLiveMirrors(expectedYear).filter((url) => !excludeUrls?.has(url));
  for (const candidate of historicCandidates) {
    if (options.signal?.aborted) throw new TeXLiveCancelledError();
    try {
      const outcome = await tryCandidate(candidate, false);
      if (outcome.matched) return outcome.matched;
    } catch (error) {
      if (error instanceof TeXLiveCancelledError) throw error;
      lastError = error;
    }
  }

  const reason = detectedLiveDifferentYear
    ? `Could not reach the TeX Live ${expectedYear} archive repository. Connect to the internet and try again.`
    : `Internet connection required to contact the TeX Live ${expectedYear} repository.`;
  throw new TeXLiveNetworkError(reason, [], lastError ? { cause: lastError } : undefined);
}
