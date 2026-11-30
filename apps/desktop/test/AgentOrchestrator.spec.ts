import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiGatewayEvent, AiRunEvent } from "@easy-latex/shared-types";
import { AgentOrchestrator } from "../src/main/services/ai/AgentOrchestrator";
import { CheckpointManager } from "../src/main/services/ai/CheckpointManager";
import { GatewayLlmProvider } from "../src/main/services/ai/GatewayLlmProvider";
import { SessionStore } from "../src/main/services/ai/SessionStore";
import { LatexToolRegistry } from "../src/main/services/ai/tools/LatexToolRegistry";
import { LocalWorkspaceAdapter } from "../src/main/services/ai/tools/WorkspaceAdapter";
import { FileManager } from "../src/main/services/filesystem/FileManager";
import { FileWatcher } from "../src/main/services/filesystem/FileWatcher";
import { SettingsManager } from "../src/main/services/settings/SettingsManager";
import { WorkspaceManager } from "../src/main/services/workspace/WorkspaceManager";

const temporaryDirectories: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(dir);
  return dir;
}

function gatewaySse(events: AiGatewayEvent[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
      }
      controller.close();
    }
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" }
  });
}

async function createAgentFixture(fetchMock: typeof fetch) {
  const rootDir = await makeTempDir("easy-latex-agent-ws-");
  const appDataDir = await makeTempDir("easy-latex-agent-data-");
  const initialMain = [
    "\\documentclass{article}",
    "\\usepackage[utf8]{inputenc}",
    "\\usepackage[T5]{fontenc}",
    "\\usepackage[vietnamese]{babel}",
    "% Keep this comment untouched",
    "\\begin{document}",
    "\\section{Giới thiệu}",
    "Nội dung mở đầu rất dài cần rút gọn.",
    "\\section{Kết luận}",
    "Nội dung kết luận giữ nguyên.",
    "\\end{document}",
    ""
  ].join("\n");
  await writeFile(path.join(rootDir, "main.tex"), initialMain, "utf8");

  const files = new FileManager();
  const watcher = new FileWatcher();
  const settings = new SettingsManager(path.join(appDataDir, "settings.json"), appDataDir);
  await settings.load();
  const workspace = new WorkspaceManager(files, watcher, settings);
  await workspace.openPath(rootDir);

  const adapter = new LocalWorkspaceAdapter(files, workspace, settings, {
    getLastResult: () => ({
      success: false,
      cancelled: false,
      errors: [{ severity: "error", file: "main.tex", line: 8, message: "Undefined control sequence" }],
      warnings: [],
      duration: 120,
      engine: "pdflatex",
      rootDocument: "main.tex",
      log: ""
    })
  });
  const checkpoints = new CheckpointManager(adapter);
  const tools = new LatexToolRegistry(adapter);
  const sessions = new SessionStore(path.join(appDataDir, "sessions"), files);
  const gateway = new GatewayLlmProvider(
    "https://example.supabase.co/functions/v1/easy-latex-api",
    { getAccessToken: () => Promise.resolve(null) },
    { getId: () => Promise.resolve("a".repeat(48)) },
    fetchMock
  );

  const orchestrator = new AgentOrchestrator({
    gateway,
    sessions,
    adapter,
    tools,
    checkpoints
  });

  const scope = files.getWorkspaceRoot();
  return {
    scope,
    rootDir,
    initialMain,
    files,
    watcher,
    settings,
    workspace,
    adapter,
    checkpoints,
    tools,
    orchestrator
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(dir => rm(dir, { recursive: true, force: true }).catch(() => undefined))
  );
});

describe("Phase 2 LaTeX Agent Orchestrator, Tools & Checkpoint Rollback", () => {
  it("creates multi-file LaTeX report, applies localized patch preserving preamble/comments, renames file with \\input rewrite, and restores everything cleanly on Undo", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      // Step 1: Create sections/ch1.tex and patch main.tex
      .mockResolvedValueOnce(
        gatewaySse([
          { type: "meta", provider: "Gemini", model: "gemini-2.5-flash", fallbackUsed: false },
          {
            type: "tool-call",
            call: {
              id: "call_1",
              name: "create_file",
              arguments: {
                path: "sections/ch1.tex",
                content: "\\section{Phương pháp}\nTrình bày phương pháp.\n"
              }
            }
          },
          {
            type: "tool-call",
            call: {
              id: "call_2",
              name: "edit_file_patch",
              arguments: {
                path: "main.tex",
                oldText: "Nội dung mở đầu rất dài cần rút gọn.",
                newText: "Nội dung mở đầu ngắn gọn.\n\\input{sections/ch1}"
              }
            }
          },
          { type: "done", stopReason: "tool_use" }
        ])
      )
      // Step 2: Rename sections/ch1.tex -> sections/method.tex (should update \input in main.tex) & set engine
      .mockResolvedValueOnce(
        gatewaySse([
          {
            type: "tool-call",
            call: {
              id: "call_3",
              name: "move_or_rename_path",
              arguments: {
                sourcePath: "sections/ch1.tex",
                targetPath: "sections/method.tex"
              }
            }
          },
          {
            type: "tool-call",
            call: {
              id: "call_4",
              name: "set_project_config",
              arguments: { compilerEngine: "xelatex" }
            }
          },
          { type: "done", stopReason: "tool_use" }
        ])
      )
      // Step 3: Final response
      .mockResolvedValueOnce(
        gatewaySse([
          { type: "text-delta", text: "Đã tạo báo cáo nhiều tệp và cập nhật tham chiếu." },
          { type: "done", stopReason: "end_turn" }
        ])
      );

    const fx = await createAgentFixture(fetchMock);
    try {
      const events: AiRunEvent[] = [];
      fx.orchestrator.subscribe(event => events.push(event));

      const session = await fx.orchestrator.createSession(fx.scope);
      const { runId } = await fx.orchestrator.sendMessage({
        scope: fx.scope,
        sessionId: session.id,
        prompt: "Tạo mục Phương pháp thành tệp riêng rồi đổi tên sang method.tex"
      });

      await vi.waitFor(() => {
        expect(events.some(event => event.type === "run-completed" || event.type === "run-error")).toBe(true);
      }, { timeout: 8000 });
      expect(events.find(event => event.type === "run-error")).toBeUndefined();

      // Verify disk state after Agent turn
      const updatedMain = await readFile(path.join(fx.scope, "main.tex"), "utf8");
      expect(updatedMain).toContain("% Keep this comment untouched");
      expect(updatedMain).toContain("Nội dung kết luận giữ nguyên.");
      expect(updatedMain).toContain("\\input{sections/method}");
      expect(updatedMain).not.toContain("\\input{sections/ch1}");
      expect(await readFile(path.join(fx.scope, "sections/method.tex"), "utf8")).toContain("Phương pháp");
      await expect(stat(path.join(fx.scope, "sections/ch1.tex"))).rejects.toThrow();
      expect(await fx.settings.get("compilerEngine")).toBe("xelatex");

      // Verify checkpoint summary attached to completed message
      const completedEvent = events.find(e => e.type === "run-completed");
      expect(completedEvent?.type === "run-completed" && completedEvent.message.checkpoint?.turnId).toBe(runId);

      // 1-click Undo restores main.tex, deletes sections/method.tex & empty sections/, and reverts compilerEngine!
      const rollback = await fx.orchestrator.revertCheckpoint(fx.scope, runId, session.id);
      expect(rollback.restoredPaths).toContain("main.tex");
      expect(rollback.removedPaths).toContain("sections/method.tex");
      expect(rollback.compilerEngine).toBe("pdflatex");

      expect(await readFile(path.join(fx.scope, "main.tex"), "utf8")).toBe(fx.initialMain);
      await expect(stat(path.join(fx.scope, "sections/method.tex"))).rejects.toThrow();
      await expect(stat(path.join(fx.scope, "sections"))).rejects.toThrow();
      expect(await fx.settings.get("compilerEngine")).toBe("pdflatex");
    } finally {
      fx.watcher.stop();
    }
  });

  it("ALWAYS pauses for explicit approval before delete_path with reference warnings, backs up file before deleting, and restores deleted file on Undo", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        gatewaySse([
          {
            type: "tool-call",
            call: {
              id: "call_del",
              name: "delete_path",
              arguments: { path: "sections/legacy.tex", reason: "Không dùng nữa" }
            }
          },
          { type: "done", stopReason: "tool_use" }
        ])
      )
      .mockResolvedValueOnce(
        gatewaySse([
          { type: "text-delta", text: "Đã xóa tệp `sections/legacy.tex` sau khi bạn xác nhận." },
          { type: "done", stopReason: "end_turn" }
        ])
      );

    const fx = await createAgentFixture(fetchMock);
    try {
      await fx.adapter.createTextFile("sections/legacy.tex", "\\section{Cũ}\nNội dung cần sao lưu.\n");
      await fx.adapter.writeTextFile("main.tex", `${fx.initialMain.replace("\\end{document}", "\\input{sections/legacy}\n\\end{document}")}`);

      const events: AiRunEvent[] = [];
      fx.orchestrator.subscribe(event => events.push(event));

      const session = await fx.orchestrator.createSession(fx.scope);
      const { runId } = await fx.orchestrator.sendMessage({
        scope: fx.scope,
        sessionId: session.id,
        prompt: "Xóa sections/legacy.tex"
      });

      await vi.waitFor(() => {
        expect(events.some(event => event.type === "approval-requested")).toBe(true);
      }, { timeout: 8000 });

      // File MUST STILL EXIST while awaiting approval!
      expect(await readFile(path.join(fx.scope, "sections/legacy.tex"), "utf8")).toContain("Nội dung cần sao lưu.");

      const approvalEvent = events.find(e => e.type === "approval-requested");
      expect(approvalEvent?.type).toBe("approval-requested");
      if (approvalEvent?.type === "approval-requested") {
        expect(approvalEvent.approval.kind).toBe("delete-path");
        expect(approvalEvent.approval.targetPath).toBe("sections/legacy.tex");
        expect(approvalEvent.approval.references).toEqual([
          expect.objectContaining({ file: "main.tex", command: "input", target: "sections/legacy" })
        ]);
        // User approves deletion
        expect(fx.orchestrator.resolveApproval({ approvalId: approvalEvent.approval.id, approved: true })).toBe(true);
      }

      await vi.waitFor(() => {
        expect(events.some(event => event.type === "run-completed" || event.type === "run-error")).toBe(true);
      }, { timeout: 8000 });
      expect(events.find(event => event.type === "run-error")).toBeUndefined();

      // File is now deleted on disk
      await expect(stat(path.join(fx.scope, "sections/legacy.tex"))).rejects.toThrow();

      // 1-click Undo restores the deleted file from Checkpoint backup!
      await fx.orchestrator.revertCheckpoint(fx.scope, runId, session.id);
      expect(await readFile(path.join(fx.scope, "sections/legacy.tex"), "utf8")).toContain("Nội dung cần sao lưu.");
    } finally {
      fx.watcher.stop();
    }
  });

  it("blocks path traversal, protected .easy-latex paths, unbalanced delete_section_or_block, and prompts approval on >50% write_file overwrite (respecting rejection)", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        gatewaySse([
          { type: "tool-call", call: { id: "c1", name: "read_file", arguments: { path: "../outside.tex" } } },
          { type: "tool-call", call: { id: "c2", name: "write_file", arguments: { path: ".easy-latex/project.json", content: "{}" } } },
          {
            type: "tool-call",
            call: {
              id: "c3",
              name: "delete_section_or_block",
              arguments: { path: "main.tex", targetText: "\\begin{document}" }
            }
          },
          {
            type: "tool-call",
            call: {
              id: "c4",
              name: "write_file",
              arguments: { path: "main.tex", content: "\\documentclass{article}\n\\begin{document}\nShort\n\\end{document}\n" }
            }
          },
          { type: "done", stopReason: "tool_use" }
        ])
      )
      .mockResolvedValueOnce(
        gatewaySse([
          { type: "text-delta", text: "Đã tôn trọng từ chối ghi đè." },
          { type: "done", stopReason: "end_turn" }
        ])
      );

    const fx = await createAgentFixture(fetchMock);
    try {
      const events: AiRunEvent[] = [];
      fx.orchestrator.subscribe(event => events.push(event));

      const session = await fx.orchestrator.createSession(fx.scope);
      await fx.orchestrator.sendMessage({
        scope: fx.scope,
        sessionId: session.id,
        prompt: "Thử các thao tác bị chặn"
      });

      // Wait for the large-overwrite approval request on c4
      await vi.waitFor(() => {
        expect(events.some(event => event.type === "approval-requested")).toBe(true);
      }, { timeout: 8000 });

      const approvalEvent = events.find(e => e.type === "approval-requested");
      if (approvalEvent?.type === "approval-requested") {
        expect(approvalEvent.approval.kind).toBe("large-overwrite");
        expect(approvalEvent.approval.targetPath).toBe("main.tex");
        // User rejects large overwrite
        fx.orchestrator.resolveApproval({ approvalId: approvalEvent.approval.id, approved: false, reason: "Giữ nguyên nội dung" });
      }

      await vi.waitFor(() => {
        expect(events.some(event => event.type === "run-completed" || event.type === "run-error")).toBe(true);
      }, { timeout: 8000 });
      expect(events.find(event => event.type === "run-error")).toBeUndefined();

      // Verify c1, c2, c3 all errored cleanly and c4 was rejected, leaving main.tex 100% untouched!
      const completed = events.find(e => e.type === "run-completed");
      expect(completed?.type).toBe("run-completed");
      if (completed?.type === "run-completed") {
        const byId = new Map((completed.message.toolCalls ?? []).map(tc => [tc.id, tc]));
        expect(byId.get("c1")?.status).toBe("error");
        expect(byId.get("c2")?.status).toBe("error");
        expect(byId.get("c3")?.status).toBe("error");
        expect(byId.get("c3")?.errorMessage).toContain("balance");
        expect(byId.get("c4")?.status).toBe("rejected");
      }

      expect(await readFile(path.join(fx.scope, "main.tex"), "utf8")).toBe(fx.initialMain);
    } finally {
      fx.watcher.stop();
    }
  });

  it("supports read-only inspection tools (list_project_files, search_project, get_document_outline, get_compile_diagnostics) and Ask mode without write tools", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        gatewaySse([
          { type: "tool-call", call: { id: "r1", name: "list_project_files", arguments: {} } },
          { type: "tool-call", call: { id: "r2", name: "search_project", arguments: { query: "Kết luận" } } },
          { type: "tool-call", call: { id: "r3", name: "get_document_outline", arguments: {} } },
          { type: "tool-call", call: { id: "r4", name: "get_compile_diagnostics", arguments: {} } },
          { type: "done", stopReason: "tool_use" }
        ])
      )
      .mockResolvedValueOnce(
        gatewaySse([
          { type: "text-delta", text: "Đã đọc xong dự án." },
          { type: "done", stopReason: "end_turn" }
        ])
      )
      .mockResolvedValueOnce(
        gatewaySse([
          { type: "text-delta", text: "Trả lời chỉ hỏi đáp." },
          { type: "done", stopReason: "end_turn" }
        ])
      );

    const fx = await createAgentFixture(fetchMock);
    try {
      const events: AiRunEvent[] = [];
      fx.orchestrator.subscribe(event => events.push(event));
      const session = await fx.orchestrator.createSession(fx.scope);

      await fx.orchestrator.sendMessage({
        scope: fx.scope,
        sessionId: session.id,
        prompt: "Kiểm tra cấu trúc và lỗi dự án"
      });

      await vi.waitFor(() => {
        expect(events.filter(e => e.type === "run-completed")).toHaveLength(1);
      }, { timeout: 8000 });

      // Verify second gateway call received tool results containing outline, search hit, and compile error
      const secondRawBody = fetchMock.mock.calls[1]?.[1]?.body;
      const secondBody = JSON.parse(typeof secondRawBody === "string" ? secondRawBody : "") as {
        messages: Array<{ role: string; blocks: Array<{ type: string; content?: string }> }>;
      };
      const toolMsg = secondBody.messages.find(m => m.role === "tool");
      const joined = (toolMsg?.blocks ?? []).map(b => b.content ?? "").join("\n");
      expect(joined).toContain("main.tex [root]");
      expect(joined).toContain("main.tex:9:");
      expect(joined).toContain("[section] Giới thiệu");
      expect(joined).toContain("Undefined control sequence");

      // In Ask mode, no tools are sent to the gateway
      await fx.orchestrator.sendMessage({
        scope: fx.scope,
        sessionId: session.id,
        mode: "ask",
        prompt: "Giải thích lệnh \\section"
      });
      await vi.waitFor(() => {
        expect(events.filter(e => e.type === "run-completed")).toHaveLength(2);
      }, { timeout: 8000 });
      const askRawBody = fetchMock.mock.calls[2]?.[1]?.body;
      const askBody = JSON.parse(typeof askRawBody === "string" ? askRawBody : "") as { tools?: unknown };
      expect(askBody.tools).toBeUndefined();
    } finally {
      fx.watcher.stop();
    }
  });

  it("handles balanced delete_section_or_block, directory deletion approval with file count, and Undo after cancellation", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        gatewaySse([
          {
            type: "tool-call",
            call: {
              id: "del_sec",
              name: "delete_section_or_block",
              arguments: {
                path: "main.tex",
                targetText: "\\section{Kết luận}\nNội dung kết luận giữ nguyên.\n"
              }
            }
          },
          {
            type: "tool-call",
            call: {
              id: "del_dir",
              name: "delete_path",
              arguments: { path: "appendix" }
            }
          },
          { type: "done", stopReason: "tool_use" }
        ])
      );

    const fx = await createAgentFixture(fetchMock);
    try {
      await fx.adapter.createTextFile("appendix/a.tex", "\\section{Phụ lục A}\n");
      await fx.adapter.createTextFile("appendix/b.tex", "\\section{Phụ lục B}\n");

      const events: AiRunEvent[] = [];
      fx.orchestrator.subscribe(event => events.push(event));
      const session = await fx.orchestrator.createSession(fx.scope);
      const { runId } = await fx.orchestrator.sendMessage({
        scope: fx.scope,
        sessionId: session.id,
        prompt: "Xóa mục Kết luận và thư mục appendix"
      });

      await vi.waitFor(() => {
        expect(events.some(e => e.type === "approval-requested")).toBe(true);
      }, { timeout: 8000 });

      // Section was deleted cleanly with balanced braces/environments
      const midMain = await readFile(path.join(fx.scope, "main.tex"), "utf8");
      expect(midMain).not.toContain("Kết luận");
      expect(midMain).toContain("Giới thiệu");

      const approvalEvent = events.find(e => e.type === "approval-requested");
      if (approvalEvent?.type === "approval-requested") {
        expect(approvalEvent.approval.isDirectory).toBe(true);
        expect(approvalEvent.approval.affectedFileCount).toBe(2);
      }

      // Cancel mid-run while waiting for directory delete approval
      expect(fx.orchestrator.cancel(runId)).toBe(true);
      await vi.waitFor(() => {
        expect(events.some(e => e.type === "run-cancelled")).toBe(true);
      }, { timeout: 8000 });

      // Directory must NOT have been deleted, AND checkpoint must allow undoing the earlier section edit!
      expect(await readFile(path.join(fx.scope, "appendix/a.tex"), "utf8")).toContain("Phụ lục A");
      const cancelled = events.find(e => e.type === "run-cancelled");
      expect(cancelled?.type === "run-cancelled" && cancelled.message.checkpoint?.turnId).toBe(runId);

      await fx.orchestrator.revertCheckpoint(fx.scope, runId, session.id);
      expect(await readFile(path.join(fx.scope, "main.tex"), "utf8")).toBe(fx.initialMain);
    } finally {
      fx.watcher.stop();
    }
  });
});
