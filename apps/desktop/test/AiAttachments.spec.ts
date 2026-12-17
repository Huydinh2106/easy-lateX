import type { AiMessageAttachment, AiSendMessageInput } from "@easy-latex/shared-types";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js/lib/zip-core-native.js";
import type { BrowserWindow } from "electron";
import { describe, expect, it, vi } from "vitest";
import type { AgentManager } from "../src/ai/core/agent-manager";
import { registerAiIpc } from "../src/main/ipc/ai.ipc";
import { channels } from "../src/main/ipc/channels";
import {
  AI_ATTACHMENT_ACCEPT, MAX_EXTRACTED_TEXT_CHARS, readAiAttachmentFiles
} from "../src/renderer/features/ai/aiAttachments";

const handlers = vi.hoisted(() => new Map<string, (event: unknown, data: unknown) => Promise<AiSendMessageInput>>());
vi.mock("electron", () => ({ ipcMain: { handle: handlers.set.bind(handlers) } }));

function send(attachments: AiMessageAttachment[]) {
  const frame = {};
  const agent = { sendMessage: (input: AiSendMessageInput) => input } as unknown as AgentManager;
  registerAiIpc(agent, () => ({ webContents: { id: 1, mainFrame: frame } } as BrowserWindow));
  return handlers.get(channels.aiSend)!({ sender: { id: 1 }, senderFrame: frame }, {
    scope: "paper", sessionId: "12345678", prompt: "", attachments
  });
}

async function zip(entries: Record<string, Uint8Array | string>) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const [name, data] of Object.entries(entries)) {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    await writer.add(name, new Uint8ArrayReader(bytes), { level: typeof data === "string" ? 6 : 0 });
  }
  return new File([await writer.close()], "thuc-nghiem.ZIP", { type: "application/x-zip-compressed" });
}

describe("AI file attachments", () => {
  it("reads a bounded UTF-8 prefix from large text files and sends the original size through IPC", async () => {
    const file = new File(["ế".repeat(4 * 1024 * 1024)], "chapter.tex");
    const slice = vi.spyOn(file, "slice");
    const { added, errors } = await readAiAttachmentFiles([file], 0);
    expect(errors).toEqual([]);
    expect(slice).toHaveBeenCalledWith(0, 4 * MAX_EXTRACTED_TEXT_CHARS);
    const sent = await send(added);
    expect(sent.attachments?.[0]).toMatchObject({
      name: "chapter.tex", size: file.size, kind: "file",
      textContent: "ế".repeat(MAX_EXTRACTED_TEXT_CHARS) + "\n... [truncated]"
    });
    await expect(send([{ ...added[0]!, textContent: "x".repeat(250_001) }])).rejects.toThrow();
  });

  it("sends one ZIP over 10 MB as source text, without including embedded binary or hidden files", async () => {
    expect(AI_ATTACHMENT_ACCEPT.split(",")).toContain(".zip");
    const file = await zip({
      "paper/image.png": new Uint8Array(11 * 1024 * 1024),
      "paper/refs.bib": "@book{knuth}",
      "paper/main.log": "build log",
      "paper/.env": "private",
      "paper/chapters/intro.tex": "Chương một",
      "./paper/main.tex": "\\input{chapters/intro}"
    });
    expect(file.size).toBeGreaterThan(10 * 1024 * 1024);
    const slice = vi.spyOn(file, "slice");
    const { added, errors } = await readAiAttachmentFiles([file], 5);
    expect(errors).toEqual([]);
    const bytesRead = slice.mock.calls.reduce((sum, [start, end]) => sum + (end ?? file.size) - (start ?? 0), 0);
    expect(bytesRead).toBeLessThan(1024 * 1024);
    const sent = await send(added);
    expect(sent.attachments).toHaveLength(1);
    expect(sent.attachments?.[0]).toMatchObject({
      name: file.name, size: file.size, mimeType: "application/zip", kind: "file",
      textContent: "--- ./paper/main.tex ---\n\\input{chapters/intro}\n\n--- paper/chapters/intro.tex ---\nChương một\n\n--- paper/refs.bib ---\n@book{knuth}"
    });
  });

  it("stops inflating large ZIP entries once their shared text preview is full", async () => {
    const file = await zip({ "main.tex": "First", "other.tex": "x".repeat(3 * 1024 * 1024), "last.txt": "Last" });
    const { added, errors } = await readAiAttachmentFiles([file], 0);
    expect(errors).toEqual([]);
    const text = added[0]?.textContent;
    expect(text).toContain("First");
    expect(text).toHaveLength(MAX_EXTRACTED_TEXT_CHARS + "\n... [truncated]".length);
    expect(text?.endsWith("[truncated]")).toBe(true);
  });

  it("reports unreadable archives and keeps the limits for images and PDFs", async () => {
    const large = new Uint8Array(9 * 1024 * 1024);
    const { added, errors } = await readAiAttachmentFiles([
      new File(["broken"], "broken.zip"),
      await zip({ "image.png": new Uint8Array([1, 2, 3]) }),
      new File([large], "photo.png"),
      new File([large], "paper.pdf"),
      new File([large], "raw.bin")
    ], 0);
    expect(added).toEqual([]);
    expect(errors[0]).toContain("Could not read ZIP");
    expect(errors[1]).toContain("No readable text files");
    expect(errors[2]).toContain("5 MB");
    expect(errors[3]).toContain("8 MB");
    expect(errors[4]).toContain("Unsupported binary");
  });
});
