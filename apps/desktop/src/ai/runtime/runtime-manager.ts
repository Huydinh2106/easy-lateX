import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createWriteStream, existsSync } from "node:fs";
import { chmod, cp, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import type { AgentId, AgentRuntimeInfo } from "../../shared/contracts/ai";
import type { DatabaseService } from "../../main/services/database/DatabaseService";
import { redactSensitiveText } from "../../main/services/credentials/CredentialService";
import { AgentNotInstalledError } from "../core/agent-errors";
import type { AgentDefinition, StandalonePlatformKey, StandaloneReleaseAsset } from "../registry/agent-config";

export interface ManagedProcessHandle {
  readonly id: string;
  readonly agentId: AgentId;
  readonly child?: ChildProcess | undefined;
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  readonly isExited: () => boolean;
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): () => void;
  readonly executablePath: string;
  readonly startedAt: number;
  kill(): Promise<void>;
}

export interface JsScriptSpawnRequest {
  agentId: AgentId;
  entryPath: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export interface SpawnedJsScriptProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly isExited: () => boolean;
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): () => void;
  kill(): Promise<void>;
}

export type JsScriptProcessSpawner = (request: JsScriptSpawnRequest) => SpawnedJsScriptProcess;

export interface StandaloneManifestPayload {
  version: string;
  url: string;
  sha512: string;
}

export type ManifestFetcher = (
  manifestUrl: string,
  timeoutMs: number
) => Promise<StandaloneManifestPayload>;

export type ArchiveDownloader = (
  url: string,
  destPath: string,
  timeoutMs: number
) => Promise<{ sha256: string; sha512?: string | undefined }>;

export interface SpawnRuntimeOptions {
  cwd: string;
  env?: Record<string, string | undefined> | undefined;
  extraArgs?: string[] | undefined;
  onStderr?: ((chunk: string) => void) | undefined;
  onExit?: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
}

export interface TerminalAuthOptions {
  cwd: string;
  args: string[];
  env?: Record<string, string | undefined> | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  onAuthUrl?: ((url: string, message?: string) => Promise<void> | void) | undefined;
}

export interface RuntimeManagerOptions {
  managedRuntimesDir: string;
  agentHomesDir?: string | undefined;
  database?: DatabaseService | undefined;
  resourcesPath?: string | undefined;
  platform?: NodeJS.Platform | undefined;
  arch?: string | undefined;
  /** Optional Electron `utilityProcess` runner for JS adapters (eliminates system Node.js requirement). */
  spawnJsScript?: JsScriptProcessSpawner | undefined;
  /** Optional archive downloader override used by tests. */
  downloadArchive?: ArchiveDownloader | undefined;
  /** Optional manifest fetcher override used by tests. */
  fetchManifest?: ManifestFetcher | undefined;
}

const VERSION_PROBE_TIMEOUT_MS = 6_000;
const INSTALL_TIMEOUT_MS = 300_000;
const TERMINAL_AUTH_TIMEOUT_MS = 180_000;
const KILL_GRACE_MS = 2_000;
const MANAGED_RUNTIME_NAME_PATTERN = /^[a-z0-9@/_.-]+$/i;

const CODEX_PLATFORM_SPEC: Record<string, { pkg: string; triple: string; binName: string }> = {
  "darwin-arm64": { pkg: "@openai/codex-darwin-arm64", triple: "aarch64-apple-darwin", binName: "codex" },
  "darwin-x64": { pkg: "@openai/codex-darwin-x64", triple: "x86_64-apple-darwin", binName: "codex" },
  "win32-x64": { pkg: "@openai/codex-win32-x64", triple: "x86_64-pc-windows-msvc", binName: "codex.exe" },
  "win32-arm64": { pkg: "@openai/codex-win32-arm64", triple: "aarch64-pc-windows-msvc", binName: "codex.exe" },
  "linux-x64": { pkg: "@openai/codex-linux-x64", triple: "x86_64-unknown-linux-musl", binName: "codex" },
  "linux-arm64": { pkg: "@openai/codex-linux-arm64", triple: "aarch64-unknown-linux-musl", binName: "codex" }
};

function isMuslLinux(): boolean {
  if (process.platform !== "linux") return false;
  try {
    const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
    return !report?.header?.glibcVersionRuntime;
  } catch {
    return false;
  }
}

function resolvePlatformKeys(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): StandalonePlatformKey[] {
  const keys: StandalonePlatformKey[] = [];
  if (platform === "darwin") {
    if (arch === "arm64") keys.push("darwin-arm64");
    else if (arch === "x64") keys.push("darwin-x64");
  } else if (platform === "win32") {
    if (arch === "x64") keys.push("win32-x64");
    else if (arch === "arm64") keys.push("win32-arm64");
  } else if (platform === "linux") {
    const musl = isMuslLinux();
    if (arch === "x64") {
      keys.push(...(musl ? (["linux-x64-musl", "linux-x64"] as const) : (["linux-x64", "linux-x64-musl"] as const)));
    } else if (arch === "arm64") {
      keys.push(...(musl ? (["linux-arm64-musl", "linux-arm64"] as const) : (["linux-arm64", "linux-arm64-musl"] as const)));
    }
  }
  return keys;
}

export function resolveStandaloneReleaseAsset(
  definition: AgentDefinition,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): StandaloneReleaseAsset | null {
  const releases = definition.runtime.standaloneReleases;
  if (!releases) return null;

  for (const key of resolvePlatformKeys(platform, arch)) {
    const asset = releases[key];
    if (asset) return asset;
  }
  return null;
}

export interface ResolvedManifestStandaloneTarget {
  manifestUrl: string;
  executableName: string;
  allowedDownloadHosts: string[];
  archiveBinaryNames: string[];
}

export function resolveManifestStandaloneTarget(
  definition: AgentDefinition,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): ResolvedManifestStandaloneTarget | null {
  const spec = definition.runtime.manifestStandaloneRelease;
  if (!spec) return null;

  const base = spec.manifestBaseUrl.replace(/\/+$/, "");
  for (const key of resolvePlatformKeys(platform, arch)) {
    const manifestName = spec.platformManifestNames[key];
    if (manifestName) {
      const executableName = platform === "win32" ? spec.executableName.win32 : spec.executableName.posix;
      const names = spec.archiveBinaryNames ?? [executableName];
      // Prefer Windows executables but retain extensionless archives as a fallback.
      const archiveBinaryNames = platform === "win32"
        ? [...new Set([...names.map((name) => /\.exe$/i.test(name) ? name : `${name}.exe`), ...names])]
        : names;
      return {
        manifestUrl: `${base}/${manifestName}.json`,
        executableName,
        allowedDownloadHosts: spec.allowedDownloadHosts,
        archiveBinaryNames
      };
    }
  }
  return null;
}

export function resolveBundledCodexBinary(
  codexAcpEntryPath: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  resourcesPath?: string
): string | null {
  const spec = CODEX_PLATFORM_SPEC[`${platform}-${arch}`];
  if (!spec) return null;

  const candidates: string[] = [];
  if (resourcesPath) {
    candidates.push(
      path.join(resourcesPath, "app.asar.unpacked", "node_modules", ...spec.pkg.split("/"), "vendor", spec.triple, "bin", spec.binName),
      path.join(resourcesPath, "agents", "codex", "node_modules", ...spec.pkg.split("/"), "vendor", spec.triple, "bin", spec.binName)
    );
  }

  // Walk upward from codex-acp entry to locate sibling node_modules/@openai/codex-<platform>-<arch>.
  let current = path.dirname(codexAcpEntryPath);
  for (let depth = 0; depth < 6; depth += 1) {
    candidates.push(path.join(current, "node_modules", ...spec.pkg.split("/"), "vendor", spec.triple, "bin", spec.binName));
    if (path.basename(current) === "node_modules") {
      candidates.push(path.join(current, ...spec.pkg.split("/"), "vendor", spec.triple, "bin", spec.binName));
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }

  try {
    const req = createRequire(codexAcpEntryPath);
    const pkgJsonPath = req.resolve(`${spec.pkg}/package.json`);
    const resolved = path.join(path.dirname(pkgJsonPath), "vendor", spec.triple, "bin", spec.binName);
    if (existsSync(resolved)) return resolved;
  } catch {
    // Optional dependency for this platform not present via Node resolution.
  }

  return null;
}

async function defaultFetchManifest(
  manifestUrl: string,
  timeoutMs: number
): Promise<StandaloneManifestPayload> {
  const parsed = new URL(manifestUrl);
  if (parsed.protocol !== "https:") {
    throw new Error("Standalone runtime manifest must use HTTPS.");
  }

  const response = await fetch(manifestUrl, {
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": "Easy-LaTeX-Desktop" }
  });
  if (!response.ok) {
    throw new Error(`Manifest request failed with HTTP ${String(response.status)}.`);
  }
  if (response.url && new URL(response.url).protocol !== "https:") {
    throw new Error("Standalone runtime manifest redirected to an insecure URL.");
  }

  const raw: unknown = await response.json();
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid release manifest response.");
  }
  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === "string" ? obj.version.trim() : "";
  const url = typeof obj.url === "string" ? obj.url.trim() : "";
  const sha512 = typeof obj.sha512 === "string" ? obj.sha512.trim() : "";
  if (!version || !url || !/^[a-f0-9]{128}$/i.test(sha512)) {
    throw new Error("Release manifest is missing required version, url, or sha512 fields.");
  }
  return { version, url, sha512 };
}

async function defaultDownloadArchive(
  url: string,
  destPath: string,
  timeoutMs: number
): Promise<{ sha256: string; sha512: string }> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") {
    throw new Error("Standalone runtime downloads must use HTTPS.");
  }

  const response = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": "Easy-LaTeX-Desktop" }
  });

  if (!response.ok || !response.body) {
    throw new Error(`Download failed with HTTP ${String(response.status)}.`);
  }
  if (response.url && new URL(response.url).protocol !== "https:") {
    throw new Error("Standalone runtime download redirected to an insecure URL.");
  }

  const hash256 = createHash("sha256");
  const hash512 = createHash("sha512");
  const out = createWriteStream(destPath);
  const streamState: { error: Error | null } = { error: null };
  out.once("error", (err) => {
    streamState.error = err;
  });

  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (streamState.error) throw streamState.error;
      hash256.update(value);
      hash512.update(value);
      if (!out.write(value)) {
        await once(out, "drain");
      }
    }
    if (streamState.error) throw streamState.error;
    await new Promise<void>((resolve, reject) => {
      out.once("error", reject);
      out.end(() => resolve());
    });
  } catch (error) {
    out.destroy();
    throw error;
  }

  return { sha256: hash256.digest("hex"), sha512: hash512.digest("hex") };
}

function runExtractorCommand(
  command: string,
  args: string[],
  platform: NodeJS.Platform,
  extraEnv?: Record<string, string>
): Promise<void> {
  return new Promise((resolve, reject) => {
    let stderr = "";
    const child = spawn(command, args, {
      shell: false,
      windowsHide: true,
      env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
      stdio: ["ignore", "ignore", "pipe"]
    });
    const timer = setTimeout(() => {
      void terminateProcessTree(child, platform);
      reject(new Error(`Timed out extracting runtime archive with ${path.basename(command)}.`));
    }, 120_000);

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 2048) stderr += chunk.toString("utf8");
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(redactSensitiveText(stderr.trim() || `${path.basename(command)} exited with code ${String(code)}`)));
    });
  });
}

async function extractStandaloneArchive(
  archivePath: string,
  archiveType: "zip" | "tar.gz",
  extractDir: string,
  platform: NodeJS.Platform
): Promise<void> {
  await mkdir(extractDir, { recursive: true });

  if (archiveType === "tar.gz") {
    const tarCmd = platform === "win32" ? "tar.exe" : existsSync("/usr/bin/tar") ? "/usr/bin/tar" : "tar";
    await runExtractorCommand(tarCmd, ["-xzf", archivePath, "-C", extractDir], platform);
    return;
  }

  // zip extraction using built-in OS tools (zero external Node/npm dependencies)
  if (platform === "darwin") {
    const ditto = existsSync("/usr/bin/ditto") ? "/usr/bin/ditto" : "ditto";
    try {
      await runExtractorCommand(ditto, ["-x", "-k", archivePath, extractDir], platform);
      return;
    } catch {
      const unzip = existsSync("/usr/bin/unzip") ? "/usr/bin/unzip" : "unzip";
      await runExtractorCommand(unzip, ["-q", "-o", archivePath, "-d", extractDir], platform);
      return;
    }
  }

  if (platform === "win32") {
    try {
      await runExtractorCommand("tar.exe", ["-xf", archivePath, "-C", extractDir], platform);
      return;
    } catch {
      await runExtractorCommand(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Expand-Archive -LiteralPath $env:EASY_LATEX_ARCHIVE_SRC -DestinationPath $env:EASY_LATEX_ARCHIVE_DST -Force"
        ],
        platform,
        {
          EASY_LATEX_ARCHIVE_SRC: archivePath,
          EASY_LATEX_ARCHIVE_DST: extractDir
        }
      );
      return;
    }
  }

  // Linux zip
  try {
    await runExtractorCommand("unzip", ["-q", "-o", archivePath, "-d", extractDir], platform);
  } catch {
    await runExtractorCommand("tar", ["-xf", archivePath, "-C", extractDir], platform);
  }
}

async function findFileRecursively(rootDir: string, fileName: string, maxDepth = 3): Promise<string | null> {
  const entries = await readdir(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile() && entry.name === fileName) {
      return path.join(rootDir, entry.name);
    }
  }
  if (maxDepth <= 0) return null;
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const found = await findFileRecursively(path.join(rootDir, entry.name), fileName, maxDepth - 1);
      if (found) return found;
    }
  }
  return null;
}

function resolveExecutableOnPath(command: string, platform: NodeJS.Platform): string | null {
  const pathEnv = process.env.PATH ?? "";
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const extensions = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];

  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, command.endsWith(ext) ? command : `${command}${ext}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function resolveNodeExecutable(
  platform: NodeJS.Platform = process.platform,
  resourcesPath?: string
): string | null {
  // 1. If running in plain Node.js (Vitest / CLI), process.execPath IS node.
  if (!process.versions.electron && existsSync(process.execPath)) {
    return process.execPath;
  }

  // 2. Check bundled Node runtime inside Electron extraResources (if packaged).
  if (resourcesPath) {
    const bundledNode = platform === "win32"
      ? path.join(resourcesPath, "runtime", "node.exe")
      : path.join(resourcesPath, "runtime", "node");
    if (existsSync(bundledNode)) return bundledNode;
  }

  // 3. Check standard platform Node locations + PATH.
  const candidates = platform === "darwin"
    ? ["/opt/homebrew/bin/node", "/usr/local/bin/node"]
    : platform === "win32"
      ? [
          path.join(process.env.ProgramFiles ?? "C:\\Program Files", "nodejs", "node.exe"),
          path.join(process.env.LOCALAPPDATA ?? "", "Programs", "nodejs", "node.exe")
        ]
      : ["/usr/bin/node", "/usr/local/bin/node"];

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }

  return resolveExecutableOnPath("node", platform);
}

export function resolveNpmExecutable(platform: NodeJS.Platform = process.platform): string | null {
  const candidates = platform === "darwin"
    ? ["/opt/homebrew/bin/npm", "/usr/local/bin/npm"]
    : platform === "win32"
      ? [path.join(process.env.ProgramFiles ?? "C:\\Program Files", "nodejs", "npm.cmd")]
      : ["/usr/bin/npm", "/usr/local/bin/npm"];

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return resolveExecutableOnPath(platform === "win32" ? "npm.cmd" : "npm", platform);
}

function expandHome(rawPath: string): string {
  if (rawPath.startsWith("~/")) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

async function computeFileSha256(filePath: string): Promise<string | undefined> {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size > 50 * 1024 * 1024) return undefined;
    const bytes = await readFile(filePath);
    return createHash("sha256").update(bytes).digest("hex");
  } catch {
    return undefined;
  }
}

export function terminateProcessTree(child: ChildProcess, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (child.exitCode !== null || child.killed) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      resolve();
    };

    child.once("exit", finish);
    child.once("close", finish);

    const pid = child.pid;
    try {
      if (pid && platform === "win32") {
        const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
          shell: false,
          windowsHide: true,
          stdio: "ignore"
        });
        killer.once("error", () => {
          try { child.kill("SIGTERM"); } catch { /* already exited */ }
        });
      } else if (pid && platform !== "win32") {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
      } else {
        child.kill("SIGTERM");
      }
    } catch {
      finish();
      return;
    }

    const hardTimer = setTimeout(() => {
      if (settled) return;
      try {
        if (pid && platform !== "win32") {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        // Process already exited.
      }
      finish();
    }, KILL_GRACE_MS);
  });
}

export class RuntimeManager {
  private readonly managedRuntimesDir: string;
  private readonly agentHomesDir: string;
  private readonly database?: DatabaseService | undefined;
  private readonly resourcesPath?: string | undefined;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly spawnJsScript?: JsScriptProcessSpawner | undefined;
  private readonly downloadArchive: ArchiveDownloader;
  private readonly fetchManifest: ManifestFetcher;
  private readonly activeProcesses = new Map<string, ManagedProcessHandle>();
  private readonly installing = new Set<AgentId>();
  private processCounter = 0;

  constructor(options: RuntimeManagerOptions) {
    this.managedRuntimesDir = options.managedRuntimesDir;
    this.agentHomesDir = options.agentHomesDir ?? path.join(path.dirname(options.managedRuntimesDir), "agent-homes");
    this.database = options.database;
    this.resourcesPath = options.resourcesPath;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.spawnJsScript = options.spawnJsScript;
    this.downloadArchive = options.downloadArchive ?? defaultDownloadArchive;
    this.fetchManifest = options.fetchManifest ?? defaultFetchManifest;
  }

  async ensureIsolatedHomeDir(agentId: AgentId): Promise<string> {
    const dir = path.join(this.agentHomesDir, agentId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  resolveNativeCodexBinary(entryPath: string): string | null {
    return resolveBundledCodexBinary(entryPath, this.platform, this.arch, this.resourcesPath);
  }

  private getManagedDir(definition: AgentDefinition): string {
    const safeVersion = definition.runtime.pinnedVersion.replace(/[^a-zA-Z0-9._-]/g, "_");
    return path.join(this.managedRuntimesDir, `${definition.id}-${safeVersion}`);
  }

  private resolveBundledPackageEntry(definition: AgentDefinition): { entryPath: string; version?: string } | null {
    const pkg = definition.runtime.npmPackage;
    const binRel = definition.runtime.packageBinRelativePath;
    if (!pkg || !binRel) return null;

    if (this.resourcesPath) {
      const resourceRoots = [
        path.join(this.resourcesPath, "app.asar.unpacked", "node_modules", ...pkg.split("/")),
        path.join(this.resourcesPath, "agents", definition.id, "node_modules", ...pkg.split("/"))
      ];
      for (const root of resourceRoots) {
        const entryPath = path.join(root, binRel);
        if (existsSync(entryPath)) {
          return { entryPath, version: definition.runtime.pinnedVersion };
        }
      }
    }

    // Standard Node resolution for dev / test / non-ASAR runs.
    try {
      const base = typeof __filename === "string" && __filename ? __filename : import.meta.url;
      const localRequire = createRequire(base);
      const pkgJsonPath = localRequire.resolve(`${pkg}/package.json`);
      const pkgRoot = path.dirname(pkgJsonPath);
      const entryPath = path.join(pkgRoot, binRel);
      if (existsSync(entryPath)) {
        const pkgJson = localRequire(pkgJsonPath) as { version?: string };
        return { entryPath, ...(typeof pkgJson.version === "string" ? { version: pkgJson.version } : {}) };
      }
    } catch {
      // Not installed in local node_modules.
    }

    return null;
  }

  private resolveManagedStandaloneBinary(definition: AgentDefinition): string | null {
    const binDir = path.join(this.getManagedDir(definition), "bin");
    const asset = resolveStandaloneReleaseAsset(definition, this.platform, this.arch);
    if (asset) {
      const candidate = path.join(binDir, asset.executableName);
      if (existsSync(candidate)) {
        if (!asset.companionExecutableName || existsSync(path.join(binDir, asset.companionExecutableName))) {
          return candidate;
        }
      }
    }
    const manifestTarget = resolveManifestStandaloneTarget(definition, this.platform, this.arch);
    if (manifestTarget) {
      const candidate = path.join(binDir, manifestTarget.executableName);
      if (existsSync(candidate)) return candidate;
    }
    return null;
  }

  private resolveManagedPackageEntry(definition: AgentDefinition): string | null {
    const pkg = definition.runtime.npmPackage;
    const binRel = definition.runtime.packageBinRelativePath;
    if (!pkg || !binRel) return null;
    const candidate = path.join(this.getManagedDir(definition), "node_modules", ...pkg.split("/"), binRel);
    return existsSync(candidate) ? candidate : null;
  }

  private isAgentInstallable(definition: AgentDefinition): boolean {
    return Boolean(
      resolveStandaloneReleaseAsset(definition, this.platform, this.arch) ||
        resolveManifestStandaloneTarget(definition, this.platform, this.arch) ||
        definition.runtime.installableViaNpm
    );
  }

  private resolveSystemExecutable(definition: AgentDefinition): string | null {
    const platformPaths =
      this.platform === "darwin"
        ? definition.runtime.wellKnownPaths?.darwin
        : this.platform === "win32"
          ? definition.runtime.wellKnownPaths?.win32
          : definition.runtime.wellKnownPaths?.linux;

    for (const rawCandidate of platformPaths ?? []) {
      const expanded = expandHome(rawCandidate);
      if (existsSync(expanded)) return expanded;
    }

    for (const command of definition.runtime.commandNames) {
      const resolved = resolveExecutableOnPath(command, this.platform);
      if (resolved) return resolved;
    }

    return null;
  }

  private async probeVersion(executablePath: string, versionArgs: string[]): Promise<string | undefined> {
    if (versionArgs.length === 0) return undefined;
    const isJsEntry = executablePath.endsWith(".js") || executablePath.endsWith(".mjs") || executablePath.endsWith(".cjs");
    const spawnCommand = isJsEntry ? resolveNodeExecutable(this.platform, this.resourcesPath) : executablePath;
    if (!spawnCommand) return undefined;
    const spawnArgs = isJsEntry ? [executablePath, ...versionArgs] : versionArgs;

    return new Promise((resolve) => {
      let stdout = "";
      let settled = false;
      const done = (val: string | undefined) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };

      const child = spawn(spawnCommand, spawnArgs, {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"]
      });

      const timer = setTimeout(() => {
        void terminateProcessTree(child, this.platform);
        done(undefined);
      }, VERSION_PROBE_TIMEOUT_MS);

      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdout.length < 512) stdout += chunk.toString("utf8");
      });
      child.once("error", () => done(undefined));
      child.once("close", (code) => {
        if (code !== 0) {
          done(undefined);
          return;
        }
        const firstLine = stdout.trim().split(/\r?\n/)[0]?.trim();
        done(firstLine || undefined);
      });
    });
  }

  async inspectRuntime(definition: AgentDefinition): Promise<AgentRuntimeInfo> {
    if (definition.protocol === "native") {
      return {
        agentId: definition.id,
        state: "installed",
        installed: true,
        bundled: true,
        installable: false,
        pinnedVersion: definition.runtime.pinnedVersion,
        detectedVersion: definition.runtime.pinnedVersion,
        source: "bundled",
        license: definition.runtime.license,
        redistributionAllowed: definition.runtime.redistributionAllowed
      };
    }

    const installable = this.isAgentInstallable(definition);

    if (this.installing.has(definition.id)) {
      return {
        agentId: definition.id,
        state: "installing",
        installed: false,
        bundled: false,
        installable,
        pinnedVersion: definition.runtime.pinnedVersion,
        source: "none",
        license: definition.runtime.license,
        redistributionAllowed: definition.runtime.redistributionAllowed,
        message: `Installing ${definition.name} runtime (${definition.runtime.pinnedVersion})…`
      };
    }

    const active = [...this.activeProcesses.values()].some((proc) => proc.agentId === definition.id);

    // Priority 1: Bundled runtime (Apache-2.0 or permissive license only)
    const bundled = this.resolveBundledPackageEntry(definition);
    if (bundled) {
      const detectedVersion = bundled.version ?? await this.probeVersion(bundled.entryPath, definition.runtime.versionArgs);
      const integrity = await computeFileSha256(bundled.entryPath);
      this.database?.upsertRuntimeMetadata({
        agentId: definition.id,
        version: detectedVersion ?? definition.runtime.pinnedVersion,
        executablePath: bundled.entryPath,
        source: "bundled",
        ...(integrity ? { integritySha256: integrity } : {}),
        checkedAt: new Date().toISOString()
      });
      return {
        agentId: definition.id,
        state: active ? "running" : "installed",
        installed: true,
        bundled: true,
        installable,
        pinnedVersion: definition.runtime.pinnedVersion,
        detectedVersion: detectedVersion ?? definition.runtime.pinnedVersion,
        executablePath: bundled.entryPath,
        source: "bundled",
        license: definition.runtime.license,
        redistributionAllowed: definition.runtime.redistributionAllowed
      };
    }

    // Priority 2: Managed standalone binary (zero Node.js / npm required) or legacy managed npm runtime
    const managedEntry = this.resolveManagedStandaloneBinary(definition) ?? this.resolveManagedPackageEntry(definition);
    if (managedEntry) {
      const detectedVersion = await this.probeVersion(managedEntry, definition.runtime.versionArgs);
      const integrity = await computeFileSha256(managedEntry);
      this.database?.upsertRuntimeMetadata({
        agentId: definition.id,
        version: detectedVersion ?? definition.runtime.pinnedVersion,
        executablePath: managedEntry,
        source: "managed",
        ...(integrity ? { integritySha256: integrity } : {}),
        checkedAt: new Date().toISOString()
      });
      return {
        agentId: definition.id,
        state: active ? "running" : "installed",
        installed: true,
        bundled: false,
        installable,
        pinnedVersion: definition.runtime.pinnedVersion,
        detectedVersion: detectedVersion ?? definition.runtime.pinnedVersion,
        executablePath: managedEntry,
        source: "managed",
        license: definition.runtime.license,
        redistributionAllowed: definition.runtime.redistributionAllowed
      };
    }

    // Priority 3: Pre-installed system CLI
    const systemBin = this.resolveSystemExecutable(definition);
    if (systemBin) {
      const detectedVersion = await this.probeVersion(systemBin, definition.runtime.versionArgs);
      const integrity = await computeFileSha256(systemBin);
      this.database?.upsertRuntimeMetadata({
        agentId: definition.id,
        version: detectedVersion ?? "system",
        executablePath: systemBin,
        source: "system",
        ...(integrity ? { integritySha256: integrity } : {}),
        checkedAt: new Date().toISOString()
      });
      return {
        agentId: definition.id,
        state: active ? "running" : "installed",
        installed: true,
        bundled: false,
        installable,
        pinnedVersion: definition.runtime.pinnedVersion,
        ...(detectedVersion ? { detectedVersion } : {}),
        executablePath: systemBin,
        source: "system",
        license: definition.runtime.license,
        redistributionAllowed: definition.runtime.redistributionAllowed
      };
    }

    return {
      agentId: definition.id,
      state: "not-installed",
      installed: false,
      bundled: false,
      installable,
      pinnedVersion: definition.runtime.pinnedVersion,
      source: "none",
      license: definition.runtime.license,
      redistributionAllowed: definition.runtime.redistributionAllowed,
      message: installable
        ? `${definition.name} runtime (${definition.runtime.pinnedVersion}) is not installed yet. Click Install to set it up locally.`
        : `${definition.name} CLI was not found on this machine. Install ${definition.name} first and click Refresh.`
    };
  }

  /**
   * Installs a pinned standalone binary (preferred — zero Node.js/npm needed) or pinned npm package
   * into Easy LaTeX's managed runtime directory ONLY after explicit user consent.
   */
  async installRuntime(definition: AgentDefinition, userConsented: boolean): Promise<AgentRuntimeInfo> {
    if (!userConsented) {
      throw new Error("Installing an external agent runtime requires explicit user permission.");
    }

    const standaloneAsset = resolveStandaloneReleaseAsset(definition, this.platform, this.arch);
    if (standaloneAsset) {
      return this.installStandaloneRelease(definition, standaloneAsset);
    }

    const manifestTarget = resolveManifestStandaloneTarget(definition, this.platform, this.arch);
    if (manifestTarget) {
      return this.installManifestStandaloneRelease(definition, manifestTarget);
    }

    if (!definition.runtime.installableViaNpm || !definition.runtime.npmPackage) {
      throw new Error(`${definition.name} must be installed via its official installer rather than npm.`);
    }
    if (!MANAGED_RUNTIME_NAME_PATTERN.test(definition.runtime.npmPackage)) {
      throw new Error("Invalid runtime package identifier.");
    }
    const npmBin = resolveNpmExecutable(this.platform);
    if (!npmBin) {
      throw new Error("npm was not found on this machine to install the pinned agent runtime.");
    }

    const targetDir = this.getManagedDir(definition);
    await mkdir(targetDir, { recursive: true });
    this.installing.add(definition.id);

    try {
      const packageSpec = `${definition.runtime.npmPackage}@${definition.runtime.pinnedVersion}`;
      await new Promise<void>((resolve, reject) => {
        let stderr = "";
        const child = spawn(
          npmBin,
          ["install", "--prefix", targetDir, "--no-audit", "--no-fund", "--save-exact", packageSpec],
          {
            shell: false,
            windowsHide: true,
            stdio: ["ignore", "ignore", "pipe"]
          }
        );

        const timer = setTimeout(() => {
          void terminateProcessTree(child, this.platform);
          reject(new Error(`Timed out installing ${packageSpec}.`));
        }, INSTALL_TIMEOUT_MS);

        child.stderr?.on("data", (chunk: Buffer) => {
          if (stderr.length < 4096) stderr += chunk.toString("utf8");
        });
        child.once("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
        child.once("close", (code) => {
          clearTimeout(timer);
          if (code === 0) resolve();
          else reject(new Error(redactSensitiveText(stderr.trim() || `npm install exited with code ${String(code)}`)));
        });
      });
    } finally {
      this.installing.delete(definition.id);
    }

    return this.inspectRuntime(definition);
  }

  private async installStandaloneRelease(
    definition: AgentDefinition,
    asset: StandaloneReleaseAsset
  ): Promise<AgentRuntimeInfo> {
    await mkdir(this.managedRuntimesDir, { recursive: true });
    const stagingDir = path.join(
      this.managedRuntimesDir,
      `.staging-${definition.id}-${randomBytes(6).toString("hex")}`
    );
    const archiveExt = asset.archiveType === "tar.gz" ? ".tar.gz" : ".zip";
    const archivePath = path.join(stagingDir, `runtime${archiveExt}`);
    const extractDir = path.join(stagingDir, "extracted");
    const targetBinDir = path.join(this.getManagedDir(definition), "bin");

    this.installing.add(definition.id);
    try {
      await mkdir(stagingDir, { recursive: true });
      const { sha256 } = await this.downloadArchive(asset.url, archivePath, INSTALL_TIMEOUT_MS);
      if (sha256.toLowerCase() !== asset.sha256.toLowerCase()) {
        throw new Error(
          `Integrity check failed for ${definition.name} runtime v${definition.runtime.pinnedVersion} (SHA-256 mismatch).`
        );
      }

      await extractStandaloneArchive(archivePath, asset.archiveType, extractDir, this.platform);

      const locatedExec = await findFileRecursively(extractDir, asset.executableName, 3);
      if (!locatedExec) {
        throw new Error(
          `Downloaded ${definition.name} archive did not contain expected executable "${asset.executableName}".`
        );
      }
      const sourceDir = path.dirname(locatedExec);
      if (asset.companionExecutableName) {
        const companionPath = path.join(sourceDir, asset.companionExecutableName);
        if (!existsSync(companionPath)) {
          throw new Error(
            `Downloaded ${definition.name} archive is missing required companion executable "${asset.companionExecutableName}".`
          );
        }
      }

      await rm(targetBinDir, { recursive: true, force: true });
      await mkdir(targetBinDir, { recursive: true });
      await cp(sourceDir, targetBinDir, { recursive: true });

      if (this.platform !== "win32") {
        await chmod(path.join(targetBinDir, asset.executableName), 0o755);
        if (asset.companionExecutableName) {
          await chmod(path.join(targetBinDir, asset.companionExecutableName), 0o755);
        }
      }
    } finally {
      this.installing.delete(definition.id);
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }

    return this.inspectRuntime(definition);
  }

  private async installManifestStandaloneRelease(
    definition: AgentDefinition,
    target: ResolvedManifestStandaloneTarget
  ): Promise<AgentRuntimeInfo> {
    await mkdir(this.managedRuntimesDir, { recursive: true });
    const stagingDir = path.join(
      this.managedRuntimesDir,
      `.staging-${definition.id}-${randomBytes(6).toString("hex")}`
    );
    const targetBinDir = path.join(this.getManagedDir(definition), "bin");
    const destBinaryPath = path.join(targetBinDir, target.executableName);

    this.installing.add(definition.id);
    try {
      await mkdir(stagingDir, { recursive: true });
      const manifest = await this.fetchManifest(target.manifestUrl, 30_000);

      const downloadUrl = new URL(manifest.url);
      if (downloadUrl.protocol !== "https:") {
        throw new Error(`Refusing insecure download URL for ${definition.name}.`);
      }
      if (!target.allowedDownloadHosts.includes(downloadUrl.hostname)) {
        throw new Error(`Refusing untrusted download host "${downloadUrl.hostname}" for ${definition.name}.`);
      }

      const lowerPath = downloadUrl.pathname.toLowerCase();
      const archiveType: "tar.gz" | "zip" | "raw" = lowerPath.endsWith(".tar.gz")
        ? "tar.gz"
        : lowerPath.endsWith(".zip")
          ? "zip"
          : "raw";
      const payloadPath = path.join(
        stagingDir,
        archiveType === "tar.gz" ? "runtime.tar.gz" : archiveType === "zip" ? "runtime.zip" : target.executableName
      );

      const downloaded = await this.downloadArchive(manifest.url, payloadPath, INSTALL_TIMEOUT_MS);
      const actualSha512 =
        downloaded.sha512 ?? createHash("sha512").update(await readFile(payloadPath)).digest("hex");
      if (actualSha512.toLowerCase() !== manifest.sha512.toLowerCase()) {
        throw new Error(
          `Integrity check failed for ${definition.name} runtime v${manifest.version} (SHA-512 mismatch).`
        );
      }

      let sourceBinaryPath = payloadPath;
      if (archiveType !== "raw") {
        const extractDir = path.join(stagingDir, "extracted");
        await extractStandaloneArchive(payloadPath, archiveType, extractDir, this.platform);
        let located: string | null = null;
        for (const candidateName of target.archiveBinaryNames) {
          located = await findFileRecursively(extractDir, candidateName, 3);
          if (located) break;
        }
        if (!located) {
          throw new Error(
            `Downloaded ${definition.name} archive did not contain expected executable (${target.archiveBinaryNames.join(" / ")}).`
          );
        }
        sourceBinaryPath = located;
      }

      await rm(targetBinDir, { recursive: true, force: true });
      await mkdir(targetBinDir, { recursive: true });
      await cp(sourceBinaryPath, destBinaryPath);

      if (this.platform !== "win32") {
        await chmod(destBinaryPath, 0o755);
      }
      if (this.platform === "darwin" && existsSync("/usr/bin/xattr")) {
        await runExtractorCommand("/usr/bin/xattr", ["-d", "com.apple.quarantine", destBinaryPath], this.platform).catch(
          () => undefined
        );
      }
    } finally {
      this.installing.delete(definition.id);
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }

    return this.inspectRuntime(definition);
  }

  async spawnAgent(
    definition: AgentDefinition,
    options: SpawnRuntimeOptions
  ): Promise<ManagedProcessHandle> {
    const info = await this.inspectRuntime(definition);
    if (!info.installed || !info.executablePath) {
      throw new AgentNotInstalledError(definition.id, info.message);
    }

    const executablePath = info.executablePath;
    const isJsEntry = executablePath.endsWith(".js") || executablePath.endsWith(".mjs") || executablePath.endsWith(".cjs");
    const baseArgs = [...definition.runtime.acpArgs, ...(options.extraArgs ?? [])];

    const mergedEnv: NodeJS.ProcessEnv = { ...process.env };
    if (definition.id === "codex" && !mergedEnv.CODEX_PATH) {
      const nativeCodex = resolveBundledCodexBinary(executablePath, this.platform, this.arch, this.resourcesPath);
      if (nativeCodex) {
        mergedEnv.CODEX_PATH = nativeCodex;
      }
    }
    if (options.env) {
      for (const [key, value] of Object.entries(options.env)) {
        if (value === undefined) delete mergedEnv[key];
        else mergedEnv[key] = value;
      }
    }

    const handleId = `${definition.id}-${++this.processCounter}`;
    let killed = false;

    // Prefer Electron's built-in utilityProcess for JS adapters so users never need Node.js installed.
    if (isJsEntry && this.spawnJsScript) {
      const spawned = this.spawnJsScript({
        agentId: definition.id,
        entryPath: executablePath,
        args: baseArgs,
        cwd: options.cwd,
        env: mergedEnv
      });

      const handle: ManagedProcessHandle = {
        id: handleId,
        agentId: definition.id,
        stdin: spawned.stdin,
        stdout: spawned.stdout,
        stderr: spawned.stderr,
        isExited: spawned.isExited,
        onExit: (listener) => spawned.onExit(listener),
        executablePath,
        startedAt: Date.now(),
        kill: async () => {
          if (killed) return;
          killed = true;
          this.activeProcesses.delete(handleId);
          await spawned.kill();
        }
      };

      this.activeProcesses.set(handleId, handle);

      spawned.stderr.on("data", (chunk: Buffer) => {
        options.onStderr?.(redactSensitiveText(chunk.toString("utf8")));
      });

      spawned.onExit((code, signal) => {
        this.activeProcesses.delete(handleId);
        options.onExit?.(code, signal);
      });

      return handle;
    }

    let command = executablePath;
    let args = baseArgs;

    if (isJsEntry) {
      const nodeBin = resolveNodeExecutable(this.platform, this.resourcesPath);
      if (!nodeBin) {
        throw new AgentNotInstalledError(
          definition.id,
          `A Node.js runtime is required to launch ${definition.name} (${path.basename(executablePath)}).`
        );
      }
      command = nodeBin;
      args = [executablePath, ...baseArgs];
    }

    const child = spawn(command, args, {
      cwd: options.cwd,
      env: mergedEnv,
      shell: false,
      windowsHide: true,
      detached: this.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"]
    });

    const exitListeners = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();

    const handle: ManagedProcessHandle = {
      id: handleId,
      agentId: definition.id,
      child,
      stdin: child.stdin,
      stdout: child.stdout,
      stderr: child.stderr,
      isExited: () => child.exitCode !== null || child.killed,
      onExit: (listener) => {
        exitListeners.add(listener);
        return () => exitListeners.delete(listener);
      },
      executablePath,
      startedAt: Date.now(),
      kill: async () => {
        if (killed) return;
        killed = true;
        this.activeProcesses.delete(handleId);
        await terminateProcessTree(child, this.platform);
      }
    };

    this.activeProcesses.set(handleId, handle);

    child.stderr?.on("data", (chunk: Buffer) => {
      options.onStderr?.(redactSensitiveText(chunk.toString("utf8")));
    });

    child.once("exit", (code, signal) => {
      this.activeProcesses.delete(handleId);
      options.onExit?.(code, signal);
      for (const listener of exitListeners) {
        listener(code, signal);
      }
    });

    return handle;
  }

  /**
   * Executes an official ACP `type: "terminal"` authentication command advertised by an agent
   * (e.g., `claude-agent-acp --cli auth login --claudeai`). Zero exit status signals success.
   */
  async runTerminalAuth(
    definition: AgentDefinition,
    options: TerminalAuthOptions
  ): Promise<void> {
    const info = await this.inspectRuntime(definition);
    if (!info.installed || !info.executablePath) {
      throw new AgentNotInstalledError(definition.id, info.message);
    }

    const executablePath = info.executablePath;
    const isJsEntry = executablePath.endsWith(".js") || executablePath.endsWith(".mjs") || executablePath.endsWith(".cjs");
    const baseArgs = [...definition.runtime.acpArgs, ...options.args];

    const mergedEnv: NodeJS.ProcessEnv = { ...process.env };
    delete mergedEnv.NO_BROWSER;
    delete mergedEnv.CLAUDE_CODE_REMOTE;

    // Ensure macOS Finder-launched Electron apps can still locate `/usr/bin/open`.
    if (this.platform === "darwin") {
      const currentPath = mergedEnv.PATH ?? "";
      const pathEntries = currentPath.split(path.delimiter).filter(Boolean);
      for (const requiredDir of ["/usr/bin", "/bin"]) {
        if (!pathEntries.includes(requiredDir)) {
          pathEntries.push(requiredDir);
        }
      }
      mergedEnv.PATH = pathEntries.join(path.delimiter);
    }

    if (definition.id === "codex" && !mergedEnv.CODEX_PATH) {
      const nativeCodex = resolveBundledCodexBinary(executablePath, this.platform, this.arch, this.resourcesPath);
      if (nativeCodex) {
        mergedEnv.CODEX_PATH = nativeCodex;
      }
    }

    if (options.env) {
      for (const [key, value] of Object.entries(options.env)) {
        if (value === undefined) delete mergedEnv[key];
        else mergedEnv[key] = value;
      }
    }

    if (options.signal?.aborted) {
      throw new Error("Sign-in cancelled.");
    }

    const handleId = `${definition.id}-auth-${++this.processCounter}`;
    let killed = false;
    let procStdout: Readable | null = null;
    let procStderr: Readable | null = null;
    let killHandle: () => Promise<void>;
    let subscribeClose: (cb: (code: number | null, signal: NodeJS.Signals | null) => void) => void;
    let subscribeError: (cb: (err: Error) => void) => void;

    if (isJsEntry && this.spawnJsScript) {
      const spawned = this.spawnJsScript({
        agentId: definition.id,
        entryPath: executablePath,
        args: baseArgs,
        cwd: options.cwd,
        env: mergedEnv
      });
      procStdout = spawned.stdout;
      procStderr = spawned.stderr;
      killHandle = async () => {
        if (killed) return;
        killed = true;
        this.activeProcesses.delete(handleId);
        await spawned.kill();
      };
      subscribeClose = (cb) => {
        spawned.onExit(cb);
      };
      subscribeError = () => undefined;

      const handle: ManagedProcessHandle = {
        id: handleId,
        agentId: definition.id,
        stdin: spawned.stdin,
        stdout: spawned.stdout,
        stderr: spawned.stderr,
        isExited: spawned.isExited,
        onExit: (listener) => spawned.onExit(listener),
        executablePath,
        startedAt: Date.now(),
        kill: killHandle
      };
      this.activeProcesses.set(handleId, handle);
    } else {
      let command = executablePath;
      let args = baseArgs;

      if (isJsEntry) {
        const nodeBin = resolveNodeExecutable(this.platform, this.resourcesPath);
        if (!nodeBin) {
          throw new AgentNotInstalledError(
            definition.id,
            `A Node.js runtime is required to authenticate ${definition.name} (${path.basename(executablePath)}).`
          );
        }
        command = nodeBin;
        args = [executablePath, ...baseArgs];
      }

      const child = spawn(command, args, {
        cwd: options.cwd,
        env: mergedEnv,
        shell: false,
        windowsHide: true,
        detached: this.platform !== "win32",
        stdio: ["pipe", "pipe", "pipe"]
      });
      procStdout = child.stdout;
      procStderr = child.stderr;
      const exitListeners = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();

      killHandle = async () => {
        if (killed) return;
        killed = true;
        this.activeProcesses.delete(handleId);
        await terminateProcessTree(child, this.platform);
      };
      subscribeClose = (cb) => {
        child.once("close", cb);
      };
      subscribeError = (cb) => {
        child.once("error", cb);
      };

      const handle: ManagedProcessHandle = {
        id: handleId,
        agentId: definition.id,
        child,
        stdin: child.stdin,
        stdout: child.stdout,
        stderr: child.stderr,
        isExited: () => child.exitCode !== null || child.killed,
        onExit: (listener) => {
          exitListeners.add(listener);
          return () => exitListeners.delete(listener);
        },
        executablePath,
        startedAt: Date.now(),
        kill: killHandle
      };
      this.activeProcesses.set(handleId, handle);

      child.once("exit", (code, signal) => {
        for (const listener of exitListeners) {
          listener(code, signal);
        }
      });
    }

    const timeoutMs = options.timeoutMs ?? TERMINAL_AUTH_TIMEOUT_MS;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let outputTail = "";
      let detectedUrl: string | undefined;
      let browserOpenFailed = false;
      let fallbackUrlOpened = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        this.activeProcesses.delete(handleId);
        if (err) reject(err);
        else resolve();
      };

      const maybeTriggerFallbackBrowser = () => {
        if (!browserOpenFailed || !detectedUrl || fallbackUrlOpened || !options.onAuthUrl) return;
        fallbackUrlOpened = true;
        void Promise.resolve(options.onAuthUrl(detectedUrl)).catch(() => undefined);
      };

      const inspectChunk = (raw: string) => {
        const sanitized = redactSensitiveText(raw);
        if (outputTail.length < 4096) {
          outputTail += sanitized.slice(0, 4096 - outputTail.length);
        }
        if (!detectedUrl) {
          const urlMatch = /https:\/\/[^\s'"<>]+/.exec(raw);
          if (urlMatch) {
            detectedUrl = urlMatch[0];
          }
        }
        if (/failed to open|could not open|unable to open|cannot open|no browser/i.test(raw)) {
          browserOpenFailed = true;
        }
        maybeTriggerFallbackBrowser();
      };

      const onAbort = () => {
        void killHandle();
        finish(new Error("Sign-in cancelled."));
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        void killHandle();
        finish(new Error("Sign-in timed out before completing in your browser. Please try again."));
      }, timeoutMs);

      procStdout?.on("data", (chunk: Buffer) => inspectChunk(chunk.toString("utf8")));
      procStderr?.on("data", (chunk: Buffer) => inspectChunk(chunk.toString("utf8")));

      subscribeError((err) => {
        finish(err);
      });

      subscribeClose((code, signal) => {
        if (code === 0) {
          finish();
          return;
        }
        const safeLine = outputTail
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line && !/^https?:\/\//i.test(line) && !/^paste code here/i.test(line) && !/^if the browser didn't open/i.test(line) && !/^opening browser/i.test(line))
          .at(-1);
        finish(
          new Error(
            safeLine ||
              `${definition.name} sign-in did not complete (${signal ? `signal ${signal}` : `exit code ${String(code)}`}).`
          )
        );
      });
    });
  }

  activeProcessCount(agentId?: AgentId): number {
    if (!agentId) return this.activeProcesses.size;
    let count = 0;
    for (const handle of this.activeProcesses.values()) {
      if (handle.agentId === agentId) count += 1;
    }
    return count;
  }

  async stopAgentProcesses(agentId: AgentId): Promise<void> {
    const targets = [...this.activeProcesses.values()].filter((handle) => handle.agentId === agentId);
    await Promise.all(targets.map((handle) => handle.kill()));
  }

  async disposeAll(): Promise<void> {
    const all = [...this.activeProcesses.values()];
    await Promise.all(all.map((handle) => handle.kill()));
  }
}
