import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiGatewayEvent, AiRunEvent } from "@easy-latex/shared-types";
import { AiChatService, buildStage1SystemPrompt } from "../src/main/services/ai/AiChatService";
import { DeviceIdentity } from "../src/main/services/ai/DeviceIdentity";
import { GatewayLlmProvider } from "../src/main/services/ai/GatewayLlmProvider";
import { SessionStore } from "../src/main/services/ai/SessionStore";
import { FileManager } from "../src/main/services/filesystem/FileManager";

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

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(dir => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
});

describe("Desktop Stage 1 AI Services", () => {
  it("persists an opaque device identity across instances", async () => {
    const dir = await makeTempDir("easy-latex-device-");
    const file = path.join(dir, "ai-device.json");
    const first = new DeviceIdentity(file);
    const id1 = await first.getId();
    expect(id1).toMatch(/^[a-f0-9]{48}$/);

    const second = new DeviceIdentity(file);
    expect(await second.getId()).toBe(id1);
  });

  it("stores local workspace sessions inside .easy-latex/agent/sessions and rejects invalid IDs", async () => {
    const workspaceDir = await makeTempDir("easy-latex-ws-");
    const fallbackDir = await makeTempDir("easy-latex-fallback-");
    const files = new FileManager();
    await files.setWorkspace(workspaceDir);

    const store = new SessionStore(fallbackDir, files);
    const created = await store.create(files.getWorkspaceRoot());
    const storedPath = path.join(files.getWorkspaceRoot(), ".easy-latex", "agent", "sessions", `${created.id}.json`);
    expect((await stat(storedPath)).isFile()).toBe(true);

    const listed = await store.list(files.getWorkspaceRoot());
    expect(listed.map(item => item.id)).toEqual([created.id]);

    // Shared scopes fall back outside the local workspace cleanly.
    const sharedSession = await store.create("shared:project-1");
    expect((await store.list("shared:project-1")).map(item => item.id)).toEqual([sharedSession.id]);

    await expect(store.get(files.getWorkspaceRoot(), "../evil")).rejects.toThrow(/Invalid AI session/i);
  });

  it("streams a full chat turn, persists messages, and passes active file context to the gateway", async () => {
    const workspaceDir = await makeTempDir("easy-latex-chat-");
    const fallbackDir = await makeTempDir("easy-latex-chat-fb-");
    const files = new FileManager();
    await files.setWorkspace(workspaceDir);

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      gatewaySse([
        { type: "meta", provider: "Gemini", model: "gemini-2.5-flash", fallbackUsed: false, remainingDaily: 14 },
        { type: "text-delta", text: "Hãy thêm gói " },
        { type: "text-delta", text: "`amsmath`." },
        { type: "done", stopReason: "end_turn" }
      ])
    );

    const gateway = new GatewayLlmProvider(
      "https://example.supabase.co/functions/v1/easy-latex-api",
      { getAccessToken: () => Promise.resolve(null) },
      { getId: () => Promise.resolve("a".repeat(48)) },
      fetchMock
    );
    const store = new SessionStore(fallbackDir, files);
    const service = new AiChatService(gateway, store);
    const received: AiRunEvent[] = [];
    service.subscribe(event => received.push(event));

    const scope = files.getWorkspaceRoot();
    const session = await service.createSession(scope);
    await service.sendMessage({
      scope,
      sessionId: session.id,
      prompt: "Sửa lỗi môi trường align giúp tôi",
      context: {
        workspaceScope: scope,
        projectName: "Report",
        rootDocument: "main.tex",
        compilerEngine: "pdflatex",
        activeFilePath: "main.tex",
        activeFileContent: "\\documentclass{article}\n\\begin{document}\n\\begin{align}x=1\\end{align}\n\\end{document}",
        cursorLine: 3,
        diagnostics: [{ severity: "error", file: "main.tex", line: 3, message: "Environment align undefined" }]
      }
    });

    await vi.waitFor(() => {
      expect(received.some(event => event.type === "run-completed")).toBe(true);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0]!;
    expect((init?.headers as Record<string, string>)["X-Easy-Latex-Device"]).toBe("a".repeat(48));
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "") as { systemPrompt: string };
    expect(body.systemPrompt).toContain("Environment align undefined");
    expect(body.systemPrompt).toContain("main.tex");

    const persisted = await service.getSession(scope, session.id);
    expect(persisted?.title).toBe("Sửa lỗi môi trường align giúp tôi");
    expect(persisted?.messages).toHaveLength(2);
    expect(persisted?.messages[1]).toMatchObject({
      role: "assistant",
      content: "Hãy thêm gói `amsmath`.",
      status: "completed",
      providerLabel: "Gemini"
    });
  });

  it("handles cancellation and quota errors cleanly", async () => {
    const dir = await makeTempDir("easy-latex-cancel-");
    const store = new SessionStore(dir);

    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { code: "quota_exceeded", message: "Out of guest quota.", requiresSignIn: true },
          { status: 429 }
        )
      );

    const gateway = new GatewayLlmProvider(
      "https://example.supabase.co/functions/v1/easy-latex-api",
      { getAccessToken: () => Promise.resolve(null) },
      { getId: () => Promise.resolve("b".repeat(48)) },
      fetchMock
    );
    const service = new AiChatService(gateway, store);
    const events: AiRunEvent[] = [];
    service.subscribe(event => events.push(event));

    const session = await service.createSession("scope-1");
    await service.sendMessage({ scope: "scope-1", sessionId: session.id, prompt: "Xin chào" });

    await vi.waitFor(() => {
      expect(events.some(event => event.type === "run-error")).toBe(true);
    });
    const errorEvent = events.find(event => event.type === "run-error");
    expect(errorEvent).toMatchObject({
      type: "run-error",
      code: "quota_exceeded",
      requiresSignIn: true
    });
  });

  it("clips oversized active file context around the cursor line", () => {
    const huge = Array.from({ length: 1000 }, (_, index) => `% Line ${index + 1} ${"x".repeat(30)}`).join("\n");
    const prompt = buildStage1SystemPrompt({
      workspaceScope: "/tmp/doc",
      activeFilePath: "long.tex",
      activeFileContent: huge,
      cursorLine: 500
    });
    expect(prompt).toContain("Excerpt around line 500 of 1000");
    expect(prompt).toContain("500: % Line 500");
  });
});
