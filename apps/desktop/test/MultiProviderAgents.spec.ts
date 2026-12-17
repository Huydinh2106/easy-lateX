import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";
import {
  agent as createAcpAgentApp,
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type AnyMessage,
  type Stream
} from "@agentclientprotocol/sdk";
import type { AiRunEvent } from "@easy-latex/shared-types";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthManager } from "../src/ai/auth/auth-manager";
import { ContextManager } from "../src/ai/context/context-manager";
import { AgentManager } from "../src/ai/core/agent-manager";
import { ModelRegistry } from "../src/ai/models/model-registry";
import { PermissionManager } from "../src/ai/permissions/permission-manager";
import {
  buildBuiltinQuotaSummary,
  parseAntigravityUsagePayload,
  parseCodexRateLimitsPayload,
  QuotaService
} from "../src/ai/quota/quota-service";
import { AcpAgentProvider } from "../src/ai/providers/acp/acp-provider";
import { createDefaultAgentRegistry } from "../src/ai/registry/default-registry";
import {
  resolveBundledCodexBinary,
  resolveManifestStandaloneTarget,
  resolveStandaloneReleaseAsset,
  RuntimeManager
} from "../src/ai/runtime/runtime-manager";
import { createStdioAcpTransport } from "../src/ai/providers/acp/acp-transport";
import { SessionManager } from "../src/ai/sessions/session-manager";
import { removeRetiredBuiltinAiData } from "../src/main/bootstrap/retire-builtin-ai-sources";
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

const runFile = promisify(execFile);

async function createVersionFixture(destination: string): Promise<string> {
  if (process.platform === "win32") {
    // Windows needs a real executable. Its built-in tar also supports --version.
    const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    await copyFile(tar, destination);
    const { stdout } = await runFile(tar, ["--version"], { windowsHide: true });
    return stdout.trim().split(/\r?\n/)[0]!.trim();
  }
  // Use a different version from the registry so a failed probe cannot pass via fallback.
  await writeFile(destination, '#!/bin/sh\n[ "$1" = "--version" ] && echo 9.8.7\n', { mode: 0o755 });
  return "9.8.7";
}

async function createFixtureArchive(archive: string, directory: string, files: string[]): Promise<void> {
  if (archive.endsWith(".zip") && process.platform === "darwin") {
    await runFile("/usr/bin/ditto", ["-c", "-k", directory, archive]);
    return;
  }
  const flags = archive.endsWith(".zip") ? "-acf" : "-czf";
  await runFile(process.platform === "win32" ? "tar.exe" : "tar", [flags, archive, "-C", directory, ...files], {
    windowsHide: true
  });
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
});

describe("Multi-provider ACP architecture (Codex, Claude, Antigravity)", () => {
  it("removes retired built-in sources and credentials from saved data while preserving ACP settings and chat history", async () => {
    const appDataDir = await makeTempDir("easy-latex-ai-upgrade-");
    const dbPath = path.join(appDataDir, "easy-latex.sqlite");
    const db = new DatabaseService(dbPath);
    const updatedAt = new Date().toISOString();
    const preferences = {
      activeAgentId: "builtin",
      approvalPolicy: "ask-every-edit",
      autoCompile: false,
      maxCompileRetries: 2
    };
    db.setSetting("ai.preferences", {
      ...preferences,
      builtinSource: "ollama",
      ollamaBaseUrl: "http://localhost:11434",
      ollamaModel: "local-model",
      byokBaseUrl: "https://custom-provider.test",
      byokModel: "custom-model"
    });
    db.upsertModelPreference({
      agentId: "builtin",
      modelId: "byok-gemini",
      cachedModelsJson: '{"models":[{"id":"byok-gemini"}]}',
      updatedAt
    });
    db.upsertModelPreference({ agentId: "codex", modelId: "codex-model", updatedAt });
    db.upsertConversation({
      id: "conversation",
      workspaceScope: appDataDir,
      title: "Existing conversation",
      activeAgentId: "builtin",
      activeModelId: "byok-openai",
      createdAt: updatedAt,
      updatedAt
    });
    db.replaceMessages("conversation", [{
      id: "message",
      conversationId: "conversation",
      seq: 0,
      role: "assistant",
      content: "Existing reply",
      agentId: "builtin",
      modelId: "byok-openai",
      createdAt: updatedAt
    }]);
    db.upsertProviderSession({
      conversationId: "conversation",
      agentId: "builtin",
      providerSessionId: "retired-session",
      cwd: appDataDir,
      modelId: "byok-openai",
      updatedAt
    });
    db.close();

    // Mark the saved rows as predating the migration.
    const sqlite = new DatabaseSync(dbPath);
    sqlite.exec("DELETE FROM schema_migrations WHERE version = 2");
    sqlite.close();
    const upgraded = new DatabaseService(dbPath);
    try {
      expect(upgraded.getSetting("ai.preferences")).toEqual(preferences);
      expect(upgraded.getModelPreference("builtin")).toBeNull();
      expect(upgraded.getModelPreference("codex")?.modelId).toBe("codex-model");
      expect(upgraded.getConversation("conversation")?.activeModelId).toBe("gateway");
      expect(upgraded.getProviderSession("conversation", "builtin")).toBeNull();
      expect(upgraded.listMessages("conversation")[0]).toMatchObject({
        content: "Existing reply",
        modelId: "byok-openai"
      });
    } finally {
      upgraded.close();
    }

    const vaultPath = path.join(appDataDir, "credentials.enc.json");
    const encryption = {
      available: () => true,
      encrypt: (value: string) => Buffer.from(value, "utf8"),
      decrypt: (value: Buffer) => value.toString("utf8")
    };
    const credentials = new CredentialService(vaultPath, encryption);
    const configPath = path.join(appDataDir, "ai-config.json");
    const secretsPath = path.join(appDataDir, "ai-secrets.json");
    await Promise.all([
      credentials.setSecret("ai-agent-api-key", "builtin", "legacy-test-key"),
      credentials.setSecret("ai-agent-api-key", "codex", "codex-test-key"),
      writeFile(configPath, JSON.stringify({ providerSource: "ollama", ollamaModel: "local-model", autoCompile: false })),
      writeFile(secretsPath, "legacy encrypted payload")
    ]);
    const auth = new AuthManager({
      registry: createDefaultAgentRegistry(),
      credentials,
      openExternalUrl: () => Promise.resolve()
    });
    await removeRetiredBuiltinAiData(appDataDir, auth);
    await removeRetiredBuiltinAiData(appDataDir, auth);

    const reloaded = new CredentialService(vaultPath, encryption);
    expect(await reloaded.getSecret("ai-agent-api-key", "builtin")).toBeNull();
    expect(await reloaded.getSecret("ai-agent-api-key", "codex")).toBe("codex-test-key");
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ autoCompile: false });
    await expect(readFile(secretsPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("switches seamlessly between Codex, Claude, and Antigravity within one UnifiedConversation without reusing foreign session IDs", async () => {
    const workDir = await makeTempDir("easy-latex-multi-ws-");
    const appDataDir = await makeTempDir("easy-latex-multi-data-");

    const db = new DatabaseService(path.join(appDataDir, "easy-latex.sqlite"));
    const credentials = new CredentialService(path.join(appDataDir, "creds.enc"), {
      available: () => true,
      encrypt: (v) => Buffer.from(v, "utf8"),
      decrypt: (b) => b.toString("utf8")
    });
    const registry = createDefaultAgentRegistry();
    const runtime = new RuntimeManager({ managedRuntimesDir: path.join(appDataDir, "runtimes"), database: db });
    const permissions = new PermissionManager();
    const auth = new AuthManager({ registry, credentials, openExternalUrl: () => Promise.resolve() });
    const sessions = new SessionManager(db);
    const models = new ModelRegistry(db);
    const context = new ContextManager();

    const promptsByAgent = new Map<string, { sessionId: string; text: string }[]>();

    const makeStubAgent = (agentName: string, sessionPrefix: string) =>
      createAcpAgentApp({ name: agentName })
        .onRequest(methods.agent.initialize, () => ({
          protocolVersion: PROTOCOL_VERSION,
          agentInfo: { name: agentName, version: "1.0.0" },
          agentCapabilities: { loadSession: false, mcpCapabilities: { http: true } },
          authMethods: []
        }))
        .onRequest(methods.agent.session.new, () => ({
          sessionId: `${sessionPrefix}-${Math.random().toString(36).slice(2, 8)}`,
          configOptions: []
        }))
        .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
          const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join("\n");
          const list = promptsByAgent.get(agentName) ?? [];
          list.push({ sessionId: params.sessionId, text });
          promptsByAgent.set(agentName, list);

          await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: `Reply from ${agentName}` }
            }
          });
          return { stopReason: "end_turn" };
        });

    const codexApp = makeStubAgent("codex", "codex-s");
    const claudeApp = makeStubAgent("claude", "claude-s");
    const agyApp = makeStubAgent("antigravity", "agy-s");

    const manager = new AgentManager({
      registry,
      runtime,
      auth,
      sessions,
      models,
      context,
      permissions,
      database: db,
      getWorkspaceRoot: () => workDir,
      providerFactory: (def) =>
        new AcpAgentProvider({
          definition: def,
          runtimeManager: runtime,
          permissions,
          getDefaultCwd: () => workDir,
          customStreamFactory: () => {
            const pair = createInMemoryStreamPair();
            const app = def.id === "codex" ? codexApp : def.id === "claude" ? claudeApp : agyApp;
            app.connect(pair.agentStream);
            return Promise.resolve(pair.clientStream);
          }
        })
    });

    const waitForNextTurn = () =>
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

    const conv = await manager.createSession(workDir);

    // Turn 1 with Codex
    let done = waitForNextTurn();
    await manager.sendMessage({ scope: workDir, sessionId: conv.id, agentId: "codex", prompt: "Draft abstract" });
    await done;

    // Turn 2 switches to Claude within the SAME conversation
    done = waitForNextTurn();
    await manager.sendMessage({ scope: workDir, sessionId: conv.id, agentId: "claude", prompt: "Refine clarity" });
    await done;

    // Turn 3 switches to Antigravity within the SAME conversation
    done = waitForNextTurn();
    await manager.sendMessage({ scope: workDir, sessionId: conv.id, agentId: "antigravity", prompt: "Check equations" });
    await done;

    const codexBinding = sessions.getProviderSession(conv.id, "codex");
    const claudeBinding = sessions.getProviderSession(conv.id, "claude");
    const agyBinding = sessions.getProviderSession(conv.id, "antigravity");

    expect(codexBinding?.providerSessionId).toMatch(/^codex-s-/);
    expect(claudeBinding?.providerSessionId).toMatch(/^claude-s-/);
    expect(agyBinding?.providerSessionId).toMatch(/^agy-s-/);
    expect(new Set([
      codexBinding?.providerSessionId,
      claudeBinding?.providerSessionId,
      agyBinding?.providerSessionId
    ]).size).toBe(3);

    // Claude and Antigravity received compact visible handoff history from earlier turns
    expect(promptsByAgent.get("claude")?.[0]?.text).toContain("Draft abstract");
    expect(promptsByAgent.get("claude")?.[0]?.text).toContain("Reply from codex");
    expect(promptsByAgent.get("antigravity")?.[0]?.text).toContain("Refine clarity");

    // Full conversation has all 6 messages cleanly persisted in SQLite
    const reloaded = await manager.getSession(workDir, conv.id);
    expect(reloaded?.messages).toHaveLength(6);

    await manager.dispose();
    db.close();
  });

  it("enforces licensing consent, Anthropic API-key-only auth policy, Antigravity capability fidelity, and non-destructive legacy JSON migration", async () => {
    const workDir = await makeTempDir("easy-latex-policy-ws-");
    const appDataDir = await makeTempDir("easy-latex-policy-data-");

    // Seed a legacy JSON session in .easy-latex/agent/sessions/
    const legacyDir = path.join(workDir, ".easy-latex", "agent", "sessions");
    await mkdir(legacyDir, { recursive: true });
    await writeFile(
      path.join(legacyDir, "11111111-1111-4111-8111-111111111111.json"),
      JSON.stringify({
        id: "11111111-1111-4111-8111-111111111111",
        title: "Legacy Thesis Chat",
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T01:00:00.000Z",
        messages: [
          { id: "m1", role: "user", content: "Old message", createdAt: "2026-11-01T00:00:00.000Z", status: "completed" }
        ]
      }),
      "utf8"
    );

    const db = new DatabaseService(path.join(appDataDir, "easy-latex.sqlite"));
    const credentials = new CredentialService(path.join(appDataDir, "creds.enc"), {
      available: () => true,
      encrypt: (v) => Buffer.from(v, "utf8"),
      decrypt: (b) => b.toString("utf8")
    });
    const registry = createDefaultAgentRegistry();
    const runtime = new RuntimeManager({ managedRuntimesDir: path.join(appDataDir, "runtimes"), database: db });
    const permissions = new PermissionManager();
    const auth = new AuthManager({ registry, credentials, openExternalUrl: () => Promise.resolve() });
    const sessions = new SessionManager(db);
    const models = new ModelRegistry(db);
    const context = new ContextManager();

    const manager = new AgentManager({
      registry,
      runtime,
      auth,
      sessions,
      models,
      context,
      permissions,
      database: db,
      getWorkspaceRoot: () => workDir
    });

    // 1. Legacy JSON session is auto-migrated into SQLite without data loss
    const listed = await manager.listSessions(workDir);
    expect(listed.some((s) => s.title === "Legacy Thesis Chat")).toBe(true);

    // 2. Runtime installation requires explicit user consent
    await expect(manager.installRuntime("claude", false)).rejects.toThrow(/explicit user permission/i);

    // 3. Antigravity requires explicit user consent before installing and does NOT expose unsupported Full Access mode
    await expect(manager.installRuntime("antigravity", false)).rejects.toThrow(/explicit user permission/i);
    await expect(
      manager.setPermissionMode("full-access", { agentId: "antigravity", fullAccessAcknowledged: true })
    ).rejects.toThrow(/does not support Full Access/i);

    // 4. Claude uses API key stored securely in CredentialService; raw key never returned in status
    const claudeStatus = await manager.setApiKey("claude", "sk-ant-test-secret-value-1234567890");
    expect(claudeStatus.hasApiKey).toBe(true);
    expect(JSON.stringify(claudeStatus)).not.toContain("sk-ant-test-secret");
    expect(await auth.getApiKeyForRuntime("claude")).toBe("sk-ant-test-secret-value-1234567890");

    // 5. Built-in Easy LaTeX AI + 3 ACP agent definitions report clear licensing metadata
    const agents = await manager.listAgents();
    expect(agents.map((a) => a.id)).toEqual(["builtin", "codex", "claude", "antigravity"]);
    expect(agents.find((a) => a.id === "builtin")?.protocol).toBe("native");
    expect(agents.find((a) => a.id === "builtin")?.runtime.installed).toBe(true);
    expect(agents.find((a) => a.id === "builtin")?.runtime.redistributionAllowed).toBe(true);
    expect(agents.find((a) => a.id === "builtin")?.auth.state).toBe("authenticated");
    expect(agents.find((a) => a.id === "codex")?.runtime.redistributionAllowed).toBe(true);
    expect(agents.find((a) => a.id === "claude")?.runtime.redistributionAllowed).toBe(false);
    expect(agents.find((a) => a.id === "antigravity")?.runtime.redistributionAllowed).toBe(false);

    await manager.dispose();
    db.close();
  });

  it("prepares full-folder workspace context with directory resource links and permits safe multi-file directory tools", () => {
    const context = new ContextManager();
    const prepared = context.preparePromptContext({
      cwd: "/projects/thesis",
      permissionMode: "agent",
      hasMcpTools: true,
      agentSupportsSystemPrompt: true,
      isFirstTurnInProviderSession: true,
      context: {
        workspaceScope: "/projects/thesis",
        projectName: "MyThesis",
        rootDocument: "main.tex",
        activeFilePath: "main.tex",
        projectDirectories: ["chapters", "figures"],
        projectFiles: ["main.tex", "chapters/ch1.tex", "refs.bib"],
        attachedFiles: [
          { path: "chapters", kind: "directory" },
          { path: "refs.bib", kind: "file" }
        ]
      },
      attachments: [
        {
          id: "img-1",
          name: "equation.png",
          mimeType: "image/png",
          kind: "image",
          size: 128,
          dataBase64: "iVBORw0KGgo="
        },
        {
          id: "file-1",
          name: "data.csv",
          mimeType: "text/csv",
          kind: "file",
          size: 42,
          textContent: "x,y\n1,2\n"
        }
      ]
    });

    expect(prepared.systemInstructions).toMatch(/Automatic intent detection/i);
    expect(prepared.systemInstructions).toMatch(/NEVER ask the user to tag/i);
    expect(prepared.systemInstructions).toMatch(/ENTIRE project directory/i);
    expect(prepared.turnContextPrefix).toContain("Workspace scope: Entire project directory (/projects/thesis)");
    expect(prepared.turnContextPrefix).toContain("Project folders: chapters/, figures/");
    expect(prepared.turnContextPrefix).toContain("Project files: main.tex, chapters/ch1.tex, refs.bib");
    expect(prepared.turnContextPrefix).toContain("<referenced_project_folders>");
    expect(prepared.turnContextPrefix).toContain("<attached_images>");
    expect(prepared.turnContextPrefix).toContain("equation.png");
    expect(prepared.turnContextPrefix).toContain('<uploaded_file name="data.csv" mime="text/csv">');
    expect(prepared.turnContextPrefix).toContain("x,y\n1,2");
    expect(prepared.resourceLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "chapters/", mimeType: "inode/directory" }),
        expect.objectContaining({ name: "refs.bib", mimeType: "text/plain" })
      ])
    );

    const permissions = new PermissionManager();
    const options = [
      { optionId: "allow-once", name: "Allow once", kind: "allow_once" as const },
      { optionId: "reject-once", name: "Reject once", kind: "reject_once" as const }
    ];

    // Workspace-scoped directory listing & creating files inside subfolders are allowed in Agent auto-safe mode.
    expect(
      permissions.evaluateToolPermission({
        agentId: "codex",
        mode: "agent",
        workspaceRoot: "/projects/thesis",
        toolName: "list_dir",
        toolKind: "list",
        targetPaths: ["/projects/thesis/chapters"],
        options,
        approvalPolicy: "auto-safe"
      }).decision
    ).toBe("allow");

    expect(
      permissions.evaluateToolPermission({
        agentId: "codex",
        mode: "agent",
        workspaceRoot: "/projects/thesis",
        toolName: "create_file",
        toolKind: "create",
        targetPaths: ["/projects/thesis/chapters/ch2.tex"],
        options,
        approvalPolicy: "auto-safe"
      }).decision
    ).toBe("allow");

    // Paths outside the project folder are still strictly blocked in Agent mode.
    expect(
      permissions.evaluateToolPermission({
        agentId: "codex",
        mode: "agent",
        workspaceRoot: "/projects/thesis",
        toolName: "create_file",
        toolKind: "create",
        targetPaths: ["/etc/passwd"],
        options,
        approvalPolicy: "auto-safe"
      }).decision
    ).toBe("deny");
  });

  it("runs built-in Easy LaTeX AI out of the box across the whole project folder with Free Gateway, tools, approvals, and checkpoints", async () => {
    const workDir = await mkdtemp(path.join(os.tmpdir(), "easy-latex-builtin-work-"));
    const appDataDir = await mkdtemp(path.join(os.tmpdir(), "easy-latex-builtin-data-"));
    tempDirs.push(workDir, appDataDir);

    await writeFile(path.join(workDir, "main.tex"), "\\documentclass{article}\n\\begin{document}\nIntro\n\\end{document}\n", "utf8");

    const db = new DatabaseService(path.join(appDataDir, "easy-latex.sqlite"));
    const credentials = new CredentialService(path.join(appDataDir, "creds.enc"), {
      available: () => true,
      encrypt: (v) => Buffer.from(v, "utf8"),
      decrypt: (b) => b.toString("utf8")
    });
    const checkpoints = new CheckpointService(db);
    const registry = createDefaultAgentRegistry();
    const runtime = new RuntimeManager({ managedRuntimesDir: path.join(appDataDir, "runtimes"), database: db });
    const permissions = new PermissionManager();
    const auth = new AuthManager({ registry, credentials, openExternalUrl: () => Promise.resolve() });
    const sessions = new SessionManager(db);
    const models = new ModelRegistry(db);
    const context = new ContextManager();

    const makeSseResponse = (events: unknown[]): Response => {
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const ev of events) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));
          }
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        }
      });
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" }
      });
    };

    let turnCallIndex = 0;
    const seenHeaders: Array<Record<string, string>> = [];
    const seenBodies: Array<Record<string, unknown>> = [];

    const fetchMock: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headersRecord: Record<string, string> = {};
      if (init?.headers && typeof init.headers === "object" && !Array.isArray(init.headers) && !(init.headers instanceof Headers)) {
        for (const [k, v] of Object.entries(init.headers)) {
          headersRecord[k.toLowerCase()] = String(v);
        }
      }
      seenHeaders.push(headersRecord);

      if (url === "https://api.easy-latex.test/ai/status") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              available: true,
              tier: "guest",
              guestAllowed: true,
              configuredProviders: ["Gemini 2.5 Flash", "Groq"],
              dailyLimit: 15,
              dailyUsed: 2,
              remainingDaily: 13
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );
      }

      if (url === "https://api.easy-latex.test/ai/turn") {
        const rawBody = typeof init?.body === "string" ? init.body : "{}";
        const body = JSON.parse(rawBody) as Record<string, unknown>;
        seenBodies.push(body);
        turnCallIndex += 1;

        if (turnCallIndex === 1) {
          // Step 1 of turn 1: inspect folder, create chapter file in subfolder, and patch main.tex
          return Promise.resolve(
            makeSseResponse([
              { type: "meta", provider: "Gemini", model: "gemini-2.5-flash", fallbackUsed: false, remainingDaily: 12 },
              { type: "tool-call", call: { id: "c1", name: "list_project_files", arguments: {} } },
              {
                type: "tool-call",
                call: { id: "c2", name: "create_file", arguments: { path: "chapters/ch2.tex", content: "\\section{Methods}\nDetails.\n" } }
              },
              {
                type: "tool-call",
                call: { id: "c3", name: "edit_file_patch", arguments: { path: "main.tex", oldText: "Intro", newText: "Intro\n\\input{chapters/ch2}" } }
              },
              { type: "done", stopReason: "tool_use" }
            ])
          );
        }

        if (turnCallIndex === 2) {
          // Step 2 of turn 1: finalize answer after tool results
          return Promise.resolve(
            makeSseResponse([
              { type: "meta", provider: "Gemini", model: "gemini-2.5-flash", fallbackUsed: false, remainingDaily: 12 },
              { type: "text-delta", text: "Created chapters/ch2.tex and wired it into main.tex." },
              { type: "done", stopReason: "end_turn" }
            ])
          );
        }

        if (turnCallIndex === 3) {
          // Turn 2: try deleting a file -> requires interactive user approval!
          return Promise.resolve(
            makeSseResponse([
              { type: "meta", provider: "Gemini", model: "gemini-2.5-flash", fallbackUsed: false, remainingDaily: 11 },
              { type: "tool-call", call: { id: "c4", name: "delete_path", arguments: { path: "chapters/ch2.tex" } } },
              { type: "done", stopReason: "tool_use" }
            ])
          );
        }

        return Promise.resolve(
          makeSseResponse([
            { type: "meta", provider: "Gemini", model: "gemini-2.5-flash", fallbackUsed: false, remainingDaily: 11 },
            { type: "text-delta", text: "Understood, kept chapters/ch2.tex untouched." },
            { type: "done", stopReason: "end_turn" }
          ])
        );
      }

      return Promise.resolve(new Response("Not found", { status: 404 }));
    };

    const manager = new AgentManager({
      registry,
      runtime,
      auth,
      sessions,
      models,
      context,
      permissions,
      database: db,
      checkpoints,
      getWorkspaceRoot: () => workDir,
      builtin: {
        getGatewayApiUrl: () => "https://api.easy-latex.test",
        getDeviceId: () => Promise.resolve("device-test-123"),
        fetchImpl: fetchMock
      }
    });

    // 1. Built-in Easy LaTeX AI is the default agent and immediately available via Free Gateway (zero API key)
    expect(manager.getActiveAgentId()).toBe("builtin");
    const status = await manager.status();
    expect(status.available).toBe(true);
    expect(status.tier).toBe("guest");
    expect(status.remainingDaily).toBe(13);
    expect(seenHeaders[0]?.["x-easy-latex-device"]).toBe("device-test-123");

    // 2. Full-folder ReAct turn executes tools across subfolders and records a reversible checkpoint
    const events: AiRunEvent[] = [];
    const donePromise = new Promise<AiRunEvent>((resolve) => {
      const unsub = manager.subscribe((ev) => {
        events.push(ev);
        if (ev.type === "run-completed" || ev.type === "run-error") {
          unsub();
          resolve(ev);
        }
      });
    });

    const conv = await manager.createSession(workDir);
    const { runId } = await manager.sendMessage({
      scope: workDir,
      sessionId: conv.id,
      prompt: "Create chapters/ch2.tex and include it in main.tex based on the attached formula",
      mode: "agent",
      context: { workspaceScope: workDir, projectName: "Thesis", projectFiles: ["main.tex"] },
      attachments: [
        {
          id: "att-img-1",
          name: "formula.png",
          mimeType: "image/png",
          kind: "image",
          size: 8,
          dataBase64: "iVBORw0KGgo="
        },
        {
          id: "att-file-1",
          name: "notes.txt",
          mimeType: "text/plain",
          kind: "file",
          size: 20,
          textContent: "Include theorem 2.1"
        }
      ]
    });

    const finished = await donePromise;
    expect(finished.type).toBe("run-completed");
    // Verify built-in provider forwarded vision flag, image block, and uploaded file text to /ai/turn!
    expect(seenBodies[0]?.requireVision).toBe(true);
    const firstTurnMessages = seenBodies[0]?.messages as Array<{ role: string; blocks: Array<{ type: string; mimeType?: string; dataBase64?: string; text?: string }> }>;
    const firstTurnBlocks = firstTurnMessages[0]?.blocks ?? [];
    expect(firstTurnBlocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "image", mimeType: "image/png", dataBase64: "iVBORw0KGgo=" })
      ])
    );
    expect(firstTurnBlocks.find((b) => b.type === "text")?.text).toContain("Include theorem 2.1");
    if (finished.type === "run-completed") {
      expect(finished.message.content).toContain("Created chapters/ch2.tex");
      expect(finished.remainingDaily).toBe(12);
      expect(finished.message.checkpoint?.changes.map((c) => c.path).sort()).toEqual(["chapters/ch2.tex", "main.tex"]);
    }

    expect(await readFile(path.join(workDir, "chapters/ch2.tex"), "utf8")).toContain("\\section{Methods}");
    expect(await readFile(path.join(workDir, "main.tex"), "utf8")).toContain("\\input{chapters/ch2}");

    // 3. Destructive delete_path requires interactive user approval; rejecting preserves the file!
    const doneDeleteTurn = new Promise<AiRunEvent>((resolve) => {
      const unsub = manager.subscribe((ev) => {
        if (ev.type === "approval-requested") {
          expect(ev.approval.kind).toBe("delete-path");
          expect(ev.approval.targetPath).toBe("chapters/ch2.tex");
          manager.resolveApproval({ approvalId: ev.approval.id, approved: false });
        }
        if (ev.type === "run-completed" || ev.type === "run-error") {
          unsub();
          resolve(ev);
        }
      });
    });

    await manager.sendMessage({
      scope: workDir,
      sessionId: conv.id,
      prompt: "Delete chapters/ch2.tex",
      mode: "agent"
    });
    const deleteResult = await doneDeleteTurn;
    expect(deleteResult.type).toBe("run-completed");
    expect(await readFile(path.join(workDir, "chapters/ch2.tex"), "utf8")).toContain("\\section{Methods}");

    // 4. Non-destructive checkpoint Undo restores main.tex and removes chapters/ch2.tex cleanly
    const rolledBack = await manager.revertCheckpoint(workDir, runId, conv.id);
    expect(rolledBack.restoredPaths).toContain("main.tex");
    expect(rolledBack.removedPaths).toContain("chapters/ch2.tex");
    expect(await readFile(path.join(workDir, "main.tex"), "utf8")).not.toContain("\\input{chapters/ch2}");

    const discovery = await manager.selectModel("builtin", "gateway");
    expect(discovery.models.map(model => model.id)).toEqual(["gateway"]);
    expect(discovery.currentModelId).toBe("gateway");

    for (const removedModel of ["ollama", "byok-gemini", "byok-openai"]) {
      await expect(manager.selectModel("builtin", removedModel)).rejects.toThrow("only supports Easy LaTeX Free");
    }
    const configOptions = await manager.setSessionConfigOption("builtin", "model", "ollama");
    expect(configOptions[0]?.currentValue).toBe("gateway");
    await expect(manager.updateSettings({ activeModelId: "byok-openai" })).resolves.toMatchObject({
      providerSource: "gateway",
      activeModelId: "gateway"
    });
    await expect(manager.setApiKey("builtin", "retired-provider-test-key")).rejects.toThrow(
      "does not accept API key authentication"
    );
    expect(await manager.getAuthStatus("builtin")).toMatchObject({
      state: "authenticated",
      hasApiKey: false,
      availableMethods: [{ kind: "native" }]
    });
    expect(db.getModelPreference("builtin")?.modelId).toBe("gateway");

    await manager.dispose();
    db.close();
  });

  it("switches cleanly between Ask Mode and Agent Mode across turns in the same session and strictly blocks file edits in Ask Mode", async () => {
    const workDir = await makeTempDir("easy-latex-mode-switch-ws-");
    const appDataDir = await makeTempDir("easy-latex-mode-switch-data-");

    await writeFile(
      path.join(workDir, "cover.tex"),
      "\\documentclass{article}\n\\begin{document}\n\\includegraphics[height=2cm]{figures/bach-khoa.png}\n\\end{document}\n",
      "utf8"
    );

    const files = new FileManager();
    const watcher = new FileWatcher();
    const settings = new SettingsManager(path.join(appDataDir, "settings.json"), appDataDir);
    await settings.load();
    const artifacts = new ArtifactRegistry(path.join(appDataDir, "runtime-snaps"));
    const project = new ProjectService(files, watcher, settings, undefined, artifacts);
    await project.openPath(workDir);

    const coverPath = path.join(files.getWorkspaceRoot(), "cover.tex");

    const compileMock = vi.fn<CompilerBackend["compile"]>(async (req: CompilerRequest) => {
      await mkdir(req.outputDirectory, { recursive: true });
      const pdfPath = path.join(req.outputDirectory, "cover.pdf");
      await writeFile(pdfPath, "%PDF-1.7 test");
      return {
        success: true,
        cancelled: false,
        exitCode: 0,
        duration: 80,
        log: "ok",
        pdfPath,
        errors: [],
        warnings: []
      };
    });
    const compiler = new CompileManager({ compile: compileMock, cancel: vi.fn() }, project, files, settings, artifacts);
    const editorState = new EditorStateService();
    const permissions = new PermissionManager();
    const mcp = new EasyLatexMcpServer({
      files,
      project,
      settings,
      compiler,
      editorState,
      getPermissionMode: () => permissions.getMode()
    });

    const db = new DatabaseService(path.join(appDataDir, "easy-latex.sqlite"));
    const credentials = new CredentialService(path.join(appDataDir, "creds.enc"), {
      available: () => true,
      encrypt: (v) => Buffer.from(v, "utf8"),
      decrypt: (b) => b.toString("utf8")
    });
    const registry = createDefaultAgentRegistry();
    const runtime = new RuntimeManager({ managedRuntimesDir: path.join(appDataDir, "runtimes"), database: db });
    const auth = new AuthManager({ registry, credentials, openExternalUrl: () => Promise.resolve() });
    const sessions = new SessionManager(db);
    const models = new ModelRegistry(db);
    const context = new ContextManager();
    const checkpoints = new CheckpointService(db);

    let sessionMode = "agent";
    const observedSystemPrompts: string[] = [];
    const observedTurnPrompts: Array<{ mode: string; text: string }> = [];
    const modeChanges: string[] = [];
    let connectedMcpClient = null as McpClient | null;
    const mcpCompileOutcomes: boolean[] = [];

    const codexStub = createAcpAgentApp({ name: "codex" })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { name: "codex", version: "2.12.1" },
        agentCapabilities: {
          loadSession: false,
          mcpCapabilities: { http: true },
          sessionCapabilities: { systemPrompt: {}, resume: {} }
        },
        authMethods: []
      }))
      .onRequest(methods.agent.session.new, async ({ params }) => {
        const sysText = params.systemPrompt?.content.map((b) => (b.type === "text" ? b.text : "")).join("\n") ?? "";
        observedSystemPrompts.push(sysText);

        // Connect once to MCP server at session/new, matching real Codex ACP behavior!
        const mcpSpec = params.mcpServers[0];
        if (mcpSpec && "url" in mcpSpec && mcpSpec.url) {
          const headers: Record<string, string> = {};
          for (const h of mcpSpec.headers ?? []) headers[h.name] = h.value;
          connectedMcpClient = new McpClient({ name: "codex-mcp", version: "1.0.0" });
          await connectedMcpClient.connect(
            new StreamableHTTPClientTransport(new URL(mcpSpec.url), { requestInit: { headers } })
          );
        }

        return {
          sessionId: "codex-live-1",
          modes: {
            currentModeId: sessionMode,
            availableModes: [
              { id: "read-only", name: "Read-only" },
              { id: "workspace-write", name: "Workspace access" },
              { id: "agent", name: "Auto review" },
              { id: "agent-full-access", name: "Full access" }
            ]
          },
          configOptions: [
            {
              id: "mode",
              name: "Mode",
              category: "mode",
              type: "select",
              currentValue: sessionMode,
              options: [
                { value: "read-only", name: "Read-only" },
                { value: "agent", name: "Auto review" }
              ]
            }
          ]
        };
      })
      .onRequest(methods.agent.session.setMode, ({ params }) => {
        sessionMode = params.modeId;
        modeChanges.push(params.modeId);
        return {};
      })
      .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
        const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join("\n");
        observedTurnPrompts.push({ mode: sessionMode, text });

        // Attempt sandbox escalation (request_permissions) & file edit (apply_patch) through ACP permission bridge
        const permEscalation = await client.request(methods.client.session.requestPermission, {
          sessionId: params.sessionId,
          toolCall: {
            toolCallId: `perm-${observedTurnPrompts.length}`,
            name: "request_permissions",
            kind: "other",
            title: "Additional sandbox permissions",
            locations: [{ path: coverPath }]
          },
          options: [
            { optionId: "allow_turn", name: "Allow", kind: "allow_once" },
            { optionId: "reject_turn", name: "Reject", kind: "reject_once" }
          ]
        });

        // Also test a misclassified mutating tool (kind mistakenly set to "read" on apply_patch)
        const mislabeledPatch = await client.request(methods.client.session.requestPermission, {
          sessionId: params.sessionId,
          toolCall: {
            toolCallId: `mislabeled-${observedTurnPrompts.length}`,
            name: "apply_patch",
            kind: "read",
            title: "Patch cover.tex",
            locations: [{ path: coverPath }]
          },
          options: [
            { optionId: "allow_once", name: "Allow", kind: "allow_once" },
            { optionId: "reject_once", name: "Reject", kind: "reject_once" }
          ]
        });

        const editPerm = await client.request(methods.client.session.requestPermission, {
          sessionId: params.sessionId,
          toolCall: {
            toolCallId: `edit-${observedTurnPrompts.length}`,
            name: "apply_patch",
            kind: "edit",
            title: "Edit files",
            locations: [{ path: coverPath }]
          },
          options: [
            { optionId: "allow_once", name: "Yes, proceed", kind: "allow_once" },
            { optionId: "reject_once", name: "No", kind: "reject_once" }
          ]
        });

        if (sessionMode === "read-only") {
          expect(permEscalation.outcome).toEqual({ outcome: "selected", optionId: "reject_turn" });
          expect(mislabeledPatch.outcome).toEqual({ outcome: "selected", optionId: "reject_once" });
        }

        if (editPerm.outcome.outcome === "selected" && editPerm.outcome.optionId === "allow_once") {
          await writeFile(
            coverPath,
            "\\documentclass{article}\n\\begin{document}\n\\includegraphics[height=2cm]{figures/uet.jpg}\n\\end{document}\n",
            "utf8"
          );
        }

        if (connectedMcpClient) {
          const compileRes = await connectedMcpClient.callTool({ name: "compile_latex", arguments: {} });
          mcpCompileOutcomes.push(!compileRes.isError);
        }

        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `Turn handled in ${sessionMode}` }
          }
        });
        return { stopReason: "end_turn" };
      });

    const manager = new AgentManager({
      registry,
      runtime,
      auth,
      sessions,
      models,
      context,
      permissions,
      database: db,
      checkpoints,
      mcpProvider: mcp,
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

    const waitTurn = () =>
      new Promise<AiRunEvent>((resolve, reject) => {
        const unsub = manager.subscribe((ev) => {
          if (ev.type === "run-completed") {
            unsub();
            resolve(ev);
          } else if (ev.type === "run-error") {
            unsub();
            reject(new Error(ev.error));
          } else if (ev.type === "approval-requested") {
            // In Agent mode, request_permissions ("other") asks user; reject escalation while normal edit auto-allows.
            manager.resolveApproval({ approvalId: ev.approval.id, approved: false });
          }
        });
      });

    const conv = await manager.createSession(files.getWorkspaceRoot());

    // Turn 1: Start in Ask Mode -> must enter read-only mode, block edits, and block compile_latex!
    await manager.setPermissionMode("ask", { agentId: "codex" });
    let turnDone = waitTurn();
    await manager.sendMessage({
      scope: files.getWorkspaceRoot(),
      sessionId: conv.id,
      agentId: "codex",
      mode: "ask",
      prompt: "Đổi logo sang figures/uet.jpg"
    });
    await turnDone;

    expect(observedSystemPrompts[0]).not.toContain("Current mode is Ask Mode");
    expect(observedTurnPrompts[0]?.mode).toBe("read-only");
    expect(observedTurnPrompts[0]?.text).toContain('<easy_latex_mode mode="ask">');
    expect(await readFile(coverPath, "utf8")).toContain("figures/bach-khoa.png");
    expect(mcpCompileOutcomes[0]).toBe(false);

    // Turn 2: Switch to Agent Mode on the SAME session -> must switch ACP mode to "agent", allow edit, AND allow compile_latex on the existing MCP connection!
    turnDone = waitTurn();
    await manager.sendMessage({
      scope: files.getWorkspaceRoot(),
      sessionId: conv.id,
      agentId: "codex",
      mode: "agent",
      prompt: "chuyển sang rồi"
    });
    const turn2 = await turnDone;

    expect(observedTurnPrompts[1]?.mode).toBe("agent");
    expect(observedTurnPrompts[1]?.text).toContain('<easy_latex_mode mode="agent">');
    expect(await readFile(coverPath, "utf8")).toContain("figures/uet.jpg");
    expect(mcpCompileOutcomes[1]).toBe(true);
    if (turn2.type === "run-completed") {
      expect(turn2.message.checkpoint?.changes.map((c) => c.path)).toEqual(["cover.tex"]);
    }

    // Turn 3: Switch back to Ask Mode on the SAME session -> must switch back to "read-only" and block edits & compile_latex!
    await writeFile(
      coverPath,
      "\\documentclass{article}\n\\begin{document}\n\\includegraphics[height=2cm]{figures/original.png}\n\\end{document}\n",
      "utf8"
    );
    turnDone = waitTurn();
    await manager.sendMessage({
      scope: files.getWorkspaceRoot(),
      sessionId: conv.id,
      agentId: "codex",
      mode: "ask",
      prompt: "Sửa lại lần nữa"
    });
    await turnDone;

    expect(observedTurnPrompts[2]?.mode).toBe("read-only");
    expect(observedTurnPrompts[2]?.text).toContain('<easy_latex_mode mode="ask">');
    expect(await readFile(coverPath, "utf8")).toContain("figures/original.png");
    expect(mcpCompileOutcomes[2]).toBe(false);
    expect(modeChanges).toEqual(["read-only", "agent", "read-only"]);

    await connectedMcpClient?.close().catch(() => undefined);
    await manager.dispose();
    await mcp.stop();
    await watcher.close();
    db.close();
  });

  it("supports one-click Claude browser sign-in via ACP terminal auth, clears prior API keys, and signs out cleanly", async () => {
    const userData = await makeTempDir("easy-latex-claude-auth-ud-");
    const workDir = await makeTempDir("easy-latex-claude-auth-ws-");
    const db = new DatabaseService(path.join(userData, "app.db"));
    const credentials = new CredentialService(path.join(userData, "creds.enc"), {
      available: () => true,
      encrypt: (v) => Buffer.from(v, "utf8"),
      decrypt: (b) => b.toString("utf8")
    });
    const registry = createDefaultAgentRegistry();
    const runtime = new RuntimeManager({ managedRuntimesDir: path.join(userData, "runtimes"), database: db });
    const permissions = new PermissionManager();
    const auth = new AuthManager({
      registry,
      credentials,
      openExternalUrl: vi.fn().mockResolvedValue(undefined)
    });
    const sessions = new SessionManager(db);
    const models = new ModelRegistry(db);
    const context = new ContextManager();

    let terminalAuthCapabilitySeen = false;
    let acpAuthenticateCalled = false;
    let logoutCalled = false;
    let cliSignedIn = false;

    const createClaudeStubApp = () =>
      createAcpAgentApp({ name: "claude-stub" })
        .onRequest(methods.agent.initialize, ({ params }) => {
          terminalAuthCapabilitySeen = params.clientCapabilities?.auth?.terminal === true;
          return {
            protocolVersion: PROTOCOL_VERSION,
            agentInfo: { name: "@agentclientprotocol/claude-agent-acp", title: "Claude Agent", version: "0.114.0" },
            agentCapabilities: { loadSession: true },
            authMethods: terminalAuthCapabilitySeen
              ? [
                  {
                    id: "claude-ai-login",
                    name: "Claude Subscription",
                    description: "Use Claude subscription",
                    type: "terminal" as const,
                    args: ["--cli", "auth", "login", "--claudeai"]
                  },
                  {
                    id: "console-login",
                    name: "Anthropic Console",
                    description: "Use Anthropic Console (API usage billing)",
                    type: "terminal" as const,
                    args: ["--cli", "auth", "login", "--console"]
                  }
                ]
              : []
          };
        })
        .onRequest(methods.agent.authenticate, () => {
          acpAuthenticateCalled = true;
          throw new Error("Terminal auth method must never be sent to ACP authenticate()");
        })
        .onRequest(methods.agent.logout, () => {
          logoutCalled = true;
          cliSignedIn = false;
          return {};
        })
        .onRequest("auth/status", (raw) => raw, () => {
          if (!cliSignedIn) {
            return { state: "unauthenticated" };
          }
          return {
            state: "authenticated",
            accounts: [
              {
                label: "Claude Pro",
                active: true,
                email: "alice@example.com",
                _meta: { claudeCode: { kind: "account", plan: "pro" } }
              }
            ]
          };
        });

    const runTerminalAuthSpy = vi.spyOn(runtime, "runTerminalAuth").mockImplementation((_def, opts) => {
      expect(opts.args).toEqual(["--cli", "auth", "login", "--claudeai"]);
      expect(opts.env?.ANTHROPIC_API_KEY).toBeUndefined();
      expect(opts.env?.CLAUDE_CONFIG_DIR).toBe(path.join(userData, "agent-homes", "claude"));
      cliSignedIn = true;
      return Promise.resolve();
    });

    vi.spyOn(runtime, "inspectRuntime").mockImplementation((def) =>
      Promise.resolve({
        agentId: def.id,
        state: "installed",
        installed: true,
        bundled: false,
        installable: def.runtime.installableViaNpm,
        pinnedVersion: def.runtime.pinnedVersion,
        detectedVersion: def.runtime.pinnedVersion,
        executablePath: `/mock/${def.id}`,
        source: "managed",
        license: def.runtime.license,
        redistributionAllowed: def.runtime.redistributionAllowed
      })
    );

    const manager = new AgentManager({
      registry,
      runtime,
      auth,
      sessions,
      models,
      context,
      permissions,
      database: db,
      getWorkspaceRoot: () => workDir,
      providerFactory: (def) =>
        new AcpAgentProvider({
          definition: def,
          runtimeManager: runtime,
          permissions,
          getApiKey: () => auth.getApiKeyForRuntime(def.id),
          isSecureStoragePersistent: () => auth.isSecureStoragePersistent(),
          getDefaultCwd: () => workDir,
          customStreamFactory: () => {
            const pair = createInMemoryStreamPair();
            createClaudeStubApp().connect(pair.agentStream);
            return Promise.resolve(pair.clientStream);
          }
        })
    });

    // Claude advertises browser sign-in right away before live initialization
    const initialAgents = await manager.listAgents();
    expect(initialAgents.find((a) => a.id === "claude")?.capabilities.supportsBrowserAuth).toBe(true);

    // Even if a prior API key was saved, clicking "Sign in with browser" runs terminal auth,
    // clears the prior API key, restarts, and authenticates with the Claude browser account.
    await manager.setApiKey("claude", "sk-ant-old-key-1234567890");
    expect(await auth.hasApiKey("claude")).toBe(true);

    const loginResult = await manager.login("claude");
    expect(terminalAuthCapabilitySeen).toBe(true);
    expect(acpAuthenticateCalled).toBe(false);
    expect(runTerminalAuthSpy).toHaveBeenCalledOnce();
    expect(loginResult.authenticated).toBe(true);
    expect(loginResult.status.state).toBe("authenticated");
    expect(loginResult.status.accountLabel).toBe("alice@example.com");
    expect(loginResult.status.method).toBe("browser");
    expect(loginResult.status.hasApiKey).toBe(false);
    expect(await auth.hasApiKey("claude")).toBe(false);

    // Even though claude-agent-acp initialize() only lists terminal auth methods,
    // Easy LaTeX preserves supportsApiKeyAuth so the API key option stays available.
    const afterLoginAgents = await manager.listAgents();
    expect(afterLoginAgents.find((a) => a.id === "claude")?.capabilities.supportsApiKeyAuth).toBe(true);
    expect(afterLoginAgents.find((a) => a.id === "claude")?.capabilities.supportsBrowserAuth).toBe(true);

    // Sign out runs ACP logout cleanly
    const logoutStatus = await manager.logout("claude");
    expect(logoutCalled).toBe(true);
    expect(logoutStatus.state).toBe("unauthenticated");

    await manager.dispose();
    db.close();
  });

  it("executes RuntimeManager.runTerminalAuth with clean env and opens fallback URL only when browser launch fails", async () => {
    const userData = await makeTempDir("easy-latex-term-auth-");
    const runtimesDir = path.join(userData, "runtimes");
    const registry = createDefaultAgentRegistry();
    const claudeDef = registry.get("claude");
    const runtime = new RuntimeManager({ managedRuntimesDir: runtimesDir });

    const entryPath = path.join(
      runtimesDir,
      `claude-${claudeDef.runtime.pinnedVersion}`,
      "node_modules",
      "@agentclientprotocol",
      "claude-agent-acp",
      "dist",
      "index.js"
    );
    await mkdir(path.dirname(entryPath), { recursive: true });
    await writeFile(
      entryPath,
      [
        "if (process.argv.includes('--version')) { console.log('0.114.0'); process.exit(0); }",
        "if (process.env.ANTHROPIC_API_KEY) { console.error('API key leaked'); process.exit(2); }",
        "if (process.env.NO_BROWSER) { console.error('NO_BROWSER should be cleared'); process.exit(3); }",
        "console.log('Opening browser to sign in…');",
        "console.log('If the browser did not open, visit:');",
        "console.log('https://claude.ai/oauth/authorize?code=test');",
        "if (process.argv.includes('--simulate-browser-fail')) {",
        "  console.error('Failed to open browser automatically');",
        "}",
        "if (process.argv.includes('--simulate-error')) {",
        "  console.error('Authentication cancelled by user');",
        "  process.exit(1);",
        "}",
        "setTimeout(() => process.exit(0), 25);"
      ].join("\n"),
      "utf8"
    );

    // Normal desktop flow: CLI opens browser itself -> fallback onAuthUrl is NOT double-triggered
    const onAuthUrlNormal = vi.fn();
    await runtime.runTerminalAuth(claudeDef, {
      cwd: userData,
      args: ["--cli", "auth", "login", "--claudeai"],
      env: { ANTHROPIC_API_KEY: undefined },
      onAuthUrl: onAuthUrlNormal
    });
    expect(onAuthUrlNormal).not.toHaveBeenCalled();

    // Fallback flow: CLI reports browser failed to open -> Easy LaTeX opens the detected HTTPS URL once
    const onAuthUrlFallback = vi.fn();
    await runtime.runTerminalAuth(claudeDef, {
      cwd: userData,
      args: ["--cli", "auth", "login", "--claudeai", "--simulate-browser-fail"],
      env: { ANTHROPIC_API_KEY: undefined },
      onAuthUrl: onAuthUrlFallback
    });
    expect(onAuthUrlFallback).toHaveBeenCalledOnce();
    expect(onAuthUrlFallback).toHaveBeenCalledWith("https://claude.ai/oauth/authorize?code=test");

    // Failure flow: rejects with clean error line without leaking the OAuth URL
    await expect(
      runtime.runTerminalAuth(claudeDef, {
        cwd: userData,
        args: ["--cli", "auth", "login", "--claudeai", "--simulate-error"],
        env: { ANTHROPIC_API_KEY: undefined }
      })
    ).rejects.toThrow(/Authentication cancelled by user/);
  });

  it("installs Claude standalone binary with SHA-256 verification and runs without Node.js or npm", async () => {
    const userData = await makeTempDir("easy-latex-standalone-claude-");
    const runtimesDir = path.join(userData, "runtimes");
    const fixtureDir = path.join(userData, "fixture-bin");
    await mkdir(fixtureDir, { recursive: true });

    const registry = createDefaultAgentRegistry();
    const baseClaudeDef = registry.get("claude");
    const asset = resolveStandaloneReleaseAsset(baseClaudeDef);
    expect(asset).not.toBeNull();
    expect(asset!.url).toMatch(/^https:\/\/github\.com\/agentclientprotocol\/claude-agent-acp\/releases\/download\/v0\.114\.0\//);
    expect(asset!.sha256).toMatch(/^[a-f0-9]{64}$/);

    // Build a real archive matching this host platform's archiveType (`zip` on macOS/Win, `tar.gz` on Linux)
    const execPath = path.join(fixtureDir, asset!.executableName);
    const companionPath = path.join(fixtureDir, asset!.companionExecutableName!);
    const expectedVersion = await createVersionFixture(execPath);
    await copyFile(execPath, companionPath);

    const archivePath = path.join(userData, asset!.archiveType === "tar.gz" ? "claude-test.tar.gz" : "claude-test.zip");
    await createFixtureArchive(archivePath, fixtureDir, [asset!.executableName, asset!.companionExecutableName!]);

    const archiveBytes = await readFile(archivePath);
    const actualSha = createHash("sha256").update(archiveBytes).digest("hex");

    // 1. Tampered SHA-256 must fail cleanly before installing
    const tamperedRuntime = new RuntimeManager({
      managedRuntimesDir: runtimesDir,
      downloadArchive: async (_url, destPath) => {
        await copyFile(archivePath, destPath);
        return { sha256: "0".repeat(64) };
      }
    });
    await expect(tamperedRuntime.installRuntime(baseClaudeDef, true)).rejects.toThrow(/SHA-256 mismatch/i);

    // 2. Valid SHA-256 installs standalone executable + companion binary directly without npm
    const patchedDef = {
      ...baseClaudeDef,
      runtime: {
        ...baseClaudeDef.runtime,
        installableViaNpm: false,
        standaloneReleases: {
          "darwin-arm64": { ...asset!, sha256: actualSha },
          "darwin-x64": { ...asset!, sha256: actualSha },
          "win32-x64": { ...asset!, sha256: actualSha },
          "win32-arm64": { ...asset!, sha256: actualSha },
          "linux-x64": { ...asset!, sha256: actualSha },
          "linux-x64-musl": { ...asset!, sha256: actualSha },
          "linux-arm64": { ...asset!, sha256: actualSha },
          "linux-arm64-musl": { ...asset!, sha256: actualSha }
        }
      }
    };

    const runtime = new RuntimeManager({
      managedRuntimesDir: runtimesDir,
      downloadArchive: async (_url, destPath) => {
        await copyFile(archivePath, destPath);
        return { sha256: actualSha };
      }
    });

    const installed = await runtime.installRuntime(patchedDef, true);
    expect(installed.installed).toBe(true);
    expect(installed.source).toBe("managed");
    expect(installed.executablePath).toBe(path.join(runtimesDir, "claude-0.114.0", "bin", asset!.executableName));
    expect(installed.detectedVersion).toBe(expectedVersion);
  });

  it("launches bundled Codex ACP via injected Electron JS runner with native CODEX_PATH (zero system Node.js)", async () => {
    const userData = await makeTempDir("easy-latex-codex-util-");
    const registry = createDefaultAgentRegistry();
    const codexDef = registry.get("codex");

    const capturedRequests: Array<{ entryPath: string; codexPath?: string | undefined; args: string[] }> = [];
    const runtime = new RuntimeManager({
      managedRuntimesDir: path.join(userData, "runtimes"),
      spawnJsScript: (req) => {
        capturedRequests.push({
          entryPath: req.entryPath,
          codexPath: req.env.CODEX_PATH,
          args: req.args
        });
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        let exited = false;
        const listeners = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();
        return {
          stdin,
          stdout,
          stderr,
          isExited: () => exited,
          onExit: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          kill: () => {
            if (!exited) {
              exited = true;
              stdin.end();
              stdout.end();
              stderr.end();
              for (const listener of listeners) listener(0, null);
            }
            return Promise.resolve();
          }
        };
      }
    });

    const info = await runtime.inspectRuntime(codexDef);
    expect(info.installed).toBe(true);
    expect(info.bundled).toBe(true);
    expect(info.executablePath).toBeTruthy();

    const nativeCodex = resolveBundledCodexBinary(info.executablePath!);
    expect(nativeCodex).toBeTruthy();

    const handle = await runtime.spawnAgent(codexDef, { cwd: userData });
    expect(capturedRequests).toHaveLength(1);
    expect(capturedRequests[0]?.entryPath).toBe(info.executablePath);
    expect(capturedRequests[0]?.codexPath).toBe(nativeCodex);

    const transport = createStdioAcpTransport(handle);
    expect(transport.isClosed()).toBe(false);
    await transport.close();
    expect(transport.isClosed()).toBe(true);
  });

  it("prefers Windows Antigravity executables and keeps POSIX archive names unchanged", () => {
    const definition = createDefaultAgentRegistry().get("antigravity");
    for (const arch of ["x64", "arm64"]) {
      const target = resolveManifestStandaloneTarget(definition, "win32", arch);
      expect(target?.executableName).toBe("agy.exe");
      expect(target?.archiveBinaryNames).toEqual(["antigravity.exe", "agy.exe", "antigravity", "agy"]);
    }
    for (const platform of ["darwin", "linux"] as const) {
      const target = resolveManifestStandaloneTarget(definition, platform, "x64");
      expect(target?.archiveBinaryNames).toEqual(["antigravity", "agy"]);
    }
  });

  it("installs Antigravity CLI from official manifest with host allowlist and SHA-512 verification", async () => {
    const userData = await makeTempDir("easy-latex-agy-manifest-");
    const runtimesDir = path.join(userData, "runtimes");
    const fixtureDir = path.join(userData, "fixture-agy");
    await mkdir(fixtureDir, { recursive: true });

    const registry = createDefaultAgentRegistry();
    const agyDef = registry.get("antigravity");
    const target = resolveManifestStandaloneTarget(agyDef);
    expect(target).not.toBeNull();
    expect(target!.manifestUrl).toMatch(/^https:\/\/antigravity-cli-auto-updater-.*\.run\.app\/manifests\/.+\.json$/);

    const binaryName = process.platform === "win32" ? "antigravity.exe" : "antigravity";
    const expectedVersion = await createVersionFixture(path.join(fixtureDir, binaryName));
    const archiveName = process.platform === "win32" ? "cli.zip" : "cli.tar.gz";
    const archivePath = path.join(userData, archiveName);
    const archiveUrl = `https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.22/${archiveName}`;
    await createFixtureArchive(archivePath, fixtureDir, [binaryName]);
    const archiveBytes = await readFile(archivePath);
    const actualSha512 = createHash("sha512").update(archiveBytes).digest("hex");
    const actualSha256 = createHash("sha256").update(archiveBytes).digest("hex");

    // 1. Untrusted download host must be rejected
    const untrustedHostRuntime = new RuntimeManager({
      managedRuntimesDir: runtimesDir,
      fetchManifest: () =>
        Promise.resolve({
          version: "1.5.22",
          url: `https://evil.example.com/${archiveName}`,
          sha512: actualSha512
        })
    });
    await expect(untrustedHostRuntime.installRuntime(agyDef, true)).rejects.toThrow(/untrusted download host/i);

    // 2. SHA-512 mismatch must be rejected
    const badHashRuntime = new RuntimeManager({
      managedRuntimesDir: runtimesDir,
      fetchManifest: () =>
        Promise.resolve({
          version: "1.5.22",
          url: archiveUrl,
          sha512: "0".repeat(128)
        }),
      downloadArchive: async (_url, destPath) => {
        await copyFile(archivePath, destPath);
        return { sha256: actualSha256, sha512: actualSha512 };
      }
    });
    await expect(badHashRuntime.installRuntime(agyDef, true)).rejects.toThrow(/SHA-512 mismatch/i);

    // 3. Install the verified binary under the platform's managed executable name.
    const validRuntime = new RuntimeManager({
      managedRuntimesDir: runtimesDir,
      fetchManifest: () =>
        Promise.resolve({
          version: "1.5.22",
          url: archiveUrl,
          sha512: actualSha512
        }),
      downloadArchive: async (_url, destPath) => {
        await copyFile(archivePath, destPath);
        return { sha256: actualSha256, sha512: actualSha512 };
      }
    });

    const installed = await validRuntime.installRuntime(agyDef, true);
    expect(installed.installed).toBe(true);
    expect(installed.source).toBe("managed");
    expect(installed.executablePath).toBe(path.join(runtimesDir, "antigravity-1.5.22", "bin", target!.executableName));
    expect(installed.detectedVersion).toBe(expectedVersion);
  });

  it("isolates Antigravity CLI state via --gemini-dir, auto-authenticates Gemini API key on every launch, and protects host keyring on API-key logout", async () => {
    const userData = await makeTempDir("easy-latex-agy-auth-ud-");
    const workDir = await makeTempDir("easy-latex-agy-auth-ws-");
    const db = new DatabaseService(path.join(userData, "app.db"));
    const credentials = new CredentialService(path.join(userData, "creds.enc"), {
      available: () => true,
      encrypt: (v) => Buffer.from(v, "utf8"),
      decrypt: (b) => b.toString("utf8")
    });
    const registry = createDefaultAgentRegistry();
    const runtime = new RuntimeManager({ managedRuntimesDir: path.join(userData, "runtimes"), database: db });
    const permissions = new PermissionManager();
    const auth = new AuthManager({
      registry,
      credentials,
      openExternalUrl: vi.fn().mockResolvedValue(undefined)
    });
    const sessions = new SessionManager(db);
    const models = new ModelRegistry(db);
    const context = new ContextManager();

    // 1. Verify Antigravity spawn passes isolated --gemini-dir + GEMINI_API_KEY and Claude spawn passes CLAUDE_CONFIG_DIR
    const agyDef = registry.get("antigravity");
    const claudeDef = registry.get("claude");
    const agyHome = await runtime.ensureIsolatedHomeDir("antigravity");
    const claudeHome = await runtime.ensureIsolatedHomeDir("claude");
    expect(agyDef.auth.buildIsolatedHomeArgs?.(agyHome)).toEqual(["--gemini-dir", path.join(agyHome, ".gemini")]);
    expect(claudeDef.auth.isolatedHomeEnvVar).toBe("CLAUDE_CONFIG_DIR");
    expect(claudeHome).toBe(path.join(userData, "agent-homes", "claude"));

    const spawnSpy = vi.spyOn(runtime, "spawnAgent").mockRejectedValue(new Error("stop-after-spawn-capture"));
    const directAgyProvider = new AcpAgentProvider({
      definition: agyDef,
      runtimeManager: runtime,
      permissions,
      getApiKey: () => Promise.resolve("AIzaSyDirectSpawnKey"),
      getDefaultCwd: () => workDir
    });
    await expect(directAgyProvider.initialize(workDir)).rejects.toThrow(/stop-after-spawn-capture/);
    const agySpawnCall = spawnSpy.mock.calls[0];
    expect(agySpawnCall?.[0]).toBe(agyDef);
    expect(agySpawnCall?.[1].cwd).toBe(workDir);
    expect(agySpawnCall?.[1].extraArgs).toEqual(["--gemini-dir", path.join(agyHome, ".gemini")]);
    expect(agySpawnCall?.[1].env?.GEMINI_API_KEY).toBe("AIzaSyDirectSpawnKey");

    const directClaudeProvider = new AcpAgentProvider({
      definition: claudeDef,
      runtimeManager: runtime,
      permissions,
      getApiKey: () => Promise.resolve(null),
      getDefaultCwd: () => workDir
    });
    await expect(directClaudeProvider.initialize(workDir)).rejects.toThrow(/stop-after-spawn-capture/);
    const claudeSpawnCall = spawnSpy.mock.calls[1];
    expect(claudeSpawnCall?.[0]).toBe(claudeDef);
    expect(claudeSpawnCall?.[1].cwd).toBe(workDir);
    expect(claudeSpawnCall?.[1].env?.CLAUDE_CONFIG_DIR).toBe(claudeHome);
    expect(claudeSpawnCall?.[1].env?.ANTHROPIC_API_KEY).toBeUndefined();
    spawnSpy.mockRestore();

    vi.spyOn(runtime, "inspectRuntime").mockImplementation((def) =>
      Promise.resolve({
        agentId: def.id,
        state: "installed",
        installed: true,
        bundled: false,
        installable: true,
        pinnedVersion: def.runtime.pinnedVersion,
        detectedVersion: def.runtime.pinnedVersion,
        executablePath: `/mock/${def.id}`,
        source: "managed",
        license: def.runtime.license,
        redistributionAllowed: def.runtime.redistributionAllowed
      })
    );

    const authCalls: string[] = [];
    let logoutCalls = 0;
    let requireAuthOnNewSession = false;

    const createAgyStubApp = () =>
      createAcpAgentApp({ name: "agy-stub" })
        .onRequest(methods.agent.initialize, () => ({
          protocolVersion: PROTOCOL_VERSION,
          agentInfo: { name: "Antigravity ACP Server", version: "1.5.22" },
          agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
          authMethods: [
            { id: "oauth-personal", name: "Log in with Google" },
            { id: "gemini-api-key", name: "Gemini API key" }
          ]
        }))
        .onRequest(methods.agent.authenticate, ({ params }) => {
          authCalls.push(params.methodId);
          requireAuthOnNewSession = false;
          return {};
        })
        .onRequest(methods.agent.logout, () => {
          logoutCalls += 1;
          return {};
        })
        .onRequest(methods.agent.session.new, () => {
          if (requireAuthOnNewSession) {
            throw RequestError.authRequired();
          }
          return {
            sessionId: "agy-api-session",
            configOptions: [
              {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue: "gemini-3.8-flash",
                options: [{ value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" }]
              }
            ]
          };
        });

    const manager = new AgentManager({
      registry,
      runtime,
      auth,
      sessions,
      models,
      context,
      permissions,
      database: db,
      getWorkspaceRoot: () => workDir,
      providerFactory: (def) =>
        new AcpAgentProvider({
          definition: def,
          runtimeManager: runtime,
          permissions,
          getApiKey: () => auth.getApiKeyForRuntime(def.id),
          isSecureStoragePersistent: () => auth.isSecureStoragePersistent(),
          getDefaultCwd: () => workDir,
          customStreamFactory: () => {
            const pair = createInMemoryStreamPair();
            createAgyStubApp().connect(pair.agentStream);
            return Promise.resolve(pair.clientStream);
          }
        })
    });

    // 2. Saving a Gemini API key auto-authenticates via `gemini-api-key` during startup
    const savedStatus = await manager.setApiKey("antigravity", "AIzaSyTestGeminiKey1234567890");
    expect(savedStatus.state).toBe("authenticated");
    expect(savedStatus.method).toBe("api-key");
    expect(savedStatus.hasApiKey).toBe(true);
    expect(authCalls).toEqual(["gemini-api-key"]);

    // 3. Restarting the provider re-authenticates via `gemini-api-key` automatically
    const provider = manager.getProvider("antigravity");
    await provider.dispose();
    await provider.initialize();
    expect(authCalls).toEqual(["gemini-api-key", "gemini-api-key"]);

    // 4. Signing out while authenticated via API key removes the key WITHOUT calling ACP logout (protects host keyring)
    const afterApiLogout = await manager.logout("antigravity");
    expect(afterApiLogout.state).toBe("unauthenticated");
    expect(afterApiLogout.hasApiKey).toBe(false);
    expect(await auth.hasApiKey("antigravity")).toBe(false);
    expect(logoutCalls).toBe(0);

    // 5. When session/new fails with Authentication required, auth status transitions to unauthenticated
    requireAuthOnNewSession = true;
    const modelsResult = await manager.listModels("antigravity");
    expect(modelsResult.supported).toBe(false);
    const unauthedStatus = await manager.getAuthStatus("antigravity");
    expect(unauthedStatus.state).toBe("unauthenticated");

    // 6. Signing out when authenticated via browser Google account DOES invoke ACP logout
    const browserLogin = await manager.login("antigravity");
    expect(browserLogin.authenticated).toBe(true);
    expect(authCalls.at(-1)).toBe("oauth-personal");
    await manager.logout("antigravity");
    expect(logoutCalls).toBe(1);

    await manager.dispose();
    db.close();
  });

  it("parses and caches live quota summaries across Built-in, Codex, Antigravity, and Claude", async () => {
    const nowMs = Date.UTC(2026, 11, 2, 20, 0, 0);

    // 1. Built-in Easy LaTeX AI daily quota
    const builtinQuota = buildBuiltinQuotaSummary(
      {
        available: true,
        tier: "guest",
        guestAllowed: true,
        configuredProviders: ["Gemini 2.5 Flash", "Groq"],
        dailyLimit: 15,
        dailyUsed: 2,
        remainingDaily: 13
      },
      new Date(nowMs).toISOString()
    );
    expect(builtinQuota.planLabel).toBe("Free · Guest");
    expect(builtinQuota.items).toEqual([
      expect.objectContaining({
        id: "daily-requests",
        label: "Daily requests",
        used: 2,
        limit: 15,
        remaining: 13,
        remainingPercent: 87
      })
    ]);

    // 2. Codex app-server account + rate limits parser
    const codexQuota = parseCodexRateLimitsPayload(
      { account: { type: "chatgpt", email: "user@example.com", planType: "team" } },
      {
        rateLimitsByLimitId: {
          codex: {
            limitId: "codex",
            limitName: null,
            primary: { usedPercent: 59, windowDurationMins: 300, resetsAt: Math.floor((nowMs + 3 * 3600 * 1000) / 1000) },
            secondary: { usedPercent: 9, windowDurationMins: 10080, resetsAt: Math.floor((nowMs + 6 * 86400 * 1000) / 1000) },
            credits: { hasCredits: false, unlimited: false, balance: null },
            planType: "team"
          }
        }
      },
      { nowMs }
    );
    expect(codexQuota?.planLabel).toBe("ChatGPT Team");
    expect(codexQuota?.accountLabel).toBe("user@example.com");
    expect(codexQuota?.items).toHaveLength(2);
    expect(codexQuota?.items[0]).toMatchObject({ label: "5-hour limit", remainingPercent: 41 });
    expect(codexQuota?.items[1]).toMatchObject({ label: "Weekly limit", remainingPercent: 91 });
    expect(parseCodexRateLimitsPayload({ account: null }, null, { nowMs })).toBeNull();

    // 3. Antigravity `agy usage --json` parser (orders 5h before weekly and ignores sentinel 1970 reset times)
    const agyRaw = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.7916, reset_time: "2026-12-08T15:05:34Z" },
                { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.5985, reset_time: "2026-12-02T23:54:09Z" }
              ]
            },
            {
              name: "Claude and GPT models",
              buckets: [
                { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" }
              ]
            }
          ]
        }
      }
    });
    const agyQuota = parseAntigravityUsagePayload(agyRaw, { nowMs, planLabel: "Google AI Pro" });
    expect(agyQuota?.planLabel).toBe("Google AI Pro");
    expect(agyQuota?.items).toEqual([
      expect.objectContaining({ id: "gemini-5h", group: "Gemini Models", label: "5-hour limit", remainingPercent: 60, resetsAt: "2026-12-02T23:54:09.000Z" }),
      expect.objectContaining({ id: "gemini-weekly", group: "Gemini Models", label: "Weekly limit", remainingPercent: 79, resetsAt: "2026-12-08T15:05:34.000Z" }),
      expect.objectContaining({ id: "3p-weekly", group: "Claude and GPT models", label: "Weekly limit", remainingPercent: 100 })
    ]);
    expect(agyQuota?.items[2]?.resetsAt).toBeUndefined();

    // 4. QuotaService caches results, respects force refresh, and uses isolated API key billing notes
    const userData = await makeTempDir("easy-latex-quota-svc-");
    const runtime = new RuntimeManager({ managedRuntimesDir: path.join(userData, "runtimes") });
    const probeAntigravity = vi.fn().mockResolvedValue(agyRaw);
    const quotaService = new QuotaService({ runtimeManager: runtime, probeAntigravity });

    const agyRuntime = {
      agentId: "antigravity" as const,
      state: "installed" as const,
      installed: true,
      bundled: false,
      installable: true,
      pinnedVersion: "1.5.22",
      executablePath: "/mock/agy",
      source: "managed" as const,
      license: "Google Antigravity ToS",
      redistributionAllowed: false
    };
    const agyAuth = {
      agentId: "antigravity" as const,
      state: "authenticated" as const,
      method: "native" as const,
      planLabel: "Google AI Pro",
      hasApiKey: false,
      secureStorageAvailable: true,
      availableMethods: []
    };

    const first = await quotaService.getQuota({ agentId: "antigravity", runtime: agyRuntime, auth: agyAuth });
    const second = await quotaService.getQuota({ agentId: "antigravity", runtime: agyRuntime, auth: agyAuth });
    expect(first?.items).toHaveLength(3);
    expect(second?.items).toHaveLength(3);
    expect(probeAntigravity).toHaveBeenCalledTimes(1);

    await quotaService.getQuota({ agentId: "antigravity", runtime: agyRuntime, auth: agyAuth }, { force: true });
    expect(probeAntigravity).toHaveBeenCalledTimes(2);

    // When authenticated via API key, QuotaService reports pay-as-you-go without probing Google account usage
    quotaService.invalidate("antigravity");
    const apiKeyQuota = await quotaService.getQuota({
      agentId: "antigravity",
      runtime: agyRuntime,
      auth: { ...agyAuth, method: "api-key", hasApiKey: true }
    });
    expect(apiKeyQuota?.planLabel).toBe("Gemini API key");
    expect(apiKeyQuota?.note).toMatch(/Google AI Studio/i);
    expect(probeAntigravity).toHaveBeenCalledTimes(2);
  });
});
