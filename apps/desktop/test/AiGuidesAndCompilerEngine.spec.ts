import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  agent as createAcpAgentApp,
  methods,
  PROTOCOL_VERSION,
  type AnyMessage,
  type Stream
} from "@agentclientprotocol/sdk";
import type { AiChatMessage, AiRunEvent, LatexEngine } from "@easy-latex/shared-types";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthManager } from "../src/ai/auth/auth-manager";
import { ContextManager } from "../src/ai/context/context-manager";
import { AgentManager } from "../src/ai/core/agent-manager";
import { describeHostPlatform, getEasyLatexGuide, listEasyLatexGuides } from "../src/ai/guides/app-guides";
import { ModelRegistry } from "../src/ai/models/model-registry";
import { PermissionManager } from "../src/ai/permissions/permission-manager";
import { AcpAgentProvider } from "../src/ai/providers/acp/acp-provider";
import {
  classifyNativeToolKind,
  describeNativeToolCall,
  executeNativeWorkspaceTool,
  getBuiltinToolDefinitions
} from "../src/ai/providers/native/workspace-tools";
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
import { buildActivityHeadline, formatToolActivity, formatToolCallSummary } from "../src/renderer/features/ai/aiActivityPresentation";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createInMemoryStreamPair(): { clientStream: Stream; agentStream: Stream } {
  const c2a = new TransformStream<AnyMessage, AnyMessage>();
  const a2c = new TransformStream<AnyMessage, AnyMessage>();
  return {
    clientStream: { writable: c2a.writable, readable: a2c.readable },
    agentStream: { writable: a2c.writable, readable: c2a.readable }
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
});

describe("Easy LaTeX OS guides & compiler engine control", () => {
  it("exposes both macOS and Windows/Linux guides with accurate OS-specific menus and section filtering", () => {
    const guides = listEasyLatexGuides();
    expect(guides.map((g) => g.id)).toEqual(["macos", "windows-linux"]);
    expect(guides[0]!.sections.length).toBeGreaterThanOrEqual(5);
    expect(guides[1]!.sections.length).toBeGreaterThanOrEqual(5);

    expect(describeHostPlatform("darwin")).toEqual({ hostOs: "macOS", guidePlatform: "macos" });
    expect(describeHostPlatform("win32")).toEqual({ hostOs: "Windows", guidePlatform: "windows-linux" });
    expect(describeHostPlatform("linux")).toEqual({ hostOs: "Linux", guidePlatform: "windows-linux" });

    const mac = getEasyLatexGuide({ hostPlatform: "darwin" });
    expect(mac.guidePlatform).toBe("macos");
    expect(mac.currentHostOs).toBe("macOS");
    expect(mac.content).toContain("File");
    expect(mac.content).toContain("LaTeX Engine");
    expect(mac.content).toContain("Recompile");
    expect(mac.content).toContain("Auto Compile");
    expect(mac.content).toContain("⌘R");
    expect(mac.content).toContain("XeLaTeX");
    expect(mac.content).toContain("LuaLaTeX");

    const win = getEasyLatexGuide({ hostPlatform: "win32" });
    expect(win.guidePlatform).toBe("windows-linux");
    expect(win.currentHostOs).toBe("Windows");
    expect(win.content).toContain("Edit");
    expect(win.content).toContain("LaTeX engine");
    expect(win.content).toContain("Recompile");
    expect(win.content).toContain("Auto Compile");
    expect(win.content).toContain("Ctrl+S");

    const filtered = getEasyLatexGuide({ platform: "macos", section: "shortcuts" });
    expect(filtered.matchedSections).toBeDefined();
    expect(filtered.matchedSections?.[0]).toMatch(/shortcuts/i);
    expect(filtered.content).toContain("⌘ + Option + J");

    // Unknown section keyword gracefully returns the full guide instead of empty text.
    const fallback = getEasyLatexGuide({ platform: "windows-linux", section: "nonexistenttopic123" });
    expect(fallback.matchedSections).toBeUndefined();
    expect(fallback.content).toContain("Easy LaTeX User Guide — Windows & Linux");
  });

  it("injects Host platform and guide/engine instructions in ContextManager", () => {
    const contextManager = new ContextManager();
    const macPrompt = contextManager.preparePromptContext({
      cwd: "/tmp/paper",
      permissionMode: "agent",
      hasMcpTools: true,
      agentSupportsSystemPrompt: true,
      isFirstTurnInProviderSession: true,
      hostPlatform: "darwin",
      context: {
        workspaceScope: "/tmp/paper",
        projectName: "Paper",
        rootDocument: "main.tex",
        compilerEngine: "pdflatex",
        autoCompile: true
      }
    });

    expect(macPrompt.systemInstructions).toContain("get_easy_latex_guide");
    expect(macPrompt.systemInstructions).toContain("set_compiler_engine");
    expect(macPrompt.systemInstructions).toContain("set_auto_compile");
    expect(macPrompt.turnContextPrefix).toContain('Host platform: macOS (Easy LaTeX user guide: "macos")');
    expect(macPrompt.turnContextPrefix).toContain("LaTeX compiler engine: pdflatex");
    expect(macPrompt.turnContextPrefix).toContain("Auto Compile: On");

    const winPrompt = contextManager.preparePromptContext({
      cwd: "/tmp/paper",
      permissionMode: "ask",
      hasMcpTools: true,
      agentSupportsSystemPrompt: true,
      isFirstTurnInProviderSession: true,
      hostPlatform: "win32"
    });
    expect(winPrompt.turnContextPrefix).toContain('Host platform: Windows (Easy LaTeX user guide: "windows-linux")');
    expect(winPrompt.turnContextPrefix).toContain("get_easy_latex_guide");
    expect(winPrompt.turnContextPrefix).toContain("set_compiler_engine");
    expect(winPrompt.turnContextPrefix).toContain("set_auto_compile");
  });

  it("enforces PermissionManager rules for get_easy_latex_guide and set_compiler_engine across modes", () => {
    const permissions = new PermissionManager();
    const options = [
      { optionId: "allow", name: "Allow", kind: "allow_once" as const },
      { optionId: "deny", name: "Deny", kind: "reject_once" as const }
    ];

    // Ask Mode: read-only guide tool is allowed even when ACP reports toolKind: "other" or undefined.
    expect(
      permissions.evaluateToolPermission({
        agentId: "codex",
        mode: "ask",
        workspaceRoot: "/tmp/ws",
        toolName: "mcp.easy-latex.get_easy_latex_guide",
        toolKind: "other",
        targetPaths: [],
        options,
        approvalPolicy: "auto-safe"
      }).decision
    ).toBe("allow");

    // Ask Mode: set_compiler_engine and set_auto_compile are strictly denied.
    expect(
      permissions.evaluateToolPermission({
        agentId: "codex",
        mode: "ask",
        workspaceRoot: "/tmp/ws",
        toolName: "mcp.easy-latex.set_compiler_engine",
        toolKind: "other",
        targetPaths: [],
        options,
        approvalPolicy: "auto-safe"
      }).decision
    ).toBe("deny");
    expect(
      permissions.evaluateToolPermission({
        agentId: "codex",
        mode: "ask",
        workspaceRoot: "/tmp/ws",
        toolName: "mcp.easy-latex.set_auto_compile",
        toolKind: "other",
        targetPaths: [],
        options,
        approvalPolicy: "auto-safe"
      }).decision
    ).toBe("deny");

    // Agent Mode (auto-safe): guide reading, compiler switching, and toggling Auto Compile are auto-allowed.
    expect(
      permissions.evaluateToolPermission({
        agentId: "codex",
        mode: "agent",
        workspaceRoot: "/tmp/ws",
        toolName: "mcp.easy-latex.set_compiler_engine",
        toolKind: "other",
        targetPaths: [],
        options,
        approvalPolicy: "auto-safe"
      }).decision
    ).toBe("allow");
    expect(
      permissions.evaluateToolPermission({
        agentId: "codex",
        mode: "agent",
        workspaceRoot: "/tmp/ws",
        toolName: "mcp.easy-latex.set_auto_compile",
        toolKind: "other",
        targetPaths: [],
        options,
        approvalPolicy: "auto-safe"
      }).decision
    ).toBe("allow");

    // Agent Mode (ask-every-edit): reading the guide stays allowed, changing compiler settings asks user.
    expect(
      permissions.evaluateToolPermission({
        agentId: "codex",
        mode: "agent",
        workspaceRoot: "/tmp/ws",
        toolName: "mcp.easy-latex.get_easy_latex_guide",
        toolKind: "other",
        targetPaths: [],
        options,
        approvalPolicy: "ask-every-edit"
      }).decision
    ).toBe("allow");
    expect(
      permissions.evaluateToolPermission({
        agentId: "codex",
        mode: "agent",
        workspaceRoot: "/tmp/ws",
        toolName: "mcp.easy-latex.set_compiler_engine",
        toolKind: "edit",
        targetPaths: [],
        options,
        approvalPolicy: "ask-every-edit"
      }).decision
    ).toBe("ask-user");
    expect(
      permissions.evaluateToolPermission({
        agentId: "codex",
        mode: "agent",
        workspaceRoot: "/tmp/ws",
        toolName: "mcp.easy-latex.set_auto_compile",
        toolKind: "edit",
        targetPaths: [],
        options,
        approvalPolicy: "ask-every-edit"
      }).decision
    ).toBe("ask-user");
  });

  it("supports get_easy_latex_guide, get_compiler_configuration, set_compiler_engine, and set_auto_compile in Built-in native tools", async () => {
    const workspaceDir = await makeTempDir("easy-latex-builtin-tools-");

    const askTools = getBuiltinToolDefinitions("ask", true, true).map((t) => t.name);
    expect(askTools).toContain("get_easy_latex_guide");
    expect(askTools).toContain("get_compiler_configuration");
    expect(askTools).not.toContain("set_compiler_engine");
    expect(askTools).not.toContain("set_auto_compile");

    const agentTools = getBuiltinToolDefinitions("agent", true, true).map((t) => t.name);
    expect(agentTools).toContain("get_easy_latex_guide");
    expect(agentTools).toContain("set_compiler_engine");
    expect(agentTools).toContain("set_auto_compile");

    expect(classifyNativeToolKind("get_easy_latex_guide")).toBe("read");
    expect(classifyNativeToolKind("set_compiler_engine")).toBe("edit");
    expect(classifyNativeToolKind("set_auto_compile")).toBe("edit");
    expect(describeNativeToolCall("set_compiler_engine", { engine: "xelatex" }).summary).toBe("Switch compiler to XeLaTeX");
    expect(describeNativeToolCall("set_auto_compile", { enabled: true }).summary).toBe("Enable Auto Compile");
    expect(describeNativeToolCall("set_auto_compile", { enabled: false }).summary).toBe("Disable Auto Compile");

    let activeEngine: LatexEngine = "pdflatex";
    let autoCompile = false;
    const hooks = {
      hostPlatform: "darwin" as NodeJS.Platform,
      getCompilerConfig: () => Promise.resolve({ engine: activeEngine, autoCompile, rootDocument: "main.tex" }),
      setProjectConfig: (patch: { compilerEngine?: LatexEngine | undefined; autoCompile?: boolean | undefined }) => {
        if (patch.compilerEngine) activeEngine = patch.compilerEngine;
        if (typeof patch.autoCompile === "boolean") autoCompile = patch.autoCompile;
        return Promise.resolve();
      }
    };

    const guideExec = await executeNativeWorkspaceTool(workspaceDir, "get_easy_latex_guide", {}, hooks);
    expect(guideExec.isError).toBeFalsy();
    expect(guideExec.output).toContain("Easy LaTeX User Guide — macOS");

    const switchExec = await executeNativeWorkspaceTool(
      workspaceDir,
      "set_compiler_engine",
      { engine: "xelatex", reason: "Vietnamese document with fontspec" },
      hooks
    );
    expect(switchExec.isError).toBeFalsy();
    expect(activeEngine).toBe("xelatex");
    expect(switchExec.summary).toBe("Switched compiler to XeLaTeX");

    const autoExec = await executeNativeWorkspaceTool(
      workspaceDir,
      "set_auto_compile",
      { enabled: true, reason: "User requested Auto Compile" },
      hooks
    );
    expect(autoExec.isError).toBeFalsy();
    expect(autoCompile).toBe(true);
    expect(autoExec.summary).toBe("Enabled Auto Compile");

    const configExec = await executeNativeWorkspaceTool(workspaceDir, "get_compiler_configuration", {}, hooks);
    expect(configExec.isError).toBeFalsy();
    expect(JSON.parse(configExec.output)).toMatchObject({
      engine: "xelatex",
      engineLabel: "XeLaTeX",
      autoCompile: true,
      rootDocument: "main.tex"
    });
  });

  it("snapshots and reverts compilerEngine changes in CheckpointService even when no files were edited", async () => {
    const workDir = await makeTempDir("easy-latex-cp-engine-ws-");
    const dataDir = await makeTempDir("easy-latex-cp-engine-data-");
    await writeFile(path.join(workDir, "main.tex"), "\\documentclass{article}\\begin{document}Hi\\end{document}\n", "utf8");

    const settings = new SettingsManager(path.join(dataDir, "settings.json"), dataDir);
    await settings.load();
    expect(await settings.get("compilerEngine")).toBe("pdflatex");

    const checkpoints = new CheckpointService(undefined, {
      getCompilerEngine: () => settings.get("compilerEngine"),
      setCompilerEngine: async (engine) => {
        await settings.set("compilerEngine", engine);
      }
    });

    const handle = await checkpoints.beginTurn({
      turnId: "turn-engine-switch-01",
      workspaceRoot: workDir,
      conversationId: "conv-1",
      messageId: "msg-1",
      agentId: "codex"
    });

    await settings.set("compilerEngine", "xelatex");
    const finalized = await handle.finalize();
    expect(finalized.checkpoint).not.toBeNull();
    expect(finalized.checkpoint?.changes).toHaveLength(0);
    expect(finalized.checkpoint?.configChanged).toBe(true);

    const rolledBack = await checkpoints.revertTurn(workDir, "turn-engine-switch-01");
    expect(rolledBack.compilerEngine).toBe("pdflatex");
    expect(await settings.get("compilerEngine")).toBe("pdflatex");
  });

  it("recovers from a fontspec engine mismatch in AgentManager by switching compilerEngine via MCP set_compiler_engine", async () => {
    const workDir = await makeTempDir("easy-latex-engine-repair-ws-");
    const dataDir = await makeTempDir("easy-latex-engine-repair-data-");
    const mainTexPath = path.join(workDir, "main.tex");
    await writeFile(
      mainTexPath,
      "\\documentclass{article}\n\\usepackage{fontspec}\n\\begin{document}\nXin chào\n\\end{document}\n",
      "utf8"
    );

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
    const checkpoints = new CheckpointService(db, {
      getCompilerEngine: () => settings.get("compilerEngine"),
      setCompilerEngine: async (engine) => {
        await settings.set("compilerEngine", engine);
      }
    });

    const compileSpy = vi.fn<CompilerBackend["compile"]>(async (req: CompilerRequest) => {
      await mkdir(req.outputDirectory, { recursive: true });
      const pdfPath = path.join(req.outputDirectory, "main.pdf");
      if (req.engine === "pdflatex") {
        return {
          success: false,
          cancelled: false,
          exitCode: 1,
          duration: 90,
          log: '! Fatal Package fontspec Error: The fontspec package requires either XeTeX or LuaTeX.\n./main.tex:2: Fatal fontspec error.',
          errors: [
            {
              severity: "error",
              message: "Fatal Package fontspec Error: The fontspec package requires either XeTeX or LuaTeX.",
              file: "main.tex",
              line: 2
            }
          ],
          warnings: []
        };
      }
      await writeFile(pdfPath, "%PDF-1.7 unicode");
      return {
        success: true,
        cancelled: false,
        exitCode: 0,
        duration: 110,
        log: "xelatex ok",
        pdfPath,
        errors: [],
        warnings: []
      };
    });

    const compiler = new CompileManager({ compile: compileSpy, cancel: vi.fn() }, project, files, settings, artifacts);
    const permissions = new PermissionManager();
    const mcp = new EasyLatexMcpServer({
      files,
      project,
      settings,
      compiler,
      editorState,
      hostPlatform: "darwin",
      getPermissionMode: () => permissions.getMode()
    });
    await mcp.start();

    const mcpHolder: { client: McpClient | null } = { client: null };
    let promptTurns = 0;

    const codexStub = createAcpAgentApp({ name: "codex-engine-stub" })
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
        return { sessionId: "codex-engine-s1", configOptions: [] };
      })
      .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
        promptTurns += 1;
        if (promptTurns === 1) {
          // Turn 1: agent compiles under default pdflatex -> fails due to fontspec!
          await mcpHolder.client!.callTool({ name: "compile_latex", arguments: {} });
          await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Compilation failed on pdfLaTeX." } }
          });
          return { stopReason: "end_turn" };
        }
        // Repair pass: agent switches engine to xelatex WITHOUT modifying main.tex and stops -> host verifies with xelatex!
        await mcpHolder.client!.callTool({
          name: "set_compiler_engine",
          arguments: { engine: "xelatex", reason: "Document uses fontspec" }
        });
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Switched compiler to XeLaTeX." } }
        });
        return { stopReason: "end_turn" };
      });

    const registry = createDefaultAgentRegistry();
    const runtime = new RuntimeManager({ managedRuntimesDir: path.join(dataDir, "runtimes"), database: db });
    const manager = new AgentManager({
      registry,
      runtime,
      auth: new AuthManager({ registry, credentials, openExternalUrl: () => Promise.resolve() }),
      sessions: new SessionManager(db),
      models: new ModelRegistry(db),
      context: new ContextManager(),
      permissions,
      database: db,
      checkpoints,
      mcpProvider: mcp,
      compiler: {
        build: (opts) => compiler.build(opts),
        cancel: () => compiler.cancel(),
        getLastResult: () => compiler.getLastResult(),
        getEngine: () => settings.get("compilerEngine"),
        subscribeResult: (listener) => compiler.subscribeResult(listener),
        canCompile: () => Boolean(project.current()?.project.rootDocument)
      },
      getWorkspaceRoot: () => files.getWorkspaceRoot(),
      providerFactory: (def) =>
        new AcpAgentProvider({
          definition: def,
          runtimeManager: runtime,
          permissions,
          getDefaultCwd: () => files.getWorkspaceRoot(),
          customStreamFactory: () => {
            const pair = createInMemoryStreamPair();
            codexStub.connect(pair.agentStream);
            return Promise.resolve(pair.clientStream);
          }
        })
    });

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

    const conv = await manager.createSession(files.getWorkspaceRoot());
    await manager.sendMessage({
      scope: files.getWorkspaceRoot(),
      sessionId: conv.id,
      agentId: "codex",
      mode: "agent",
      prompt: "Compile this document"
    });

    const done = await donePromise;
    expect(promptTurns).toBe(2);
    expect(await settings.get("compilerEngine")).toBe("xelatex");
    expect(compileSpy).toHaveBeenCalledTimes(2);
    expect(compileSpy.mock.calls[0]?.[0].engine).toBe("pdflatex");
    expect(compileSpy.mock.calls[1]?.[0].engine).toBe("xelatex");
    expect(done.message.compileSummary?.success).toBe(true);
    expect(done.message.compileSummary?.engine).toBe("xelatex");
    expect(done.message.checkpoint?.configChanged).toBe(true);

    await mcpHolder.client?.close().catch(() => undefined);
    await manager.dispose();
    await mcp.stop();
    await watcher.close();
    db.close();
  });

  it("formats friendly UI activity labels for get_easy_latex_guide and set_compiler_engine", () => {
    const guideTool = {
      id: "t1",
      name: "mcp.easy-latex.get_easy_latex_guide",
      arguments: { platform: "auto" },
      status: "completed" as const,
      summary: "mcp.easy-latex.get_easy_latex_guide"
    };
    expect(formatToolActivity(guideTool)).toMatchObject({ verb: "Read", subject: "Easy LaTeX guide" });
    expect(formatToolCallSummary(guideTool)).toBe("Read Easy LaTeX guide");

    const engineTool = {
      id: "t2",
      name: "mcp.easy-latex.set_compiler_engine",
      arguments: { engine: "xelatex" },
      status: "completed" as const,
      summary: "mcp.easy-latex.set_compiler_engine"
    };
    expect(formatToolActivity(engineTool)).toMatchObject({ verb: "Switched", subject: "compiler to XeLaTeX" });
    expect(formatToolCallSummary(engineTool)).toBe("Switched compiler to XeLaTeX");

    const autoOnTool = {
      id: "t3",
      name: "mcp.easy-latex.set_auto_compile",
      arguments: { enabled: true },
      status: "completed" as const,
      summary: "mcp.easy-latex.set_auto_compile"
    };
    expect(formatToolActivity(autoOnTool)).toMatchObject({ verb: "Enabled", subject: "Auto Compile" });
    expect(formatToolCallSummary(autoOnTool)).toBe("Enabled Auto Compile");

    const autoOffTool = {
      id: "t4",
      name: "mcp.easy-latex.set_auto_compile",
      arguments: { enabled: false },
      status: "running" as const,
      summary: "mcp.easy-latex.set_auto_compile"
    };
    expect(formatToolActivity(autoOffTool)).toMatchObject({ verb: "Disabling", subject: "Auto Compile" });

    const multiToolMsg: AiChatMessage = {
      id: "m1",
      role: "assistant",
      content: "Switched to XeLaTeX.",
      createdAt: new Date().toISOString(),
      status: "completed",
      toolCalls: [guideTool, engineTool]
    };
    expect(buildActivityHeadline(multiToolMsg, false)).toBe("Switched compiler to XeLaTeX");
  });
});
