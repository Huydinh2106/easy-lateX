import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { computeUnifiedDiff } from "@easy-latex/latex";
import type {
  AiCheckpointChange,
  AiRollbackResult,
  AiTurnCheckpoint,
  LatexEngine
} from "@easy-latex/shared-types";
import type { WorkspaceAdapter } from "./tools/WorkspaceAdapter";

const TURN_ID_PATTERN = /^[a-zA-Z0-9_-]{8,80}$/;
const MAX_SNAPSHOT_TURNS = 20;
const MAX_SNAPSHOT_TOTAL_BYTES = 50 * 1024 * 1024;

interface PreTurnEntry {
  path: string;
  existed: boolean;
  kind?: "file" | "directory" | undefined;
  blobFile?: string | undefined;
  isEditableText?: boolean | undefined;
}

interface TurnManifest {
  turnId: string;
  createdAt: string;
  revertedAt?: string | undefined;
  entries: Record<string, PreTurnEntry>;
  renameHints: Array<{ oldPath: string; newPath: string }>;
  createdDirectories: string[];
  initialConfig?: {
    rootDocument?: string | undefined;
    compilerEngine: LatexEngine;
  } | undefined;
  configChanged: boolean;
}

export class TurnCheckpointSession {
  private readonly manifest: TurnManifest;
  private blobCounter = 0;
  private initializedDir = false;

  constructor(
    readonly turnId: string,
    private readonly snapshotDir: string,
    private readonly adapter: WorkspaceAdapter
  ) {
    this.manifest = {
      turnId,
      createdAt: new Date().toISOString(),
      entries: {},
      renameHints: [],
      createdDirectories: [],
      configChanged: false
    };
  }

  private async ensureDir(): Promise<string> {
    if (!this.initializedDir) {
      await mkdir(path.join(this.snapshotDir, "blobs"), { recursive: true });
      this.initializedDir = true;
    }
    return this.snapshotDir;
  }

  /**
   * Captures the pre-turn state of a path BEFORE its first mutation in this turn.
   * Subsequent touches to the same path are no-ops so rollback always restores the exact pre-turn state.
   */
  async captureBefore(relativePath: string): Promise<void> {
    const normalized = this.adapter.normalizeRelativePath(relativePath);
    if (this.manifest.entries[normalized]) return;

    const info = await this.adapter.inspectPath(normalized);
    if (!info.exists) {
      this.manifest.entries[normalized] = { path: normalized, existed: false };
      return;
    }

    if (info.kind === "file") {
      await this.captureExistingFile(normalized, Boolean(info.isEditableText));
      return;
    }

    // Directory: capture directory marker plus every descendant file and subfolder.
    const subtree = await this.adapter.collectSubtreeEntries(normalized);
    for (const dir of subtree.directories) {
      if (!this.manifest.entries[dir]) {
        this.manifest.entries[dir] = { path: dir, existed: true, kind: "directory" };
      }
    }
    for (const file of subtree.files) {
      if (!this.manifest.entries[file]) {
        await this.captureExistingFile(file, this.adapter.isEditableTextPath(file));
      }
    }
  }

  private async captureExistingFile(normalized: string, isEditableText: boolean): Promise<void> {
    const dir = await this.ensureDir();
    const bytes = await this.adapter.readRawBytes(normalized);
    const blobName = `blob-${++this.blobCounter}.bin`;
    await writeFile(path.join(dir, "blobs", blobName), bytes);
    this.manifest.entries[normalized] = {
      path: normalized,
      existed: true,
      kind: "file",
      blobFile: blobName,
      isEditableText
    };
  }

  recordCreatedDirectories(directories: readonly string[]): void {
    for (const dir of directories) {
      if (!this.manifest.createdDirectories.includes(dir)) {
        this.manifest.createdDirectories.push(dir);
      }
      if (!this.manifest.entries[dir]) {
        this.manifest.entries[dir] = { path: dir, existed: false, kind: "directory" };
      }
    }
  }

  recordRenameHint(oldPath: string, newPath: string): void {
    this.manifest.renameHints.push({ oldPath, newPath });
  }

  async captureConfigBefore(): Promise<void> {
    if (!this.manifest.initialConfig) {
      const info = await this.adapter.getProjectInfo();
      this.manifest.initialConfig = {
        ...(info.rootDocument ? { rootDocument: info.rootDocument } : {}),
        compilerEngine: info.compilerEngine
      };
    }
    this.manifest.configChanged = true;
  }

  hasMutations(): boolean {
    return Object.keys(this.manifest.entries).length > 0 || this.manifest.configChanged;
  }

  async persist(): Promise<void> {
    if (!this.hasMutations()) return;
    const dir = await this.ensureDir();
    const target = path.join(dir, "manifest.json");
    const temp = `${target}.tmp`;
    await writeFile(temp, `${JSON.stringify(this.manifest, null, 2)}\n`, "utf8");
    await rename(temp, target);
  }

  /**
   * Computes the net summary of changes in this turn relative to pre-turn state,
   * including structured diffs for every text file that was created, modified, or deleted.
   */
  async buildSummary(): Promise<AiTurnCheckpoint | null> {
    if (!this.hasMutations()) return null;

    const changes: AiCheckpointChange[] = [];
    const consumedOldPaths = new Set<string>();
    const renameByNewPath = new Map<string, string>();
    for (const hint of this.manifest.renameHints) {
      const original = renameByNewPath.get(hint.oldPath) ?? hint.oldPath;
      renameByNewPath.delete(hint.oldPath);
      renameByNewPath.set(hint.newPath, original);
    }

    const sortedPaths = Object.keys(this.manifest.entries).sort((a, b) => a.localeCompare(b));
    for (const entryPath of sortedPaths) {
      const entry = this.manifest.entries[entryPath]!;
      if (entry.kind === "directory") continue;

      const currentInfo = await this.adapter.inspectPath(entryPath);
      const existsNow = currentInfo.exists && currentInfo.kind === "file";

      // Case 1: Did not exist before, exists now -> created (or renamed from an earlier deleted path)
      if (!entry.existed && existsNow) {
        const renamedFrom = renameByNewPath.get(entryPath);
        const oldEntry = renamedFrom ? this.manifest.entries[renamedFrom] : undefined;
        const afterText = currentInfo.isEditableText
          ? await this.adapter.readTextFile(entryPath).then(f => f.content).catch(() => null)
          : null;

        if (renamedFrom && oldEntry?.existed && oldEntry.kind === "file") {
          const oldStillExists = await this.adapter.inspectPath(renamedFrom).then(i => i.exists).catch(() => false);
          if (!oldStillExists) {
            consumedOldPaths.add(renamedFrom);
            const beforeText = oldEntry.isEditableText && oldEntry.blobFile
              ? await readFile(path.join(this.snapshotDir, "blobs", oldEntry.blobFile), "utf8").catch(() => null)
              : null;
            const diff = beforeText !== null && afterText !== null
              ? computeUnifiedDiff(entryPath, beforeText, afterText, { kind: "renamed", oldPath: renamedFrom })
              : undefined;
            changes.push({
              path: entryPath,
              kind: "renamed",
              oldPath: renamedFrom,
              addedLines: diff?.addedLines ?? 0,
              removedLines: diff?.removedLines ?? 0,
              ...(diff ? { diff } : {})
            });
            continue;
          }
        }

        const diff = afterText !== null ? computeUnifiedDiff(entryPath, null, afterText, { kind: "created" }) : undefined;
        changes.push({
          path: entryPath,
          kind: "created",
          addedLines: diff?.addedLines ?? 0,
          removedLines: 0,
          ...(diff ? { diff } : {})
        });
        continue;
      }

      // Case 2: Existed before, still exists now -> modified (if bytes changed)
      if (entry.existed && entry.kind === "file" && existsNow && entry.blobFile) {
        const beforeBytes = await readFile(path.join(this.snapshotDir, "blobs", entry.blobFile)).catch(() => null);
        const afterBytes = await this.adapter.readRawBytes(entryPath).catch(() => null);
        if (!beforeBytes || !afterBytes || beforeBytes.equals(afterBytes)) continue;

        const diff = entry.isEditableText
          ? computeUnifiedDiff(entryPath, beforeBytes.toString("utf8"), afterBytes.toString("utf8"), { kind: "modified" })
          : undefined;
        changes.push({
          path: entryPath,
          kind: "modified",
          addedLines: diff?.addedLines ?? 0,
          removedLines: diff?.removedLines ?? 0,
          ...(diff ? { diff } : {})
        });
      }
    }

    // Case 3: Existed before, does not exist now (and not already reported as rename source) -> deleted
    for (const entryPath of sortedPaths) {
      if (consumedOldPaths.has(entryPath)) continue;
      const entry = this.manifest.entries[entryPath]!;
      if (!entry.existed || entry.kind !== "file") continue;
      const currentInfo = await this.adapter.inspectPath(entryPath);
      if (currentInfo.exists) continue;

      const beforeText = entry.isEditableText && entry.blobFile
        ? await readFile(path.join(this.snapshotDir, "blobs", entry.blobFile), "utf8").catch(() => null)
        : null;
      const diff = beforeText !== null ? computeUnifiedDiff(entryPath, beforeText, null, { kind: "deleted" }) : undefined;
      changes.push({
        path: entryPath,
        kind: "deleted",
        addedLines: 0,
        removedLines: diff?.removedLines ?? 0,
        ...(diff ? { diff } : {})
      });
    }

    if (changes.length === 0 && !this.manifest.configChanged) {
      return null;
    }

    return {
      turnId: this.turnId,
      createdAt: this.manifest.createdAt,
      changes,
      ...(this.manifest.revertedAt ? { revertedAt: this.manifest.revertedAt } : {}),
      ...(this.manifest.configChanged ? { configChanged: true } : {})
    };
  }
}

export class CheckpointManager {
  constructor(private readonly adapter: WorkspaceAdapter) {}

  private assertTurnId(turnId: string): string {
    if (!TURN_ID_PATTERN.test(turnId)) {
      throw new Error("Invalid checkpoint turn identifier");
    }
    return turnId;
  }

  private async snapshotsRoot(): Promise<string> {
    return this.adapter.ensureInternalDirectory(".easy-latex/agent/snapshots");
  }

  async beginTurn(turnId: string): Promise<TurnCheckpointSession> {
    const safeId = this.assertTurnId(turnId);
    const root = await this.snapshotsRoot();
    return new TurnCheckpointSession(safeId, path.join(root, safeId), this.adapter);
  }

  async finalizeTurn(session: TurnCheckpointSession): Promise<AiTurnCheckpoint | null> {
    await session.persist();
    const summary = await session.buildSummary();
    await this.prune().catch(() => undefined);
    return summary;
  }

  async revert(scope: string, turnId: string): Promise<AiRollbackResult> {
    if (!this.adapter.matchesScope(scope)) {
      throw new Error("The requested workspace is no longer open");
    }
    const safeId = this.assertTurnId(turnId);
    const root = await this.snapshotsRoot();
    const snapshotDir = path.join(root, safeId);
    const manifestPath = path.join(snapshotDir, "manifest.json");

    let manifest: TurnManifest;
    try {
      manifest = JSON.parse(await readFile(manifestPath, "utf8")) as TurnManifest;
    } catch {
      throw new Error("Snapshot for this turn is no longer available");
    }
    if (manifest.revertedAt) {
      throw new Error("This turn has already been reverted");
    }

    const removedPaths: string[] = [];
    const restoredPaths: string[] = [];

    const allEntries = Object.values(manifest.entries);

    // 1. Remove newly created files & moved-into directories (paths that did not exist before the turn).
    const createdTargets = allEntries
      .filter(entry => !entry.existed && entry.kind !== "directory")
      .sort((a, b) => b.path.length - a.path.length);

    for (const entry of createdTargets) {
      const info = await this.adapter.inspectPath(entry.path);
      if (info.exists) {
        await this.adapter.removePath(entry.path);
        removedPaths.push(entry.path);
      }
    }

    // 2. Restore original directories (shallowest first).
    const originalDirs = allEntries
      .filter(entry => entry.existed && entry.kind === "directory")
      .sort((a, b) => a.path.length - b.path.length);

    for (const entry of originalDirs) {
      await this.adapter.createDirectory(entry.path);
    }

    // 3. Restore original files (both modified and deleted ones).
    const originalFiles = allEntries
      .filter(entry => entry.existed && entry.kind === "file" && entry.blobFile)
      .sort((a, b) => a.path.localeCompare(b.path));

    for (const entry of originalFiles) {
      const blobPath = path.join(snapshotDir, "blobs", entry.blobFile!);
      const bytes = await readFile(blobPath);
      await this.adapter.restoreFileBytes(entry.path, bytes);
      restoredPaths.push(entry.path);
    }

    // 4. Clean up empty directories that were newly created during this turn (deepest first).
    const createdDirs = [
      ...new Set([
        ...manifest.createdDirectories,
        ...allEntries.filter(entry => !entry.existed && entry.kind === "directory").map(entry => entry.path)
      ])
    ].sort((a, b) => b.length - a.length);

    for (const dir of createdDirs) {
      await this.adapter.removeEmptyDirectoryIfUnused(dir).catch(() => false);
    }

    // 5. Restore project config (rootDocument / compilerEngine) if modified during this turn.
    let restoredRoot: string | undefined;
    let restoredEngine: LatexEngine | undefined;
    if (manifest.configChanged && manifest.initialConfig) {
      if (manifest.initialConfig.rootDocument) {
        const rootExists = await this.adapter.inspectPath(manifest.initialConfig.rootDocument).then(i => i.exists).catch(() => false);
        if (rootExists) {
          const project = await this.adapter.setRootDocument(manifest.initialConfig.rootDocument);
          restoredRoot = project.rootDocument;
        }
      }
      restoredEngine = await this.adapter.setCompilerEngine(manifest.initialConfig.compilerEngine);
    } else {
      const currentInfo = await this.adapter.getProjectInfo().catch(() => null);
      restoredRoot = currentInfo?.rootDocument;
      restoredEngine = currentInfo?.compilerEngine;
    }

    manifest.revertedAt = new Date().toISOString();
    const temp = `${manifestPath}.tmp`;
    await writeFile(temp, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await rename(temp, manifestPath);

    return {
      turnId: safeId,
      restoredPaths,
      removedPaths,
      ...(restoredRoot ? { rootDocument: restoredRoot } : {}),
      ...(restoredEngine ? { compilerEngine: restoredEngine } : {})
    };
  }

  private async measureDirectoryBytes(directory: string): Promise<number> {
    let total = 0;
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        total += await this.measureDirectoryBytes(full);
      } else if (entry.isFile()) {
        const info = await stat(full).catch(() => null);
        total += info?.size ?? 0;
      }
    }
    return total;
  }

  private async prune(): Promise<void> {
    const root = await this.snapshotsRoot();
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    const turns: Array<{ name: string; fullPath: string; createdAt: string; bytes: number }> = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const fullPath = path.join(root, entry.name);
      let createdAt = "";
      try {
        const raw = await readFile(path.join(fullPath, "manifest.json"), "utf8");
        const parsed = JSON.parse(raw) as Partial<TurnManifest>;
        createdAt = typeof parsed.createdAt === "string" ? parsed.createdAt : "";
      } catch {
        const info = await stat(fullPath).catch(() => null);
        createdAt = info ? new Date(info.mtimeMs).toISOString() : "";
      }
      const bytes = await this.measureDirectoryBytes(fullPath);
      turns.push({ name: entry.name, fullPath, createdAt, bytes });
    }

    // Sort newest first.
    turns.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    let runningBytes = 0;
    for (let index = 0; index < turns.length; index += 1) {
      const turn = turns[index]!;
      const keep = index < MAX_SNAPSHOT_TURNS && (runningBytes + turn.bytes <= MAX_SNAPSHOT_TOTAL_BYTES || index === 0);
      if (keep) {
        runningBytes += turn.bytes;
      } else {
        await rm(turn.fullPath, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }
}
