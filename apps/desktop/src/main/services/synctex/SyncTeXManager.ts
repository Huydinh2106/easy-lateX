import { access, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { computeSourceLineSpans, forwardSearch, inverseSearch, parseSyncTeX, type SyncTeXData, type SyncTeXLineSpan } from "@easy-latex/latex";
import type { SyncTeXForwardInput, SyncTeXInverseInput, SyncTeXResult } from "@easy-latex/shared-types";
import type { FileManager } from "../filesystem/FileManager";
import type { ProjectService } from "../project/ProjectService";

function normalizeRelativeSourcePath(value: string): string {
  return path.posix.normalize(value.replace(/\\/g, "/").replace(/^\/+/, "")).replace(/^\.\//, "").toLowerCase();
}

export class SyncTeXManager {
  private readonly artifacts = new Map<string, { workspaceRoot: string; data: SyncTeXData; lineSpans: Map<string, SyncTeXLineSpan[]> }>();
  private latestPath: string | null = null;
  private cache: {
    filePath: string;
    mtimeMs: number;
    data: SyncTeXData;
    lineSpans: Map<string, SyncTeXLineSpan[]>;
  } | null = null;

  constructor(
    private readonly workspace?: ProjectService,
    private readonly files?: FileManager
  ) {}

  setLatestSyncTeX(filePath: string): void {
    this.latestPath = filePath;
  }

  /** Keep the parsed mapping immutable for exactly the PDF shown in the viewer. */
  async registerArtifact(pdfUrl: string, filePath: string, workspaceRoot: string): Promise<void> {
    if (this.artifacts.has(pdfUrl)) return;
    const canonicalRoot = await realpath(workspaceRoot);
    const data = await this.readData(filePath);
    const lineSpans = await this.readSourceLineSpans(data, canonicalRoot);
    this.artifacts.set(pdfUrl, { workspaceRoot: canonicalRoot, data, lineSpans });
    while (this.artifacts.size > 8) {
      const oldest = this.artifacts.keys().next().value;
      if (!oldest) break;
      this.artifacts.delete(oldest);
    }
  }

  private artifact(pdfUrl: string): { workspaceRoot: string; data: SyncTeXData; lineSpans: Map<string, SyncTeXLineSpan[]> } {
    const snapshot = this.artifacts.get(pdfUrl);
    if (!snapshot) throw new Error("SyncTeX is unavailable for this PDF. Compile the document again.");
    if (this.files && path.resolve(this.files.getWorkspaceRoot()) !== snapshot.workspaceRoot) {
      throw new Error("This PDF belongs to another project. Compile the current project first.");
    }
    return snapshot;
  }

  async forward(input: SyncTeXForwardInput): Promise<SyncTeXResult> {
    try {
      const snapshot = input.pdfUrl ? this.artifact(input.pdfUrl) : await this.loadSyncTeXData();
      if (!snapshot) {
        return { available: false, reason: "SyncTeX file not found. Please compile the document first." };
      }
      const lineSpan = snapshot.lineSpans.get(normalizeRelativeSourcePath(input.file))?.[input.line - 1];
      const res = forwardSearch(snapshot.data, input.file, input.line, input.column, lineSpan ? { lineSpan } : undefined);
      return {
        available: res.available,
        ...(res.reason ? { reason: res.reason } : {}),
        ...(res.page !== undefined ? { page: res.page } : {}),
        ...(res.x !== undefined ? { x: res.x } : {}),
        ...(res.y !== undefined ? { y: res.y } : {})
      };
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "SyncTeX forward navigation failed";
      return { available: false, reason: message };
    }
  }

  async inverse(input: SyncTeXInverseInput): Promise<SyncTeXResult> {
    try {
      const snapshot = input.pdfUrl ? this.artifact(input.pdfUrl) : null;
      const loaded = snapshot ?? await this.loadSyncTeXData();
      if (!loaded) {
        return { available: false, reason: "SyncTeX file not found. Please compile the document first." };
      }
      let workspaceRoot: string | undefined;
      try {
        workspaceRoot = snapshot?.workspaceRoot ?? this.files?.getWorkspaceRoot();
      } catch {
        workspaceRoot = undefined;
      }
      const res = inverseSearch(loaded.data, input.page, input.x, input.y, workspaceRoot);
      return {
        available: res.available,
        ...(res.reason ? { reason: res.reason } : {}),
        ...(res.file ? { file: res.file } : {}),
        ...(res.line !== undefined ? { line: res.line } : {}),
        ...(res.column !== undefined ? { column: res.column } : {})
      };
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "SyncTeX inverse navigation failed";
      return { available: false, reason: message };
    }
  }

  private async loadSyncTeXData(): Promise<{ data: SyncTeXData; lineSpans: Map<string, SyncTeXLineSpan[]> } | null> {
    const synctexPath = await this.resolveSyncTeXPath();
    if (!synctexPath) return null;

    const stats = await stat(synctexPath);
    if (this.cache && this.cache.filePath === synctexPath && this.cache.mtimeMs === stats.mtimeMs) {
      return { data: this.cache.data, lineSpans: this.cache.lineSpans };
    }

    const data = await this.readData(synctexPath);
    let workspaceRoot: string | undefined;
    try {
      workspaceRoot = this.files?.getWorkspaceRoot();
    } catch {
      workspaceRoot = undefined;
    }
    const lineSpans = workspaceRoot ? await this.readSourceLineSpans(data, workspaceRoot) : new Map<string, SyncTeXLineSpan[]>();
    this.cache = {
      filePath: synctexPath,
      mtimeMs: stats.mtimeMs,
      data,
      lineSpans
    };
    return { data, lineSpans };
  }

  private async readSourceLineSpans(data: SyncTeXData, workspaceRoot: string): Promise<Map<string, SyncTeXLineSpan[]>> {
    const spans = new Map<string, SyncTeXLineSpan[]>();
    const normalizedRoot = `${workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "")}/`;
    const seen = new Set<string>();
    for (const rawInput of data.files.values()) {
      let relative = rawInput.replace(/\\/g, "/");
      if (relative.startsWith("/workspace/")) {
        relative = relative.slice("/workspace/".length);
      } else if (relative.toLowerCase().startsWith(normalizedRoot.toLowerCase())) {
        relative = relative.slice(normalizedRoot.length);
      } else if (!path.posix.isAbsolute(relative) && !/^[a-z]:\//i.test(relative)) {
        // Native TeX engines can emit workspace-relative paths (e.g. "./main.tex").
        relative = relative.replace(/^\.\//, "");
      } else {
        continue;
      }
      relative = path.posix.normalize(relative).replace(/^\.\//, "");
      if (!relative || relative.startsWith("..") || !/\.tex$/i.test(relative)) continue;
      const key = relative.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const absolute = path.resolve(workspaceRoot, relative);
      const relCheck = path.relative(workspaceRoot, absolute);
      if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) continue;
      try {
        const content = await readFile(absolute, "utf8");
        spans.set(key, computeSourceLineSpans(content));
      } catch {
        // Ignore files that are no longer on disk or unreadable.
      }
    }
    return spans;
  }

  private async readData(filePath: string): Promise<SyncTeXData> {
    const buffer = await readFile(filePath);
    return parseSyncTeX(filePath.endsWith(".gz") ? gunzipSync(buffer).toString("utf8") : buffer.toString("utf8"));
  }

  private async resolveSyncTeXPath(): Promise<string | null> {
    if (this.latestPath) {
      try {
        await access(this.latestPath);
        return this.latestPath;
      } catch {
        this.latestPath = null;
      }
    }

    if (!this.workspace || !this.files) return null;
    let currentWorkspaceRoot: string;
    try {
      currentWorkspaceRoot = this.files.getWorkspaceRoot();
    } catch {
      return null;
    }

    const current = this.workspace.current();
    if (!current?.project.rootDocument) return null;

    const rootDoc = current.project.rootDocument;
    const rootBase = path.basename(rootDoc, path.extname(rootDoc));
    const buildDir = path.join(currentWorkspaceRoot, ".easy-latex", "build");
    const gzPath = path.join(buildDir, `${rootBase}.synctex.gz`);
    const plainPath = path.join(buildDir, `${rootBase}.synctex`);

    try {
      await access(gzPath);
      return gzPath;
    } catch {
      try {
        await access(plainPath);
        return plainPath;
      } catch {
        return null;
      }
    }
  }
}
