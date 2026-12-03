import { Readable, Writable } from "node:stream";
import { ndJsonStream, type Stream } from "@agentclientprotocol/sdk";
import type { ManagedProcessHandle } from "../../runtime/runtime-manager";

const MAX_STDERR_CHARS = 16_384;

export interface AcpTransportHandle {
  readonly stream: Stream;
  readonly isClosed: () => boolean;
  readonly getRecentStderr: () => string;
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): () => void;
  close(): Promise<void>;
}

/**
 * Wraps a spawned ACP agent subprocess's stdio into a Web Streams NDJSON ACP transport
 * while keeping a redacted stderr buffer and reliable process-tree disposal.
 */
export function createStdioAcpTransport(processHandle: ManagedProcessHandle): AcpTransportHandle {
  const { stdin, stdout, stderr } = processHandle;
  if (!stdin || !stdout) {
    throw new Error(`ACP process for "${processHandle.agentId}" does not expose piped stdin/stdout.`);
  }

  let closed = false;
  let stderrBuffer = "";
  const exitListeners = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();

  stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    stderrBuffer = (stderrBuffer + text).slice(-MAX_STDERR_CHARS);
  });

  processHandle.onExit((code, signal) => {
    closed = true;
    for (const listener of exitListeners) {
      listener(code, signal);
    }
  });

  const writable = Writable.toWeb(stdin) as WritableStream<Uint8Array>;
  const readable = Readable.toWeb(stdout) as ReadableStream<Uint8Array>;
  const stream = ndJsonStream(writable, readable);

  return {
    stream,
    isClosed: () => closed || processHandle.isExited(),
    getRecentStderr: () => stderrBuffer.trim(),
    onExit(listener) {
      exitListeners.add(listener);
      return () => exitListeners.delete(listener);
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      try {
        stdin.end();
      } catch {
        // Ignore already-closed stdin.
      }
      await processHandle.kill();
    }
  };
}
