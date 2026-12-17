import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  agent as createAcpAgentApp,
  methods,
  PROTOCOL_VERSION,
  type AnyMessage,
  type Stream
} from "@agentclientprotocol/sdk";
import type { AiChatMessage, AiGatewayEvent, AiRunEvent, CompileResult } from "@easy-latex/shared-types";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthManager } from "../src/ai/auth/auth-manager";
import { ContextManager } from "../src/ai/context/context-manager";
import { AgentManager } from "../src/ai/core/agent-manager";
import { extractCompileErrorLogExcerpt, hasCompileErrors } from "../src/ai/core/compile-repair";
import { ModelRegistry } from "../src/ai/models/model-registry";
import { PermissionManager } from "../src/ai/permissions/permission-manager";
import { AcpAgentProvider } from "../src/ai/providers/acp/acp-provider";
import { BuiltinAgentProvider } from "../src/ai/providers/native/builtin-provider";
import type { BuiltinGatewayClient } from "../src/ai/providers/native/gateway-client";
import { createDefaultAgentRegistry } from "../src/ai/registry/default-registry";
import { RuntimeManager } from "../src/ai/runtime/runtime-manager";
import { SessionManager } from "../src/ai/sessions/session-manager";
import { CheckpointService } from "../src/main/services/checkpoint/CheckpointService";
import { ArtifactRegistry } from "../src/main/services/compiler/ArtifactRegistry";
import { CompileManager } from "../src/main/services/compiler/CompileManager";
import type { CompilerBackend, CompilerRequest } from "../src/main/services/compiler/CompilerBackend";
import { CredentialService } from "../src/main/services/credentials/CredentialService";
import { DatabaseService } from "../src/main/services/database/DatabaseService";
import { FileManager } from "../src/main/services/filesystem/FileManager";
import { EditorStateService } from "../src/main/services/project/EditorStateService";
import { ProjectService } from "../src/main/services/project/ProjectService";
import { SettingsManager } from "../src/main/services/settings/SettingsManager";
import { FileWatcher } from "../src/main/services/watcher/FileWatcher";
import { EasyLatexMcpServer } from "../src/mcp/server";
import { buildActivityHeadline, formatToolActivity } from "../src/renderer/features/ai/aiActivityPresentation";

function createInMemoryStreamPair(): { clientStream: Stream; agentStream: Stream } {
  const c2a = new TransformStream<AnyMessage, AnyMessage>();
  const a2c = new TransformStream<AnyMessage, AnyMessage>();
  return {
    clientStream: { writable: c2a.writable, readable: a2c.readable },
    agentStream: { writable: a2c.writable, readable: c2a.readable }
  };
}

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function setupLatexWorkspace(initialMainTex: string) {
  const workDir = await makeTempDir("easy-latex-repair-ws-");
  const dataDir = await makeTempDir("easy-latex-repair-data-");
  const mainTexPath = path.join(workDir, "main.tex");
  await writeFile(mainTexPath, initialMainTex, "utf8");

  const db = new DatabaseService(path.join(dataDir, "easy-latex.sqlite"));
  const credentials = new CredentialService(path.join(dataDir, "creds.enc"), {
    available: () => true,
    encrypt: (v) => Buffer.from(v, "utf8"),
    decrypt: (b) => b.toString("utf8")
  });
  const files = new FileManager();
  const watcher = new FileWatcher();
  const settings = new SettingsManager(path.join(dataDir, "settings.json"), dataDir);
  await settings.load();
  const artifacts = new ArtifactRegistry(path.join(dataDir, "runtime-snaps"));
  const project = new ProjectService(files, watcher, settings, undefined, artifacts, db);
  await project.openPath(workDir);
  const editorState = new EditorStateService();
  const checkpoints = new CheckpointService(db);

  const registry = createDefaultAgentRegistry();
  const runtime = new RuntimeManager({ managedRuntimesDir: path.join(dataDir, "runtimes"), database: db });
  const permissions = new PermissionManager();
  const auth = new AuthManager({ registry, credentials, openExternalUrl: () => Promise.resolve() });
  const sessions = new SessionManager(db);
  const models = new ModelRegistry(db);
  const context = new ContextManager();

  return {
    workDir: files.getWorkspaceRoot(),
    mainTexPath: path.join(files.getWorkspaceRoot(), "main.tex"),
    db,
    files,
    watcher,
    settings,
    artifacts,
    project,
    editorState,
    checkpoints,
    registry,
    runtime,
    permissions,
    auth,
    sessions,
    models,
    context
  };
}

function createContentAwareBackend(mainTexPath: string) {
  const compileSpy = vi.fn<CompilerBackend["compile"]>(async (req: CompilerRequest) => {
    const source = await readFile(mainTexPath, "utf8");
    const errors: Array<{ severity: "error"; message: string; file: string; line: number }> = [];
    const lines = source.split("\n");
    lines.forEach((line, idx) => {
      if (line.includes("\\brokenone")) {
        errors.push({ severity: "error", message: "Undefined control sequence \\brokenone.", file: "main.tex", line: idx + 1 });
      }
      if (line.includes("\\brokentwo")) {
        errors.push({ severity: "error", message: "Undefined control sequence \\brokentwo.", file: "main.tex", line: idx + 1 });
      }
      if (line.includes("\\unfixablemacro")) {
        errors.push({ severity: "error", message: "Undefined control sequence \\unfixablemacro.", file: "main.tex", line: idx + 1 });
      }
    });

    await mkdir(req.outputDirectory, { recursive: true });
    const pdfPath = path.join(req.outputDirectory, "main.pdf");
    await writeFile(pdfPath, "%PDF-1.7 test");

    const logLines = errors.map((err) => `./${err.file}:${String(err.line)}: ${err.message}\nl.${String(err.line)} ${lines[err.line - 1] ?? ""}`);
    return {
      success: errors.length === 0,
      cancelled: false,
      exitCode: errors.length === 0 ? 0 : 1,
      duration: 120,
      log: logLines.join("\n"),
      pdfPath,
      errors,
      warnings: []
    };
  });
  const cancelSpy = vi.fn<CompilerBackend["cancel"]>().mockResolvedValue(true);
  return { compile: compileSpy, cancel: cancelSpy };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
});

describe("AI Agent compile-verify-and-repair loop", () => {
  it("continues Codex ACP automatically when it stops with 2 compile errors via MCP compile_latex until 0 errors remain", async () => {
    const env = await setupLatexWorkspace("\\documentclass{article}\n\\begin{document}\nInitial text\n\\end{document}\n");
    const backend = createContentAwareBackend(env.mainTexPath);
    const compiler = new CompileManager(backend, env.project, env.files, env.settings, env.artifacts);
    const mcp = new EasyLatexMcpServer({
      files: env.files,
      project: env.project,
      settings: env.settings,
      compiler,
      editorState: env.editorState,
      getPermissionMode: () => env.permissions.getMode()
    });
    await mcp.start();

    const mcpHolder: { client: McpClient | null } = { client: null };
    const receivedPrompts: string[] = [];
    const observedMcpPayloads: Array<{
      success?: boolean;
      errorCount?: number;
      actionRequired?: string;
      logExcerpt?: string;
    }> = [];

    const codexStub = createAcpAgentApp({ name: "codex-stub" })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { name: "codex-acp", version: "2.12.1" },
        agentCapabilities: { loadSession: false, mcpCapabilities: { http: true } },
        authMethods: []
      }))
      .onRequest(methods.agent.session.new, async ({ params }) => {
        const httpServer = params.mcpServers.find((s) => "type" in s && s.type === "http");
        if (httpServer && "type" in httpServer && httpServer.type === "http") {
          const headers: Record<string, string> = {};
          for (const h of httpServer.headers) headers[h.name] = h.value;
          mcpHolder.client = new McpClient({ name: "codex-mcp", version: "1.0.0" });
          await mcpHolder.client.connect(new StreamableHTTPClientTransport(new URL(httpServer.url), { requestInit: { headers } }));
        }
        return { sessionId: "codex-repair-s1", configOptions: [] };
      })
      .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
        const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join("\n");
        receivedPrompts.push(text);
        const turnIndex = receivedPrompts.length;

        if (turnIndex === 1) {
          // Round 0: Codex introduces 2 compile errors, runs compile_latex, sees 2 errors, and stops early!
          await writeFile(
            env.mainTexPath,
            "\\documentclass{article}\n\\begin{document}\n\\brokenone\n\\brokentwo\n\\end{document}\n",
            "utf8"
          );
          await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "tool_call", toolCallId: "cmp-1", name: "mcp.easy-latex.compile_latex", title: "mcp.easy-latex.compile_latex", status: "in_progress" }
          });
          const res = await mcpHolder.client!.callTool({ name: "compile_latex", arguments: {} });
          observedMcpPayloads.push(JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>);
          await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "tool_call_update", toolCallId: "cmp-1", status: "completed" }
          });
          await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "I updated main.tex (2 compile errors remain)." } }
          });
          return { stopReason: "end_turn" };
        }

        if (turnIndex === 2) {
          // Repair pass #1: Codex fixes ONLY the first error and stops again with 1 error left!
          await writeFile(
            env.mainTexPath,
            "\\documentclass{article}\n\\begin{document}\nFixed first\n\\brokentwo\n\\end{document}\n",
            "utf8"
          );
          await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "tool_call", toolCallId: "cmp-1", name: "mcp.easy-latex.compile_latex", title: "mcp.easy-latex.compile_latex", status: "in_progress" }
          });
          const res = await mcpHolder.client!.callTool({ name: "compile_latex", arguments: {} });
          observedMcpPayloads.push(JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>);
          await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "tool_call_update", toolCallId: "cmp-1", status: "completed" }
          });
          await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Fixed the first error." } }
          });
          return { stopReason: "end_turn" };
        }

        // Repair pass #2: Codex fixes the remaining error and verifies with compile_latex -> 0 errors!
        await writeFile(
          env.mainTexPath,
          "\\documentclass{article}\n\\begin{document}\nFixed first\nFixed second\n\\end{document}\n",
          "utf8"
        );
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: { sessionUpdate: "tool_call", toolCallId: "cmp-1", name: "mcp.easy-latex.compile_latex", title: "mcp.easy-latex.compile_latex", status: "in_progress" }
        });
        const res = await mcpHolder.client!.callTool({ name: "compile_latex", arguments: {} });
        observedMcpPayloads.push(JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>);
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: { sessionUpdate: "tool_call_update", toolCallId: "cmp-1", status: "completed" }
        });
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All compile errors are now fixed!" } }
        });
        return { stopReason: "end_turn" };
      });

    const manager = new AgentManager({
      registry: env.registry,
      runtime: env.runtime,
      auth: env.auth,
      sessions: env.sessions,
      models: env.models,
      context: env.context,
      permissions: env.permissions,
      database: env.db,
      checkpoints: env.checkpoints,
      mcpProvider: mcp,
      compiler: {
        build: (opts) => compiler.build(opts),
        cancel: () => compiler.cancel(),
        getLastResult: () => compiler.getLastResult(),
        subscribeResult: (listener) => compiler.subscribeResult(listener),
        canCompile: () => Boolean(env.project.current()?.project.rootDocument)
      },
      getWorkspaceRoot: () => env.workDir,
      providerFactory: (def) =>
        new AcpAgentProvider({
          definition: def,
          runtimeManager: env.runtime,
          permissions: env.permissions,
          getDefaultCwd: () => env.workDir,
          customStreamFactory: () => {
            const pair = createInMemoryStreamPair();
            codexStub.connect(pair.agentStream);
            return Promise.resolve(pair.clientStream);
          }
        })
    });

    const compileCompletedEvents: Extract<AiRunEvent, { type: "compile-completed" }>[] = [];
    const completedPromise = new Promise<Extract<AiRunEvent, { type: "run-completed" }>>((resolve, reject) => {
      const unsub = manager.subscribe((ev) => {
        if (ev.type === "compile-completed") compileCompletedEvents.push(ev);
        if (ev.type === "run-completed") {
          unsub();
          resolve(ev);
        } else if (ev.type === "run-error") {
          unsub();
          reject(new Error(ev.error));
        }
      });
    });

    const conv = await manager.createSession(env.workDir);
    await manager.sendMessage({
      scope: env.workDir,
      sessionId: conv.id,
      agentId: "codex",
      mode: "agent",
      prompt: "Update main.tex with two sections"
    });

    const completed = await completedPromise;

    // 1. Agent ran 3 prompt passes (1 initial + 2 repair passes) until 0 errors remained.
    expect(receivedPrompts).toHaveLength(3);
    expect(receivedPrompts[1]).toContain("2 compile errors");
    expect(receivedPrompts[1]).toContain("\\brokenone");
    expect(receivedPrompts[1]).toContain("\\brokentwo");
    expect(receivedPrompts[2]).toContain("1 compile error");
    expect(receivedPrompts[2]).toContain("\\brokentwo");

    // 2. MCP compile_latex returned explicit actionRequired + logExcerpt while errors existed, and clean success at end.
    expect(observedMcpPayloads[0]?.success).toBe(false);
    expect(observedMcpPayloads[0]?.errorCount).toBe(2);
    expect(observedMcpPayloads[0]?.actionRequired ?? "").toContain("Do NOT stop yet");
    expect(observedMcpPayloads[0]?.logExcerpt ?? "").toContain("\\brokenone");
    expect(observedMcpPayloads[2]?.success).toBe(true);
    expect(observedMcpPayloads[2]?.errorCount).toBe(0);
    expect(observedMcpPayloads[2]?.actionRequired).toBeUndefined();

    // 3. No redundant verification compiles were needed because each round compiled the exact disk state.
    expect(backend.compile).toHaveBeenCalledTimes(3);
    expect(compileCompletedEvents).toHaveLength(3);
    expect(compileCompletedEvents.at(-1)?.summary.success).toBe(true);
    expect(compileCompletedEvents.at(-1)?.summary.errorCount).toBe(0);

    // 4. Final message persisted clean compileSummary, non-colliding tool calls, separated text, and atomic checkpoint.
    expect(completed.message.compileSummary?.success).toBe(true);
    expect(completed.message.compileSummary?.errorCount).toBe(0);
    expect(completed.message.toolCalls?.map((t) => t.id)).toEqual(["cmp-1", "cmp-1#r1", "cmp-1#r2"]);
    expect(completed.message.content).toContain("I updated main.tex");
    expect(completed.message.content).toContain("All compile errors are now fixed!");
    expect(completed.message.checkpoint?.changes.map((c) => c.path)).toEqual(["main.tex"]);
    expect(await readFile(env.mainTexPath, "utf8")).toContain("Fixed second");

    await mcpHolder.client?.close().catch(() => undefined);
    await manager.dispose();
    await mcp.stop();
    await env.watcher.close();
    env.db.close();
  });

  it.each([false, true])("auto-compiles silent edits and associates only matching checkpoints with the PDF (late edit: %s)", async (lateEdit) => {
    const env = await setupLatexWorkspace("\\documentclass{article}\n\\begin{document}\nClean\n\\end{document}\n");
    const backend = createContentAwareBackend(env.mainTexPath);
    const compiler = new CompileManager(backend, env.project, env.files, env.settings, env.artifacts);

    let promptCount = 0;
    const codexStub = createAcpAgentApp({ name: "codex-silent-edit" })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { name: "codex-acp", version: "2.12.1" },
        agentCapabilities: { loadSession: false, mcpCapabilities: { http: true } },
        authMethods: []
      }))
      .onRequest(methods.agent.session.new, () => ({ sessionId: "codex-silent-1", configOptions: [] }))
      .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
        promptCount += 1;
        if (promptCount === 1) {
          // Agent edits main.tex with 2 errors and stops WITHOUT calling compile_latex!
          await writeFile(
            env.mainTexPath,
            "\\documentclass{article}\n\\begin{document}\n\\brokenone\n\\brokentwo\n\\end{document}\n",
            "utf8"
          );
          await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done editing." } }
          });
          return { stopReason: "end_turn" };
        }
        // Repair pass #1: fixes both errors and again stops without calling compile_latex -> host verifies and sees 0 errors!
        await writeFile(
          env.mainTexPath,
          "\\documentclass{article}\n\\begin{document}\nClean fixed content\n\\end{document}\n",
          "utf8"
        );
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Fixed both errors." } }
        });
        return { stopReason: "end_turn" };
      });

    const manager = new AgentManager({
      registry: env.registry,
      runtime: env.runtime,
      auth: env.auth,
      sessions: env.sessions,
      models: env.models,
      context: env.context,
      permissions: env.permissions,
      database: env.db,
      checkpoints: env.checkpoints,
      compiler: {
        build: (opts) => compiler.build(opts),
        cancel: () => compiler.cancel(),
        getLastResult: () => compiler.getLastResult(),
        subscribeResult: (listener) => compiler.subscribeResult(async result => {
          await listener(result);
          if (lateEdit && result.success) {
            // An edit after the PDF was built must invalidate the entire batch.
            await writeFile(path.join(env.workDir, "late.tex"), "Added after the build");
          }
        }),
        canCompile: () => Boolean(env.project.current()?.project.rootDocument)
      },
      getWorkspaceRoot: () => env.workDir,
      providerFactory: (def) =>
        new AcpAgentProvider({
          definition: def,
          runtimeManager: env.runtime,
          permissions: env.permissions,
          getDefaultCwd: () => env.workDir,
          customStreamFactory: () => {
            const pair = createInMemoryStreamPair();
            codexStub.connect(pair.agentStream);
            return Promise.resolve(pair.clientStream);
          }
        })
    });

    const mutations: Extract<AiRunEvent, { type: "file-mutated" }>[] = [];
    const donePromise = new Promise<Extract<AiRunEvent, { type: "run-completed" }>>((resolve, reject) => {
      const unsub = manager.subscribe((ev) => {
        if (ev.type === "file-mutated") mutations.push(ev);
        if (ev.type === "run-completed") {
          unsub();
          resolve(ev);
        } else if (ev.type === "run-error") {
          unsub();
          reject(new Error(ev.error));
        }
      });
    });

    const conv = await manager.createSession(env.workDir);
    await manager.sendMessage({
      scope: env.workDir,
      sessionId: conv.id,
      agentId: "codex",
      mode: "agent",
      prompt: "Add content to main.tex"
    });

    const done = await donePromise;
    expect(promptCount).toBe(2);
    expect(backend.compile).toHaveBeenCalledTimes(2);
    expect(done.message.compileSummary?.success).toBe(true);
    expect(done.message.compileSummary?.errorCount).toBe(0);
    expect(done.message.toolCalls?.map((t) => t.id)).toEqual(["verify-compile-1", "verify-compile-2"]);
    expect(await readFile(env.mainTexPath, "utf8")).toContain("Clean fixed content");
    const pdfUrl = compiler.getLastResult()?.pdfUrl;
    expect(pdfUrl).toBeTruthy();
    expect(mutations).toHaveLength(lateEdit ? 2 : 1);
    for (const event of mutations) expect(event.compiledPdfUrl).toBe(lateEdit ? undefined : pdfUrl);

    await manager.dispose();
    await env.watcher.close();
    env.db.close();
  });

  it("does NOT trigger auto-compile on pure Q&A turns in Agent mode or in Ask mode", async () => {
    const env = await setupLatexWorkspace("\\documentclass{article}\n\\begin{document}\n\\brokenone\n\\end{document}\n");
    const backend = createContentAwareBackend(env.mainTexPath);
    const compiler = new CompileManager(backend, env.project, env.files, env.settings, env.artifacts);

    let promptCount = 0;
    const codexStub = createAcpAgentApp({ name: "codex-qa" })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { name: "codex-acp", version: "2.12.1" },
        agentCapabilities: { loadSession: false },
        authMethods: []
      }))
      .onRequest(methods.agent.session.new, () => ({ sessionId: "codex-qa-1", configOptions: [] }))
      .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
        promptCount += 1;
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "This command is undefined." } }
        });
        return { stopReason: "end_turn" };
      });

    const manager = new AgentManager({
      registry: env.registry,
      runtime: env.runtime,
      auth: env.auth,
      sessions: env.sessions,
      models: env.models,
      context: env.context,
      permissions: env.permissions,
      database: env.db,
      compiler: {
        build: (opts) => compiler.build(opts),
        cancel: () => compiler.cancel(),
        getLastResult: () => compiler.getLastResult(),
        subscribeResult: (listener) => compiler.subscribeResult(listener),
        canCompile: () => Boolean(env.project.current()?.project.rootDocument)
      },
      getWorkspaceRoot: () => env.workDir,
      providerFactory: (def) =>
        new AcpAgentProvider({
          definition: def,
          runtimeManager: env.runtime,
          permissions: env.permissions,
          getDefaultCwd: () => env.workDir,
          customStreamFactory: () => {
            const pair = createInMemoryStreamPair();
            codexStub.connect(pair.agentStream);
            return Promise.resolve(pair.clientStream);
          }
        })
    });

    const waitCompleted = () =>
      new Promise<void>((resolve, reject) => {
        const unsub = manager.subscribe((ev) => {
          if (ev.type === "run-completed") {
            unsub();
            resolve();
          } else if (ev.type === "run-error") {
            unsub();
            reject(new Error(ev.error));
          }
        });
      });

    const conv = await manager.createSession(env.workDir);

    let done = waitCompleted();
    await manager.sendMessage({ scope: env.workDir, sessionId: conv.id, agentId: "codex", mode: "agent", prompt: "Explain what \\brokenone means" });
    await done;

    done = waitCompleted();
    await manager.sendMessage({ scope: env.workDir, sessionId: conv.id, agentId: "codex", mode: "ask", prompt: "Fix main.tex" });
    await done;

    expect(promptCount).toBe(2);
    expect(backend.compile).not.toHaveBeenCalled();

    await manager.dispose();
    await env.watcher.close();
    env.db.close();
  });

  it("stops safely via stuck guards when identical errors persist or no file edits are made, and handles compiler infrastructure errors", async () => {
    const env = await setupLatexWorkspace("\\documentclass{article}\n\\begin{document}\nClean\n\\end{document}\n");
    const backend = createContentAwareBackend(env.mainTexPath);
    const compiler = new CompileManager(backend, env.project, env.files, env.settings, env.artifacts);

    let scenario: "no-edits" | "identical-errors" | "infra-error" | "offline-required" = "no-edits";
    let roundCount = 0;

    const codexStub = createAcpAgentApp({ name: "codex-stuck" })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { name: "codex-acp", version: "2.12.1" },
        agentCapabilities: { loadSession: false },
        authMethods: []
      }))
      .onRequest(methods.agent.session.new, () => ({ sessionId: "codex-stuck-1", configOptions: [] }))
      .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
        roundCount += 1;
        if (roundCount === 1) {
          await writeFile(
            env.mainTexPath,
            "\\documentclass{article}\n\\begin{document}\n\\unfixablemacro\n\\end{document}\n",
            "utf8"
          );
        } else if (scenario === "identical-errors") {
          // Edits comments each round, but never fixes \unfixablemacro -> exact same compile error repeats!
          await writeFile(
            env.mainTexPath,
            `\\documentclass{article}\n\\begin{document}\n\\unfixablemacro\n% attempt ${String(roundCount)}\n\\end{document}\n`,
            "utf8"
          );
        }
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Attempt ${String(roundCount)}` } }
        });
        return { stopReason: "end_turn" };
      });

    const manager = new AgentManager({
      registry: env.registry,
      runtime: env.runtime,
      auth: env.auth,
      sessions: env.sessions,
      models: env.models,
      context: env.context,
      permissions: env.permissions,
      database: env.db,
      compiler: {
        build: (opts) => {
          if (scenario === "infra-error") {
            return Promise.reject(new Error("Managed TeX Live runtime is unavailable"));
          }
          if (scenario === "offline-required") {
            return Promise.resolve({
              success: false,
              cancelled: false,
              offlineRequired: true,
              missingPackages: ["vntex"],
              errors: [{ severity: "error", message: "Internet connection required to download missing LaTeX package(s): vntex." }],
              warnings: [],
              duration: 20,
              engine: "pdflatex",
              rootDocument: "main.tex",
              log: ""
            });
          }
          return compiler.build(opts);
        },
        cancel: () => compiler.cancel(),
        getLastResult: () => compiler.getLastResult(),
        subscribeResult: (listener) => compiler.subscribeResult(listener),
        canCompile: () => Boolean(env.project.current()?.project.rootDocument)
      },
      getWorkspaceRoot: () => env.workDir,
      providerFactory: (def) =>
        new AcpAgentProvider({
          definition: def,
          runtimeManager: env.runtime,
          permissions: env.permissions,
          getDefaultCwd: () => env.workDir,
          customStreamFactory: () => {
            const pair = createInMemoryStreamPair();
            codexStub.connect(pair.agentStream);
            return Promise.resolve(pair.clientStream);
          }
        })
    });

    const runOnce = async (sessionId: string, prompt: string) => {
      roundCount = 0;
      const donePromise = new Promise<Extract<AiRunEvent, { type: "run-completed" }>>((resolve, reject) => {
        const unsub = manager.subscribe((ev) => {
          if (ev.type === "run-completed") {
            unsub();
            resolve(ev);
          } else if (ev.type === "run-error") {
            unsub();
            reject(new Error(ev.error));
          }
        });
      });
      await manager.sendMessage({ scope: env.workDir, sessionId, agentId: "codex", mode: "agent", prompt });
      return donePromise;
    };

    const conv = await manager.createSession(env.workDir);

    // 1. No-edit stuck guard: 1 initial + 2 no-edit repair passes = 3 prompt calls total, then stops cleanly.
    scenario = "no-edits";
    const noEditDone = await runOnce(conv.id, "Edit main.tex");
    expect(roundCount).toBe(3);
    expect(noEditDone.message.content).toContain("made no further file edits");
    expect(noEditDone.message.compileSummary?.errorCount).toBe(1);

    // 2. Identical-error stuck guard: 1 initial + 3 identical-error repair passes = 4 prompt calls total, then stops cleanly.
    await writeFile(env.mainTexPath, "\\documentclass{article}\n\\begin{document}\nReset\n\\end{document}\n", "utf8");
    scenario = "identical-errors";
    const identicalDone = await runOnce(conv.id, "Edit main.tex again");
    expect(roundCount).toBe(4);
    expect(identicalDone.message.content).toContain("same compile errors persisted");

    // 3. Infrastructure error: does NOT crash the turn and does NOT retry LLM.
    await writeFile(env.mainTexPath, "\\documentclass{article}\n\\begin{document}\nReset 2\n\\end{document}\n", "utf8");
    scenario = "infra-error";
    const infraDone = await runOnce(conv.id, "Edit main.tex while compiler runtime is unavailable");
    expect(roundCount).toBe(1);
    expect(infraDone.message.status).toBe("completed");
    expect(infraDone.message.toolCalls?.at(-1)?.status).toBe("error");
    expect(infraDone.message.toolCalls?.at(-1)?.errorMessage).toContain("Managed TeX Live runtime is unavailable");

    // 4. Offline package download required: stops cleanly without retrying LLM.
    await writeFile(env.mainTexPath, "\\documentclass{article}\n\\begin{document}\nReset 3\n\\end{document}\n", "utf8");
    scenario = "offline-required";
    const offlineDone = await runOnce(conv.id, "Edit main.tex while offline");
    expect(roundCount).toBe(1);
    expect(offlineDone.message.status).toBe("completed");

    await manager.dispose();
    await env.watcher.close();
    env.db.close();
  });

  it("cancels both the active verification compile and agent run when user stops mid-loop", async () => {
    const env = await setupLatexWorkspace("\\documentclass{article}\n\\begin{document}\nInitial\n\\end{document}\n");

    let resolveBuild: ((res: CompileResult) => void) | null = null;
    const cancelSpy = vi.fn().mockImplementation(() => {
      resolveBuild?.({
        success: false,
        cancelled: true,
        errors: [],
        warnings: [],
        duration: 50,
        engine: "pdflatex",
        rootDocument: "main.tex",
        log: ""
      });
      return Promise.resolve(true);
    });

    const codexStub = createAcpAgentApp({ name: "codex-cancel" })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { name: "codex-acp", version: "2.12.1" },
        agentCapabilities: { loadSession: false },
        authMethods: []
      }))
      .onRequest(methods.agent.session.new, () => ({ sessionId: "codex-cancel-1", configOptions: [] }))
      .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
        await writeFile(env.mainTexPath, "\\documentclass{article}\n\\begin{document}\n\\brokenone\n\\end{document}\n", "utf8");
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Edited." } }
        });
        return { stopReason: "end_turn" };
      });

    let buildStartedResolve: (() => void) | null = null;
    const buildStarted = new Promise<void>((resolve) => {
      buildStartedResolve = resolve;
    });

    const manager = new AgentManager({
      registry: env.registry,
      runtime: env.runtime,
      auth: env.auth,
      sessions: env.sessions,
      models: env.models,
      context: env.context,
      permissions: env.permissions,
      database: env.db,
      compiler: {
        build: () => {
          buildStartedResolve?.();
          return new Promise<CompileResult>((resolve) => {
            resolveBuild = resolve;
          });
        },
        cancel: cancelSpy,
        canCompile: () => true
      },
      getWorkspaceRoot: () => env.workDir,
      providerFactory: (def) =>
        new AcpAgentProvider({
          definition: def,
          runtimeManager: env.runtime,
          permissions: env.permissions,
          getDefaultCwd: () => env.workDir,
          customStreamFactory: () => {
            const pair = createInMemoryStreamPair();
            codexStub.connect(pair.agentStream);
            return Promise.resolve(pair.clientStream);
          }
        })
    });

    const cancelledPromise = new Promise<Extract<AiRunEvent, { type: "run-cancelled" }>>((resolve, reject) => {
      const unsub = manager.subscribe((ev) => {
        if (ev.type === "run-cancelled") {
          unsub();
          resolve(ev);
        } else if (ev.type === "run-error") {
          unsub();
          reject(new Error(ev.error));
        }
      });
    });

    const conv = await manager.createSession(env.workDir);
    const { runId } = await manager.sendMessage({
      scope: env.workDir,
      sessionId: conv.id,
      agentId: "codex",
      mode: "agent",
      prompt: "Edit main.tex"
    });

    await buildStarted;
    expect(manager.cancel(runId)).toBe(true);
    const cancelledEvent = await cancelledPromise;
    expect(cancelSpy).toHaveBeenCalledOnce();
    expect(cancelledEvent.message.status).toBe("cancelled");

    await manager.dispose();
    await env.watcher.close();
    env.db.close();
  });

  it("also enforces zero-error compile-repair loop for the Built-in native provider", async () => {
    const env = await setupLatexWorkspace("\\documentclass{article}\n\\begin{document}\nInitial\n\\end{document}\n");
    const backend = createContentAwareBackend(env.mainTexPath);
    const compiler = new CompileManager(backend, env.project, env.files, env.settings, env.artifacts);

    let gatewayCalls = 0;
    const fakeGatewayClient = {
      status: vi.fn(),
      streamTurn: async function* () {
        await Promise.resolve();
        gatewayCalls += 1;
        if (gatewayCalls === 1) {
          // Step 1: writes broken file with 2 errors
          yield {
            type: "tool-call",
            call: {
              id: "call-write-1",
              name: "write_file",
              arguments: {
                path: "main.tex",
                content: "\\documentclass{article}\n\\begin{document}\n\\brokenone\n\\brokentwo\n\\end{document}\n"
              }
            }
          } satisfies AiGatewayEvent;
          yield { type: "done", stopReason: "tool_use" } satisfies AiGatewayEvent;
          return;
        }
        if (gatewayCalls === 2) {
          // Step 2: prematurely stops without compiling!
          yield { type: "text-delta", text: "Updated main.tex." } satisfies AiGatewayEvent;
          yield { type: "done", stopReason: "end_turn" } satisfies AiGatewayEvent;
          return;
        }
        if (gatewayCalls === 3) {
          // Repair pass #1: fixes both errors
          yield {
            type: "tool-call",
            call: {
              id: "call-write-2",
              name: "write_file",
              arguments: {
                path: "main.tex",
                content: "\\documentclass{article}\n\\begin{document}\nFixed cleanly!\n\\end{document}\n"
              }
            }
          } satisfies AiGatewayEvent;
          yield { type: "done", stopReason: "tool_use" } satisfies AiGatewayEvent;
          return;
        }
        yield { type: "text-delta", text: "Fixed all compile errors." } satisfies AiGatewayEvent;
        yield { type: "done", stopReason: "end_turn" } satisfies AiGatewayEvent;
      }
    } as unknown as BuiltinGatewayClient;

    const manager = new AgentManager({
      registry: env.registry,
      runtime: env.runtime,
      auth: env.auth,
      sessions: env.sessions,
      models: env.models,
      context: env.context,
      permissions: env.permissions,
      database: env.db,
      compiler: {
        build: (opts) => compiler.build(opts),
        cancel: () => compiler.cancel(),
        getLastResult: () => compiler.getLastResult(),
        subscribeResult: (listener) => compiler.subscribeResult(listener),
        canCompile: () => Boolean(env.project.current()?.project.rootDocument)
      },
      getWorkspaceRoot: () => env.workDir,
      providerFactory: () =>
        new BuiltinAgentProvider({
          client: fakeGatewayClient,
          permissions: env.permissions,
          isSecureStoragePersistent: () => true,
          workspaceHooks: { compileProject: () => compiler.build() }
        })
    });

    const completedPromise = new Promise<Extract<AiRunEvent, { type: "run-completed" }>>((resolve, reject) => {
      const unsub = manager.subscribe((ev) => {
        if (ev.type === "run-completed") {
          unsub();
          resolve(ev);
        } else if (ev.type === "run-error") {
          unsub();
          reject(new Error(ev.error));
        }
      });
    });

    const conv = await manager.createSession(env.workDir);
    await manager.sendMessage({
      scope: env.workDir,
      sessionId: conv.id,
      agentId: "builtin",
      mode: "agent",
      prompt: "Update main.tex"
    });

    const completed = await completedPromise;
    expect(gatewayCalls).toBe(4);
    expect(backend.compile).toHaveBeenCalledTimes(2);
    expect(completed.message.compileSummary?.success).toBe(true);
    expect(completed.message.compileSummary?.errorCount).toBe(0);
    expect(await readFile(env.mainTexPath, "utf8")).toContain("Fixed cleanly!");

    await manager.dispose();
    await env.watcher.close();
    env.db.close();
  });

  it("auto-allows sandboxed Easy LaTeX MCP compile_latex in Agent auto-safe mode while denying it in Ask mode", () => {
    const pm = new PermissionManager();
    const options = [
      { optionId: "allow_once", name: "Allow", kind: "allow_once" as const },
      { optionId: "reject_once", name: "Reject", kind: "reject_once" as const }
    ];

    expect(
      pm.evaluateToolPermission({
        agentId: "codex",
        mode: "agent",
        workspaceRoot: "/tmp/ws",
        toolName: "mcp.easy-latex.compile_latex",
        toolKind: "execute",
        targetPaths: [],
        options,
        approvalPolicy: "auto-safe"
      }).decision
    ).toBe("allow");

    // Real shell commands MUST still require confirmation in Agent mode
    expect(
      pm.evaluateToolPermission({
        agentId: "codex",
        mode: "agent",
        workspaceRoot: "/tmp/ws",
        toolName: "mcp.easy-latex.compile_latex",
        toolKind: "execute",
        commandText: "pdflatex main.tex",
        targetPaths: [],
        options,
        approvalPolicy: "auto-safe"
      }).decision
    ).toBe("ask-user");

    // Ask mode MUST strictly deny compile_latex
    expect(
      pm.evaluateToolPermission({
        agentId: "codex",
        mode: "ask",
        workspaceRoot: "/tmp/ws",
        toolName: "mcp.easy-latex.compile_latex",
        toolKind: "other",
        targetPaths: [],
        options,
        approvalPolicy: "auto-safe"
      }).decision
    ).toBe("deny");
  });

  it("extracts concise TeX log excerpts, detects errorCount > 0 even when success is true, and updates UI activity headline after recovery", () => {
    const excerpt = extractCompileErrorLogExcerpt(
      "This is pdfTeX\n./main.tex:12: Undefined control sequence.\nl.12 \\badcmd{x}\n\nOutput written on main.pdf\n"
    );
    expect(excerpt).toContain("Undefined control sequence.");
    expect(excerpt).toContain("l.12 \\badcmd{x}");

    expect(
      hasCompileErrors({
        success: true,
        cancelled: false,
        errors: [{ severity: "error", message: "Residual error" }],
        warnings: [],
        duration: 100,
        engine: "pdflatex",
        rootDocument: "main.tex",
        log: ""
      })
    ).toBe(true);

    const recoveredMessage: AiChatMessage = {
      id: "m1",
      role: "assistant",
      content: "Fixed.",
      createdAt: new Date().toISOString(),
      status: "completed",
      toolCalls: [
        { id: "e1", name: "edit", arguments: {}, status: "completed", summary: "Edited main.tex", targetPath: "main.tex" },
        {
          id: "c1",
          name: "compile_latex",
          arguments: {},
          status: "completed",
          summary: "mcp.easy-latex.compile_latex",
          compile: {
            success: false,
            cancelled: false,
            engine: "pdflatex",
            rootDocument: "main.tex",
            duration: 200,
            errorCount: 2,
            warningCount: 0,
            attempt: 1,
            maxRetries: 10
          }
        },
        { id: "e2", name: "edit", arguments: {}, status: "completed", summary: "Edited main.tex", targetPath: "main.tex" },
        {
          id: "c2",
          name: "compile_latex",
          arguments: {},
          status: "completed",
          summary: "mcp.easy-latex.compile_latex",
          compile: {
            success: true,
            cancelled: false,
            engine: "pdflatex",
            rootDocument: "main.tex",
            duration: 180,
            errorCount: 0,
            warningCount: 0,
            attempt: 2,
            maxRetries: 10,
            pdfUrl: "easy-latex://pdf/ok"
          }
        }
      ]
    };

    expect(formatToolActivity(recoveredMessage.toolCalls![1]!)).toMatchObject({
      statusNote: "2 errors",
      isErrorNote: true
    });
    expect(buildActivityHeadline(recoveredMessage, false)).toBe("Updated main.tex and built PDF");
  });
});
