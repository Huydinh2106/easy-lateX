import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtifactRegistry } from "../src/main/services/compiler/ArtifactRegistry";
import { CompileManager } from "../src/main/services/compiler/CompileManager";
import type { CompilerBackend, CompilerRequest } from "../src/main/services/compiler/CompilerBackend";
import { FileManager } from "../src/main/services/filesystem/FileManager";
import { EditorStateService } from "../src/main/services/project/EditorStateService";
import { ProjectService } from "../src/main/services/project/ProjectService";
import { SettingsManager } from "../src/main/services/settings/SettingsManager";
import { FileWatcher } from "../src/main/services/watcher/FileWatcher";
import { EasyLatexMcpServer } from "../src/mcp/server";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
});

describe("EasyLatexMcpServer", () => {
  it("exposes specialized LaTeX & editor MCP tools wired to live services, enforces Bearer auth and Ask mode restrictions", async () => {
    const rootDir = await makeTempDir("easy-latex-mcp-ws-");
    const dataDir = await makeTempDir("easy-latex-mcp-data-");

    await writeFile(
      path.join(rootDir, "main.tex"),
      "\\documentclass{article}\n\\begin{document}\nHello \\cite{knuth1984}\n\\end{document}\n",
      "utf8"
    );
    await writeFile(
      path.join(rootDir, "refs.bib"),
      `@book{knuth1984,\n  author = {Donald E. Knuth},\n  title = {The TeXbook},\n  year = {1984}\n}\n`,
      "utf8"
    );

    const files = new FileManager();
    const watcher = new FileWatcher();
    const settings = new SettingsManager(path.join(dataDir, "settings.json"), dataDir);
    await settings.load();
    const artifacts = new ArtifactRegistry(path.join(dataDir, "runtime-snaps"));
    const project = new ProjectService(files, watcher, settings, undefined, artifacts);
    await project.openPath(rootDir);

    const editorState = new EditorStateService();
    editorState.updateSnapshot({
      workspacePath: files.getWorkspaceRoot(),
      activeDocument: {
        path: "main.tex",
        content: "\\documentclass{article}\n% unsaved buffer edit\n\\begin{document}\nHi\n\\end{document}\n",
        dirty: true,
        cursorLine: 2,
        cursorColumn: 5
      },
      openDocuments: [{
        path: "main.tex",
        content: "\\documentclass{article}\n% unsaved buffer edit\n\\begin{document}\nHi\n\\end{document}\n",
        dirty: true,
        cursorLine: 2,
        cursorColumn: 5
      }],
      selection: {
        path: "main.tex",
        startLine: 2,
        endLine: 2,
        text: "% unsaved buffer edit",
        sourceMode: "code"
      },
      pdf: { pdfUrl: "easy-latex://pdf/11111111-1111-4111-8111-111111111111", currentPage: 1, pageCount: 4 }
    });

    const compileMock = vi.fn<CompilerBackend["compile"]>(async (req: CompilerRequest) => {
      await mkdir(req.outputDirectory, { recursive: true });
      const pdfPath = path.join(req.outputDirectory, "main.pdf");
      await writeFile(pdfPath, "%PDF-1.7 test");
      return {
        success: true,
        cancelled: false,
        exitCode: 0,
        duration: 150,
        log: "build ok",
        pdfPath,
        errors: [],
        warnings: [{ severity: "warning", message: "Overfull hbox", file: "main.tex", line: 3 }]
      };
    });

    const compiler = new CompileManager({ compile: compileMock, cancel: vi.fn() }, project, files, settings, artifacts);
    const mcp = new EasyLatexMcpServer({ files, project, settings, compiler, editorState, hostPlatform: "darwin" });
    await mcp.start();

    const [agentSpec] = await mcp.getSessionServers(files.getWorkspaceRoot(), "agent");
    expect(agentSpec?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[a-f0-9]{24}$/);

    // 1. Unauthorized request MUST be rejected with 401
    const unauth = await fetch(agentSpec!.url!, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
    });
    expect(unauth.status).toBe(401);

    // 2. Authenticated MCP Client connects over Streamable HTTP and lists ONLY specialized tools
    const headers: Record<string, string> = {};
    for (const h of agentSpec!.headers ?? []) headers[h.name] = h.value;

    const client = new Client({ name: "test-acp-agent", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(agentSpec!.url!), {
      requestInit: { headers }
    });
    await client.connect(transport);

    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name);
    expect(names).toContain("get_active_document");
    expect(names).toContain("get_selected_text");
    expect(names).toContain("get_editor_buffer");
    expect(names).toContain("set_compiler_engine");
    expect(names).toContain("set_auto_compile");
    expect(names).toContain("compile_latex");
    expect(names).toContain("get_compile_errors");
    expect(names).toContain("navigate_pdf");
    expect(names).toContain("get_bibliography_entries");
    expect(names).toContain("search_academic_references");
    expect(names).toContain("get_easy_latex_guide");
    // Must NOT duplicate generic filesystem or shell tools!
    expect(names).not.toContain("read_file");
    expect(names).not.toContain("write_file");
    expect(names).not.toContain("execute_command");

    // 2b. Call get_easy_latex_guide -> defaults to macOS guide on darwin and supports explicit windows-linux guide
    const macGuideRes = await client.callTool({ name: "get_easy_latex_guide", arguments: {} });
    const macGuide = JSON.parse((macGuideRes.content as Array<{ text: string }>)[0]!.text) as {
      currentHostOs: string;
      guidePlatform: string;
      content: string;
    };
    expect(macGuide.currentHostOs).toBe("macOS");
    expect(macGuide.guidePlatform).toBe("macos");
    expect(macGuide.content).toContain("LaTeX Engine");
    expect(macGuide.content).toContain("⌘R");

    const winGuideRes = await client.callTool({
      name: "get_easy_latex_guide",
      arguments: { platform: "windows-linux", section: "engine" }
    });
    const winGuide = JSON.parse((winGuideRes.content as Array<{ text: string }>)[0]!.text) as {
      guidePlatform: string;
      content: string;
    };
    expect(winGuide.guidePlatform).toBe("windows-linux");
    expect(winGuide.content).toContain("Edit");
    expect(winGuide.content).toContain("LaTeX engine");

    // 2c. Call set_compiler_engine -> persists setting, notifies subscribers, and affects subsequent compile_latex calls
    const settingsListener = vi.fn();
    settings.subscribe(settingsListener);
    const switchRes = await client.callTool({
      name: "set_compiler_engine",
      arguments: { engine: "xelatex", reason: "Document uses fontspec" }
    });
    expect(switchRes.isError).toBeFalsy();
    const switchPayload = JSON.parse((switchRes.content as Array<{ text: string }>)[0]!.text) as {
      success: boolean;
      previousEngine: string;
      engine: string;
      changed: boolean;
    };
    expect(switchPayload.success).toBe(true);
    expect(switchPayload.previousEngine).toBe("pdflatex");
    expect(switchPayload.engine).toBe("xelatex");
    expect(switchPayload.changed).toBe(true);
    expect(await settings.get("compilerEngine")).toBe("xelatex");
    expect(settingsListener).toHaveBeenCalledWith(expect.objectContaining({ compilerEngine: "xelatex" }));

    // 2d. Call set_auto_compile and inspect autoCompile in get_project_settings & get_compiler_configuration
    const autoOnRes = await client.callTool({
      name: "set_auto_compile",
      arguments: { enabled: true, reason: "User requested Auto Compile" }
    });
    expect(autoOnRes.isError).toBeFalsy();
    const autoOnPayload = JSON.parse((autoOnRes.content as Array<{ text: string }>)[0]!.text) as {
      success: boolean;
      previousAutoCompile: boolean;
      autoCompile: boolean;
      changed: boolean;
    };
    expect(autoOnPayload).toMatchObject({
      success: true,
      previousAutoCompile: false,
      autoCompile: true,
      changed: true
    });
    expect(await settings.get("autoCompile")).toBe(true);
    expect(settingsListener).toHaveBeenCalledWith(expect.objectContaining({ autoCompile: true }));

    const projSettingsRes = await client.callTool({ name: "get_project_settings", arguments: {} });
    expect(JSON.parse((projSettingsRes.content as Array<{ text: string }>)[0]!.text)).toMatchObject({
      compilerEngine: "xelatex",
      autoCompile: true
    });
    const compilerConfigRes = await client.callTool({ name: "get_compiler_configuration", arguments: {} });
    expect(JSON.parse((compilerConfigRes.content as Array<{ text: string }>)[0]!.text)).toMatchObject({
      engine: "xelatex",
      autoCompile: true,
      runtime: "managed-texlive",
      autoInstallMissingPackages: true,
      shellEscapeEnabled: false
    });

    // 3. Call editor buffer tool -> returns unsaved buffer content
    const bufferRes = await client.callTool({ name: "get_editor_buffer", arguments: { path: "main.tex" } });
    const bufferText = (bufferRes.content as Array<{ text: string }>)[0]!.text;
    expect(bufferText).toContain("unsaved buffer edit");

    // 4. Call bibliography search -> finds real .bib entry
    const bibRes = await client.callTool({ name: "search_academic_references", arguments: { query: "Knuth" } });
    const bibText = (bibRes.content as Array<{ text: string }>)[0]!.text;
    expect(bibText).toContain("knuth1984");
    expect(bibText).toContain("The TeXbook");

    // 5. Call compile_latex -> invokes real CompileManager using the newly activated xelatex engine!
    const compileRes = await client.callTool({ name: "compile_latex", arguments: {} });
    expect(compileMock).toHaveBeenCalledOnce();
    expect(compileMock.mock.calls[0]?.[0].engine).toBe("xelatex");
    const compileText = (compileRes.content as Array<{ text: string }>)[0]!.text;
    expect(compileText).toContain('"success": true');
    expect(compileText).toContain('"engine": "xelatex"');

    // 6. Call get_compile_warnings -> reads warning from CompileManager.getLastResult()
    const warnRes = await client.callTool({ name: "get_compile_warnings", arguments: {} });
    const warnText = (warnRes.content as Array<{ text: string }>)[0]!.text;
    expect(warnText).toContain("Overfull hbox");

    // 7. Call navigate_pdf -> updates EditorStateService & triggers listener
    let navigatedPage = 0;
    editorState.onNavigatePdf((p) => { navigatedPage = p; });
    await client.callTool({ name: "navigate_pdf", arguments: { page: 3 } });
    expect(navigatedPage).toBe(3);

    await client.close();

    // 8. Ask mode MCP route allows get_easy_latex_guide, blocks compile_latex and set_compiler_engine,
    //    and switching back to Agent mode unblocks the SAME connected client!
    const [askSpec] = await mcp.getSessionServers(files.getWorkspaceRoot(), "ask");
    expect(askSpec?.url).toBe(agentSpec?.url);
    const askHeaders: Record<string, string> = {};
    for (const h of askSpec!.headers ?? []) askHeaders[h.name] = h.value;
    const askClient = new Client({ name: "test-ask-agent", version: "1.0.0" });
    await askClient.connect(new StreamableHTTPClientTransport(new URL(askSpec!.url!), { requestInit: { headers: askHeaders } }));

    const askGuide = await askClient.callTool({ name: "get_easy_latex_guide", arguments: {} });
    expect(askGuide.isError).toBeFalsy();

    const blockedCompile = await askClient.callTool({ name: "compile_latex", arguments: {} });
    expect(blockedCompile.isError).toBe(true);

    const blockedSwitch = await askClient.callTool({ name: "set_compiler_engine", arguments: { engine: "lualatex" } });
    expect(blockedSwitch.isError).toBe(true);
    expect(await settings.get("compilerEngine")).toBe("xelatex");

    const blockedAutoCompile = await askClient.callTool({ name: "set_auto_compile", arguments: { enabled: false } });
    expect(blockedAutoCompile.isError).toBe(true);
    expect(await settings.get("autoCompile")).toBe(true);

    // Switch mode from Ask -> Agent without reconnecting the ACP MCP client
    mcp.setPermissionMode("agent");
    const unblockedSwitch = await askClient.callTool({ name: "set_compiler_engine", arguments: { engine: "lualatex" } });
    expect(unblockedSwitch.isError).toBeFalsy();
    expect(await settings.get("compilerEngine")).toBe("lualatex");

    const unblockedAutoCompile = await askClient.callTool({ name: "set_auto_compile", arguments: { enabled: false } });
    expect(unblockedAutoCompile.isError).toBeFalsy();
    expect(await settings.get("autoCompile")).toBe(false);

    const unblocked = await askClient.callTool({ name: "compile_latex", arguments: {} });
    expect(unblocked.isError).toBeFalsy();
    const unblockedText = (unblocked.content as Array<{ text: string }>)[0]!.text;
    expect(unblockedText).toContain('"success": true');
    expect(unblockedText).toContain('"engine": "lualatex"');
    await askClient.close();

    await mcp.stop();
    await watcher.close();
  });
});
