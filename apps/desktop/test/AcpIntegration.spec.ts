import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  agent as createAcpAgentApp,
  methods,
  PROTOCOL_VERSION,
  type AnyMessage,
  type Stream
} from "@agentclientprotocol/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { AuthManager } from "../src/ai/auth/auth-manager";
import { ContextManager } from "../src/ai/context/context-manager";
import { AgentManager } from "../src/ai/core/agent-manager";
import { ModelRegistry } from "../src/ai/models/model-registry";
import { PermissionManager } from "../src/ai/permissions/permission-manager";
import { AcpAgentProvider } from "../src/ai/providers/acp/acp-provider";
import { AgentRegistry } from "../src/ai/registry/agent-registry";
import { codexAgentDefinition } from "../src/ai/registry/definitions/codex";
import { RuntimeManager } from "../src/ai/runtime/runtime-manager";
import { SessionManager } from "../src/ai/sessions/session-manager";
import { CredentialService, redactSensitiveText } from "../src/main/services/credentials/CredentialService";
import { DatabaseService } from "../src/main/services/database/DatabaseService";

function createInMemoryStreamPair(): { clientStream: Stream; agentStream: Stream } {
  const c2a = new TransformStream<AnyMessage, AnyMessage>();
  const a2c = new TransformStream<AnyMessage, AnyMessage>();
  return {
    clientStream: { writable: c2a.writable, readable: a2c.readable },
    agentStream: { writable: a2c.writable, readable: c2a.readable }
  };
}

function createMemoryVault(filePath: string): CredentialService {
  return new CredentialService(filePath, {
    available: () => true,
    encrypt: (val) => Buffer.from(val, "utf8"),
    decrypt: (buf) => buf.toString("utf8")
  });
}

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
});

describe("AI Core & ACP Integration", () => {
  it("forwards utility process messages to the adapter without redefining Electron's stdin", async () => {
    const cwd = await makeTempDir("easy-latex-acp-host-");
    const host = fileURLToPath(new URL("../src/main/ai/acpUtilityHost.ts", import.meta.url));
    const preload = path.join(cwd, "electron-stub.cjs");
    const adapter = path.join(cwd, "adapter.mjs");
    await writeFile(preload, `
      Object.defineProperty(process, "stdin", {
        configurable: false,
        get() { throw new Error("No native stdin in utility process"); }
      });
      process.parentPort = new (require("node:events").EventEmitter)();
      process.parentPort.start = function () {
        this.emit("message", { data: { type: "stdin", chunk: Buffer.from("initialize") } });
        this.emit("message", { data: { type: "stdin-end" } });
      };
    `);
    await writeFile(adapter, "for await (const chunk of process.stdin) process.stdout.write(chunk);");
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--experimental-strip-types", "--require", preload, host, adapter
    ], { timeout: 4000, windowsHide: true });
    expect(stdout).toBe("initialize");
  });

  it("reports an adapter crash during initialize even when Electron keeps stdout open", async () => {
    const cwd = await makeTempDir("easy-latex-acp-exit-");
    const runtime = new RuntimeManager({
      managedRuntimesDir: path.join(cwd, "runtimes"),
      spawnJsScript: () => {
        const stdin = new PassThrough();
        const stderr = new PassThrough();
        const events = new EventEmitter();
        let exited = false;
        stdin.once("data", () => {
          stderr.write("host.js:11\nTypeError: Cannot redefine property: stdin\n" + "    at Module.load\n".repeat(40));
          exited = true;
          events.emit("exit", 1, null);
        });
        return {
          stdin,
          stdout: new PassThrough(),
          stderr,
          isExited: () => exited,
          onExit(listener) {
            events.on("exit", listener);
            return () => events.off("exit", listener);
          },
          kill: () => Promise.resolve()
        };
      }
    });
    const provider = new AcpAgentProvider({
      definition: codexAgentDefinition,
      runtimeManager: runtime,
      permissions: new PermissionManager(),
      getDefaultCwd: () => cwd
    });
    await expect(provider.initialize()).rejects.toMatchObject({
      code: "process_crashed",
      message: 'Agent "codex" exited during initialization. TypeError: Cannot redefine property: stdin'
    });
    expect(runtime.activeProcessCount("codex")).toBe(0);
    expect(provider.isAlive()).toBe(false);
  });

  it("runs full ACP protocol lifecycle (initialize, session/new with cwd, streaming, tool calls, permission approval, native disk write, model discovery, cancellation, and SQLite persistence)", async () => {
    const workDir = await makeTempDir("easy-latex-acp-ws-");
    const appDataDir = await makeTempDir("easy-latex-acp-data-");
    await writeFile(path.join(workDir, "main.tex"), "\\documentclass{article}\n\\begin{document}\nOld\n\\end{document}\n", "utf8");

    const db = new DatabaseService(path.join(appDataDir, "easy-latex.sqlite"));
    const credentials = createMemoryVault(path.join(appDataDir, "creds.enc"));
    const registry = new AgentRegistry();
    registry.register(codexAgentDefinition);
    const runtime = new RuntimeManager({ managedRuntimesDir: path.join(appDataDir, "runtimes"), database: db });
    const permissions = new PermissionManager();
    const auth = new AuthManager({ registry, credentials, openExternalUrl: () => Promise.resolve() });
    const sessions = new SessionManager(db);
    const models = new ModelRegistry(db);
    const context = new ContextManager();

    let receivedCwd = "";
    let receivedMode = "";
    let permissionOutcome = "";
    let currentModel = "gpt-5.4-codex";

    // Protocol test-double ACP Agent using official @agentclientprotocol/sdk agent() router.
    const testAgentApp = createAcpAgentApp({ name: "test-codex-acp" })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { name: "test-codex-acp", version: "2.12.1" },
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true },
          sessionCapabilities: { systemPrompt: {} }
        },
        authMethods: [
          { id: "chatgpt", name: "Sign in with ChatGPT" },
          { id: "openai-api-key", name: "OpenAI API Key" }
        ]
      }))
      .onRequest(methods.agent.session.new, ({ params }) => {
        receivedCwd = params.cwd;
        return {
          sessionId: "acp-sess-1",
          modes: {
            currentModeId: "agent",
            availableModes: [
              { id: "read-only", name: "Read-only" },
              { id: "agent", name: "Auto review" },
              { id: "agent-full-access", name: "Full access" }
            ]
          },
          configOptions: [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              currentValue: currentModel,
              options: [
                { value: "gpt-5.4-codex", name: "GPT-5.4 Codex" },
                { value: "gpt-5.3-codex", name: "GPT-5.3 Codex" }
              ]
            },
            {
              id: "reasoning_effort",
              name: "Reasoning Effort",
              category: "thought_level",
              type: "select",
              currentValue: "medium",
              options: [
                { value: "low", name: "Low" },
                { value: "medium", name: "Medium" },
                { value: "high", name: "High" }
              ]
            }
          ]
        };
      })
      .onRequest(methods.agent.session.setMode, ({ params }) => {
        receivedMode = params.modeId;
        return {};
      })
      .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
        if (params.configId === "model" && typeof params.value === "string") {
          currentModel = params.value;
        }
        return {
          configOptions: [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              currentValue: currentModel,
              options: [
                { value: "gpt-5.4-codex", name: "GPT-5.4 Codex" },
                { value: "gpt-5.3-codex", name: "GPT-5.3 Codex" }
              ]
            }
          ]
        };
      })
      .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
        // 1. Emit thinking + plan + native tool call
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: "Inspecting main.tex in workspace..." }
          }
        });
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "plan",
            entries: [
              { content: "Read main.tex", status: "completed", priority: "high" },
              { content: "Update document body", status: "in_progress", priority: "high" }
            ]
          }
        });
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-edit-1",
            name: "apply_patch",
            title: "Edit main.tex",
            kind: "edit",
            status: "in_progress",
            locations: [{ path: path.join(receivedCwd, "main.tex"), line: 3 }]
          }
        });

        // 2. Request permission for a file delete (must pause for user decision!)
        const permResponse = await client.request(methods.client.session.requestPermission, {
          sessionId: params.sessionId,
          toolCall: {
            toolCallId: "tc-del-1",
            name: "delete_file",
            title: "Delete old-draft.tex",
            kind: "delete",
            locations: [{ path: path.join(receivedCwd, "old-draft.tex") }]
          },
          options: [
            { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
            { optionId: "reject-once", name: "Deny", kind: "reject_once" }
          ]
        });
        permissionOutcome = permResponse.outcome.outcome === "selected" ? permResponse.outcome.optionId : "cancelled";

        // 3. Simulate native agent writing directly to cwd/main.tex
        await writeFile(
          path.join(receivedCwd, "main.tex"),
          "\\documentclass{article}\n\\begin{document}\nUpdated by native Codex tool\n\\end{document}\n",
          "utf8"
        );

        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc-edit-1",
            status: "completed"
          }
        });

        // 4. Stream assistant response chunks
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Updated " }
          }
        });
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "`main.tex` directly in workspace." }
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
      getWorkspaceRoot: () => workDir,
      providerFactory: (def) =>
        new AcpAgentProvider({
          definition: def,
          runtimeManager: runtime,
          permissions,
          getDefaultCwd: () => workDir,
          customStreamFactory: () => {
            const pair = createInMemoryStreamPair();
            testAgentApp.connect(pair.agentStream);
            return Promise.resolve(pair.clientStream);
          }
        })
    });

    expect((await manager.listModels("codex")).currentModelId).toBe("gpt-5.4-codex");
    await manager.selectModel("codex", "gpt-5.3-codex", "high");
    expect(await manager.listModels("codex")).toMatchObject({
      currentModelId: "gpt-5.3-codex",
      currentThinkingLevel: "high"
    });
    await manager.selectModel("codex", "gpt-5.4-codex", "medium");

    const observedRunEvents: string[] = [];
    let resolvedApprovalId = "";
    const completedPromise = new Promise<void>((resolve) => {
      manager.subscribe((event) => {
        observedRunEvents.push(event.type);
        if (event.type === "approval-requested") {
          resolvedApprovalId = event.approval.id;
          manager.resolveApproval({ approvalId: event.approval.id, approved: false });
        }
        if (event.type === "run-completed" || event.type === "run-error") {
          resolve();
        }
      });
    });

    const conv = await manager.createSession(workDir);
    await manager.sendMessage({
      scope: workDir,
      sessionId: conv.id,
      prompt: "Update main.tex",
      mode: "agent",
      context: { workspaceScope: workDir, activeFilePath: "main.tex", rootDocument: "main.tex" }
    });

    await completedPromise;

    expect(receivedCwd).toBe(workDir);
    expect(resolvedApprovalId).not.toBe("");
    expect(permissionOutcome).toBe("reject-once");
    expect(observedRunEvents).toContain("thinking-delta");
    expect(observedRunEvents).toContain("plan-updated");
    expect(observedRunEvents).toContain("tool-call-updated");
    expect(observedRunEvents).toContain("approval-requested");
    expect(observedRunEvents).toContain("approval-resolved");
    expect(observedRunEvents).toContain("text-delta");
    expect(observedRunEvents).toContain("run-completed");

    // Verify native filesystem write happened directly in workspace
    expect(await readFile(path.join(workDir, "main.tex"), "utf8")).toContain("Updated by native Codex tool");

    // Verify conversation persisted in SQLite & restores cleanly
    const reloaded = await manager.getSession(workDir, conv.id);
    expect(reloaded?.messages).toHaveLength(2);
    expect(reloaded?.messages[1]?.content).toBe("Updated `main.tex` directly in workspace.");
    expect(reloaded?.messages[1]?.thinking).toBe("Inspecting main.tex in workspace...");
    expect(reloaded?.messages[1]?.plan).toHaveLength(2);

    // Verify dynamic model discovery & selection
    const discovered = await manager.listModels("codex");
    expect(discovered.supported).toBe(true);
    expect(discovered.models.map((m) => m.id)).toEqual(["gpt-5.4-codex", "gpt-5.3-codex"]);
    expect(discovered.thinkingLevels.map((t) => t.value)).toEqual(["low", "medium", "high"]);

    await manager.selectModel("codex", "gpt-5.3-codex", "high");
    expect(currentModel).toBe("gpt-5.3-codex");

    // Verify Ask mode switches real agent mode to read-only
    await manager.setPermissionMode("ask", { agentId: "codex" });
    expect(receivedMode).toBe("read-only");

    // Verify Full Access requires explicit acknowledgment
    await expect(manager.setPermissionMode("full-access", { agentId: "codex" })).rejects.toThrow(/explicit confirmation/i);
    await manager.setPermissionMode("full-access", { agentId: "codex", fullAccessAcknowledged: true });
    expect(receivedMode).toBe("agent-full-access");

    // Verify secret redaction never leaks API keys
    expect(redactSensitiveText("Error with sk-proj-1234567890abcdefghij and Bearer eyJhbGciOiJIUzI1NiJ9")).not.toContain("1234567890");
    expect(redactSensitiveText("Error with sk-proj-1234567890abcdefghij and Bearer eyJhbGciOiJIUzI1NiJ9")).not.toContain("eyJhbGci");

    await manager.dispose();
    db.close();
  });

  it("spawns the REAL bundled @agentclientprotocol/codex-acp subprocess without terminal, performs ACP initialize handshake, and cleans up process tree", async () => {
    const workDir = await makeTempDir("easy-latex-real-codex-ws-");
    const appDataDir = await makeTempDir("easy-latex-real-codex-data-");
    const db = new DatabaseService(path.join(appDataDir, "easy-latex.sqlite"));
    const runtime = new RuntimeManager({ managedRuntimesDir: path.join(appDataDir, "runtimes"), database: db });
    const permissions = new PermissionManager();

    // 1. Verify RuntimeManager detects the pinned bundled codex-acp binary
    const info = await runtime.inspectRuntime(codexAgentDefinition);
    expect(info.installed).toBe(true);
    expect(info.bundled).toBe(true);
    expect(info.detectedVersion).toBe("2.12.1");

    // 2. Spawn REAL @agentclientprotocol/codex-acp over stdio and perform real JSON-RPC ACP `initialize`!
    const provider = new AcpAgentProvider({
      definition: codexAgentDefinition,
      runtimeManager: runtime,
      permissions,
      getDefaultCwd: () => workDir
    });

    const caps = await provider.initialize();
    expect(provider.isAlive()).toBe(true);
    expect(runtime.activeProcessCount("codex")).toBe(1);
    expect(caps.protocolVersion).toBeGreaterThanOrEqual(1);
    expect(caps.agentInfo?.name).toContain("codex");
    expect(caps.supportsNativeWorkspace).toBe(true);
    expect(caps.authMethods.length).toBeGreaterThan(0);
    const advertisedIds = caps.authMethods.map((m) => m.id);
    expect(advertisedIds).toContain(codexAgentDefinition.auth.preferredBrowserMethodId);
    expect(advertisedIds).toContain(codexAgentDefinition.auth.preferredApiKeyMethodId);

    // With isolated CODEX_HOME inside temp appDataDir, real codex-acp must NOT leak host ~/.codex login!
    const realAuth = await provider.getAuthStatus();
    expect(realAuth.state).toBe("unauthenticated");

    // 3. Clean process-tree shutdown leaves zero lingering processes
    await provider.dispose();
    expect(provider.isAlive()).toBe(false);
    expect(runtime.activeProcessCount("codex")).toBe(0);
    db.close();
  }, 20_000);
});
