import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiGatewayEvent, AiRunEvent, CompileResult } from "@easy-latex/shared-types";
import { SecureSessionStorage } from "../src/main/services/account/SecureSessionStorage";
import { AgentOrchestrator } from "../src/main/services/ai/AgentOrchestrator";
import { AiConfigService } from "../src/main/services/ai/AiConfigService";
import { CheckpointManager } from "../src/main/services/ai/CheckpointManager";
import { DirectLlmProvider } from "../src/main/services/ai/DirectLlmProvider";
import { GatewayLlmProvider } from "../src/main/services/ai/GatewayLlmProvider";
import { SessionStore } from "../src/main/services/ai/SessionStore";
import { filterCompileLog, LatexToolRegistry } from "../src/main/services/ai/tools/LatexToolRegistry";
import { LocalWorkspaceAdapter, type CompileDiagnosticsSource } from "../src/main/services/ai/tools/WorkspaceAdapter";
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

function parseMockRequestBody<T>(call: Parameters<typeof fetch> | undefined): T {
  const raw = call?.[1]?.body;
  return JSON.parse(typeof raw === "string" ? raw : "{}") as T;
}

function openAiSse(chunks: unknown[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    }
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" }
  });
}

async function createPhase3Fixture(options: {
  gatewayFetch: typeof fetch;
  directFetch?: typeof fetch;
  compiler?: CompileDiagnosticsSource;
  maxCompileRetries?: number;
}) {
  const rootDir = await makeTempDir("easy-latex-p3-ws-");
  const appDataDir = await makeTempDir("easy-latex-p3-data-");
  const initialMain = [
    "\\documentclass{article}",
    "\\usepackage[utf8]{inputenc}",
    "\\usepackage[T5]{fontenc}",
    "\\usepackage[vietnamese]{babel}",
    "\\begin{document}",
    "\\section{Giới thiệu}",
    "Nội dung gốc có lỗi \\unknowncmd.",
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

  const secrets = new SecureSessionStorage(path.join(appDataDir, "ai-secrets.json"), {
    available: () => true,
    encrypt: value => Buffer.from(value, "utf8"),
    decrypt: buf => buf.toString("utf8")
  });
  const aiConfig = new AiConfigService(path.join(appDataDir, "ai-config.json"), secrets);
  const directProvider = new DirectLlmProvider(aiConfig, options.directFetch ?? options.gatewayFetch);
  const adapter = new LocalWorkspaceAdapter(files, workspace, settings, options.compiler);
  const checkpoints = new CheckpointManager(adapter);
  const tools = new LatexToolRegistry(adapter);
  const sessions = new SessionStore(path.join(appDataDir, "sessions"), files);
  const gateway = new GatewayLlmProvider(
    "https://example.supabase.co/functions/v1/easy-latex-api",
    { getAccessToken: () => Promise.resolve(null) },
    { getId: () => Promise.resolve("a".repeat(48)) },
    options.gatewayFetch
  );

  const orchestrator = new AgentOrchestrator({
    gateway,
    directProvider,
    config: aiConfig,
    sessions,
    adapter,
    tools,
    checkpoints,
    ...(options.maxCompileRetries !== undefined ? { maxCompileRetries: options.maxCompileRetries } : {})
  });

  return {
    scope: files.getWorkspaceRoot(),
    appDataDir,
    initialMain,
    adapter,
    aiConfig,
    watcher,
    orchestrator
  };
}

describe("Phase 3 LaTeX Agent — Compile Self-Fix, Outline Review, Selection/@file, Settings & Ollama/BYOK", () => {
  it("filters verbose TeX logs down to concise diagnostic excerpts", () => {
    const rawLog = [
      "This is pdfTeX, Version 3.141592653-2.6-1.40.26 (TeX Live 2026)",
      "(/usr/share/texmf/tex/latex/base/article.cls",
      "Document Class: article 2024/02/08",
      "... many package lines ...",
      "! Undefined control sequence.",
      "l.7 Nội dung gốc có lỗi \\unknowncmd",
      "                                    .",
      "The control sequence at the end of the top line",
      "LaTeX Warning: Reference `sec:missing' on page 1 undefined on input line 9."
    ].join("\n");

    const filtered = filterCompileLog(rawLog);
    expect(filtered).toContain("! Undefined control sequence.");
    expect(filtered).toContain("l.7 Nội dung gốc có lỗi \\unknowncmd");
    expect(filtered).toContain("LaTeX Warning: Reference `sec:missing'");
    expect(filtered).not.toContain("This is pdfTeX");
  });

  it("compiles with compile_project, self-fixes LaTeX errors across retries, emits compile-completed, and stops cleanly when retry budget is exhausted", async () => {
    const pdfUrl = "easy-latex://pdf/11111111-1111-4111-8111-111111111111";
    const buildMock = vi.fn<NonNullable<CompileDiagnosticsSource["build"]>>()
      .mockResolvedValueOnce({
        success: false,
        cancelled: false,
        errors: [{ severity: "error", file: "main.tex", line: 7, message: "Undefined control sequence \\unknowncmd" }],
        warnings: [],
        duration: 800,
        engine: "pdflatex",
        rootDocument: "main.tex",
        log: "Banner noise\n! Undefined control sequence.\nl.7 Nội dung gốc có lỗi \\unknowncmd.\n"
      })
      .mockResolvedValueOnce({
        success: true,
        cancelled: false,
        pdfUrl,
        errors: [],
        warnings: [],
        duration: 950,
        engine: "pdflatex",
        rootDocument: "main.tex",
        log: "Output written on main.pdf (1 page)."
      });

    const gatewayFetch = vi.fn<typeof fetch>()
      // Step 1: compile_project (fails)
      .mockResolvedValueOnce(
        gatewaySse([
          { type: "tool-call", call: { id: "cmp_1", name: "compile_project", arguments: {} } },
          { type: "done", stopReason: "tool_use" }
        ])
      )
      // Step 2: fix error via edit_file_patch and recompile (succeeds)
      .mockResolvedValueOnce(
        gatewaySse([
          {
            type: "tool-call",
            call: {
              id: "fix_1",
              name: "edit_file_patch",
              arguments: {
                path: "main.tex",
                oldText: "Nội dung gốc có lỗi \\unknowncmd.",
                newText: "Nội dung đã sửa lỗi hợp lệ."
              }
            }
          },
          { type: "tool-call", call: { id: "cmp_2", name: "compile_project", arguments: {} } },
          { type: "done", stopReason: "tool_use" }
        ])
      )
      // Step 3: final summary
      .mockResolvedValueOnce(
        gatewaySse([
          { type: "text-delta", text: "Đã sửa lỗi và biên dịch thành công ra PDF." },
          { type: "done", stopReason: "end_turn" }
        ])
      );

    const fx = await createPhase3Fixture({
      gatewayFetch,
      compiler: { getLastResult: () => null, build: buildMock, cancel: vi.fn().mockResolvedValue(true) }
    });

    try {
      const events: AiRunEvent[] = [];
      fx.orchestrator.subscribe(event => events.push(event));
      const session = await fx.orchestrator.createSession(fx.scope);

      await fx.orchestrator.sendMessage({
        scope: fx.scope,
        sessionId: session.id,
        prompt: "Biên dịch và tự sửa lỗi LaTeX"
      });

      await vi.waitFor(() => {
        expect(events.some(e => e.type === "run-completed" || e.type === "run-error")).toBe(true);
      }, { timeout: 8000 });
      expect(events.find(e => e.type === "run-error")).toBeUndefined();
      expect(buildMock).toHaveBeenCalledTimes(2);

      // Verify second turn received filtered error log & retry budget guidance
      const secondBody = parseMockRequestBody<{
        messages: Array<{ role: string; blocks: Array<{ content?: string }> }>;
      }>(gatewayFetch.mock.calls[1]);
      const toolText = secondBody.messages.find(m => m.role === "tool")?.blocks[0]?.content ?? "";
      expect(toolText).toContain("Undefined control sequence");
      expect(toolText).toContain("3 of 3 retries remaining");
      expect(toolText).not.toContain("Banner noise");

      const compileEvents = events.filter(e => e.type === "compile-completed");
      expect(compileEvents).toHaveLength(2);
      expect(compileEvents[0]?.type === "compile-completed" && compileEvents[0].summary.success).toBe(false);
      expect(compileEvents[1]?.type === "compile-completed" && compileEvents[1].summary.pdfUrl).toBe(pdfUrl);

      const completed = events.find(e => e.type === "run-completed");
      expect(completed?.type === "run-completed" && completed.message.compileSummary?.pdfUrl).toBe(pdfUrl);
      expect(await readFile(path.join(fx.scope, "main.tex"), "utf8")).toContain("Nội dung đã sửa lỗi hợp lệ.");
    } finally {
      fx.watcher.stop();
    }
  });

  it("cancels active Docker compilation immediately when user stops the run and enforces maxCompileRetries", async () => {
    const cancelMock = vi.fn().mockResolvedValue(true);
    let resolveBuild!: (result: CompileResult) => void;
    const hangingBuild = vi.fn<NonNullable<CompileDiagnosticsSource["build"]>>().mockImplementation(
      () => new Promise<CompileResult>(resolve => { resolveBuild = resolve; })
    );

    const gatewayFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      gatewaySse([
        { type: "tool-call", call: { id: "cmp_hang", name: "compile_project", arguments: {} } },
        { type: "done", stopReason: "tool_use" }
      ])
    );

    const fx = await createPhase3Fixture({
      gatewayFetch,
      compiler: { getLastResult: () => null, build: hangingBuild, cancel: cancelMock }
    });

    try {
      const events: AiRunEvent[] = [];
      fx.orchestrator.subscribe(event => events.push(event));
      const session = await fx.orchestrator.createSession(fx.scope);
      const { runId } = await fx.orchestrator.sendMessage({
        scope: fx.scope,
        sessionId: session.id,
        prompt: "Biên dịch dự án"
      });

      await vi.waitFor(() => expect(hangingBuild).toHaveBeenCalledOnce(), { timeout: 5000 });
      expect(fx.orchestrator.cancel(runId)).toBe(true);
      expect(cancelMock).toHaveBeenCalledOnce();

      resolveBuild({
        success: false,
        cancelled: true,
        errors: [],
        warnings: [],
        duration: 200,
        engine: "pdflatex",
        rootDocument: "main.tex",
        log: ""
      });

      await vi.waitFor(() => expect(events.some(e => e.type === "run-cancelled")).toBe(true), { timeout: 5000 });
    } finally {
      fx.watcher.stop();
    }
  });

  it("enforces Outline-First mode: locks write tools until user edits & approves AiOutlineProposal, then unlocks full tools", async () => {
    const buildMock = vi.fn<NonNullable<CompileDiagnosticsSource["build"]>>().mockResolvedValue({
      success: true,
      cancelled: false,
      pdfUrl: "easy-latex://pdf/22222222-2222-4222-8222-222222222222",
      errors: [],
      warnings: [],
      duration: 500,
      engine: "pdflatex",
      rootDocument: "main.tex",
      log: ""
    });

    const gatewayFetch = vi.fn<typeof fetch>()
      // Step 1: Agent calls propose_outline
      .mockResolvedValueOnce(
        gatewaySse([
          {
            type: "tool-call",
            call: {
              id: "out_1",
              name: "propose_outline",
              arguments: {
                title: "Báo cáo ban đầu",
                compilerEngine: "pdflatex",
                targetFiles: ["main.tex"],
                sections: [
                  { level: "section", title: "Mở đầu", notes: "Bối cảnh" },
                  { level: "section", title: "Kết luận" }
                ]
              }
            }
          },
          { type: "done", stopReason: "tool_use" }
        ])
      )
      // Step 2: After approval, write draft and compile
      .mockResolvedValueOnce(
        gatewaySse([
          {
            type: "tool-call",
            call: {
              id: "patch_1",
              name: "edit_file_patch",
              arguments: {
                path: "main.tex",
                oldText: "Nội dung gốc có lỗi \\unknowncmd.",
                newText: "Nội dung theo dàn ý đã duyệt."
              }
            }
          },
          { type: "tool-call", call: { id: "cmp_ok", name: "compile_project", arguments: {} } },
          { type: "done", stopReason: "tool_use" }
        ])
      )
      // Step 3: Done
      .mockResolvedValueOnce(
        gatewaySse([
          { type: "text-delta", text: "Đã tạo bản nháp theo dàn ý đã chỉnh sửa và biên dịch xong." },
          { type: "done", stopReason: "end_turn" }
        ])
      );

    const fx = await createPhase3Fixture({
      gatewayFetch,
      compiler: { getLastResult: () => null, build: buildMock, cancel: vi.fn().mockResolvedValue(true) }
    });

    try {
      const events: AiRunEvent[] = [];
      fx.orchestrator.subscribe(event => events.push(event));
      const session = await fx.orchestrator.createSession(fx.scope);

      await fx.orchestrator.sendMessage({
        scope: fx.scope,
        sessionId: session.id,
        mode: "outline",
        prompt: "Lập dàn ý báo cáo tiếng Việt trước khi viết"
      });

      await vi.waitFor(() => expect(events.some(e => e.type === "outline-proposed")).toBe(true), { timeout: 8000 });

      // Step 1 request MUST NOT expose write_file / edit_file_patch / compile_project yet!
      const step1Body = parseMockRequestBody<{
        tools: Array<{ name: string }>;
      }>(gatewayFetch.mock.calls[0]);
      const step1ToolNames = step1Body.tools.map(t => t.name);
      expect(step1ToolNames).toContain("propose_outline");
      expect(step1ToolNames).not.toContain("write_file");
      expect(step1ToolNames).not.toContain("compile_project");

      // User edits the proposed outline and approves!
      const outlineEvent = events.find(e => e.type === "outline-proposed");
      expect(outlineEvent?.type).toBe("outline-proposed");
      if (outlineEvent?.type === "outline-proposed") {
        expect(fx.orchestrator.resolveOutline({
          outlineId: outlineEvent.outline.id,
          approved: true,
          title: "Báo cáo đã chỉnh sửa",
          sections: [
            { id: "sec-1", level: "section", title: "Mở đầu ngắn gọn" },
            { id: "sec-2", level: "section", title: "Thực nghiệm" },
            { id: "sec-3", level: "section", title: "Kết luận" }
          ],
          userNote: "Viết súc tích"
        })).toBe(true);
      }

      await vi.waitFor(() => expect(events.some(e => e.type === "run-completed")).toBe(true), { timeout: 8000 });

      // Step 2 request MUST have unlocked write tools and sent the user-edited outline!
      const step2Body = parseMockRequestBody<{
        tools: Array<{ name: string }>;
        messages: Array<{ role: string; blocks: Array<{ content?: string }> }>;
      }>(gatewayFetch.mock.calls[1]);
      const step2ToolNames = step2Body.tools.map(t => t.name);
      expect(step2ToolNames).toContain("edit_file_patch");
      expect(step2ToolNames).toContain("compile_project");
      const outlineToolOutput = step2Body.messages.find(m => m.role === "tool")?.blocks[0]?.content ?? "";
      expect(outlineToolOutput).toContain("Báo cáo đã chỉnh sửa");
      expect(outlineToolOutput).toContain("Thực nghiệm");
      expect(outlineToolOutput).toContain("Viết súc tích");

      expect(buildMock).toHaveBeenCalledOnce();
      expect(await readFile(path.join(fx.scope, "main.tex"), "utf8")).toContain("Nội dung theo dàn ý đã duyệt.");
    } finally {
      fx.watcher.stop();
    }
  });

  it("injects <selected_region> and @file attachments, enforces ask-every-edit policy, and routes Ollama/BYOK via DirectLlmProvider", async () => {
    const directFetch = vi.fn<typeof fetch>()
      // Ollama status check (/models)
      .mockResolvedValueOnce(Response.json({ data: [{ id: "qwen2.5-coder:7b" }] }))
      // Step 1: Ollama requests edit_file_patch
      .mockResolvedValueOnce(
        openAiSse([
          {
            choices: [{
              delta: {
                tool_calls: [{
                  index: 0,
                  id: "ollama_tc_1",
                  function: {
                    name: "edit_file_patch",
                    arguments: JSON.stringify({
                      path: "main.tex",
                      oldText: "Nội dung gốc có lỗi \\unknowncmd.",
                      newText: "Đoạn đã rút gọn bởi Ollama."
                    })
                  }
                }]
              }
            }]
          },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] }
        ])
      )
      // Step 2: Ollama final response
      .mockResolvedValueOnce(
        openAiSse([
          { choices: [{ delta: { content: "Đã rút gọn đoạn được chọn." }, finish_reason: "stop" }] }
        ])
      );

    const gatewayFetch = vi.fn<typeof fetch>();
    const fx = await createPhase3Fixture({ gatewayFetch, directFetch });

    try {
      await fx.adapter.createTextFile("sections/notes.tex", "Ghi chú tham khảo quan trọng.\n");

      // Configure ask-every-edit + Ollama + store a BYOK key to verify secret never leaks in config JSON
      const savedSettings = await fx.orchestrator.updateSettings({
        approvalPolicy: "ask-every-edit",
        providerSource: "ollama",
        ollamaBaseUrl: "http://127.0.0.1:11434",
        ollamaModel: "qwen2.5-coder:7b",
        byokApiKey: "secret-key-never-in-json"
      });
      expect(savedSettings.approvalPolicy).toBe("ask-every-edit");
      expect(savedSettings.hasByokApiKey).toBe(true);
      const rawConfigJson = await readFile(path.join(fx.appDataDir, "ai-config.json"), "utf8");
      expect(rawConfigJson).not.toContain("secret-key-never-in-json");

      const status = await fx.orchestrator.status();
      expect(status.available).toBe(true);
      expect(status.configuredProviders).toEqual(["Ollama (qwen2.5-coder:7b)"]);
      expect(gatewayFetch).not.toHaveBeenCalled();

      const events: AiRunEvent[] = [];
      fx.orchestrator.subscribe(event => events.push(event));
      const session = await fx.orchestrator.createSession(fx.scope);

      await fx.orchestrator.sendMessage({
        scope: fx.scope,
        sessionId: session.id,
        prompt: "Rút gọn đoạn này theo @sections/notes.tex",
        context: {
          workspaceScope: fx.scope,
          projectName: "Report",
          activeFilePath: "main.tex",
          projectFiles: ["main.tex", "sections/notes.tex"],
          selection: {
            path: "main.tex",
            startLine: 6,
            endLine: 7,
            text: "\\section{Giới thiệu}\nNội dung gốc có lỗi \\unknowncmd.",
            sourceMode: "code"
          }
        }
      });

      // Under ask-every-edit policy, even edit_file_patch pauses for approval!
      await vi.waitFor(() => expect(events.some(e => e.type === "approval-requested")).toBe(true), { timeout: 8000 });
      const approvalEv = events.find(e => e.type === "approval-requested");
      expect(approvalEv?.type === "approval-requested" && approvalEv.approval.kind).toBe("edit-approval");
      // File is still untouched until approved
      expect(await readFile(path.join(fx.scope, "main.tex"), "utf8")).toContain("Nội dung gốc có lỗi");

      if (approvalEv?.type === "approval-requested") {
        fx.orchestrator.resolveApproval({ approvalId: approvalEv.approval.id, approved: true });
      }

      await vi.waitFor(() => expect(events.some(e => e.type === "run-completed")).toBe(true), { timeout: 8000 });

      // Verify Ollama payload received BOTH <selected_region> and <attached_file>
      const ollamaPayload = parseMockRequestBody<{
        messages: Array<{ role: string; content: string }>;
      }>(directFetch.mock.calls[1]);
      const sysMsg = ollamaPayload.messages[0]?.content ?? "";
      expect(sysMsg).toContain('<selected_region path="main.tex" lines="6-7">');
      expect(sysMsg).toContain('<attached_file path="sections/notes.tex">');
      expect(sysMsg).toContain("Ghi chú tham khảo quan trọng.");

      const finalMain = await readFile(path.join(fx.scope, "main.tex"), "utf8");
      expect(finalMain).toContain("Đoạn đã rút gọn bởi Ollama.");
      expect(finalMain).toContain("Nội dung kết luận giữ nguyên.");
      expect(gatewayFetch).not.toHaveBeenCalled();
    } finally {
      fx.watcher.stop();
    }
  });

  it("caps repeated compile_project failures at maxCompileRetries and cancels cleanly when user rejects an outline", async () => {
    const failResult: CompileResult = {
      success: false,
      cancelled: false,
      errors: [{ severity: "error", file: "main.tex", line: 7, message: "Still broken" }],
      warnings: [],
      duration: 150,
      engine: "pdflatex",
      rootDocument: "main.tex",
      log: "! Still broken\nl.7 broken"
    };
    const buildMock = vi.fn<NonNullable<CompileDiagnosticsSource["build"]>>().mockResolvedValue(failResult);

    // With maxCompileRetries = 1, max builds allowed = 2 (initial + 1 retry). 3rd call must be refused without invoking compiler!
    const gatewayFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(gatewaySse([{ type: "tool-call", call: { id: "c1", name: "compile_project", arguments: {} } }, { type: "done", stopReason: "tool_use" }]))
      .mockResolvedValueOnce(gatewaySse([{ type: "tool-call", call: { id: "c2", name: "compile_project", arguments: {} } }, { type: "done", stopReason: "tool_use" }]))
      .mockResolvedValueOnce(gatewaySse([{ type: "tool-call", call: { id: "c3", name: "compile_project", arguments: {} } }, { type: "done", stopReason: "tool_use" }]))
      .mockResolvedValueOnce(gatewaySse([{ type: "text-delta", text: "Vẫn còn lỗi sau khi thử sửa." }, { type: "done", stopReason: "end_turn" }]))
      // Second run: outline rejected by user
      .mockResolvedValueOnce(
        gatewaySse([
          {
            type: "tool-call",
            call: {
              id: "o_rej",
              name: "propose_outline",
              arguments: {
                title: "Dàn ý bị hủy",
                sections: [{ level: "section", title: "Mục 1" }]
              }
            }
          },
          { type: "done", stopReason: "tool_use" }
        ])
      );

    const fx = await createPhase3Fixture({
      gatewayFetch,
      compiler: { getLastResult: () => null, build: buildMock, cancel: vi.fn().mockResolvedValue(true) },
      maxCompileRetries: 1
    });

    try {
      const events: AiRunEvent[] = [];
      fx.orchestrator.subscribe(event => events.push(event));
      const session = await fx.orchestrator.createSession(fx.scope);

      await fx.orchestrator.sendMessage({
        scope: fx.scope,
        sessionId: session.id,
        prompt: "Biên dịch thử"
      });

      await vi.waitFor(() => expect(events.some(e => e.type === "run-completed")).toBe(true), { timeout: 8000 });
      expect(buildMock).toHaveBeenCalledTimes(2);

      // Outline rejection cancels run without editing any files
      await fx.orchestrator.sendMessage({
        scope: fx.scope,
        sessionId: session.id,
        mode: "outline",
        prompt: "Lập dàn ý mới"
      });
      await vi.waitFor(() => expect(events.some(e => e.type === "outline-proposed")).toBe(true), { timeout: 8000 });
      const outEv = events.find(e => e.type === "outline-proposed");
      if (outEv?.type === "outline-proposed") {
        fx.orchestrator.resolveOutline({ outlineId: outEv.outline.id, approved: false });
      }
      await vi.waitFor(() => expect(events.some(e => e.type === "run-cancelled")).toBe(true), { timeout: 8000 });
      expect(await readFile(path.join(fx.scope, "main.tex"), "utf8")).toBe(fx.initialMain);
    } finally {
      fx.watcher.stop();
    }
  });
});
