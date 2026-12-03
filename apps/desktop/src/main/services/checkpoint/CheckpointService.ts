import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { computeUnifiedDiff } from "@easy-latex/latex";
import type {
  AiCheckpointChange,
  AiRollbackResult,
  AiTurnCheckpoint,
  LatexEngine
} from "@easy-latex/shared-types";
import type { AgentId, CheckpointAcceptResult } from "../../../shared/contracts/ai";
import {
  IGNORED_BUILD_EXTENSIONS,
  IGNORED_DIRECTORIES,
  extensionForPath,
  isEditableTextPath
} from "../../../shared/constants/files";
import type { CheckpointCoordinator, TurnCheckpointHandle } from "../../../ai/core/agent-manager";
import { isPathInsideRoot } from "../../security/workspaceBoundary";
import type { DatabaseService } from "../database/DatabaseService";

const TURN_ID_PATTERN = /^[a-zA-Z0-9_-]{8,80}$/;
const MAX_SNAPSHOT_FILES = 5_000;
const MAX_SNAPSHOT_FILE_BYTES = 10 * 1024 * 1024;
const MAX_RETAINED_TURNS = 25;

interface FileDigestEntry {
  path: string;
  sha256: string;
  size: number;
  mtimeMs: number;
  isEditableText: boolean;
}

interface MutatedEntryRecord {
  path: string;
  kind: "created" | "modified" | "deleted" | "renamed";
  oldPath?: string | undefined;
  preSha256?: string | undefined;
  postSha256?: string | undefined;
  isEditableText: boolean;
}

interface CheckpointManifest {
  version: 2;
  turnId: string;
  workspaceRoot: string;
  conversationId: string;
  messageId: string;
  agentId: AgentId;
  createdAt: string;
  status: "active" | "accepted" | "reverted";
  acceptedAt?: string | undefined;
  revertedAt?: string | undefined;
  preCompilerEngine?: LatexEngine | undefined;
  postCompilerEngine?: LatexEngine | undefined;
  mutations: MutatedEntryRecord[];
}

export interface CheckpointServiceOptions {
  getCompilerEngine?: (() => Promise<LatexEngine>) | undefined;
  setCompilerEngine?: ((engine: LatexEngine) => Promise<void>) | undefined;
}

export class CheckpointConflictError extends Error {
  constructor(
    message: string,
    readonly conflicts: Array<{ path: string; reason: string }>
  ) {
    super(message);
    this.name = "CheckpointConflictError";
  }
}

function sha256Bytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isIgnoredEntry(name: string, isDir: boolean): boolean {
  if (isDir) {
    return IGNORED_DIRECTORIES.has(name.toLowerCase());
  }
  if (name.endsWith(".tmp") || name.startsWith(".#") || name.endsWith("~")) return true;
  const ext = extensionForPath(name);
  return Boolean(ext && IGNORED_BUILD_EXTENSIONS.has(ext));
}

async function scanWorkspaceFiles(workspaceRoot: string): Promise<Map<string, FileDigestEntry>> {
  const canonicalRoot = await realpath(workspaceRoot);
  const entries = new Map<string, FileDigestEntry>();

  const walk = async (absDir: string, relDir: string): Promise<void> => {
    let children;
    try {
      children = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    children.sort((a, b) => a.name.localeCompare(b.name));
    for (const child of children) {
      if (entries.size >= MAX_SNAPSHOT_FILES) return;
      if (child.isSymbolicLink()) continue;
      if (isIgnoredEntry(child.name, child.isDirectory())) continue;

      const childRel = relDir ? `${relDir}/${child.name}` : child.name;
      const childAbs = path.join(absDir, child.name);

      if (child.isDirectory()) {
        await walk(childAbs, childRel);
      } else if (child.isFile()) {
        const info = await stat(childAbs).catch(() => null);
        if (!info || info.size > MAX_SNAPSHOT_FILE_BYTES) continue;
        const bytes = await readFile(childAbs).catch(() => null);
        if (!bytes) continue;
        entries.set(childRel, {
          path: childRel,
          sha256: sha256Bytes(bytes),
          size: info.size,
          mtimeMs: info.mtimeMs,
          isEditableText: isEditableTextPath(childRel)
        });
      }
    }
  };

  await walk(canonicalRoot, "");
  return entries;
}

/**
 * Simple conservative line-based three-way merge used ONLY when rolling back an agent edit
 * on a file that the user also edited afterward in a non-overlapping region.
 * Returns `null` if both sides touched the same or adjacent lines (requires manual conflict resolution).
 */
function attemptNonOverlappingThreeWayMerge(
  baseText: string,
  currentUserText: string,
  targetPreAgentText: string
): string | null {
  if (currentUserText === baseText) return targetPreAgentText;
  if (targetPreAgentText === baseText) return currentUserText;

  const baseLines = baseText.split("\n");
  const userLines = currentUserText.split("\n");
  const preLines = targetPreAgentText.split("\n");

  // Only attempt safe merge when line counts match or differ cleanly at disjoint prefix/suffix.
  // Find changed range for (base -> user) and (base -> pre).
  const changedRange = (a: string[], b: string[]): { start: number; endA: number; endB: number } => {
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA -= 1;
      endB -= 1;
    }
    return { start, endA, endB };
  };

  const userEdit = changedRange(baseLines, userLines);
  const revertEdit = changedRange(baseLines, preLines);

  // Disjoint edits (at least 1 untouched line separating them) -> apply both cleanly!
  if (revertEdit.endA < userEdit.start) {
    return [
      ...preLines.slice(0, revertEdit.endB),
      ...baseLines.slice(revertEdit.endA, userEdit.start),
      ...userLines.slice(userEdit.start)
    ].join("\n");
  }
  if (userEdit.endA < revertEdit.start) {
    return [
      ...userLines.slice(0, userEdit.endB),
      ...baseLines.slice(userEdit.endA, revertEdit.start),
      ...preLines.slice(revertEdit.start)
    ].join("\n");
  }

  return null;
}

/**
 * Local-first workspace Checkpoint & Diff service built for native AI agents.
 *
 * - Snapshots workspace files before an agent turn using content-addressed blobs under
 *   `<workspace>/.easy-latex/agent/checkpoints/`.
 * - Diffs real disk mutations made directly by Codex, Claude Code, or Antigravity after the turn.
 * - Supports Accept, Reject/Undo, and revision-checked rollback WITHOUT ever invoking
 *   destructive Git commands (`git reset --hard` / `git clean -fd`).
 * - Protects post-turn user edits via SHA-256 revision checks + disjoint 3-way merge or explicit conflict reporting.
 */
export class CheckpointService implements CheckpointCoordinator {
  constructor(
    private readonly database?: DatabaseService,
    private readonly options?: CheckpointServiceOptions
  ) {}

  private assertTurnId(turnId: string): string {
    if (!TURN_ID_PATTERN.test(turnId)) {
      throw new Error("Invalid checkpoint turn identifier");
    }
    return turnId;
  }

  private checkpointsRoot(workspaceRoot: string): string {
    return path.join(workspaceRoot, ".easy-latex", "agent", "checkpoints");
  }

  private blobsDir(workspaceRoot: string): string {
    return path.join(this.checkpointsRoot(workspaceRoot), "blobs");
  }

  private turnsDir(workspaceRoot: string): string {
    return path.join(this.checkpointsRoot(workspaceRoot), "turns");
  }

  private async storeBlob(workspaceRoot: string, sha256: string, bytes: Buffer): Promise<void> {
    const dir = this.blobsDir(workspaceRoot);
    await mkdir(dir, { recursive: true });
    const target = path.join(dir, `${sha256}.bin`);
    const exists = await stat(target).then((info) => info.isFile()).catch(() => false);
    if (exists) return;
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, bytes);
    await rename(tmp, target);
  }

  private async readBlob(workspaceRoot: string, sha256: string): Promise<Buffer> {
    return readFile(path.join(this.blobsDir(workspaceRoot), `${sha256}.bin`));
  }

  async beginTurn(params: {
    turnId: string;
    workspaceRoot: string;
    conversationId: string;
    messageId: string;
    agentId: AgentId;
  }): Promise<TurnCheckpointHandle> {
    const safeTurnId = this.assertTurnId(params.turnId);
    const canonicalRoot = await realpath(params.workspaceRoot);
    const preScan = await scanWorkspaceFiles(canonicalRoot);
    const preCompilerEngine = this.options?.getCompilerEngine
      ? await this.options.getCompilerEngine().catch(() => undefined)
      : undefined;
    const createdAt = new Date().toISOString();

    // Persist pre-turn bytes into content-addressed blobs before the agent runs.
    for (const entry of preScan.values()) {
      const abs = path.resolve(canonicalRoot, ...entry.path.split("/"));
      const bytes = await readFile(abs).catch(() => null);
      if (bytes) {
        await this.storeBlob(canonicalRoot, entry.sha256, bytes);
      }
    }

    return {
      turnId: safeTurnId,
      finalize: async () => {
        const postScan = await scanWorkspaceFiles(canonicalRoot);
        const createdPaths: FileDigestEntry[] = [];
        const deletedPaths: FileDigestEntry[] = [];
        const modifiedPairs: Array<{ pre: FileDigestEntry; post: FileDigestEntry }> = [];

        for (const [relPath, postEntry] of postScan.entries()) {
          const preEntry = preScan.get(relPath);
          if (!preEntry) {
            createdPaths.push(postEntry);
          } else if (preEntry.sha256 !== postEntry.sha256) {
            modifiedPairs.push({ pre: preEntry, post: postEntry });
          }
        }
        for (const [relPath, preEntry] of preScan.entries()) {
          if (!postScan.has(relPath)) {
            deletedPaths.push(preEntry);
          }
        }

        // Detect exact-hash renames (deleted file with identical SHA-256 as a newly created file).
        const mutations: MutatedEntryRecord[] = [];
        const consumedDeletes = new Set<string>();
        const consumedCreates = new Set<string>();

        for (const created of createdPaths) {
          const matchingDelete = deletedPaths.find(
            (del) => !consumedDeletes.has(del.path) && del.sha256 === created.sha256
          );
          if (matchingDelete) {
            consumedDeletes.add(matchingDelete.path);
            consumedCreates.add(created.path);
            mutations.push({
              path: created.path,
              kind: "renamed",
              oldPath: matchingDelete.path,
              preSha256: matchingDelete.sha256,
              postSha256: created.sha256,
              isEditableText: created.isEditableText
            });
          }
        }

        for (const created of createdPaths) {
          if (consumedCreates.has(created.path)) continue;
          const bytes = await readFile(path.resolve(canonicalRoot, ...created.path.split("/"))).catch(() => null);
          if (bytes) await this.storeBlob(canonicalRoot, created.sha256, bytes);
          mutations.push({
            path: created.path,
            kind: "created",
            postSha256: created.sha256,
            isEditableText: created.isEditableText
          });
        }

        for (const { pre, post } of modifiedPairs) {
          const bytes = await readFile(path.resolve(canonicalRoot, ...post.path.split("/"))).catch(() => null);
          if (bytes) await this.storeBlob(canonicalRoot, post.sha256, bytes);
          mutations.push({
            path: post.path,
            kind: "modified",
            preSha256: pre.sha256,
            postSha256: post.sha256,
            isEditableText: post.isEditableText
          });
        }

        for (const del of deletedPaths) {
          if (consumedDeletes.has(del.path)) continue;
          mutations.push({
            path: del.path,
            kind: "deleted",
            preSha256: del.sha256,
            isEditableText: del.isEditableText
          });
        }

        const postCompilerEngine = this.options?.getCompilerEngine
          ? await this.options.getCompilerEngine().catch(() => undefined)
          : undefined;
        const configChanged = Boolean(
          preCompilerEngine && postCompilerEngine && preCompilerEngine !== postCompilerEngine
        );

        if (mutations.length === 0 && !configChanged) {
          return { checkpoint: null, mutatedPaths: [] };
        }

        mutations.sort((a, b) => a.path.localeCompare(b.path));

        const changes: AiCheckpointChange[] = [];
        for (const mutation of mutations) {
          let diff;
          if (mutation.isEditableText) {
            const beforeText = mutation.preSha256
              ? await this.readBlob(canonicalRoot, mutation.preSha256).then((b) => b.toString("utf8")).catch(() => null)
              : null;
            const afterText = mutation.postSha256
              ? await this.readBlob(canonicalRoot, mutation.postSha256).then((b) => b.toString("utf8")).catch(() => null)
              : null;

            if (mutation.kind === "created" && afterText !== null) {
              diff = computeUnifiedDiff(mutation.path, null, afterText, { kind: "created" });
            } else if (mutation.kind === "deleted" && beforeText !== null) {
              diff = computeUnifiedDiff(mutation.path, beforeText, null, { kind: "deleted" });
            } else if (mutation.kind === "renamed" && beforeText !== null && afterText !== null) {
              diff = computeUnifiedDiff(mutation.path, beforeText, afterText, {
                kind: "renamed",
                ...(mutation.oldPath ? { oldPath: mutation.oldPath } : {})
              });
            } else if (mutation.kind === "modified" && beforeText !== null && afterText !== null) {
              diff = computeUnifiedDiff(mutation.path, beforeText, afterText, { kind: "modified" });
            }
          }

          changes.push({
            path: mutation.path,
            kind: mutation.kind,
            ...(mutation.oldPath ? { oldPath: mutation.oldPath } : {}),
            addedLines: diff?.addedLines ?? 0,
            removedLines: diff?.removedLines ?? 0,
            ...(diff ? { diff } : {})
          });
        }

        const checkpointSummary: AiTurnCheckpoint = {
          turnId: safeTurnId,
          createdAt,
          changes,
          ...(configChanged ? { configChanged: true } : {})
        };

        const manifest: CheckpointManifest = {
          version: 2,
          turnId: safeTurnId,
          workspaceRoot: canonicalRoot,
          conversationId: params.conversationId,
          messageId: params.messageId,
          agentId: params.agentId,
          createdAt,
          status: "active",
          ...(configChanged && preCompilerEngine && postCompilerEngine
            ? { preCompilerEngine, postCompilerEngine }
            : {}),
          mutations
        };

        const turnsDirectory = this.turnsDir(canonicalRoot);
        await mkdir(turnsDirectory, { recursive: true });
        const manifestPath = path.join(turnsDirectory, `${safeTurnId}.json`);
        const tmp = `${manifestPath}.tmp`;
        await writeFile(tmp, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
        await rename(tmp, manifestPath);

        this.database?.upsertCheckpoint({
          turnId: safeTurnId,
          workspaceScope: canonicalRoot,
          conversationId: params.conversationId,
          messageId: params.messageId,
          agentId: params.agentId,
          status: "active",
          summaryJson: JSON.stringify(checkpointSummary),
          snapshotDir: this.checkpointsRoot(canonicalRoot),
          createdAt
        });

        await this.pruneOldTurns(canonicalRoot).catch(() => undefined);

        const mutatedPaths = [...new Set(mutations.flatMap((m) => (m.oldPath ? [m.path, m.oldPath] : [m.path])))];
        return { checkpoint: checkpointSummary, mutatedPaths };
      }
    };
  }

  private async readManifest(workspaceRoot: string, turnId: string): Promise<{ canonicalRoot: string; manifestPath: string; manifest: CheckpointManifest }> {
    const safeTurnId = this.assertTurnId(turnId);
    const canonicalRoot = await realpath(workspaceRoot);
    const manifestPath = path.join(this.turnsDir(canonicalRoot), `${safeTurnId}.json`);
    let raw: string;
    try {
      raw = await readFile(manifestPath, "utf8");
    } catch {
      throw new Error("Checkpoint snapshot for this turn is no longer available.");
    }
    return { canonicalRoot, manifestPath, manifest: JSON.parse(raw) as CheckpointManifest };
  }

  private async writeManifest(manifestPath: string, manifest: CheckpointManifest): Promise<void> {
    const tmp = `${manifestPath}.tmp`;
    await writeFile(tmp, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await rename(tmp, manifestPath);
  }

  async acceptTurn(workspaceRoot: string, turnId: string): Promise<CheckpointAcceptResult> {
    const { canonicalRoot, manifestPath, manifest } = await this.readManifest(workspaceRoot, turnId);
    if (manifest.status === "reverted") {
      throw new Error("Cannot accept a checkpoint that has already been reverted.");
    }
    const acceptedAt = new Date().toISOString();
    manifest.status = "accepted";
    manifest.acceptedAt = acceptedAt;
    await this.writeManifest(manifestPath, manifest);

    const existing = this.database?.getCheckpoint(manifest.turnId);
    if (existing) {
      this.database?.upsertCheckpoint({
        ...existing,
        workspaceScope: canonicalRoot,
        status: "accepted",
        acceptedAt
      });
    }
    return { turnId: manifest.turnId, acceptedAt };
  }

  /**
   * Reverts ONLY the files touched during the target turn, preserving any post-turn user edits
   * via SHA-256 revision checks and disjoint three-way merges (never runs destructive git commands).
   */
  async revertTurn(workspaceRoot: string, turnId: string): Promise<AiRollbackResult> {
    const { canonicalRoot, manifestPath, manifest } = await this.readManifest(workspaceRoot, turnId);
    if (manifest.status === "reverted") {
      throw new Error("This checkpoint has already been reverted.");
    }

    const conflicts: Array<{ path: string; reason: string }> = [];
    const plannedWrites: Array<{ relativePath: string; bytes: Buffer }> = [];
    const plannedDeletes: string[] = [];

    for (const mutation of manifest.mutations) {
      const targetAbs = path.resolve(canonicalRoot, ...mutation.path.split("/"));
      if (!isPathInsideRoot(canonicalRoot, targetAbs)) {
        throw new Error(`Checkpoint path escapes workspace: "${mutation.path}"`);
      }

      const currentBytes = await readFile(targetAbs).catch(() => null);
      const currentHash = currentBytes ? sha256Bytes(currentBytes) : null;

      if (mutation.kind === "created") {
        if (!currentBytes) continue; // Already removed
        if (mutation.postSha256 && currentHash !== mutation.postSha256) {
          conflicts.push({
            path: mutation.path,
            reason: "File created by the agent was modified afterward; refusing to delete user edits."
          });
          continue;
        }
        plannedDeletes.push(mutation.path);
        continue;
      }

      if (mutation.kind === "deleted" && mutation.preSha256) {
        if (currentBytes) {
          conflicts.push({
            path: mutation.path,
            reason: "A new file now exists at the deleted path; refusing to overwrite."
          });
          continue;
        }
        const preBytes = await this.readBlob(canonicalRoot, mutation.preSha256);
        plannedWrites.push({ relativePath: mutation.path, bytes: preBytes });
        continue;
      }

      if (mutation.kind === "modified" && mutation.preSha256) {
        const preBytes = await this.readBlob(canonicalRoot, mutation.preSha256);
        if (!currentBytes || !mutation.postSha256 || currentHash === mutation.postSha256) {
          plannedWrites.push({ relativePath: mutation.path, bytes: preBytes });
          continue;
        }
        // File was modified after the agent turn -> attempt safe disjoint 3-way merge for text files.
        if (mutation.isEditableText) {
          const postBytes = await this.readBlob(canonicalRoot, mutation.postSha256).catch(() => null);
          if (postBytes) {
            const merged = attemptNonOverlappingThreeWayMerge(
              postBytes.toString("utf8"),
              currentBytes.toString("utf8"),
              preBytes.toString("utf8")
            );
            if (merged !== null) {
              plannedWrites.push({ relativePath: mutation.path, bytes: Buffer.from(merged, "utf8") });
              continue;
            }
          }
        }
        conflicts.push({
          path: mutation.path,
          reason: "File has conflicting user edits after the agent turn; resolve manually before reverting."
        });
        continue;
      }

      if (mutation.kind === "renamed" && mutation.oldPath && mutation.preSha256) {
        if (currentBytes && mutation.postSha256 && currentHash !== mutation.postSha256) {
          conflicts.push({
            path: mutation.path,
            reason: "Renamed file was modified afterward; refusing to overwrite user edits."
          });
          continue;
        }
        const preBytes = await this.readBlob(canonicalRoot, mutation.preSha256);
        plannedWrites.push({ relativePath: mutation.oldPath, bytes: preBytes });
        if (currentBytes) plannedDeletes.push(mutation.path);
      }
    }

    if (conflicts.length > 0) {
      throw new CheckpointConflictError(
        `Cannot cleanly revert turn because ${conflicts.length} file(s) changed after the agent run: ${conflicts.map((c) => c.path).join(", ")}`,
        conflicts
      );
    }

    const removedPaths: string[] = [];
    const restoredPaths: string[] = [];

    for (const relPath of plannedDeletes) {
      const abs = path.resolve(canonicalRoot, ...relPath.split("/"));
      const info = await lstat(abs).catch(() => null);
      if (info && !info.isSymbolicLink()) {
        await rm(abs, { force: true });
        removedPaths.push(relPath);
        await this.pruneEmptyParentDirs(canonicalRoot, path.dirname(abs));
      }
    }

    for (const write of plannedWrites) {
      const abs = path.resolve(canonicalRoot, ...write.relativePath.split("/"));
      await mkdir(path.dirname(abs), { recursive: true });
      const tmp = `${abs}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, write.bytes);
      await rename(tmp, abs);
      restoredPaths.push(write.relativePath);
    }

    let restoredEngine: LatexEngine | undefined;
    if (
      manifest.preCompilerEngine &&
      manifest.postCompilerEngine &&
      manifest.preCompilerEngine !== manifest.postCompilerEngine &&
      this.options?.setCompilerEngine
    ) {
      await this.options.setCompilerEngine(manifest.preCompilerEngine);
      restoredEngine = manifest.preCompilerEngine;
    }

    const revertedAt = new Date().toISOString();
    manifest.status = "reverted";
    manifest.revertedAt = revertedAt;
    await this.writeManifest(manifestPath, manifest);

    const existing = this.database?.getCheckpoint(manifest.turnId);
    if (existing) {
      this.database?.upsertCheckpoint({
        ...existing,
        status: "reverted",
        revertedAt
      });
    }

    return {
      turnId: manifest.turnId,
      restoredPaths,
      removedPaths,
      ...(restoredEngine ? { compilerEngine: restoredEngine } : {})
    };
  }

  private async pruneEmptyParentDirs(canonicalRoot: string, startDir: string): Promise<void> {
    let dir = startDir;
    while (dir !== canonicalRoot && isPathInsideRoot(canonicalRoot, dir)) {
      const children = await readdir(dir).catch(() => null);
      if (!children || children.length > 0) break;
      await rmdir(dir).catch(() => undefined);
      dir = path.dirname(dir);
    }
  }

  private async pruneOldTurns(workspaceRoot: string): Promise<void> {
    const turnsDirectory = this.turnsDir(workspaceRoot);
    const files = (await readdir(turnsDirectory).catch(() => [])).filter((f) => f.endsWith(".json"));
    if (files.length <= MAX_RETAINED_TURNS) return;

    const loaded: Array<{ file: string; createdAt: string; manifest: CheckpointManifest }> = [];
    for (const file of files) {
      try {
        const parsed = JSON.parse(await readFile(path.join(turnsDirectory, file), "utf8")) as CheckpointManifest;
        loaded.push({ file, createdAt: parsed.createdAt ?? "", manifest: parsed });
      } catch {
        // Skip unreadable manifests.
      }
    }
    loaded.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const kept = loaded.slice(0, MAX_RETAINED_TURNS);
    const stale = loaded.slice(MAX_RETAINED_TURNS);
    for (const item of stale) {
      await rm(path.join(turnsDirectory, item.file), { force: true }).catch(() => undefined);
    }

    // Garbage-collect blobs no longer referenced by any kept manifest.
    const referencedHashes = new Set<string>();
    for (const item of kept) {
      for (const m of item.manifest.mutations) {
        if (m.preSha256) referencedHashes.add(m.preSha256);
        if (m.postSha256) referencedHashes.add(m.postSha256);
      }
    }
    const blobFiles = await readdir(this.blobsDir(workspaceRoot)).catch(() => []);
    for (const blobFile of blobFiles) {
      const hash = blobFile.replace(/\.bin$/, "");
      if (!referencedHashes.has(hash)) {
        await rm(path.join(this.blobsDir(workspaceRoot), blobFile), { force: true }).catch(() => undefined);
      }
    }
  }
}
