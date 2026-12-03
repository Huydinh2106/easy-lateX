import { realpathSync } from "node:fs";
import path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import type { FileChangeEvent, FileChangeItem, FileChangeKind } from "@easy-latex/shared-types";
import {
  IGNORED_BUILD_EXTENSIONS,
  IGNORED_DIRECTORIES,
  extensionForPath
} from "../../../shared/constants/files";

type Listener = (event: FileChangeEvent) => void;

export interface FileWatcherOptions {
  debounceMs?: number | undefined;
  stabilityThresholdMs?: number | undefined;
  pollIntervalMs?: number | undefined;
}

const DEFAULT_DEBOUNCE_MS = 140;
const DEFAULT_STABILITY_THRESHOLD_MS = 100;
const DEFAULT_POLL_INTERVAL_MS = 40;
const SUPPRESSION_WINDOW_MS = 1500;

function shouldIgnoreRelativePath(relativePosix: string): boolean {
  if (!relativePosix) return false;
  const segments = relativePosix.split("/");
  for (const segment of segments) {
    if (!segment) continue;
    if (IGNORED_DIRECTORIES.has(segment.toLowerCase())) return true;
    // Ignore atomic temporary files written by editors / FileManager / tools.
    if (segment.endsWith(".tmp") || segment.startsWith(".#") || segment.endsWith("~")) return true;
  }
  const ext = extensionForPath(relativePosix);
  if (ext && IGNORED_BUILD_EXTENSIONS.has(ext)) return true;
  return false;
}

export class FileWatcher {
  private watcher: FSWatcher | null = null;
  private root: string | null = null;
  private ready = false;
  private readyPromise: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<Listener>();
  private readonly batch = new Map<string, FileChangeKind>();
  private flushTimer: NodeJS.Timeout | null = null;
  private readonly editorWriteTimestamps = new Map<string, number>();
  private readonly agentWriteTimestamps = new Map<string, number>();

  private readonly debounceMs: number;
  private readonly stabilityThresholdMs: number;
  private readonly pollIntervalMs: number;

  constructor(options: FileWatcherOptions = {}) {
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.stabilityThresholdMs = options.stabilityThresholdMs ?? DEFAULT_STABILITY_THRESHOLD_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  }

  start(workspaceRoot: string): void {
    this.stop();
    try {
      this.root = realpathSync(workspaceRoot);
    } catch {
      this.root = path.resolve(workspaceRoot);
    }
    const root = this.root;

    const watcher = chokidar.watch(root, {
      ignoreInitial: true,
      persistent: true,
      followSymlinks: false,
      awaitWriteFinish: {
        stabilityThreshold: this.stabilityThresholdMs,
        pollInterval: this.pollIntervalMs
      },
      ignored: (candidate: string) => {
        const relative = path.relative(root, candidate);
        if (!relative || relative === ".") return false;
        if (relative.startsWith("..") || path.isAbsolute(relative)) return true;
        return shouldIgnoreRelativePath(relative.split(path.sep).join("/"));
      }
    });

    this.ready = false;
    let resolveReady: (() => void) | null = null;
    this.readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });

    const handle = (kind: FileChangeKind, absolutePath: string): void => {
      if (!this.ready) return;
      const relative = path.relative(root, absolutePath);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return;
      const posixPath = relative.split(path.sep).join("/");
      if (shouldIgnoreRelativePath(posixPath)) return;
      this.enqueue(kind, posixPath);
    };

    watcher.on("ready", () => {
      this.ready = true;
      resolveReady?.();
      resolveReady = null;
    });
    watcher.on("add", (filePath) => handle("created", filePath));
    watcher.on("change", (filePath) => handle("changed", filePath));
    watcher.on("unlink", (filePath) => handle("deleted", filePath));
    watcher.on("addDir", (dirPath) => handle("dir-created", dirPath));
    watcher.on("unlinkDir", (dirPath) => handle("dir-deleted", dirPath));
    watcher.on("error", () => this.emit({ kind: "rescan", source: "external" }));

    this.watcher = watcher;
  }

  waitUntilReady(): Promise<void> {
    return this.readyPromise;
  }

  stop(): void {
    const active = this.watcher;
    this.watcher = null;
    this.root = null;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.batch.clear();
    this.editorWriteTimestamps.clear();
    this.agentWriteTimestamps.clear();
    if (active) {
      void active.close().catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    const active = this.watcher;
    this.watcher = null;
    this.root = null;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.batch.clear();
    this.editorWriteTimestamps.clear();
    this.agentWriteTimestamps.clear();
    if (active) {
      await active.close().catch(() => undefined);
    }
  }

  getWorkspaceRoot(): string | null {
    return this.root;
  }

  /**
   * Marks a path as just written by the local editor so the immediate watcher echo
   * is suppressed and cannot cause an auto-save -> watcher feedback loop.
   */
  markEditorWrite(relativePath: string): void {
    this.editorWriteTimestamps.set(relativePath, Date.now());
  }

  /**
   * Tags a path as modified during an active AI agent turn so downstream listeners
   * can distinguish agent edits from unrelated external edits.
   */
  markAgentMutation(relativePath: string): void {
    this.agentWriteTimestamps.set(relativePath, Date.now());
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private enqueue(kind: FileChangeKind, posixPath: string): void {
    const now = Date.now();
    const editorWrittenAt = this.editorWriteTimestamps.get(posixPath);
    if (editorWrittenAt !== undefined) {
      if (now - editorWrittenAt < SUPPRESSION_WINDOW_MS && (kind === "changed" || kind === "created")) {
        return;
      }
      if (now - editorWrittenAt >= SUPPRESSION_WINDOW_MS) {
        this.editorWriteTimestamps.delete(posixPath);
      }
    }

    const previous = this.batch.get(posixPath);
    if (previous === "created" && kind === "changed") {
      // Preserve initial create semantics during rapid write-burst.
      this.batch.set(posixPath, "created");
    } else if (previous === "deleted" && kind === "created") {
      // Atomic replace (unlink + create) -> treat as changed!
      this.batch.set(posixPath, "changed");
    } else {
      this.batch.set(posixPath, kind);
    }

    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, this.debounceMs);
  }

  private flush(): void {
    if (this.batch.size === 0) return;
    const now = Date.now();
    const changes: FileChangeItem[] = [];
    let allAgent = true;

    for (const [filePath, kind] of this.batch.entries()) {
      changes.push({ path: filePath, kind });
      const agentAt = this.agentWriteTimestamps.get(filePath);
      if (agentAt === undefined || now - agentAt > 5_000) {
        allAgent = false;
      }
    }
    this.batch.clear();

    const source: FileChangeEvent["source"] = allAgent && changes.length > 0 ? "agent" : "external";

    if (changes.length === 1) {
      const single = changes[0]!;
      this.emit({
        kind: single.kind,
        ...(single.path ? { path: single.path } : {}),
        changes,
        source
      });
      return;
    }

    // Emit batch event while preserving backward-compatible path/kind semantics:
    // if multiple files changed in a burst, emit rescan with the full changes list.
    this.emit({
      kind: "rescan",
      changes,
      source
    });
  }

  private emit(event: FileChangeEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}
