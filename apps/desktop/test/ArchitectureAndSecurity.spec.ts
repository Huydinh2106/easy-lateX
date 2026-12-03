import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CredentialService, redactSensitiveText } from "../src/main/services/credentials/CredentialService";
import { assertSafeExternalUrl, assertTrustedSender } from "../src/main/security/ipcGuard";
import { assertSafeWorkspaceTarget } from "../src/main/security/workspaceBoundary";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function listTsFiles(dir: string): Promise<string[]> {
  const results: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...await listTsFiles(full));
    } else if (entry.isFile() && /\.(?:ts|tsx|mts|cts)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function extractImportSpecifiers(source: string): string[] {
  const specs: string[] = [];
  const regex = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    const spec = match[1] ?? match[2];
    if (spec) specs.push(spec);
  }
  return specs;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("Architecture boundaries & security controls", () => {
  const desktopRoot = path.resolve(__dirname, "..");
  const repoRoot = path.resolve(desktopRoot, "../..");

  it("enforces strict layer isolation: renderer never imports Node/main/AI/MCP and shared never imports main/renderer/providers", async () => {
    const rendererFiles = await listTsFiles(path.join(desktopRoot, "src/renderer"));
    expect(rendererFiles.length).toBeGreaterThan(10);

    for (const file of rendererFiles) {
      const source = await readFile(file, "utf8");
      const specs = extractImportSpecifiers(source);
      for (const spec of specs) {
        expect(spec, `${path.relative(desktopRoot, file)} must not import Node builtins`).not.toMatch(/^node:/);
        expect(spec, `${path.relative(desktopRoot, file)} must not import electron`).not.toBe("electron");
        expect(spec, `${path.relative(desktopRoot, file)} must not import main process`).not.toMatch(/(?:^|\/)main(?:\/|$)/);
        expect(spec, `${path.relative(desktopRoot, file)} must not import AI backend`).not.toMatch(/(?:\.\.\/)+ai(?:\/|$)/);
        expect(spec, `${path.relative(desktopRoot, file)} must not import MCP server`).not.toMatch(/(?:\.\.\/)+mcp(?:\/|$)/);
      }
    }

    const sharedFiles = [
      ...await listTsFiles(path.join(desktopRoot, "src/shared")),
      ...await listTsFiles(path.join(repoRoot, "packages/shared-types/src"))
    ];
    expect(sharedFiles.length).toBeGreaterThan(5);

    for (const file of sharedFiles) {
      const source = await readFile(file, "utf8");
      const specs = extractImportSpecifiers(source);
      for (const spec of specs) {
        expect(spec, `${path.relative(repoRoot, file)} must not import electron`).not.toBe("electron");
        expect(spec, `${path.relative(repoRoot, file)} must not import main`).not.toMatch(/(?:^|\/)main(?:\/|$)/);
        expect(spec, `${path.relative(repoRoot, file)} must not import renderer`).not.toMatch(/(?:^|\/)renderer(?:\/|$)/);
        expect(spec, `${path.relative(repoRoot, file)} must not import providers`).not.toMatch(/(?:^|\/)providers(?:\/|$)/);
      }
    }

    // Legacy parallel AI implementation must be completely removed.
    expect(existsSync(path.join(desktopRoot, "src/main/services/ai"))).toBe(false);
  });

  it("enforces hardened BrowserWindow webPreferences and local TeX Live security boundaries (no Docker, no shell escape)", async () => {
    const windowSource = await readFile(path.join(desktopRoot, "src/main/windows/mainWindow.ts"), "utf8");
    expect(windowSource).toContain("contextIsolation: true");
    expect(windowSource).toContain("nodeIntegration: false");
    expect(windowSource).toContain("sandbox: true");
    expect(windowSource).toContain("webSecurity: true");
    expect(windowSource).toContain("allowRunningInsecureContent: false");

    // Legacy Docker compiler must be completely removed.
    expect(existsSync(path.join(desktopRoot, "src/main/services/compiler/DockerLatexCompiler.ts"))).toBe(false);
    expect(existsSync(path.join(desktopRoot, "docker"))).toBe(false);

    const compilerSource = await readFile(path.join(desktopRoot, "src/main/services/compiler/LocalTeXLiveCompiler.ts"), "utf8");
    expect(compilerSource).toContain("-no-shell-escape");

    const pathsSource = await readFile(path.join(desktopRoot, "src/main/services/compiler/texlive/TeXLivePaths.ts"), "utf8");
    expect(pathsSource).toContain('env.shell_escape = "f"');
    expect(pathsSource).toContain('env.openout_any = "p"');

    const managerSource = await readFile(path.join(desktopRoot, "src/main/services/compiler/texlive/TeXLiveManager.ts"), "utf8");
    expect(managerSource).toContain("shell: false");
  });

  it("blocks untrusted IPC senders, unsafe external URLs, and workspace symlink/traversal escapes", async () => {
    const fakeMainFrame = { id: 1 };
    const trusted = { id: 10, mainFrame: fakeMainFrame } as unknown as Electron.WebContents;
    expect(() =>
      assertTrustedSender(
        { sender: { id: 10 }, senderFrame: fakeMainFrame } as unknown as Electron.IpcMainInvokeEvent,
        trusted
      )
    ).not.toThrow();
    expect(() =>
      assertTrustedSender(
        { sender: { id: 99 }, senderFrame: fakeMainFrame } as unknown as Electron.IpcMainInvokeEvent,
        trusted
      )
    ).toThrow(/untrusted/i);
    expect(() =>
      assertTrustedSender(
        { sender: { id: 10 }, senderFrame: { id: 2 } } as unknown as Electron.IpcMainInvokeEvent,
        trusted
      )
    ).toThrow(/untrusted/i);

    expect(assertSafeExternalUrl("https://auth.openai.com/login").hostname).toBe("auth.openai.com");
    expect(() => assertSafeExternalUrl("http://example.com")).toThrow(/https/i);
    expect(() => assertSafeExternalUrl("file:///etc/passwd")).toThrow(/https/i);
    expect(() => assertSafeExternalUrl("javascript:alert(1)")).toThrow(/https/i);
    expect(() => assertSafeExternalUrl("https://user:pass@example.com")).toThrow(/credentials/i);

    const workspace = await makeTempDir("easy-latex-sec-ws-");
    const outside = await makeTempDir("easy-latex-sec-out-");
    await writeFile(path.join(workspace, "main.tex"), "hello", "utf8");
    await writeFile(path.join(outside, "secret.txt"), "topsecret", "utf8");
    await symlink(path.join(outside, "secret.txt"), path.join(workspace, "leak.tex"));

    const safe = await assertSafeWorkspaceTarget(workspace, "main.tex");
    expect(safe.relativePath).toBe("main.tex");
    await expect(assertSafeWorkspaceTarget(workspace, "../outside.tex", { allowMissing: true })).rejects.toThrow(/escapes/i);
    await expect(assertSafeWorkspaceTarget(workspace, "leak.tex")).rejects.toThrow(/symbolic link/i);
    await expect(assertSafeWorkspaceTarget(workspace, ".git/config", { allowMissing: true })).rejects.toThrow(/protected/i);
  });

  it("encrypts credentials at rest and redacts API keys and bearer tokens from logs", async () => {
    const dir = await makeTempDir("easy-latex-cred-");
    const storePath = path.join(dir, "vault.json");
    const vault = new CredentialService(storePath, {
      available: () => true,
      encrypt: (plain) => Buffer.from(`ENC:${Buffer.from(plain, "utf8").toString("base64")}`, "utf8"),
      decrypt: (buf) => {
        const str = buf.toString("utf8");
        if (!str.startsWith("ENC:")) throw new Error("Invalid cipher");
        return Buffer.from(str.slice(4), "base64").toString("utf8");
      }
    });

    await vault.setSecret("agent:codex", "apiKey", "sk-live-supersecret1234567890");
    const rawDisk = await readFile(storePath, "utf8");
    expect(rawDisk).not.toContain("sk-live-supersecret1234567890");
    expect(await vault.getSecret("agent:codex", "apiKey")).toBe("sk-live-supersecret1234567890");

    const sampleLog = [
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef1234567890",
      "OPENAI_API_KEY=sk-proj-1234567890abcdefghij",
      "ANTHROPIC_API_KEY=sk-ant-api03-1234567890abcdefghij",
      "GEMINI_API_KEY=AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz12345"
    ].join("\n");
    const redacted = redactSensitiveText(sampleLog);
    expect(redacted).not.toContain("sk-proj-");
    expect(redacted).not.toContain("sk-ant-");
    expect(redacted).not.toContain("AIzaSy");
    expect(redacted).not.toContain("eyJhbGci");
  });
});
