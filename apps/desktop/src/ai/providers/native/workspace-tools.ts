import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseOutline, validateLatexStructure } from "@easy-latex/latex";
import type { AiToolDefinition, CompileResult, CompilerRuntimeStatus, Diagnostic, LatexEngine } from "@easy-latex/shared-types";
import type { AgentPermissionMode } from "../../../shared/contracts/ai";
import {
  IGNORED_BUILD_EXTENSIONS,
  IGNORED_DIRECTORIES,
  extensionForPath,
  isEditableTextPath
} from "../../../shared/constants/files";
import { assertSafeWorkspaceTarget } from "../../../main/security/workspaceBoundary";
import { engineLabels } from "../../../latexEngines";
import { extractCompileErrorLogExcerpt, hasCompileErrors } from "../../core/compile-repair";
import { getEasyLatexGuide, type EasyLatexGuidePlatform } from "../../guides/app-guides";

const MAX_READ_LINES = 400;
const MAX_SEARCH_FILES = 200;
const MAX_SEARCH_RESULTS = 80;
const MAX_LIST_ENTRIES = 400;

export interface BuiltinWorkspaceHooks {
  compileProject?: (() => Promise<CompileResult>) | undefined;
  getLatestDiagnostics?: (() => Diagnostic[]) | undefined;
  getCompilerConfig?: (
    () => Promise<{
      engine: LatexEngine;
      rootDocument: string | null;
      autoCompile?: boolean | undefined;
      runtimeStatus?: CompilerRuntimeStatus | null | undefined;
    }>
  ) | undefined;
  setProjectConfig?: ((patch: { rootDocument?: string | undefined; compilerEngine?: LatexEngine | undefined; autoCompile?: boolean | undefined }) => Promise<void>) | undefined;
  hostPlatform?: NodeJS.Platform | undefined;
}

export interface NativeToolExecutionResult {
  output: string;
  summary: string;
  isError?: boolean | undefined;
  targetPath?: string | undefined;
  targetLine?: number | undefined;
}

const READ_TOOLS: AiToolDefinition[] = [
  {
    name: "list_project_files",
    description: "List all files and subdirectories in the project workspace or inside a specific subfolder.",
    parameters: {
      type: "object",
      properties: {
        directory: { type: "string", description: "Optional relative subdirectory path (omit to list the whole workspace)." }
      }
    }
  },
  {
    name: "read_file",
    description: "Read a text file in the project workspace with line numbers (up to 400 lines per call).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path (e.g. main.tex, chapters/ch1.tex)." },
        startLine: { type: "integer", description: "1-based start line (default 1)." },
        endLine: { type: "integer", description: "1-based end line (inclusive)." }
      },
      required: ["path"]
    }
  },
  {
    name: "search_project",
    description: "Search for a text string across all editable files (.tex, .bib, .sty, .cls, .md, .txt) in the workspace or a subdirectory.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive search text." },
        directory: { type: "string", description: "Optional subdirectory to narrow search." }
      },
      required: ["query"]
    }
  },
  {
    name: "get_document_outline",
    description: "Extract LaTeX section/chapter headings and line numbers from a .tex file.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative .tex file path (e.g. main.tex)." }
      },
      required: ["path"]
    }
  },
  {
    name: "get_compile_diagnostics",
    description: "Read the latest LaTeX compiler errors and warnings for the project.",
    parameters: { type: "object", properties: {} }
  },
  {
    name: "get_compiler_configuration",
    description: "Read the active LaTeX compiler engine ('pdflatex', 'xelatex', or 'lualatex'), Auto Compile state (on/off), and main .tex root document.",
    parameters: { type: "object", properties: {} }
  },
  {
    name: "get_easy_latex_guide",
    description:
      "Read Easy LaTeX's official application user guide (menus, shortcuts, switching LaTeX compiler engines, Code/Visual mode, Formula Editor & OCR, PDF preview, SyncTeX, AI settings, checkpoints). Two guides exist: 'macos' and 'windows-linux'. Omit platform (or use 'auto') to automatically read the guide for the user's current OS.",
    parameters: {
      type: "object",
      properties: {
        platform: {
          type: "string",
          enum: ["auto", "macos", "windows-linux"],
          description: "Target OS guide: 'auto' (default, matches user's current OS), 'macos', or 'windows-linux'."
        },
        section: {
          type: "string",
          description: "Optional topic or section keyword filter (e.g. 'engine', 'shortcuts', 'visual', 'synctex', 'ai'). Omit to read the full guide."
        }
      }
    }
  }
];

const WRITE_TOOLS: AiToolDefinition[] = [
  {
    name: "create_file",
    description: "Create a new file (and any missing parent directories) inside the project workspace. Fails if the file already exists.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative path for the new file." },
        content: { type: "string", description: "Initial file contents." }
      },
      required: ["path", "content"]
    }
  },
  {
    name: "edit_file_patch",
    description: "Replace an exact unique text snippet in an existing project file while preserving the rest of the file.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
        oldText: { type: "string", description: "Exact existing text to replace (must match uniquely)." },
        newText: { type: "string", description: "Replacement text." }
      },
      required: ["path", "oldText", "newText"]
    }
  },
  {
    name: "write_file",
    description: "Write full content to a project file (creates parent directories if needed).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
        content: { type: "string", description: "Complete file content." }
      },
      required: ["path", "content"]
    }
  },
  {
    name: "move_or_rename_path",
    description: "Move or rename a file or folder within the project workspace.",
    parameters: {
      type: "object",
      properties: {
        oldPath: { type: "string", description: "Current workspace-relative path." },
        newPath: { type: "string", description: "Destination workspace-relative path." }
      },
      required: ["oldPath", "newPath"]
    }
  },
  {
    name: "delete_path",
    description: "Delete a file or directory inside the project workspace (requires user approval).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file or folder path to delete." }
      },
      required: ["path"]
    }
  },
  {
    name: "set_compiler_engine",
    description:
      "Switch Easy LaTeX's active LaTeX compiler engine ('pdflatex', 'xelatex', or 'lualatex'), persist it in settings, and update the app UI immediately. Use when the user asks to change the engine or when the document requires a specific engine (e.g. 'xelatex' for fontspec/Times New Roman/Unicode fonts/polyglossia/xeCJK; 'lualatex' for luacode/TikZ graphdrawing/advanced microtype; 'pdflatex' for standard IEEE/ACM/arXiv or T5 Vietnamese babel).",
    parameters: {
      type: "object",
      properties: {
        engine: {
          type: "string",
          enum: ["pdflatex", "xelatex", "lualatex"],
          description: "Target LaTeX compiler engine."
        },
        reason: {
          type: "string",
          description: "Optional brief reason for switching the engine."
        }
      },
      required: ["engine"]
    }
  },
  {
    name: "set_auto_compile",
    description:
      "Turn Easy LaTeX's Auto Compile feature on or off, persist it in settings, and update the Recompile dropdown and File menu immediately. When enabled, Easy LaTeX automatically recompiles the PDF after edits or saves.",
    parameters: {
      type: "object",
      properties: {
        enabled: {
          type: "boolean",
          description: "Set to true to enable Auto Compile (On), or false to disable it (Off)."
        },
        reason: {
          type: "string",
          description: "Optional brief reason for toggling Auto Compile."
        }
      },
      required: ["enabled"]
    }
  },
  {
    name: "compile_project",
    description: "Compile the LaTeX project into PDF and return structured errors, warnings, and summary.",
    parameters: { type: "object", properties: {} }
  }
];

export function getBuiltinToolDefinitions(
  mode: AgentPermissionMode,
  hasCompiler: boolean,
  canConfigureCompiler = false
): AiToolDefinition[] {
  if (mode === "ask") {
    return READ_TOOLS;
  }
  return [
    ...READ_TOOLS,
    ...WRITE_TOOLS.filter((t) => {
      if (t.name === "compile_project") return hasCompiler;
      if (t.name === "set_compiler_engine" || t.name === "set_auto_compile") return canConfigureCompiler;
      return true;
    })
  ];
}

export function classifyNativeToolKind(name: string): string {
  switch (name) {
    case "list_project_files":
      return "list";
    case "read_file":
    case "get_document_outline":
    case "get_compile_diagnostics":
    case "get_compiler_configuration":
    case "get_easy_latex_guide":
      return "read";
    case "search_project":
      return "search";
    case "create_file":
      return "create";
    case "edit_file_patch":
    case "write_file":
    case "set_compiler_engine":
    case "set_auto_compile":
      return "edit";
    case "move_or_rename_path":
      return "move";
    case "delete_path":
      return "delete";
    case "compile_project":
      return "edit";
    default:
      return "other";
  }
}

export function extractNativeToolTargetPaths(name: string, args: Record<string, unknown>): string[] {
  const paths: string[] = [];
  for (const key of ["path", "directory", "oldPath", "newPath"]) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) {
      paths.push(val.trim());
    }
  }
  return paths;
}

export function describeNativeToolCall(name: string, args: Record<string, unknown>): { summary: string; targetPath?: string | undefined } {
  const relPath = typeof args.path === "string" ? args.path : typeof args.directory === "string" ? args.directory : undefined;
  switch (name) {
    case "list_project_files":
      return { summary: relPath ? `List ${relPath}/` : "List project workspace", ...(relPath ? { targetPath: relPath } : {}) };
    case "read_file":
      return { summary: relPath ? `Read ${relPath}` : "Read file", ...(relPath ? { targetPath: relPath } : {}) };
    case "search_project": {
      const q = typeof args.query === "string" ? args.query : "";
      return { summary: `Search "${q.slice(0, 40)}"`, ...(relPath ? { targetPath: relPath } : {}) };
    }
    case "get_document_outline":
      return { summary: relPath ? `Outline ${relPath}` : "Read document outline", ...(relPath ? { targetPath: relPath } : {}) };
    case "get_compile_diagnostics":
      return { summary: "Check compile diagnostics" };
    case "get_compiler_configuration":
      return { summary: "Check compiler configuration" };
    case "get_easy_latex_guide": {
      const requested = typeof args.platform === "string" ? args.platform : "auto";
      return {
        summary:
          requested === "macos"
            ? "Read Easy LaTeX guide (macOS)"
            : requested === "windows-linux"
              ? "Read Easy LaTeX guide (Windows/Linux)"
              : "Read Easy LaTeX guide"
      };
    }
    case "set_compiler_engine": {
      const engine = typeof args.engine === "string" ? args.engine : "";
      const label = engine in engineLabels ? engineLabels[engine as LatexEngine] : engine;
      return { summary: label ? `Switch compiler to ${label}` : "Switch LaTeX compiler engine" };
    }
    case "set_auto_compile": {
      if (typeof args.enabled === "boolean") {
        return { summary: args.enabled ? "Enable Auto Compile" : "Disable Auto Compile" };
      }
      return { summary: "Update Auto Compile" };
    }
    case "create_file":
      return { summary: relPath ? `Create ${relPath}` : "Create file", ...(relPath ? { targetPath: relPath } : {}) };
    case "edit_file_patch":
      return { summary: relPath ? `Edit ${relPath}` : "Edit file", ...(relPath ? { targetPath: relPath } : {}) };
    case "write_file":
      return { summary: relPath ? `Write ${relPath}` : "Write file", ...(relPath ? { targetPath: relPath } : {}) };
    case "move_or_rename_path": {
      const oldP = typeof args.oldPath === "string" ? args.oldPath : "";
      const newP = typeof args.newPath === "string" ? args.newPath : "";
      return { summary: `Move ${oldP} → ${newP}`, ...(newP ? { targetPath: newP } : {}) };
    }
    case "delete_path":
      return { summary: relPath ? `Delete ${relPath}` : "Delete path", ...(relPath ? { targetPath: relPath } : {}) };
    case "compile_project":
      return { summary: "Compile LaTeX project" };
    default:
      return { summary: `Run ${name}` };
  }
}

function isIgnored(name: string, isDir: boolean): boolean {
  if (isDir) return IGNORED_DIRECTORIES.has(name.toLowerCase());
  const ext = extensionForPath(name);
  return Boolean(ext && IGNORED_BUILD_EXTENSIONS.has(ext));
}

async function collectWorkspaceTree(
  workspaceRoot: string,
  subDir?: string
): Promise<{ directories: string[]; files: string[] }> {
  let startAbs = workspaceRoot;
  let startRel = "";
  if (subDir && subDir.trim()) {
    const safe = await assertSafeWorkspaceTarget(workspaceRoot, subDir.trim());
    startAbs = safe.absolutePath;
    startRel = safe.relativePath;
  }

  const directories: string[] = [];
  const files: string[] = [];

  const walk = async (absDir: string, relDir: string): Promise<void> => {
    if (directories.length + files.length >= MAX_LIST_ENTRIES) return;
    const entries = await readdir(absDir, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (directories.length + files.length >= MAX_LIST_ENTRIES) return;
      if (entry.isSymbolicLink()) continue;
      if (isIgnored(entry.name, entry.isDirectory())) continue;
      const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const childAbs = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        directories.push(`${childRel}/`);
        await walk(childAbs, childRel);
      } else if (entry.isFile()) {
        files.push(childRel);
      }
    }
  };

  await walk(startAbs, startRel);
  return { directories, files };
}

export async function executeNativeWorkspaceTool(
  workspaceRoot: string,
  name: string,
  args: Record<string, unknown>,
  hooks: BuiltinWorkspaceHooks
): Promise<NativeToolExecutionResult> {
  try {
    if (name === "list_project_files") {
      const directory = typeof args.directory === "string" ? args.directory : undefined;
      const { directories, files } = await collectWorkspaceTree(workspaceRoot, directory);
      const output = JSON.stringify({
        directory: directory || ".",
        folders: directories,
        files
      });
      return {
        output,
        summary: `Listed ${files.length} files, ${directories.length} folders`,
        ...(directory ? { targetPath: directory } : {})
      };
    }

    if (name === "read_file") {
      const target = typeof args.path === "string" ? args.path.trim() : "";
      if (!target) throw new Error("Missing required parameter: path");
      const safe = await assertSafeWorkspaceTarget(workspaceRoot, target);
      const text = await readFile(safe.absolutePath, "utf8");
      const allLines = text.replace(/\r\n/g, "\n").split("\n");
      const start = Math.max(1, typeof args.startLine === "number" ? Math.floor(args.startLine) : 1);
      const maxEnd = Math.min(allLines.length, start + MAX_READ_LINES - 1);
      const end = typeof args.endLine === "number" ? Math.min(allLines.length, Math.max(start, Math.floor(args.endLine)), maxEnd) : maxEnd;
      const numbered = allLines
        .slice(start - 1, end)
        .map((line, i) => `${start + i}: ${line}`)
        .join("\n");
      return {
        output: `File: ${safe.relativePath} (lines ${start}-${end} of ${allLines.length})\n${numbered}`,
        summary: `Read ${safe.relativePath} (${start}-${end})`,
        targetPath: safe.relativePath,
        targetLine: start
      };
    }

    if (name === "search_project") {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (!query) throw new Error("Missing required parameter: query");
      const directory = typeof args.directory === "string" ? args.directory : undefined;
      const { files } = await collectWorkspaceTree(workspaceRoot, directory);
      const lower = query.toLowerCase();
      const matches: string[] = [];
      let scanned = 0;

      for (const relPath of files) {
        if (scanned >= MAX_SEARCH_FILES || matches.length >= MAX_SEARCH_RESULTS) break;
        if (!isEditableTextPath(relPath)) continue;
        scanned += 1;
        const safe = await assertSafeWorkspaceTarget(workspaceRoot, relPath).catch(() => null);
        if (!safe) continue;
        const text = await readFile(safe.absolutePath, "utf8").catch(() => null);
        if (!text) continue;
        const lines = text.replace(/\r\n/g, "\n").split("\n");
        for (let i = 0; i < lines.length; i += 1) {
          if (matches.length >= MAX_SEARCH_RESULTS) break;
          if ((lines[i] ?? "").toLowerCase().includes(lower)) {
            matches.push(`${relPath}:${i + 1}: ${(lines[i] ?? "").trim().slice(0, 180)}`);
          }
        }
      }

      return {
        output: matches.length > 0 ? matches.join("\n") : `No matches found for "${query}".`,
        summary: `Searched "${query.slice(0, 32)}" (${matches.length} matches)`
      };
    }

    if (name === "get_document_outline") {
      const target = typeof args.path === "string" ? args.path.trim() : "";
      if (!target) throw new Error("Missing required parameter: path");
      const safe = await assertSafeWorkspaceTarget(workspaceRoot, target);
      const text = await readFile(safe.absolutePath, "utf8");
      const outline = parseOutline(text, safe.relativePath);
      return {
        output: JSON.stringify({ path: safe.relativePath, headings: outline }),
        summary: `Outline ${safe.relativePath} (${outline.length} headings)`,
        targetPath: safe.relativePath
      };
    }

    if (name === "get_compile_diagnostics") {
      const diagnostics = hooks.getLatestDiagnostics?.() ?? [];
      return {
        output: diagnostics.length > 0
          ? JSON.stringify(diagnostics.slice(0, 40))
          : "No compilation errors or warnings recorded.",
        summary: `Diagnostics (${diagnostics.length})`
      };
    }

    if (name === "get_compiler_configuration") {
      const config = hooks.getCompilerConfig
        ? await hooks.getCompilerConfig()
        : { engine: "pdflatex" as LatexEngine, rootDocument: null, autoCompile: false, runtimeStatus: null };
      const autoCompile = Boolean(config.autoCompile);
      const runtimeStatus = config.runtimeStatus ?? null;
      return {
        output: JSON.stringify({
          engine: config.engine,
          engineLabel: engineLabels[config.engine],
          autoCompile,
          rootDocument: config.rootDocument,
          runtime: runtimeStatus?.runtime ?? "managed-texlive",
          ...(runtimeStatus
            ? {
                texLiveYear: runtimeStatus.texLiveYear,
                runtimeInstalled: runtimeStatus.installed,
                offlineReady: runtimeStatus.offlineReady,
                installedPackageCount: runtimeStatus.installedPackageCount,
                engines: runtimeStatus.engines
              }
            : {}),
          autoInstallMissingPackages: true,
          shellEscapeEnabled: false,
          openoutParanoid: true
        }),
        summary: `Compiler: ${engineLabels[config.engine]} (Auto Compile: ${autoCompile ? "On" : "Off"})`
      };
    }

    if (name === "get_easy_latex_guide") {
      const rawPlatform = typeof args.platform === "string" ? args.platform.trim() : undefined;
      const platform: "auto" | EasyLatexGuidePlatform | undefined =
        rawPlatform === "auto" || rawPlatform === "macos" || rawPlatform === "windows-linux"
          ? rawPlatform
          : undefined;
      const section = typeof args.section === "string" ? args.section : undefined;
      const guide = getEasyLatexGuide({
        ...(platform ? { platform } : {}),
        ...(section ? { section } : {}),
        ...(hooks.hostPlatform ? { hostPlatform: hooks.hostPlatform } : {})
      });
      return {
        output: JSON.stringify(guide),
        summary: `Read Easy LaTeX guide (${guide.guidePlatform === "macos" ? "macOS" : "Windows/Linux"})`
      };
    }

    if (name === "set_compiler_engine") {
      if (!hooks.setProjectConfig) {
        throw new Error("Compiler configuration is not connected in this session.");
      }
      const rawEngine = typeof args.engine === "string" ? args.engine.trim() : "";
      if (rawEngine !== "pdflatex" && rawEngine !== "xelatex" && rawEngine !== "lualatex") {
        throw new Error('Invalid compiler engine. Expected "pdflatex", "xelatex", or "lualatex".');
      }
      const reason = typeof args.reason === "string" ? args.reason.trim().slice(0, 300) : undefined;
      const previousEngine = hooks.getCompilerConfig
        ? (await hooks.getCompilerConfig()).engine
        : undefined;
      await hooks.setProjectConfig({ compilerEngine: rawEngine });
      const changed = previousEngine === undefined || previousEngine !== rawEngine;
      return {
        output: JSON.stringify({
          success: true,
          ...(previousEngine ? { previousEngine } : {}),
          engine: rawEngine,
          engineLabel: engineLabels[rawEngine],
          changed,
          ...(reason ? { reason } : {}),
          message: changed
            ? `Compiler engine switched to ${engineLabels[rawEngine]}. Subsequent compiles will use ${engineLabels[rawEngine]}.`
            : `Compiler engine is already set to ${engineLabels[rawEngine]}.`
        }),
        summary: `Switched compiler to ${engineLabels[rawEngine]}`
      };
    }

    if (name === "set_auto_compile") {
      if (!hooks.setProjectConfig) {
        throw new Error("Compiler configuration is not connected in this session.");
      }
      if (typeof args.enabled !== "boolean") {
        throw new Error('Invalid autoCompile value. Expected boolean "enabled" (true or false).');
      }
      const enabled = args.enabled;
      const reason = typeof args.reason === "string" ? args.reason.trim().slice(0, 300) : undefined;
      const previousAutoCompile = hooks.getCompilerConfig
        ? Boolean((await hooks.getCompilerConfig()).autoCompile)
        : undefined;
      await hooks.setProjectConfig({ autoCompile: enabled });
      const changed = previousAutoCompile === undefined || previousAutoCompile !== enabled;
      return {
        output: JSON.stringify({
          success: true,
          ...(previousAutoCompile !== undefined ? { previousAutoCompile } : {}),
          autoCompile: enabled,
          changed,
          ...(reason ? { reason } : {}),
          message: changed
            ? `Auto Compile turned ${enabled ? "On" : "Off"}.`
            : `Auto Compile is already ${enabled ? "On" : "Off"}.`
        }),
        summary: enabled ? "Enabled Auto Compile" : "Disabled Auto Compile"
      };
    }

    if (name === "create_file") {
      const target = typeof args.path === "string" ? args.path.trim() : "";
      const content = typeof args.content === "string" ? args.content : "";
      if (!target) throw new Error("Missing required parameter: path");
      const safe = await assertSafeWorkspaceTarget(workspaceRoot, target, { allowMissing: true });
      const exists = await stat(safe.absolutePath).then(() => true).catch(() => false);
      if (exists) {
        throw new Error(`File "${safe.relativePath}" already exists. Use edit_file_patch or write_file instead.`);
      }
      await mkdir(path.dirname(safe.absolutePath), { recursive: true });
      await writeFile(safe.absolutePath, content, "utf8");
      const validation = safe.relativePath.endsWith(".tex") ? validateLatexStructure(content) : null;
      const warnings = validation?.issues.slice(0, 4).map((issue) => `Line ${issue.line}: ${issue.message}`) ?? [];
      return {
        output: JSON.stringify({ created: safe.relativePath, bytes: Buffer.byteLength(content, "utf8"), warnings }),
        summary: `Created ${safe.relativePath}`,
        targetPath: safe.relativePath,
        targetLine: 1
      };
    }

    if (name === "edit_file_patch") {
      const target = typeof args.path === "string" ? args.path.trim() : "";
      const oldText = typeof args.oldText === "string" ? args.oldText : "";
      const newText = typeof args.newText === "string" ? args.newText : "";
      if (!target || !oldText) throw new Error("Missing required parameters: path and oldText");
      const safe = await assertSafeWorkspaceTarget(workspaceRoot, target);
      const current = await readFile(safe.absolutePath, "utf8");
      const firstIdx = current.indexOf(oldText);
      if (firstIdx === -1) {
        throw new Error(`Could not find exact oldText in "${safe.relativePath}". Read the file again and provide an exact snippet.`);
      }
      if (current.indexOf(oldText, firstIdx + 1) !== -1) {
        throw new Error(`oldText matches multiple places in "${safe.relativePath}". Provide more surrounding context so the patch is unique.`);
      }
      const updated = `${current.slice(0, firstIdx)}${newText}${current.slice(firstIdx + oldText.length)}`;
      const lineNumber = current.slice(0, firstIdx).split("\n").length;
      await writeFile(safe.absolutePath, updated, "utf8");
      const validation = safe.relativePath.endsWith(".tex") ? validateLatexStructure(updated) : null;
      const warnings = validation?.issues.slice(0, 4).map((issue) => `Line ${issue.line}: ${issue.message}`) ?? [];
      return {
        output: JSON.stringify({ patched: safe.relativePath, line: lineNumber, warnings }),
        summary: `Edited ${safe.relativePath}`,
        targetPath: safe.relativePath,
        targetLine: lineNumber
      };
    }

    if (name === "write_file") {
      const target = typeof args.path === "string" ? args.path.trim() : "";
      const content = typeof args.content === "string" ? args.content : "";
      if (!target) throw new Error("Missing required parameter: path");
      const safe = await assertSafeWorkspaceTarget(workspaceRoot, target, { allowMissing: true });
      await mkdir(path.dirname(safe.absolutePath), { recursive: true });
      await writeFile(safe.absolutePath, content, "utf8");
      const validation = safe.relativePath.endsWith(".tex") ? validateLatexStructure(content) : null;
      const warnings = validation?.issues.slice(0, 4).map((issue) => `Line ${issue.line}: ${issue.message}`) ?? [];
      return {
        output: JSON.stringify({ written: safe.relativePath, bytes: Buffer.byteLength(content, "utf8"), warnings }),
        summary: `Wrote ${safe.relativePath}`,
        targetPath: safe.relativePath,
        targetLine: 1
      };
    }

    if (name === "move_or_rename_path") {
      const oldPath = typeof args.oldPath === "string" ? args.oldPath.trim() : "";
      const newPath = typeof args.newPath === "string" ? args.newPath.trim() : "";
      if (!oldPath || !newPath) throw new Error("Missing required parameters: oldPath and newPath");
      const safeFrom = await assertSafeWorkspaceTarget(workspaceRoot, oldPath);
      const safeTo = await assertSafeWorkspaceTarget(workspaceRoot, newPath, { allowMissing: true });
      await mkdir(path.dirname(safeTo.absolutePath), { recursive: true });
      await rename(safeFrom.absolutePath, safeTo.absolutePath);
      return {
        output: JSON.stringify({ moved: { from: safeFrom.relativePath, to: safeTo.relativePath } }),
        summary: `Moved ${safeFrom.relativePath} → ${safeTo.relativePath}`,
        targetPath: safeTo.relativePath
      };
    }

    if (name === "delete_path") {
      const target = typeof args.path === "string" ? args.path.trim() : "";
      if (!target) throw new Error("Missing required parameter: path");
      const safe = await assertSafeWorkspaceTarget(workspaceRoot, target);
      await rm(safe.absolutePath, { recursive: true, force: false });
      return {
        output: JSON.stringify({ deleted: safe.relativePath }),
        summary: `Deleted ${safe.relativePath}`,
        targetPath: safe.relativePath
      };
    }

    if (name === "compile_project") {
      if (!hooks.compileProject) {
        throw new Error("Compiler is not connected in this session.");
      }
      const result = await hooks.compileProject();
      const hasErrors = hasCompileErrors(result);
      const logExcerpt = hasErrors && !result.offlineRequired ? extractCompileErrorLogExcerpt(result.log, 2_000) : "";
      return {
        output: JSON.stringify({
          success: !hasErrors && !result.cancelled,
          cancelled: result.cancelled,
          engine: result.engine,
          rootDocument: result.rootDocument,
          durationMs: result.duration,
          errorCount: result.errors.length,
          warningCount: result.warnings.length,
          hasPdf: Boolean(result.pdfUrl),
          errors: result.errors.slice(0, 30),
          warnings: result.warnings.slice(0, 10),
          ...(result.installedPackages && result.installedPackages.length > 0
            ? { installedPackages: result.installedPackages }
            : {}),
          ...(result.offlineRequired ? { offlineRequired: true } : {}),
          ...(result.missingPackages && result.missingPackages.length > 0
            ? { missingPackages: result.missingPackages }
            : {}),
          ...(logExcerpt ? { logExcerpt } : {}),
          ...(result.offlineRequired
            ? {
                note:
                  "Compilation could not download missing TeX Live packages because the machine is offline. Inform the user that an internet connection is required and their latest PDF preview was kept."
              }
            : hasErrors
              ? {
                  actionRequired: `Compilation still has ${String(result.errors.length || 1)} compile ${
                    result.errors.length === 1 ? "error" : "errors"
                  }. Do NOT stop yet — fix ALL remaining errors in the workspace files and re-run compile_project until success is true and errorCount is 0.`
                }
              : {})
        }),
        summary: !hasErrors && !result.cancelled
          ? `Compiled ${result.engine} · Success (${(result.duration / 1000).toFixed(1)}s)`
          : result.offlineRequired
            ? `Compiled ${result.engine} · Internet connection required`
            : `Compiled ${result.engine} · ${result.errors.length} ${result.errors.length === 1 ? "error" : "errors"}`,
        targetPath: result.rootDocument
      };
    }

    return {
      output: `Unknown tool: ${name}`,
      summary: `Unknown tool ${name}`,
      isError: true
    };
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    return {
      output: `Error: ${message}`,
      summary: `${name} failed`,
      isError: true
    };
  }
}
