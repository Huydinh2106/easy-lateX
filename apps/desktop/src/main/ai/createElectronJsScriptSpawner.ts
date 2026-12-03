import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { utilityProcess } from "electron";
import type { JsScriptProcessSpawner, JsScriptSpawnRequest, SpawnedJsScriptProcess } from "../../ai/runtime/runtime-manager";

const GRACEFUL_SHUTDOWN_MS = 600;

/**
 * Creates a `JsScriptProcessSpawner` backed by Electron's built-in `utilityProcess.fork()`.
 * Runs JS ACP adapters (e.g. bundled `@agentclientprotocol/codex-acp`) inside Electron's own
 * V8/Node runtime with zero system Node.js dependency and full compatibility with `RunAsNode: false`.
 */
export function createElectronJsScriptSpawner(hostScriptPath?: string): JsScriptProcessSpawner {
  const resolvedHostPath = hostScriptPath ?? path.join(__dirname, "acp-utility-host.js");

  return (request: JsScriptSpawnRequest): SpawnedJsScriptProcess => {
    const cleanEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.env)) {
      if (typeof value === "string") {
        cleanEnv[key] = value;
      }
    }

    const child = utilityProcess.fork(resolvedHostPath, [request.entryPath, ...request.args], {
      cwd: request.cwd,
      env: cleanEnv,
      stdio: "pipe",
      serviceName: `Easy LaTeX ACP (${request.agentId})`
    });

    const stdout = new PassThrough();
    const stderr = new PassThrough();
    child.stdout?.pipe(stdout);
    child.stderr?.pipe(stderr);

    let exited = false;
    let stdinEnded = false;
    const exitListeners = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();

    child.once("exit", (code) => {
      exited = true;
      if (!child.stdout) stdout.end();
      if (!child.stderr) stderr.end();
      for (const listener of exitListeners) {
        listener(code, null);
      }
    });

    const stdin = new Writable({
      write(chunk: Buffer | string, encoding: BufferEncoding, callback: (error?: Error | null) => void) {
        if (exited || stdinEnded) {
          callback();
          return;
        }
        try {
          const bytes = typeof chunk === "string" ? Buffer.from(chunk, encoding) : chunk;
          child.postMessage({ type: "stdin", chunk: Uint8Array.from(bytes) });
          callback();
        } catch (error) {
          callback(error instanceof Error ? error : new Error(String(error)));
        }
      },
      final(callback: (error?: Error | null) => void) {
        if (!exited && !stdinEnded) {
          stdinEnded = true;
          try {
            child.postMessage({ type: "stdin-end" });
          } catch {
            // Utility process already terminated.
          }
        }
        callback();
      }
    });

    const kill = async (): Promise<void> => {
      if (exited) return;
      if (!stdinEnded) {
        stdinEnded = true;
        try {
          child.postMessage({ type: "stdin-end" });
        } catch {
          // Ignore if already closed.
        }
      }

      await new Promise<void>((resolve) => {
        if (exited) {
          resolve();
          return;
        }
        const finish = () => {
          clearTimeout(timer);
          resolve();
        };
        child.once("exit", finish);
        const timer = setTimeout(() => {
          try {
            child.kill();
          } catch {
            // Ignore if already exited.
          }
          finish();
        }, GRACEFUL_SHUTDOWN_MS);
      });
    };

    return {
      stdin,
      stdout,
      stderr,
      isExited: () => exited,
      onExit: (listener) => {
        exitListeners.add(listener);
        return () => exitListeners.delete(listener);
      },
      kill
    };
  };
}
