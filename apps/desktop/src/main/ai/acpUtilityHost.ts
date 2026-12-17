import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";

interface UtilityStdinMessage {
  type?: unknown;
  chunk?: unknown;
}

interface ElectronParentPort {
  on(event: "message", listener: (event: { data: unknown }) => void): void;
  start?(): void;
}

/**
 * Lightweight Electron `utilityProcess` host for running bundled JS ACP adapters (such as
 * `@agentclientprotocol/codex-acp`) without requiring Node.js on the user's machine and while
 * keeping `FuseV1Options.RunAsNode: false` and `OnlyLoadAppFromAsar: true` intact.
 *
 * Electron's `utilityProcess.fork()` pipes `stdout`/`stderr` natively and delivers `stdin` bytes
 * over `process.parentPort`, which this host bridges into a virtual `process.stdin` stream before
 * dynamically importing the target ACP entrypoint.
 */
const targetEntry = process.argv[2];
const forwardedArgs = process.argv.slice(3);

if (!targetEntry) {
  process.stderr.write("Missing ACP script entrypoint argument.\n");
  process.exit(1);
}

const virtualStdin = new PassThrough();
// Electron exposes stdin as a non-configurable getter. Only the adapter in
// this utility process needs to see the stream fed by parentPort.
globalThis.process = new Proxy(process, {
  get(target, key): unknown {
    return key === "stdin" ? virtualStdin : Reflect.get(target, key);
  }
});

const parentPort = (process as NodeJS.Process & { parentPort?: ElectronParentPort }).parentPort;
if (parentPort) {
  parentPort.on("message", ({ data }) => {
    if (!data || typeof data !== "object") return;
    const msg = data as UtilityStdinMessage;
    if (msg.type === "stdin") {
      if (typeof msg.chunk === "string") {
        virtualStdin.write(Buffer.from(msg.chunk, "utf8"));
      } else if (msg.chunk instanceof Uint8Array) {
        virtualStdin.write(Buffer.from(msg.chunk));
      } else if (ArrayBuffer.isView(msg.chunk)) {
        virtualStdin.write(Buffer.from(msg.chunk.buffer, msg.chunk.byteOffset, msg.chunk.byteLength));
      }
    } else if (msg.type === "stdin-end") {
      virtualStdin.end();
    }
  });
  parentPort.start?.();
}

process.argv = [process.execPath, targetEntry, ...forwardedArgs];

const targetUrl = pathToFileURL(targetEntry).href;
void import(/* @vite-ignore */ targetUrl).catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`ACP utility host failed to load adapter: ${message}\n`);
  process.exit(1);
});
