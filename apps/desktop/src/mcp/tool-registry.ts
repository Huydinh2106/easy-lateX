import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CompileResult, LatexEngine } from "@easy-latex/shared-types";
import type { AgentPermissionMode } from "../shared/contracts/ai";
import type { CompileManager } from "../main/services/compiler/CompileManager";
import type { FileManager } from "../main/services/filesystem/FileManager";
import type { EditorStateService } from "../main/services/project/EditorStateService";
import type { ProjectService } from "../main/services/project/ProjectService";
import type { SettingsManager } from "../main/services/settings/SettingsManager";
import type { SyncTeXManager } from "../main/services/synctex/SyncTeXManager";
import { registerBibliographyMcpTools } from "./tools/bibliography/bibliographyTools";
import { registerCompilerMcpTools } from "./tools/compiler/compilerTools";
import { registerDiagnosticsMcpTools } from "./tools/diagnostics/diagnosticsTools";
import { registerEditorMcpTools } from "./tools/editor/editorTools";
import { registerGuideMcpTools } from "./tools/guide/guideTools";
import { registerPdfMcpTools } from "./tools/pdf/pdfTools";

export interface EasyLatexMcpToolDeps {
  files: FileManager;
  project: ProjectService;
  settings: SettingsManager;
  compiler: CompileManager;
  editorState: EditorStateService;
  synctex?: SyncTeXManager | undefined;
  hostPlatform?: NodeJS.Platform | undefined;
  getPermissionMode?: (() => AgentPermissionMode) | undefined;
  onCompiled?: ((result: CompileResult) => Promise<void> | void) | undefined;
  onCompilerEngineChanged?: ((change: { previousEngine: LatexEngine; engine: LatexEngine; reason?: string | undefined }) => Promise<void> | void) | undefined;
  onAutoCompileChanged?: ((change: { previousAutoCompile: boolean; autoCompile: boolean; reason?: string | undefined }) => Promise<void> | void) | undefined;
}

/**
 * Registers ONLY Easy LaTeX-specialized MCP tools onto an `McpServer` instance,
 * directly delegating to existing application services without duplicating business logic
 * or reimplementing generic filesystem/terminal tools.
 */
export function createConfiguredEasyLatexMcpServer(
  deps: EasyLatexMcpToolDeps,
  sessionContext: {
    permissionMode: AgentPermissionMode;
  }
): McpServer {
  const server = new McpServer(
    { name: "easy-latex-mcp", version: "0.1.0" },
    { capabilities: { tools: {} } }
  );

  registerEditorMcpTools(server, {
    editorState: deps.editorState,
    files: deps.files
  });

  registerCompilerMcpTools(server, {
    project: deps.project,
    settings: deps.settings,
    compiler: deps.compiler,
    permissionMode: sessionContext.permissionMode,
    onCompiled: deps.onCompiled,
    onCompilerEngineChanged: deps.onCompilerEngineChanged,
    onAutoCompileChanged: deps.onAutoCompileChanged
  });

  registerDiagnosticsMcpTools(server, {
    compiler: deps.compiler
  });

  registerPdfMcpTools(server, {
    editorState: deps.editorState,
    compiler: deps.compiler,
    synctex: deps.synctex
  });

  registerBibliographyMcpTools(server, {
    files: deps.files
  });

  registerGuideMcpTools(server, {
    hostPlatform: deps.hostPlatform
  });

  return server;
}
