import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FileChangeEvent } from "@easy-latex/shared-types";
import { PermissionManager } from "../src/ai/permissions/permission-manager";
import { codexAgentDefinition } from "../src/ai/registry/definitions/codex";
import { CheckpointConflictError, CheckpointService } from "../src/main/services/checkpoint/CheckpointService";
import { DatabaseService } from "../src/main/services/database/DatabaseService";
import { FileWatcher } from "../src/main/services/watcher/FileWatcher";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
});

describe("CheckpointService (native agent disk edits)", () => {
  it("tracks created, modified, deleted, and renamed files made directly on disk and reverts cleanly without git", async () => {
    const workspace = await makeTempDir("easy-latex-ckpt-ws-");
    const dbDir = await makeTempDir("easy-latex-ckpt-db-");
    const db = new DatabaseService(path.join(dbDir, "easy-latex.sqlite"));
    const service = new CheckpointService(db);

    await writeFile(path.join(workspace, "main.tex"), "line1\nline2\nline3\n", "utf8");
    await writeFile(path.join(workspace, "obsolete.tex"), "old content\n", "utf8");
    await writeFile(path.join(workspace, "draft.tex"), "exact content for rename\n", "utf8");

    const turn = await service.beginTurn({
      turnId: "turn-0001-native",
      workspaceRoot: workspace,
      conversationId: "conv-1",
      messageId: "msg-1",
      agentId: "codex"
    });

    // Simulate a native agent modifying workspace files directly via OS filesystem
    await writeFile(path.join(workspace, "main.tex"), "line1\nupdated by codex\nline3\n", "utf8");
    await mkdir(path.join(workspace, "chapters"), { recursive: true });
    await writeFile(path.join(workspace, "chapters", "ch1.tex"), "\\section{Intro}\n", "utf8");
    await rm(path.join(workspace, "obsolete.tex"));
    await rename(path.join(workspace, "draft.tex"), path.join(workspace, "final.tex"));

    const { checkpoint, mutatedPaths } = await turn.finalize();
    expect(checkpoint).not.toBeNull();
    expect(mutatedPaths).toContain("main.tex");
    expect(mutatedPaths).toContain("chapters/ch1.tex");
    expect(mutatedPaths).toContain("obsolete.tex");
    expect(mutatedPaths).toContain("final.tex");

    const kinds = new Map(checkpoint!.changes.map((c) => [c.path, c.kind]));
    expect(kinds.get("main.tex")).toBe("modified");
    expect(kinds.get("chapters/ch1.tex")).toBe("created");
    expect(kinds.get("obsolete.tex")).toBe("deleted");
    expect(kinds.get("final.tex")).toBe("renamed");

    // Verify metadata recorded in SQLite
    const stored = db.getCheckpoint("turn-0001-native");
    expect(stored?.status).toBe("active");

    // Revert the turn -> everything restores to exact pre-turn state
    const rollback = await service.revertTurn(workspace, "turn-0001-native");
    expect(rollback.restoredPaths).toContain("main.tex");
    expect(rollback.restoredPaths).toContain("obsolete.tex");
    expect(rollback.restoredPaths).toContain("draft.tex");
    expect(rollback.removedPaths).toContain("chapters/ch1.tex");
    expect(rollback.removedPaths).toContain("final.tex");

    expect(await readFile(path.join(workspace, "main.tex"), "utf8")).toBe("line1\nline2\nline3\n");
    expect(await readFile(path.join(workspace, "obsolete.tex"), "utf8")).toBe("old content\n");
    expect(await readFile(path.join(workspace, "draft.tex"), "utf8")).toBe("exact content for rename\n");
    await expect(readFile(path.join(workspace, "chapters", "ch1.tex"), "utf8")).rejects.toThrow();
    expect(db.getCheckpoint("turn-0001-native")?.status).toBe("reverted");

    db.close();
  });

  it("preserves non-overlapping post-turn user edits via 3-way merge and refuses to overwrite conflicting edits", async () => {
    const workspace = await makeTempDir("easy-latex-ckpt-merge-");
    const service = new CheckpointService();

    // Case 1: Non-overlapping user edit after agent turn -> 3-way merge preserves user edit while reverting agent edit!
    await writeFile(path.join(workspace, "paper.tex"), "A\nB\nC\nD\nE\n", "utf8");
    const turn1 = await service.beginTurn({
      turnId: "turn-merge-01",
      workspaceRoot: workspace,
      conversationId: "conv-1",
      messageId: "msg-1",
      agentId: "codex"
    });
    // Agent edits line 1 (A -> A-agent)
    await writeFile(path.join(workspace, "paper.tex"), "A-agent\nB\nC\nD\nE\n", "utf8");
    await turn1.finalize();

    // User subsequently edits line 5 (E -> E-user)
    await writeFile(path.join(workspace, "paper.tex"), "A-agent\nB\nC\nD\nE-user\n", "utf8");

    await service.revertTurn(workspace, "turn-merge-01");
    expect(await readFile(path.join(workspace, "paper.tex"), "utf8")).toBe("A\nB\nC\nD\nE-user\n");

    // Case 2: Overlapping user edit on the same line -> throws CheckpointConflictError and preserves user file!
    const turn2 = await service.beginTurn({
      turnId: "turn-conflict-02",
      workspaceRoot: workspace,
      conversationId: "conv-1",
      messageId: "msg-2",
      agentId: "codex"
    });
    await writeFile(path.join(workspace, "paper.tex"), "A-agent-2\nB\nC\nD\nE-user\n", "utf8");
    await turn2.finalize();

    // User edits line 1 directly afterward
    await writeFile(path.join(workspace, "paper.tex"), "A-user-manual\nB\nC\nD\nE-user\n", "utf8");

    await expect(service.revertTurn(workspace, "turn-conflict-02")).rejects.toBeInstanceOf(CheckpointConflictError);
    expect(await readFile(path.join(workspace, "paper.tex"), "utf8")).toBe("A-user-manual\nB\nC\nD\nE-user\n");

    // Case 3: Accept turn marks checkpoint accepted cleanly
    const accepted = await service.acceptTurn(workspace, "turn-conflict-02");
    expect(accepted.turnId).toBe("turn-conflict-02");
    expect(accepted.acceptedAt).toBeTruthy();
  });
});

describe("FileWatcher (Chokidar)", () => {
  it("detects external changes, ignores build artifacts, and suppresses editor self-write echoes", async () => {
    const workspace = await makeTempDir("easy-latex-watch-");
    await writeFile(path.join(workspace, "main.tex"), "initial\n", "utf8");

    const watcher = new FileWatcher({ debounceMs: 50, stabilityThresholdMs: 40, pollIntervalMs: 20 });
    const events: FileChangeEvent[] = [];
    watcher.subscribe((ev) => events.push(ev));
    watcher.start(workspace);
    await watcher.waitUntilReady();
    // Allow any initial OS FSEvents backlog from pre-start setup to settle.
    await new Promise((r) => setTimeout(r, 150));
    events.length = 0;

    // Ignored LaTeX build artifact should produce no events
    await writeFile(path.join(workspace, "main.aux"), "aux data\n", "utf8");
    // Editor self-write should be suppressed
    watcher.markEditorWrite("main.tex");
    await writeFile(path.join(workspace, "main.tex"), "editor save\n", "utf8");
    await new Promise((r) => setTimeout(r, 220));
    expect(events).toEqual([]);

    // External (or native agent) edit triggers change event
    await writeFile(path.join(workspace, "section1.tex"), "\\section{One}\n", "utf8");
    await new Promise((r) => setTimeout(r, 350));

    expect(events.some((e) => e.path === "section1.tex" || e.changes?.some((c) => c.path === "section1.tex"))).toBe(true);
    await watcher.close();
  });
});

describe("PermissionManager security boundaries", () => {
  it("enforces workspace boundaries, read-only Ask mode, protected directories, and destructive command gating", () => {
    const pm = new PermissionManager();
    const options = [
      { optionId: "allow", name: "Allow", kind: "allow_once" as const },
      { optionId: "deny", name: "Deny", kind: "reject_once" as const }
    ];

    // Path traversal outside workspace is denied in Agent mode
    const escape = pm.evaluateToolPermission({
      agentId: "codex",
      mode: "agent",
      workspaceRoot: "/projects/paper",
      toolName: "edit_file",
      toolKind: "edit",
      targetPaths: ["/etc/passwd"],
      options,
      approvalPolicy: "auto-safe"
    });
    expect(escape.decision).toBe("deny");

    // Protected .git mutation is denied
    const gitWrite = pm.evaluateToolPermission({
      agentId: "codex",
      mode: "agent",
      workspaceRoot: "/projects/paper",
      toolName: "edit_file",
      toolKind: "edit",
      targetPaths: [".git/config"],
      options,
      approvalPolicy: "auto-safe"
    });
    expect(gitWrite.decision).toBe("deny");

    // Ask mode denies edits & terminal execution
    const askEdit = pm.evaluateToolPermission({
      agentId: "codex",
      mode: "ask",
      workspaceRoot: "/projects/paper",
      toolName: "apply_patch",
      toolKind: "edit",
      targetPaths: ["main.tex"],
      options,
      approvalPolicy: "auto-safe"
    });
    expect(askEdit.decision).toBe("deny");

    // Shell-escape command always asks user even in Full Access mode
    pm.setMode("full-access", codexAgentDefinition, { fullAccessAcknowledged: true });
    const shellEscape = pm.evaluateToolPermission({
      agentId: "codex",
      mode: "full-access",
      workspaceRoot: "/projects/paper",
      toolName: "bash",
      toolKind: "execute",
      targetPaths: [],
      commandText: "pdflatex --shell-escape main.tex",
      options,
      approvalPolicy: "auto-safe"
    });
    expect(shellEscape.decision).toBe("ask-user");
  });
});
