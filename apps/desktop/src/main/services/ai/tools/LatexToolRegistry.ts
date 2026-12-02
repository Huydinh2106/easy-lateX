import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  computeUnifiedDiff,
  extractLatexReferences,
  findReferencesToPath,
  parseOutline,
  rewriteLatexReferences,
  validateLatexStructure,
  type LatexSourceFile
} from "@easy-latex/latex";
import type {
  AiApprovalKind,
  AiApprovalPolicy,
  AiApprovalReference,
  AiApprovalRequest,
  AiCompileToolInfo,
  AiContextSnapshot,
  AiFileDiff,
  AiFileMutation,
  AiOutlineProposal,
  AiOutlineSection,
  AiProjectConfigMutation,
  AiToolDefinition,
  CompileResult,
  Diagnostic,
  LatexEngine
} from "@easy-latex/shared-types";
import type { TurnCheckpointSession } from "../CheckpointManager";
import type { WorkspaceAdapter } from "./WorkspaceAdapter";

const MAX_READ_LINES = 400;
const MAX_SEARCH_FILES = 200;
const MAX_SEARCH_RESULTS = 100;
const MAX_OUTLINE_FILES = 64;
const MAX_OUTLINE_ITEMS = 250;
const LARGE_OVERWRITE_MIN_LINES = 4;
const LARGE_OVERWRITE_MIN_CHARS = 80;
const LARGE_OVERWRITE_LOSS_RATIO = 0.5;

export interface ApprovalPromptPayload {
  kind: AiApprovalKind;
  toolCallId: string;
  toolName: string;
  title: string;
  description: string;
  targetPath: string;
  isDirectory?: boolean | undefined;
  affectedFileCount?: number | undefined;
  isRootDocument?: boolean | undefined;
  references?: AiApprovalReference[] | undefined;
  diff?: AiFileDiff | undefined;
}

export interface ApprovalDecision {
  approved: boolean;
  reason?: string | undefined;
}

export interface CompileTracker {
  attempts: number;
  failedAttempts: number;
  maxRetries: number;
}

export interface OutlinePromptPayload {
  title: string;
  summary?: string | undefined;
  compilerEngine?: LatexEngine | undefined;
  targetFiles?: string[] | undefined;
  sections: AiOutlineSection[];
}

export interface OutlineDecision {
  approved: boolean;
  proposal: AiOutlineProposal;
}

export interface ToolExecutionContext {
  runId: string;
  sessionId: string;
  messageId: string;
  toolCallId: string;
  contextSnapshot?: AiContextSnapshot | undefined;
  checkpoint: TurnCheckpointSession;
  signal: AbortSignal;
  approvalPolicy?: AiApprovalPolicy | undefined;
  compileTracker?: CompileTracker | undefined;
  requestApproval(payload: ApprovalPromptPayload): Promise<ApprovalDecision>;
  requestOutlineApproval?(payload: OutlinePromptPayload): Promise<OutlineDecision>;
  emitMutation(mutation: AiFileMutation, projectConfig?: AiProjectConfigMutation): void;
  emitCompileResult?(result: CompileResult, summary: AiCompileToolInfo): void;
}

export interface ToolExecutionResult {
  output: string;
  summary: string;
  isError?: boolean | undefined;
  rejected?: boolean | undefined;
  targetPath?: string | undefined;
  targetLine?: number | undefined;
  addedLines?: number | undefined;
  removedLines?: number | undefined;
  diff?: AiFileDiff | undefined;
  warnings?: string[] | undefined;
  compile?: AiCompileToolInfo | undefined;
  outlineApproved?: boolean | undefined;
  outlineRejected?: boolean | undefined;
}

const listProjectFilesSchema = z.object({
  directory: z.string().max(1024).optional()
});

const readFileSchema = z.object({
  path: z.string().min(1).max(1024),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional()
});

const searchProjectSchema = z.object({
  query: z.string().min(1).max(500),
  isRegex: z.boolean().optional(),
  caseSensitive: z.boolean().optional(),
  directory: z.string().max(1024).optional(),
  maxResults: z.number().int().min(1).max(MAX_SEARCH_RESULTS).optional()
});

const getDocumentOutlineSchema = z.object({
  path: z.string().min(1).max(1024).optional(),
  includeChildren: z.boolean().optional()
});

const getCompileDiagnosticsSchema = z.object({});

const createFileSchema = z.object({
  path: z.string().min(1).max(1024),
  content: z.string().max(2_000_000)
});

const editFilePatchSchema = z.object({
  path: z.string().min(1).max(1024),
  oldText: z.string().min(1).max(500_000),
  newText: z.string().max(500_000),
  replaceAll: z.boolean().optional()
});

const writeFileSchema = z.object({
  path: z.string().min(1).max(1024),
  content: z.string().max(2_000_000)
});

const moveOrRenamePathSchema = z.object({
  sourcePath: z.string().min(1).max(1024),
  targetPath: z.string().min(1).max(1024),
  updateReferences: z.boolean().optional()
});

const setProjectConfigSchema = z.object({
  rootDocument: z.string().min(1).max(1024).optional(),
  compilerEngine: z.enum(["pdflatex", "xelatex", "lualatex"]).optional()
});

const deleteSectionOrBlockSchema = z.object({
  path: z.string().min(1).max(1024),
  targetText: z.string().min(1).max(500_000).optional(),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional()
});

const deletePathSchema = z.object({
  path: z.string().min(1).max(1024),
  reason: z.string().max(500).optional()
});

const compileProjectSchema = z.object({
  engine: z.enum(["pdflatex", "xelatex", "lualatex"]).optional(),
  rootDocument: z.string().min(1).max(1024).optional()
});

const outlineSectionInputSchema = z.object({
  id: z.string().max(64).optional(),
  level: z.enum(["chapter", "section", "subsection"]).default("section"),
  title: z.string().min(1).max(300),
  notes: z.string().max(1000).optional()
});

const proposeOutlineSchema = z.object({
  title: z.string().min(1).max(300),
  summary: z.string().max(1500).optional(),
  compilerEngine: z.enum(["pdflatex", "xelatex", "lualatex"]).optional(),
  targetFiles: z.array(z.string().min(1).max(512)).max(32).optional(),
  sections: z.array(outlineSectionInputSchema).min(1).max(60)
});

const TOOL_DEFINITIONS: AiToolDefinition[] = [
  {
    name: "list_project_files",
    description: "List files and folders in the active LaTeX project, marking the root document and currently active editor file.",
    parameters: {
      type: "object",
      properties: {
        directory: {
          type: "string",
          description: "Optional relative folder path to filter the listing (e.g. 'sections')."
        }
      }
    }
  },
  {
    name: "read_file",
    description: "Read a text file (.tex, .bib, .sty, .cls, .md, .txt) with 1-based line numbers. Reads up to 400 lines per call.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Project-relative path to the file (e.g. 'main.tex' or 'sections/intro.tex')." },
        startLine: { type: "integer", description: "1-based start line (inclusive). Defaults to 1." },
        endLine: { type: "integer", description: "1-based end line (inclusive). Clamped to at most 400 lines from startLine." }
      },
      required: ["path"]
    }
  },
  {
    name: "search_project",
    description: "Search for text or a regular expression across project text files (.tex, .bib, .sty, .cls, etc.) to locate \\label, \\ref, \\cite, \\input, or headings.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Plain text or regular expression to search for." },
        isRegex: { type: "boolean", description: "Treat query as a regular expression. Defaults to false." },
        caseSensitive: { type: "boolean", description: "Whether matching is case-sensitive. Defaults to false." },
        directory: { type: "string", description: "Optional relative subfolder to restrict the search." },
        maxResults: { type: "integer", description: "Maximum number of matches to return (1-100, default 50)." }
      },
      required: ["query"]
    }
  },
  {
    name: "get_document_outline",
    description: "Parse LaTeX heading structure (\\part, \\chapter, \\section, \\subsection, \\subsubsection) and \\input/\\include hierarchy with start/end line ranges.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional relative path to a .tex file. Defaults to the project's root document." },
        includeChildren: { type: "boolean", description: "Whether to follow \\input/\\include/\\subfile references recursively. Defaults to true." }
      }
    }
  },
  {
    name: "get_compile_diagnostics",
    description: "Read the latest parsed LaTeX compilation errors and warnings from the project.",
    parameters: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "create_file",
    description: "Create a brand-new text file (.tex, .bib, .sty, .cls, .md, .txt) and any missing parent folders. Refuses to overwrite an existing file.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Project-relative path for the new file (e.g. 'sections/chapter1.tex')." },
        content: { type: "string", description: "Full UTF-8 content of the new file." }
      },
      required: ["path", "content"]
    }
  },
  {
    name: "edit_file_patch",
    description: "Primary editing tool. Replace an exact, unique snippet `oldText` with `newText` in an existing text file while preserving all surrounding content, preamble, and comments.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Project-relative path of the file to edit." },
        oldText: { type: "string", description: "Exact existing snippet to replace. Include enough surrounding lines so it matches uniquely." },
        newText: { type: "string", description: "Replacement snippet." },
        replaceAll: { type: "boolean", description: "Replace all occurrences instead of requiring a unique match. Defaults to false." }
      },
      required: ["path", "oldText", "newText"]
    }
  },
  {
    name: "write_file",
    description: "Write the entire content of a text file (best for new drafts or major restructures). Overwriting >50% of an existing non-trivial file requires explicit user confirmation.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Project-relative path to the file." },
        content: { type: "string", description: "Complete new content for the file." }
      },
      required: ["path", "content"]
    }
  },
  {
    name: "move_or_rename_path",
    description: "Move or rename a file or folder inside the project, automatically updating rootDocument and rewriting \\input/\\include/\\includegraphics/\\bibliography references across .tex files.",
    parameters: {
      type: "object",
      properties: {
        sourcePath: { type: "string", description: "Current project-relative path." },
        targetPath: { type: "string", description: "New project-relative path." },
        updateReferences: { type: "boolean", description: "Rewrite LaTeX references across project .tex files. Defaults to true." }
      },
      required: ["sourcePath", "targetPath"]
    }
  },
  {
    name: "set_project_config",
    description: "Update project configuration: set the main rootDocument (.tex) or switch compilerEngine (pdflatex, xelatex, lualatex).",
    parameters: {
      type: "object",
      properties: {
        rootDocument: { type: "string", description: "Optional relative path to the main .tex file." },
        compilerEngine: {
          type: "string",
          enum: ["pdflatex", "xelatex", "lualatex"],
          description: "Optional LaTeX compiler engine (e.g. 'xelatex' when using fontspec for Unicode Vietnamese)."
        }
      }
    }
  },
  {
    name: "delete_section_or_block",
    description: "Remove a specific section or block inside a file using exact text or line range, checking \\begin/\\end and brace balance before applying.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Project-relative path of the file." },
        targetText: { type: "string", description: "Exact text block to remove (preferred when unique)." },
        startLine: { type: "integer", description: "1-based start line to remove (used if targetText is omitted)." },
        endLine: { type: "integer", description: "1-based inclusive end line to remove (used if targetText is omitted)." }
      },
      required: ["path"]
    }
  },
  {
    name: "delete_path",
    description: "Delete a project file or folder. ALWAYS pauses for explicit user approval with a list of referencing files and saves a checkpoint backup before deleting.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Project-relative path of the file or folder to delete." },
        reason: { type: "string", description: "Brief explanation of why this path should be deleted." }
      },
      required: ["path"]
    }
  }
];

const COMPILE_TOOL_DEFINITION: AiToolDefinition = {
  name: "compile_project",
  description: "Compile the LaTeX project in the offline Docker TeX Live 2026 compiler and return structured errors, warnings, and a filtered log excerpt. Supports up to 3 auto-fix retries per turn.",
  parameters: {
    type: "object",
    properties: {
      engine: {
        type: "string",
        enum: ["pdflatex", "xelatex", "lualatex"],
        description: "Optional compiler engine override. Defaults to the project's configured engine."
      },
      rootDocument: {
        type: "string",
        description: "Optional relative path to the root .tex document to compile."
      }
    }
  }
};

const PROPOSE_OUTLINE_TOOL_DEFINITION: AiToolDefinition = {
  name: "propose_outline",
  description: "Present a structured document outline to the user for review, editing, and approval before writing any LaTeX files.",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "Proposed document title." },
      summary: { type: "string", description: "Brief explanation of document class, packages, and structure." },
      compilerEngine: {
        type: "string",
        enum: ["pdflatex", "xelatex", "lualatex"],
        description: "Recommended LaTeX compiler engine."
      },
      targetFiles: {
        type: "array",
        items: { type: "string" },
        description: "Planned project-relative files to create or update (e.g. ['main.tex', 'sections/intro.tex'])."
      },
      sections: {
        type: "array",
        description: "Ordered list of sections/chapters/subsections for the document.",
        items: {
          type: "object",
          properties: {
            level: { type: "string", enum: ["chapter", "section", "subsection"] },
            title: { type: "string", description: "Heading title." },
            notes: { type: "string", description: "Key points or content planned for this section." }
          },
          required: ["level", "title"]
        }
      }
    },
    required: ["title", "sections"]
  }
};

const READ_ONLY_TOOL_NAMES = new Set([
  "list_project_files",
  "read_file",
  "search_project",
  "get_document_outline",
  "get_compile_diagnostics"
]);

export function filterCompileLog(rawLog: string, maxLines = 60, maxChars = 3500): string {
  const cleaned = normalizeLf(rawLog);
  if (!cleaned.trim()) return "";
  const lines = cleaned.split("\n");

  const errorPattern = /^!|^l\.\d+|^[^:\s][^:]*\.tex:\d+:|LaTeX Error:|Package .+ Error:|Class .+ Error:|Runaway argument|Emergency stop|Fatal error|Undefined control sequence|Missing .* inserted|Extra \\|Paragraph ended before/;
  const warningPattern = /LaTeX Warning:|Package .+ Warning:|Class .+ Warning:|Citation .+ undefined|Reference .+ undefined/;

  const picked = new Set<number>();
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (errorPattern.test(line)) {
      for (let offset = 0; offset <= 2; offset += 1) {
        const idx = i + offset;
        if (idx >= 0 && idx < lines.length) picked.add(idx);
      }
    } else if (warningPattern.test(line)) {
      picked.add(i);
    }
  }

  let outputLines: string[];
  if (picked.size > 0) {
    const sorted = [...picked].sort((a, b) => a - b);
    outputLines = [];
    let prev = -2;
    for (const idx of sorted) {
      if (outputLines.length >= maxLines) break;
      if (prev >= 0 && idx > prev + 1) outputLines.push("...");
      outputLines.push(lines[idx] ?? "");
      prev = idx;
    }
  } else {
    outputLines = lines.filter(line => line.trim().length > 0).slice(-Math.min(40, maxLines));
  }

  let joined = outputLines.join("\n").trim();
  if (joined.length > maxChars) {
    joined = `${joined.slice(0, maxChars)}\n... [log truncated]`;
  }
  return joined;
}

export function buildOutlineProposal(
  context: Pick<ToolExecutionContext, "runId" | "sessionId" | "messageId">,
  payload: OutlinePromptPayload
): AiOutlineProposal {
  return {
    id: randomUUID(),
    runId: context.runId,
    sessionId: context.sessionId,
    messageId: context.messageId,
    title: payload.title,
    ...(payload.summary ? { summary: payload.summary } : {}),
    ...(payload.compilerEngine ? { compilerEngine: payload.compilerEngine } : {}),
    ...(payload.targetFiles && payload.targetFiles.length > 0 ? { targetFiles: payload.targetFiles } : {}),
    sections: payload.sections.map((section, idx) => ({
      id: section.id || `sec-${idx + 1}`,
      level: section.level,
      title: section.title,
      ...(section.notes ? { notes: section.notes } : {})
    })),
    status: "pending"
  };
}

function detectLineEnding(text: string): "\r\n" | "\n" {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function normalizeLf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

function restoreLineEnding(text: string, eol: "\r\n" | "\n"): string {
  return eol === "\r\n" ? text.replace(/\n/g, "\r\n") : text;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let offset = 0;
  while (true) {
    const found = haystack.indexOf(needle, offset);
    if (found === -1) break;
    count += 1;
    offset = found + needle.length;
  }
  return count;
}

function firstChangedLine(diff: AiFileDiff): number | undefined {
  for (const hunk of diff.hunks) {
    for (const line of hunk.lines) {
      if (line.type === "add" && line.newLineNumber) return line.newLineNumber;
      if (line.type === "remove" && line.oldLineNumber) return line.oldLineNumber;
    }
    if (hunk.newStart > 0) return hunk.newStart;
    if (hunk.oldStart > 0) return hunk.oldStart;
  }
  return undefined;
}

function formatDeltaStats(added: number, removed: number): string {
  const parts: string[] = [];
  if (added > 0) parts.push(`+${added}`);
  if (removed > 0) parts.push(`-${removed}`);
  return parts.length > 0 ? ` (${parts.join(" ")})` : "";
}

function collectLatexWarnings(relativePath: string, content: string): string[] {
  if (!relativePath.toLowerCase().endsWith(".tex")) return [];
  const validation = validateLatexStructure(content);
  if (validation.valid) return [];
  return validation.issues.slice(0, 5).map(issue => `Line ${issue.line}: ${issue.message}`);
}

function isLargeOverwrite(before: string, after: string, diff: AiFileDiff): boolean {
  const trimmedBefore = before.trim();
  if (!trimmedBefore) return false;
  const oldLines = normalizeLf(before).split("\n");
  if (oldLines.length > 0 && oldLines[oldLines.length - 1] === "") oldLines.pop();
  const isNonTrivial = oldLines.length >= LARGE_OVERWRITE_MIN_LINES || trimmedBefore.length >= LARGE_OVERWRITE_MIN_CHARS;
  if (!isNonTrivial) return false;

  const lineLossRatio = oldLines.length > 0 ? diff.removedLines / oldLines.length : 0;
  const charShrinkRatio = before.length > 0 ? (before.length - after.length) / before.length : 0;
  return lineLossRatio > LARGE_OVERWRITE_LOSS_RATIO || charShrinkRatio > LARGE_OVERWRITE_LOSS_RATIO;
}

function headingDepth(type: string): number {
  switch (type) {
    case "part": return 0;
    case "chapter": return 1;
    case "section": return 2;
    case "subsection": return 3;
    case "subsubsection": return 4;
    default: return 5;
  }
}

function resolveIncludeCandidate(
  sourceFile: string,
  rawTarget: string,
  knownFiles: ReadonlySet<string>
): string | null {
  const cleaned = rawTarget.replace(/\\/g, "/").trim();
  if (!cleaned || cleaned.startsWith("/") || /^[a-zA-Z]:/.test(cleaned)) return null;

  const candidates: string[] = [];
  const norm = (value: string): string | null => {
    const normalized = path.posix.normalize(value);
    if (!normalized || normalized === "." || normalized.startsWith("../") || normalized.includes("/../")) return null;
    return normalized;
  };

  const rootRel = norm(cleaned);
  if (rootRel) candidates.push(rootRel);
  const dir = path.posix.dirname(sourceFile);
  if (dir && dir !== ".") {
    const localRel = norm(`${dir}/${cleaned}`);
    if (localRel && !candidates.includes(localRel)) candidates.push(localRel);
  }

  for (const base of candidates) {
    if (knownFiles.has(base)) return base;
    if (!base.toLowerCase().endsWith(".tex") && knownFiles.has(`${base}.tex`)) {
      return `${base}.tex`;
    }
  }
  return null;
}

export function buildApprovalRequest(
  context: Pick<ToolExecutionContext, "runId" | "sessionId" | "messageId">,
  payload: ApprovalPromptPayload
): AiApprovalRequest {
  return {
    id: randomUUID(),
    runId: context.runId,
    sessionId: context.sessionId,
    messageId: context.messageId,
    toolCallId: payload.toolCallId,
    toolName: payload.toolName,
    kind: payload.kind,
    title: payload.title,
    description: payload.description,
    targetPath: payload.targetPath,
    ...(payload.isDirectory !== undefined ? { isDirectory: payload.isDirectory } : {}),
    ...(payload.affectedFileCount !== undefined ? { affectedFileCount: payload.affectedFileCount } : {}),
    ...(payload.isRootDocument !== undefined ? { isRootDocument: payload.isRootDocument } : {}),
    ...(payload.references && payload.references.length > 0 ? { references: payload.references } : {}),
    ...(payload.diff ? { diff: payload.diff } : {}),
    status: "pending"
  };
}

export interface ToolDefinitionOptions {
  phase?: "outline-planning" | "full" | undefined;
  allowCompile?: boolean | undefined;
}

export class LatexToolRegistry {
  constructor(private readonly adapter: WorkspaceAdapter) {}

  getDefinitions(options: ToolDefinitionOptions = {}): AiToolDefinition[] {
    if (options.phase === "outline-planning") {
      return [
        ...TOOL_DEFINITIONS.filter(def => READ_ONLY_TOOL_NAMES.has(def.name)),
        PROPOSE_OUTLINE_TOOL_DEFINITION
      ];
    }
    const defs = [...TOOL_DEFINITIONS];
    if (options.allowCompile !== false && this.adapter.canCompile()) {
      defs.push(COMPILE_TOOL_DEFINITION);
    }
    return defs;
  }

  describePendingCall(name: string, rawArgs: Record<string, unknown>): { summary: string; targetPath?: string | undefined } {
    const targetPath = typeof rawArgs.path === "string"
      ? rawArgs.path
      : typeof rawArgs.sourcePath === "string"
        ? rawArgs.sourcePath
        : typeof rawArgs.rootDocument === "string"
          ? rawArgs.rootDocument
          : undefined;
    switch (name) {
      case "list_project_files":
        return { summary: "Liệt kê tệp dự án" };
      case "read_file":
        return { summary: targetPath ? `Đọc ${targetPath}` : "Đọc tệp", ...(targetPath ? { targetPath } : {}) };
      case "search_project":
        return { summary: typeof rawArgs.query === "string" ? `Tìm kiếm "${rawArgs.query.slice(0, 40)}"` : "Tìm kiếm trong dự án" };
      case "get_document_outline":
        return { summary: targetPath ? `Đọc dàn ý ${targetPath}` : "Đọc dàn ý tài liệu", ...(targetPath ? { targetPath } : {}) };
      case "get_compile_diagnostics":
        return { summary: "Đọc lỗi biên dịch mới nhất" };
      case "create_file":
        return { summary: targetPath ? `Tạo ${targetPath}` : "Tạo tệp mới", ...(targetPath ? { targetPath } : {}) };
      case "edit_file_patch":
        return { summary: targetPath ? `Sửa ${targetPath}` : "Chỉnh sửa tệp", ...(targetPath ? { targetPath } : {}) };
      case "write_file":
        return { summary: targetPath ? `Ghi ${targetPath}` : "Ghi tệp", ...(targetPath ? { targetPath } : {}) };
      case "move_or_rename_path": {
        const dest = typeof rawArgs.targetPath === "string" ? rawArgs.targetPath : "";
        return {
          summary: targetPath && dest ? `Đổi tên ${targetPath} → ${dest}` : "Di chuyển / đổi tên",
          ...(dest ? { targetPath: dest } : targetPath ? { targetPath } : {})
        };
      }
      case "set_project_config":
        return { summary: "Cập nhật cấu hình dự án", ...(targetPath ? { targetPath } : {}) };
      case "delete_section_or_block":
        return { summary: targetPath ? `Xóa đoạn trong ${targetPath}` : "Xóa đoạn nội dung", ...(targetPath ? { targetPath } : {}) };
      case "delete_path":
        return { summary: targetPath ? `Xóa ${targetPath}` : "Xóa tệp/thư mục", ...(targetPath ? { targetPath } : {}) };
      case "compile_project": {
        const engine = typeof rawArgs.engine === "string" ? rawArgs.engine : "";
        return {
          summary: engine ? `Đang biên dịch (${engine})…` : "Đang biên dịch dự án LaTeX…",
          ...(targetPath ? { targetPath } : {})
        };
      }
      case "propose_outline": {
        const title = typeof rawArgs.title === "string" ? rawArgs.title.slice(0, 48) : "";
        return { summary: title ? `Đề xuất dàn ý: ${title}` : "Đề xuất dàn ý tài liệu" };
      }
      default:
        return { summary: `Thực thi ${name}` };
    }
  }

  async execute(
    name: string,
    rawArgs: Record<string, unknown>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    if (ctx.signal.aborted) {
      throw new Error("Run cancelled");
    }

    try {
      switch (name) {
        case "list_project_files":
          return await this.runListProjectFiles(listProjectFilesSchema.parse(rawArgs), ctx);
        case "read_file":
          return await this.runReadFile(readFileSchema.parse(rawArgs));
        case "search_project":
          return await this.runSearchProject(searchProjectSchema.parse(rawArgs));
        case "get_document_outline":
          return await this.runGetDocumentOutline(getDocumentOutlineSchema.parse(rawArgs), ctx);
        case "get_compile_diagnostics":
          getCompileDiagnosticsSchema.parse(rawArgs);
          return await this.runGetCompileDiagnostics(ctx);
        case "create_file":
          return await this.runCreateFile(createFileSchema.parse(rawArgs), ctx);
        case "edit_file_patch":
          return await this.runEditFilePatch(editFilePatchSchema.parse(rawArgs), ctx);
        case "write_file":
          return await this.runWriteFile(writeFileSchema.parse(rawArgs), ctx);
        case "move_or_rename_path":
          return await this.runMoveOrRenamePath(moveOrRenamePathSchema.parse(rawArgs), ctx);
        case "set_project_config":
          return await this.runSetProjectConfig(setProjectConfigSchema.parse(rawArgs), ctx);
        case "delete_section_or_block":
          return await this.runDeleteSectionOrBlock(deleteSectionOrBlockSchema.parse(rawArgs), ctx);
        case "delete_path":
          return await this.runDeletePath(deletePathSchema.parse(rawArgs), ctx);
        case "compile_project":
          return await this.runCompileProject(compileProjectSchema.parse(rawArgs), ctx);
        case "propose_outline":
          return await this.runProposeOutline(proposeOutlineSchema.parse(rawArgs), ctx);
        default:
          return {
            output: JSON.stringify({ error: `Unknown tool: ${name}` }),
            summary: `Công cụ không tồn tại: ${name}`,
            isError: true
          };
      }
    } catch (caught) {
      const message = caught instanceof z.ZodError
        ? `Invalid arguments for ${name}: ${caught.issues.map(i => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`
        : caught instanceof Error
          ? caught.message
          : `Failed to execute ${name}`;
      const pending = this.describePendingCall(name, rawArgs);
      return {
        output: JSON.stringify({ error: message }),
        summary: pending.summary,
        isError: true,
        ...(pending.targetPath ? { targetPath: pending.targetPath } : {})
      };
    }
  }

  private async runListProjectFiles(
    args: z.infer<typeof listProjectFilesSchema>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    const [info, allEntries] = await Promise.all([
      this.adapter.getProjectInfo(),
      this.adapter.listFiles()
    ]);
    const dirFilter = args.directory?.trim() ? this.adapter.normalizeRelativePath(args.directory.trim()) : undefined;
    const entries = dirFilter
      ? allEntries.filter(entry => entry.path === dirFilter || entry.path.startsWith(`${dirFilter}/`))
      : allEntries;

    const activePath = ctx.contextSnapshot?.activeFilePath;
    const lines = entries.slice(0, 300).map(entry => {
      const markers: string[] = [];
      if (entry.kind === "directory") markers.push("dir");
      if (entry.path === info.rootDocument) markers.push("root");
      if (entry.path === activePath) markers.push("active");
      const suffix = markers.length > 0 ? ` [${markers.join(", ")}]` : "";
      return `- ${entry.path}${suffix}`;
    });
    const more = entries.length > 300 ? `\n... (${entries.length - 300} more entries omitted)` : "";
    const fileCount = entries.filter(e => e.kind === "file").length;

    return {
      output: [
        `Project: ${info.name}`,
        `Root document: ${info.rootDocument ?? "(none)"}`,
        `Compiler engine: ${info.compilerEngine}`,
        `Active file: ${activePath ?? "(none)"}`,
        `Entries (${fileCount} files):`,
        lines.length > 0 ? `${lines.join("\n")}${more}` : "(empty)"
      ].join("\n"),
      summary: `Liệt kê tệp dự án (${fileCount} tệp)`
    };
  }

  private async runReadFile(args: z.infer<typeof readFileSchema>): Promise<ToolExecutionResult> {
    const normalized = this.adapter.normalizeRelativePath(args.path);
    const file = await this.adapter.readTextFile(normalized);
    const allLines = normalizeLf(file.content).split("\n");
    const totalLines = allLines.length;
    const start = Math.max(1, Math.min(args.startLine ?? 1, totalLines));
    const requestedEnd = args.endLine ?? (start + MAX_READ_LINES - 1);
    const end = Math.max(start, Math.min(requestedEnd, start + MAX_READ_LINES - 1, totalLines));

    const numbered = allLines
      .slice(start - 1, end)
      .map((line, index) => `${start + index}: ${line}`)
      .join("\n");
    const truncatedNote = end < totalLines
      ? `\n[Showing lines ${start}-${end} of ${totalLines}. Call read_file with startLine=${end + 1} to read more.]`
      : "";

    return {
      output: `<workspace_file path="${normalized}" lines="${start}-${end}" totalLines="${totalLines}">\n${numbered}\n</workspace_file>${truncatedNote}`,
      summary: `Đọc ${normalized}${args.startLine || args.endLine ? ` (dòng ${start}–${end})` : ""}`,
      targetPath: normalized,
      targetLine: start
    };
  }

  private async runSearchProject(args: z.infer<typeof searchProjectSchema>): Promise<ToolExecutionResult> {
    const entries = await this.adapter.listFiles();
    const dirFilter = args.directory?.trim() ? this.adapter.normalizeRelativePath(args.directory.trim()) : undefined;
    const maxResults = args.maxResults ?? 50;

    let matcher: RegExp;
    if (args.isRegex) {
      try {
        matcher = new RegExp(args.query, args.caseSensitive ? "g" : "gi");
      } catch (error) {
        throw new Error(`Invalid regex pattern: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      const escaped = args.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      matcher = new RegExp(escaped, args.caseSensitive ? "g" : "gi");
    }

    const candidates = entries
      .filter(entry =>
        entry.kind === "file" &&
        this.adapter.isEditableTextPath(entry.path) &&
        (!dirFilter || entry.path.startsWith(`${dirFilter}/`))
      )
      .slice(0, MAX_SEARCH_FILES);

    const matches: Array<{ file: string; line: number; column: number; text: string }> = [];
    let truncated = false;

    for (const entry of candidates) {
      if (matches.length >= maxResults) {
        truncated = true;
        break;
      }
      let content: string;
      try {
        content = (await this.adapter.readTextFile(entry.path)).content;
      } catch {
        continue;
      }
      const lines = normalizeLf(content).split("\n");
      for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const lineText = lines[lineIndex] ?? "";
        matcher.lastIndex = 0;
        const found = matcher.exec(lineText);
        if (found) {
          matches.push({
            file: entry.path,
            line: lineIndex + 1,
            column: found.index + 1,
            text: lineText.trim().slice(0, 220)
          });
          if (matches.length >= maxResults) {
            truncated = true;
            break;
          }
        }
      }
    }

    const body = matches.length > 0
      ? matches.map(m => `${m.file}:${m.line}:${m.column}: ${m.text}`).join("\n")
      : "No matches found.";
    const note = truncated ? `\n[Results capped at ${maxResults} matches.]` : "";

    return {
      output: `<search_results query="${args.query}" count="${matches.length}">\n${body}\n</search_results>${note}`,
      summary: `Tìm "${args.query.slice(0, 32)}" (${matches.length} kết quả)`,
      ...(matches[0] ? { targetPath: matches[0].file, targetLine: matches[0].line } : {})
    };
  }

  private async runGetDocumentOutline(
    args: z.infer<typeof getDocumentOutlineSchema>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    const info = await this.adapter.getProjectInfo();
    const startFile = args.path
      ? this.adapter.normalizeRelativePath(args.path)
      : info.rootDocument ?? ctx.contextSnapshot?.activeFilePath;
    if (!startFile) {
      throw new Error("No target or root .tex document is available for outline parsing");
    }

    const includeChildren = args.includeChildren !== false;
    const allFiles = await this.adapter.listFiles();
    const knownFiles = new Set(allFiles.filter(e => e.kind === "file").map(e => e.path));

    const visited = new Set<string>();
    const outlineRows: Array<{
      file: string;
      type: string;
      title: string;
      startLine: number;
      endLine: number;
    }> = [];
    const includeTree: string[] = [];

    const visit = async (filePath: string, depth: number): Promise<void> => {
      if (visited.has(filePath) || visited.size >= MAX_OUTLINE_FILES) return;
      visited.add(filePath);
      includeTree.push(`${"  ".repeat(depth)}- ${filePath}`);

      let content: string;
      try {
        content = (await this.adapter.readTextFile(filePath)).content;
      } catch {
        return;
      }

      const totalLines = normalizeLf(content).split("\n").length;
      const headings = parseOutline(content, filePath);
      for (let idx = 0; idx < headings.length && outlineRows.length < MAX_OUTLINE_ITEMS; idx += 1) {
        const current = headings[idx]!;
        const currentDepth = headingDepth(current.type);
        let endLine = totalLines;
        for (let nextIdx = idx + 1; nextIdx < headings.length; nextIdx += 1) {
          const next = headings[nextIdx]!;
          if (headingDepth(next.type) <= currentDepth) {
            endLine = Math.max(current.line, next.line - 1);
            break;
          }
        }
        outlineRows.push({
          file: filePath,
          type: current.type,
          title: current.title,
          startLine: current.line,
          endLine
        });
      }

      if (!includeChildren) return;
      const refs = extractLatexReferences(content, filePath);
      for (const ref of refs) {
        if (ref.command !== "input" && ref.command !== "include" && ref.command !== "subfile") continue;
        const resolved = resolveIncludeCandidate(filePath, ref.rawTarget, knownFiles);
        if (resolved) {
          await visit(resolved, depth + 1);
        }
      }
    };

    await visit(startFile, 0);

    const formattedHeadings = outlineRows.length > 0
      ? outlineRows.map(item => `- [${item.type}] ${item.title} (${item.file}:${item.startLine}-${item.endLine})`).join("\n")
      : "(No section headings found)";

    return {
      output: [
        `Document tree from ${startFile}:`,
        includeTree.join("\n"),
        "",
        `Outline (${outlineRows.length} headings):`,
        formattedHeadings
      ].join("\n"),
      summary: `Đọc dàn ý ${startFile} (${outlineRows.length} mục)`,
      targetPath: startFile,
      targetLine: 1
    };
  }

  private async runGetCompileDiagnostics(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    const adapterDiags = await this.adapter.getLatestDiagnostics();
    const diagnostics: Diagnostic[] = adapterDiags.length > 0
      ? adapterDiags
      : (ctx.contextSnapshot?.diagnostics ?? []);

    if (diagnostics.length === 0) {
      return {
        output: "No compile errors or warnings recorded.",
        summary: "Đọc lỗi biên dịch (không có lỗi)"
      };
    }

    const errors = diagnostics.filter(d => d.severity === "error");
    const warnings = diagnostics.filter(d => d.severity === "warning");
    const lines = diagnostics.slice(0, 40).map(diag => {
      const loc = diag.file ? `${diag.file}${diag.line ? `:${diag.line}` : ""}` : "build";
      return `- [${diag.severity}] ${loc}: ${diag.message}`;
    });

    return {
      output: `Compile diagnostics (${errors.length} errors, ${warnings.length} warnings):\n${lines.join("\n")}`,
      summary: `Đọc lỗi biên dịch (${errors.length} lỗi, ${warnings.length} cảnh báo)`,
      ...(errors[0]?.file ? { targetPath: errors[0].file, ...(errors[0].line ? { targetLine: errors[0].line } : {}) } : {})
    };
  }

  private async runCreateFile(
    args: z.infer<typeof createFileSchema>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    const normalized = this.adapter.normalizeRelativePath(args.path);
    const existing = await this.adapter.inspectPath(normalized);
    if (existing.exists) {
      throw new Error(`File "${normalized}" already exists. Use edit_file_patch for localized edits or write_file to replace it.`);
    }

    const diff = computeUnifiedDiff(normalized, null, args.content, { kind: "created" });

    if (ctx.approvalPolicy === "ask-every-edit") {
      const decision = await ctx.requestApproval({
        kind: "edit-approval",
        toolCallId: ctx.toolCallId,
        toolName: "create_file",
        title: `Xác nhận tạo tệp ${normalized}`,
        description: `Tạo tệp mới "${normalized}" (${diff.addedLines} dòng).`,
        targetPath: normalized,
        diff
      });
      if (!decision.approved) {
        const reason = decision.reason?.trim() ? ` Reason: ${decision.reason.trim()}` : "";
        return {
          output: `User rejected creating "${normalized}".${reason}`,
          summary: `Từ chối tạo ${normalized}`,
          rejected: true,
          targetPath: normalized,
          diff
        };
      }
    }

    await ctx.checkpoint.captureBefore(normalized);
    const { result, createdDirectories } = await this.adapter.createTextFile(normalized, args.content);
    ctx.checkpoint.recordCreatedDirectories(createdDirectories);

    const warnings = collectLatexWarnings(normalized, args.content);

    ctx.emitMutation({
      path: normalized,
      kind: "created",
      content: args.content,
      modifiedAt: result.modifiedAt,
      size: result.size
    });

    const warningText = warnings.length > 0
      ? `\nLaTeX structure warnings:\n${warnings.map(w => `- ${w}`).join("\n")}`
      : "";

    return {
      output: `Created ${normalized} (${diff.addedLines} lines).${warningText}`,
      summary: `Tạo ${normalized}${formatDeltaStats(diff.addedLines, 0)}`,
      targetPath: normalized,
      targetLine: 1,
      addedLines: diff.addedLines,
      removedLines: 0,
      diff,
      ...(warnings.length > 0 ? { warnings } : {})
    };
  }

  private async runEditFilePatch(
    args: z.infer<typeof editFilePatchSchema>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    const normalized = this.adapter.normalizeRelativePath(args.path);
    const current = await this.adapter.readTextFile(normalized);
    const eol = detectLineEnding(current.content);
    const haystack = normalizeLf(current.content);
    const needle = normalizeLf(args.oldText);
    const replacement = normalizeLf(args.newText);

    const matches = countOccurrences(haystack, needle);
    if (matches === 0) {
      throw new Error(
        `Could not find oldText in "${normalized}". Read the file with read_file first and pass an exact matching snippet.`
      );
    }
    if (matches > 1 && !args.replaceAll) {
      throw new Error(
        `Found ${matches} occurrences of oldText in "${normalized}". Provide more surrounding lines so the match is unique, or set replaceAll=true.`
      );
    }

    const updatedLf = args.replaceAll
      ? haystack.split(needle).join(replacement)
      : (() => {
          const idx = haystack.indexOf(needle);
          return `${haystack.slice(0, idx)}${replacement}${haystack.slice(idx + needle.length)}`;
        })();

    const updated = restoreLineEnding(updatedLf, eol);
    if (updated === current.content) {
      return {
        output: `No changes were needed in ${normalized} (oldText and newText are identical).`,
        summary: `Không thay đổi ${normalized}`,
        targetPath: normalized
      };
    }

    const diff = computeUnifiedDiff(normalized, current.content, updated, { kind: "modified" });

    if (ctx.approvalPolicy === "ask-every-edit") {
      const decision = await ctx.requestApproval({
        kind: "edit-approval",
        toolCallId: ctx.toolCallId,
        toolName: "edit_file_patch",
        title: `Xác nhận sửa tệp ${normalized}`,
        description: `Áp dụng chỉnh sửa vào "${normalized}" (+${diff.addedLines} -${diff.removedLines} dòng).`,
        targetPath: normalized,
        diff
      });
      if (!decision.approved) {
        const reason = decision.reason?.trim() ? ` Reason: ${decision.reason.trim()}` : "";
        return {
          output: `User rejected patching "${normalized}".${reason}`,
          summary: `Từ chối sửa ${normalized}`,
          rejected: true,
          targetPath: normalized,
          diff
        };
      }
    }

    await ctx.checkpoint.captureBefore(normalized);
    const writeResult = await this.adapter.writeTextFile(normalized, updated);
    const warnings = collectLatexWarnings(normalized, updated);
    const line = firstChangedLine(diff);

    ctx.emitMutation({
      path: normalized,
      kind: "modified",
      content: updated,
      modifiedAt: writeResult.modifiedAt,
      size: writeResult.size
    });

    const warningText = warnings.length > 0
      ? `\nLaTeX structure warnings:\n${warnings.map(w => `- ${w}`).join("\n")}`
      : "";

    return {
      output: `Patched ${normalized} (${matches} replacement${matches === 1 ? "" : "s"}, +${diff.addedLines} -${diff.removedLines} lines).${warningText}`,
      summary: `Sửa ${normalized}${formatDeltaStats(diff.addedLines, diff.removedLines)}`,
      targetPath: normalized,
      ...(line ? { targetLine: line } : {}),
      addedLines: diff.addedLines,
      removedLines: diff.removedLines,
      diff,
      ...(warnings.length > 0 ? { warnings } : {})
    };
  }

  private async runWriteFile(
    args: z.infer<typeof writeFileSchema>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    const normalized = this.adapter.normalizeRelativePath(args.path);
    const existing = await this.adapter.inspectPath(normalized);
    if (!existing.exists) {
      return this.runCreateFile({ path: normalized, content: args.content }, ctx);
    }
    if (existing.kind === "directory") {
      throw new Error(`Cannot write file "${normalized}" because a folder exists at that path`);
    }

    const before = await this.adapter.readTextFile(normalized);
    const diff = computeUnifiedDiff(normalized, before.content, args.content, { kind: "modified" });

    const largeOverwrite = isLargeOverwrite(before.content, args.content, diff);
    if (largeOverwrite || ctx.approvalPolicy === "ask-every-edit") {
      const decision = await ctx.requestApproval({
        kind: largeOverwrite ? "large-overwrite" : "edit-approval",
        toolCallId: ctx.toolCallId,
        toolName: "write_file",
        title: largeOverwrite ? `Xác nhận ghi đè lớn tệp ${normalized}` : `Xác nhận ghi tệp ${normalized}`,
        description: largeOverwrite
          ? `Thao tác này sẽ thay đổi hoặc xóa hơn 50% nội dung hiện có của "${normalized}" (+${diff.addedLines} -${diff.removedLines} dòng).`
          : `Ghi nội dung mới cho "${normalized}" (+${diff.addedLines} -${diff.removedLines} dòng).`,
        targetPath: normalized,
        diff
      });

      if (!decision.approved) {
        const reason = decision.reason?.trim() ? ` Reason: ${decision.reason.trim()}` : "";
        return {
          output: `User rejected overwriting "${normalized}".${reason} Use edit_file_patch for smaller localized edits or ask the user how to proceed.`,
          summary: `Từ chối ghi ${normalized}`,
          rejected: true,
          targetPath: normalized,
          diff
        };
      }
    }

    await ctx.checkpoint.captureBefore(normalized);
    const writeResult = await this.adapter.writeTextFile(normalized, args.content);
    const warnings = collectLatexWarnings(normalized, args.content);
    const line = firstChangedLine(diff);

    ctx.emitMutation({
      path: normalized,
      kind: "modified",
      content: args.content,
      modifiedAt: writeResult.modifiedAt,
      size: writeResult.size
    });

    const warningText = warnings.length > 0
      ? `\nLaTeX structure warnings:\n${warnings.map(w => `- ${w}`).join("\n")}`
      : "";

    return {
      output: `Wrote ${normalized} (+${diff.addedLines} -${diff.removedLines} lines).${warningText}`,
      summary: `Ghi ${normalized}${formatDeltaStats(diff.addedLines, diff.removedLines)}`,
      targetPath: normalized,
      ...(line ? { targetLine: line } : {}),
      addedLines: diff.addedLines,
      removedLines: diff.removedLines,
      diff,
      ...(warnings.length > 0 ? { warnings } : {})
    };
  }

  private async runMoveOrRenamePath(
    args: z.infer<typeof moveOrRenamePathSchema>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    const source = this.adapter.normalizeRelativePath(args.sourcePath);
    const target = this.adapter.normalizeRelativePath(args.targetPath);
    if (source === target) {
      return {
        output: `Source and target path are identical ("${source}"); nothing moved.`,
        summary: `Không thay đổi ${source}`,
        targetPath: source
      };
    }

    const sourceInfo = await this.adapter.inspectPath(source);
    if (!sourceInfo.exists) {
      throw new Error(`Path "${source}" does not exist`);
    }
    const targetInfo = await this.adapter.inspectPath(target);
    if (targetInfo.exists) {
      throw new Error(`A file or folder already exists at "${target}"`);
    }

    const beforeProject = await this.adapter.getProjectInfo();
    const affectsRoot = Boolean(
      beforeProject.rootDocument &&
      (beforeProject.rootDocument === source || beforeProject.rootDocument.startsWith(`${source}/`))
    );

    if (ctx.approvalPolicy === "ask-every-edit") {
      const decision = await ctx.requestApproval({
        kind: "edit-approval",
        toolCallId: ctx.toolCallId,
        toolName: "move_or_rename_path",
        title: `Xác nhận đổi tên ${source} → ${target}`,
        description: `Di chuyển hoặc đổi tên "${source}" thành "${target}"${args.updateReferences !== false ? " và cập nhật các tham chiếu LaTeX liên quan" : ""}.`,
        targetPath: target,
        isDirectory: sourceInfo.kind === "directory",
        isRootDocument: affectsRoot
      });
      if (!decision.approved) {
        const reason = decision.reason?.trim() ? ` Reason: ${decision.reason.trim()}` : "";
        return {
          output: `User rejected moving "${source}" to "${target}".${reason}`,
          summary: `Từ chối đổi tên ${source}`,
          rejected: true,
          targetPath: source
        };
      }
    }

    const subtree = await this.adapter.collectSubtreeEntries(source);
    await ctx.checkpoint.captureBefore(source);
    await ctx.checkpoint.captureBefore(target);
    if (sourceInfo.kind === "directory") {
      for (const oldFile of subtree.files) {
        const remapped = `${target}${oldFile.slice(source.length)}`;
        await ctx.checkpoint.captureBefore(remapped);
        ctx.checkpoint.recordRenameHint(oldFile, remapped);
      }
    } else {
      ctx.checkpoint.recordRenameHint(source, target);
    }
    if (affectsRoot) {
      await ctx.checkpoint.captureConfigBefore();
    }

    const { createdDirectories } = await this.adapter.movePath(source, target);
    ctx.checkpoint.recordCreatedDirectories(createdDirectories);

    const afterProject = await this.adapter.getProjectInfo();
    const projectConfig: AiProjectConfigMutation | undefined =
      afterProject.rootDocument !== beforeProject.rootDocument
        ? { rootDocument: afterProject.rootDocument }
        : undefined;

    ctx.emitMutation(
      { path: target, kind: "renamed", oldPath: source },
      projectConfig
    );

    const updatedRefFiles: Array<{ path: string; replacements: number }> = [];
    if (args.updateReferences !== false) {
      const entries = await this.adapter.listFiles();
      const texFiles = entries.filter(entry => entry.kind === "file" && entry.path.toLowerCase().endsWith(".tex"));

      for (const entry of texFiles) {
        let fileData;
        try {
          fileData = await this.adapter.readTextFile(entry.path);
        } catch {
          continue;
        }
        const rewritten = rewriteLatexReferences(fileData.content, entry.path, source, target);
        if (rewritten.replacements > 0) {
          await ctx.checkpoint.captureBefore(entry.path);
          const written = await this.adapter.writeTextFile(entry.path, rewritten.content);
          updatedRefFiles.push({ path: entry.path, replacements: rewritten.replacements });
          ctx.emitMutation({
            path: entry.path,
            kind: "modified",
            content: rewritten.content,
            modifiedAt: written.modifiedAt,
            size: written.size
          });
        }
      }
    }

    const refSummary = updatedRefFiles.length > 0
      ? ` Updated LaTeX references in: ${updatedRefFiles.map(item => `${item.path} (${item.replacements})`).join(", ")}.`
      : "";
    const rootNote = projectConfig?.rootDocument
      ? ` Root document updated to "${projectConfig.rootDocument}".`
      : "";

    return {
      output: `Moved "${source}" to "${target}".${rootNote}${refSummary}`,
      summary: `Đổi tên ${source} → ${target}${updatedRefFiles.length > 0 ? ` (cập nhật ${updatedRefFiles.length} tệp tham chiếu)` : ""}`,
      targetPath: target
    };
  }

  private async runSetProjectConfig(
    args: z.infer<typeof setProjectConfigSchema>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    if (!args.rootDocument && !args.compilerEngine) {
      throw new Error("Provide at least one of rootDocument or compilerEngine");
    }

    if (ctx.approvalPolicy === "ask-every-edit") {
      const planned: string[] = [];
      if (args.rootDocument) planned.push(`rootDocument=${args.rootDocument}`);
      if (args.compilerEngine) planned.push(`compilerEngine=${args.compilerEngine}`);
      const decision = await ctx.requestApproval({
        kind: "edit-approval",
        toolCallId: ctx.toolCallId,
        toolName: "set_project_config",
        title: "Xác nhận đổi cấu hình dự án",
        description: `Cập nhật cấu hình dự án: ${planned.join(", ")}.`,
        targetPath: args.rootDocument ?? ".easy-latex/project.json"
      });
      if (!decision.approved) {
        const reason = decision.reason?.trim() ? ` Reason: ${decision.reason.trim()}` : "";
        return {
          output: `User rejected updating project config.${reason}`,
          summary: "Từ chối đổi cấu hình dự án",
          rejected: true
        };
      }
    }

    await ctx.checkpoint.captureConfigBefore();
    const configMutation: AiProjectConfigMutation = {};
    const changes: string[] = [];

    if (args.rootDocument) {
      const project = await this.adapter.setRootDocument(args.rootDocument);
      configMutation.rootDocument = project.rootDocument;
      changes.push(`rootDocument=${project.rootDocument}`);
    }
    if (args.compilerEngine) {
      const engine: LatexEngine = await this.adapter.setCompilerEngine(args.compilerEngine);
      configMutation.compilerEngine = engine;
      changes.push(`compilerEngine=${engine}`);
    }

    ctx.emitMutation(
      { path: configMutation.rootDocument ?? ".easy-latex/project.json", kind: "modified" },
      configMutation
    );

    return {
      output: `Updated project configuration: ${changes.join(", ")}.`,
      summary: `Cấu hình dự án (${changes.join(", ")})`,
      ...(configMutation.rootDocument ? { targetPath: configMutation.rootDocument } : {})
    };
  }

  private async runDeleteSectionOrBlock(
    args: z.infer<typeof deleteSectionOrBlockSchema>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    const normalized = this.adapter.normalizeRelativePath(args.path);
    const current = await this.adapter.readTextFile(normalized);
    const eol = detectLineEnding(current.content);
    const normalizedContent = normalizeLf(current.content);

    let updatedLf: string;
    let targetLine: number | undefined;

    if (args.targetText !== undefined) {
      const needle = normalizeLf(args.targetText);
      const count = countOccurrences(normalizedContent, needle);
      if (count === 0) {
        throw new Error(`Could not find targetText in "${normalized}".`);
      }
      if (count > 1) {
        throw new Error(`Found ${count} occurrences of targetText in "${normalized}". Provide more context to match uniquely.`);
      }
      const idx = normalizedContent.indexOf(needle);
      targetLine = normalizedContent.slice(0, idx).split("\n").length;
      updatedLf = `${normalizedContent.slice(0, idx)}${normalizedContent.slice(idx + needle.length)}`;
    } else if (args.startLine !== undefined && args.endLine !== undefined) {
      if (args.endLine < args.startLine) {
        throw new Error("endLine must be greater than or equal to startLine");
      }
      const lines = normalizedContent.split("\n");
      if (args.startLine > lines.length) {
        throw new Error(`startLine (${args.startLine}) exceeds total lines (${lines.length}) in "${normalized}"`);
      }
      const clampedEnd = Math.min(args.endLine, lines.length);
      lines.splice(args.startLine - 1, clampedEnd - args.startLine + 1);
      updatedLf = lines.join("\n");
      targetLine = args.startLine;
    } else {
      throw new Error("Provide either targetText or both startLine and endLine");
    }

    const updated = restoreLineEnding(updatedLf, eol);

    // Verify \begin/\end and {} balance before applying deletion on .tex files.
    if (normalized.toLowerCase().endsWith(".tex")) {
      const beforeCheck = validateLatexStructure(current.content);
      const afterCheck = validateLatexStructure(updated);
      if (!afterCheck.valid && afterCheck.issues.length > beforeCheck.issues.length) {
        const detail = afterCheck.issues.slice(0, 4).map(i => `Line ${i.line}: ${i.message}`).join("; ");
        throw new Error(
          `Blocked deletion in "${normalized}" because removing that block breaks LaTeX environment/brace balance (${detail}). Adjust the block boundaries so \\begin/\\end and braces stay balanced.`
        );
      }
    }

    const diff = computeUnifiedDiff(normalized, current.content, updated, { kind: "modified" });

    if (ctx.approvalPolicy === "ask-every-edit") {
      const decision = await ctx.requestApproval({
        kind: "edit-approval",
        toolCallId: ctx.toolCallId,
        toolName: "delete_section_or_block",
        title: `Xác nhận xóa đoạn trong ${normalized}`,
        description: `Xóa ${diff.removedLines} dòng khỏi "${normalized}".`,
        targetPath: normalized,
        diff
      });
      if (!decision.approved) {
        const reason = decision.reason?.trim() ? ` Reason: ${decision.reason.trim()}` : "";
        return {
          output: `User rejected deleting block from "${normalized}".${reason}`,
          summary: `Từ chối xóa đoạn trong ${normalized}`,
          rejected: true,
          targetPath: normalized,
          diff
        };
      }
    }

    await ctx.checkpoint.captureBefore(normalized);
    const writeResult = await this.adapter.writeTextFile(normalized, updated);

    ctx.emitMutation({
      path: normalized,
      kind: "modified",
      content: updated,
      modifiedAt: writeResult.modifiedAt,
      size: writeResult.size
    });

    return {
      output: `Deleted block from ${normalized} (-${diff.removedLines} lines).`,
      summary: `Xóa đoạn trong ${normalized}${formatDeltaStats(diff.addedLines, diff.removedLines)}`,
      targetPath: normalized,
      ...(targetLine ? { targetLine } : {}),
      addedLines: diff.addedLines,
      removedLines: diff.removedLines,
      diff
    };
  }

  private async runDeletePath(
    args: z.infer<typeof deletePathSchema>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    const normalized = this.adapter.normalizeRelativePath(args.path);
    const info = await this.adapter.inspectPath(normalized);
    if (!info.exists) {
      throw new Error(`Path "${normalized}" does not exist`);
    }

    const isDirectory = info.kind === "directory";
    const subtree = await this.adapter.collectSubtreeEntries(normalized);
    const affectedFileCount = subtree.files.length;
    const projectInfo = await this.adapter.getProjectInfo();
    const isRootDocument = Boolean(
      projectInfo.rootDocument &&
      (projectInfo.rootDocument === normalized || projectInfo.rootDocument.startsWith(`${normalized}/`))
    );

    // Scan all .tex files in project to report referencing files before deleting.
    const allEntries = await this.adapter.listFiles();
    const texFiles = allEntries.filter(entry => entry.kind === "file" && entry.path.toLowerCase().endsWith(".tex"));
    const sources: LatexSourceFile[] = [];
    for (const entry of texFiles) {
      if (entry.path === normalized || entry.path.startsWith(`${normalized}/`)) continue;
      try {
        const read = await this.adapter.readTextFile(entry.path);
        sources.push({ path: entry.path, content: read.content });
      } catch {
        // Ignore unreadable files.
      }
    }
    const foundRefs = findReferencesToPath(sources, normalized);
    const references: AiApprovalReference[] = foundRefs.map(ref => ({
      file: ref.file,
      line: ref.line,
      command: ref.command,
      target: ref.target
    }));

    let diff: AiFileDiff | undefined;
    if (!isDirectory && info.isEditableText) {
      const current = await this.adapter.readTextFile(normalized);
      diff = computeUnifiedDiff(normalized, current.content, null, { kind: "deleted" });
    }

    const descriptionParts: string[] = [];
    if (isDirectory) {
      descriptionParts.push(`Xóa thư mục "${normalized}" gồm ${affectedFileCount} tệp.`);
    } else {
      descriptionParts.push(`Xóa tệp "${normalized}".`);
    }
    if (isRootDocument) {
      descriptionParts.push("Cảnh báo: Đây là tài liệu chính (rootDocument) của dự án.");
    }
    if (references.length > 0) {
      descriptionParts.push(`Có ${references.length} tham chiếu từ tệp khác đang trỏ tới đường dẫn này.`);
    }
    if (args.reason?.trim()) {
      descriptionParts.push(`Lý do: ${args.reason.trim()}`);
    }

    // ALWAYS pause for explicit user confirmation before deleting any file or directory.
    const decision = await ctx.requestApproval({
      kind: "delete-path",
      toolCallId: ctx.toolCallId,
      toolName: "delete_path",
      title: isDirectory ? `Xác nhận xóa thư mục ${normalized}` : `Xác nhận xóa tệp ${normalized}`,
      description: descriptionParts.join(" "),
      targetPath: normalized,
      isDirectory,
      affectedFileCount,
      isRootDocument,
      ...(references.length > 0 ? { references } : {}),
      ...(diff ? { diff } : {})
    });

    if (!decision.approved) {
      const reason = decision.reason?.trim() ? ` Reason: ${decision.reason.trim()}` : "";
      return {
        output: `User rejected deleting "${normalized}".${reason} Do not delete this path; adjust your plan accordingly.`,
        summary: `Đã từ chối xóa ${normalized}`,
        rejected: true,
        targetPath: normalized,
        ...(diff ? { diff } : {})
      };
    }

    // Always snapshot into Checkpoint BEFORE removing so 1-click Undo can restore everything!
    await ctx.checkpoint.captureBefore(normalized);
    if (isRootDocument) {
      await ctx.checkpoint.captureConfigBefore();
    }

    await this.adapter.removePath(normalized);
    const afterProject = await this.adapter.getProjectInfo();
    const projectConfig: AiProjectConfigMutation | undefined =
      afterProject.rootDocument !== projectInfo.rootDocument
        ? { rootDocument: afterProject.rootDocument }
        : undefined;

    ctx.emitMutation({ path: normalized, kind: "deleted" }, projectConfig);

    return {
      output: `Deleted "${normalized}"${isDirectory ? ` (${affectedFileCount} files)` : ""}. Backup saved to turn checkpoint.`,
      summary: `Đã xóa ${normalized}${diff ? formatDeltaStats(0, diff.removedLines) : isDirectory ? ` (${affectedFileCount} tệp)` : ""}`,
      targetPath: normalized,
      ...(diff ? { removedLines: diff.removedLines, diff } : {})
    };
  }

  private async runCompileProject(
    args: z.infer<typeof compileProjectSchema>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    if (!this.adapter.canCompile()) {
      throw new Error("LaTeX compiler is not available in this workspace");
    }

    const tracker = ctx.compileTracker ?? { attempts: 0, failedAttempts: 0, maxRetries: 3 };
    const maxBuilds = tracker.maxRetries + 1;

    if (tracker.failedAttempts >= maxBuilds) {
      return {
        output: `Compile retry limit reached (${tracker.maxRetries} auto-fix retries already attempted in this turn). Do NOT call compile_project again. Summarize the current compile errors and tell the user what to do next.`,
        summary: `Đã đạt giới hạn biên dịch tự sửa (${tracker.maxRetries}/${tracker.maxRetries})`,
        isError: true
      };
    }

    const projectInfo = await this.adapter.getProjectInfo();
    const targetRoot = args.rootDocument
      ? this.adapter.normalizeRelativePath(args.rootDocument)
      : projectInfo.rootDocument;
    if (!targetRoot) {
      throw new Error("No root .tex document is configured. Create or select a main .tex file with set_project_config first.");
    }

    const onAbort = () => {
      void this.adapter.cancelCompile().catch(() => undefined);
    };
    ctx.signal.addEventListener("abort", onAbort, { once: true });

    let result: CompileResult;
    try {
      tracker.attempts += 1;
      result = await this.adapter.compileProject({
        ...(args.engine ? { engine: args.engine } : {}),
        rootDocument: targetRoot
      });
    } finally {
      ctx.signal.removeEventListener("abort", onAbort);
    }

    if (result.cancelled || ctx.signal.aborted) {
      const cancelledInfo: AiCompileToolInfo = {
        success: false,
        cancelled: true,
        engine: result.engine,
        rootDocument: result.rootDocument,
        duration: result.duration,
        errorCount: result.errors.length,
        warningCount: result.warnings.length,
        attempt: tracker.attempts,
        maxRetries: tracker.maxRetries
      };
      ctx.emitCompileResult?.(result, cancelledInfo);
      throw new Error("Run cancelled");
    }

    const diagnostics: Diagnostic[] = [...result.errors, ...result.warnings];
    const compileInfo: AiCompileToolInfo = {
      success: result.success,
      cancelled: false,
      engine: result.engine,
      rootDocument: result.rootDocument,
      duration: result.duration,
      errorCount: result.errors.length,
      warningCount: result.warnings.length,
      attempt: tracker.attempts,
      maxRetries: tracker.maxRetries,
      ...(result.pdfUrl ? { pdfUrl: result.pdfUrl } : {}),
      ...(diagnostics.length > 0 ? { diagnostics: diagnostics.slice(0, 20) } : {})
    };
    ctx.emitCompileResult?.(result, compileInfo);

    const seconds = (result.duration / 1000).toFixed(1);
    const filteredLog = filterCompileLog(result.log);

    if (result.success) {
      const warnSuffix = result.warnings.length > 0 ? `, ${result.warnings.length} cảnh báo` : "";
      const warningList = result.warnings.slice(0, 8).map(w => {
        const loc = w.file ? `${w.file}${w.line ? `:${w.line}` : ""}` : "build";
        return `- [warning] ${loc}: ${w.message}`;
      }).join("\n");
      return {
        output: [
          `Compilation SUCCEEDED with ${result.engine} on ${result.rootDocument} in ${seconds}s.`,
          result.pdfUrl ? "PDF preview has been updated and is ready to view." : "",
          result.warnings.length > 0 ? `Warnings (${result.warnings.length}):\n${warningList}` : "No warnings."
        ].filter(Boolean).join("\n"),
        summary: `Biên dịch ${result.engine} · Thành công (${seconds}s${warnSuffix})`,
        targetPath: result.rootDocument,
        compile: compileInfo
      };
    }

    tracker.failedAttempts += 1;
    const retriesRemaining = Math.max(0, maxBuilds - tracker.failedAttempts);
    const errorLines = result.errors.slice(0, 20).map(err => {
      const loc = err.file ? `${err.file}${err.line ? `:${err.line}` : ""}` : "build";
      return `- [error] ${loc}: ${err.message}`;
    }).join("\n");
    const warningLines = result.warnings.slice(0, 10).map(warn => {
      const loc = warn.file ? `${warn.file}${warn.line ? `:${warn.line}` : ""}` : "build";
      return `- [warning] ${loc}: ${warn.message}`;
    }).join("\n");

    const retryGuidance = retriesRemaining > 0
      ? `Auto-fix retry budget: ${retriesRemaining} of ${tracker.maxRetries} retries remaining. Inspect the errors, fix the LaTeX files with edit_file_patch, and call compile_project again.`
      : `Auto-fix retry limit (${tracker.maxRetries}/${tracker.maxRetries}) reached for this turn. Do NOT call compile_project again; report the current compile status, remaining errors, and recommended next steps to the user.`;

    const firstError = result.errors[0];
    return {
      output: [
        `Compilation FAILED with ${result.engine} on ${result.rootDocument} (${result.errors.length} errors, ${result.warnings.length} warnings, attempt ${tracker.attempts}).`,
        retryGuidance,
        errorLines ? `Errors:\n${errorLines}` : "No structured error lines parsed.",
        warningLines ? `Warnings:\n${warningLines}` : "",
        filteredLog ? `Filtered log excerpt:\n<compile_log>\n${filteredLog}\n</compile_log>` : ""
      ].filter(Boolean).join("\n\n"),
      summary: `Biên dịch ${result.engine} · ${result.errors.length > 0 ? `${result.errors.length} lỗi` : "Thất bại"} (lần ${tracker.attempts}/${maxBuilds})`,
      isError: true,
      targetPath: firstError?.file ?? result.rootDocument,
      ...(firstError?.line ? { targetLine: firstError.line } : {}),
      compile: compileInfo
    };
  }

  private async runProposeOutline(
    args: z.infer<typeof proposeOutlineSchema>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    if (!ctx.requestOutlineApproval) {
      throw new Error("Outline approval workflow is not available in this mode");
    }

    const sections: AiOutlineSection[] = args.sections.map((section, index) => ({
      id: section.id?.trim() || `sec-${index + 1}`,
      level: section.level,
      title: section.title.trim(),
      ...(section.notes?.trim() ? { notes: section.notes.trim() } : {})
    }));

    const decision = await ctx.requestOutlineApproval({
      title: args.title.trim(),
      ...(args.summary?.trim() ? { summary: args.summary.trim() } : {}),
      ...(args.compilerEngine ? { compilerEngine: args.compilerEngine } : {}),
      ...(args.targetFiles && args.targetFiles.length > 0 ? { targetFiles: args.targetFiles } : {}),
      sections
    });

    if (!decision.approved) {
      return {
        output: "User cancelled the proposed outline. Do NOT create or modify any files.",
        summary: `Đã hủy dàn ý: ${decision.proposal.title}`,
        rejected: true,
        outlineRejected: true
      };
    }

    const approved = decision.proposal;
    const formattedSections = approved.sections
      .map((sec, idx) => `${idx + 1}. [${sec.level}] ${sec.title}${sec.notes ? ` — ${sec.notes}` : ""}`)
      .join("\n");
    const filesNote = approved.targetFiles && approved.targetFiles.length > 0
      ? `Planned files: ${approved.targetFiles.join(", ")}`
      : "";
    const engineNote = approved.compilerEngine ? `Preferred compilerEngine: ${approved.compilerEngine}` : "";
    const userNote = approved.userNote?.trim() ? `Additional user instructions: ${approved.userNote.trim()}` : "";

    return {
      output: [
        "User reviewed and APPROVED the following outline. Workspace write and compile tools are now unlocked.",
        "Create/update the LaTeX files following this exact approved outline and compile to verify:",
        `Title: ${approved.title}`,
        approved.summary ? `Summary: ${approved.summary}` : "",
        engineNote,
        filesNote,
        `Sections:\n${formattedSections}`,
        userNote
      ].filter(Boolean).join("\n"),
      summary: `Đã duyệt dàn ý: ${approved.title} (${approved.sections.length} mục)`,
      outlineApproved: true
    };
  }
}
