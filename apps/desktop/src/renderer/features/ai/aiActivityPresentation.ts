import type { AiChatMessage, AiToolCallRecord, LatexEngine } from "@easy-latex/shared-types";
import { engineLabels } from "../../../latexEngines";

export interface FileBadgeInfo {
  label: string;
  tone: "tex" | "bib" | "pdf" | "img" | "code" | "neutral";
}

export interface FormattedToolActivity {
  verb?: string | undefined;
  subject: string;
  filePath?: string | undefined;
  fileName?: string | undefined;
  fileLine?: number | undefined;
  fileBadge?: FileBadgeInfo | undefined;
  statusNote?: string | undefined;
  isErrorNote?: boolean | undefined;
}

interface FriendlyMcpRule {
  runningVerb: string;
  doneVerb: string;
  subject: string;
  kind: "compile" | "read" | "search" | "navigate" | "config";
}

const FRIENDLY_MCP_TOOLS: Record<string, FriendlyMcpRule> = {
  compile_latex: { runningVerb: "Building", doneVerb: "Built", subject: "PDF", kind: "compile" },
  compile_project: { runningVerb: "Building", doneVerb: "Built", subject: "PDF", kind: "compile" },
  set_compiler_engine: { runningVerb: "Switching", doneVerb: "Switched", subject: "LaTeX engine", kind: "config" },
  set_auto_compile: { runningVerb: "Updating", doneVerb: "Updated", subject: "Auto Compile", kind: "config" },
  get_easy_latex_guide: { runningVerb: "Reading", doneVerb: "Read", subject: "Easy LaTeX guide", kind: "read" },
  get_project_settings: { runningVerb: "Checking", doneVerb: "Checked", subject: "project settings", kind: "read" },
  get_compiler_configuration: { runningVerb: "Checking", doneVerb: "Checked", subject: "PDF build settings", kind: "read" },
  get_active_document: { runningVerb: "Checking", doneVerb: "Checked", subject: "open document", kind: "read" },
  get_editor_buffer: { runningVerb: "Reading", doneVerb: "Read", subject: "current edits", kind: "read" },
  get_selected_text: { runningVerb: "Reading", doneVerb: "Read", subject: "selected text", kind: "read" },
  get_compile_errors: { runningVerb: "Checking", doneVerb: "Checked", subject: "build errors", kind: "read" },
  get_compile_warnings: { runningVerb: "Checking", doneVerb: "Checked", subject: "build warnings", kind: "read" },
  get_bibliography_entries: { runningVerb: "Checking", doneVerb: "Checked", subject: "references", kind: "read" },
  search_academic_references: { runningVerb: "Searching", doneVerb: "Searched", subject: "references", kind: "search" },
  navigate_pdf: { runningVerb: "Opening", doneVerb: "Opened", subject: "PDF preview", kind: "navigate" }
};

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function basenameOf(rawPath: string): string {
  const cleaned = stripQuotes(rawPath).replace(/\\/g, "/").replace(/\/+$/, "");
  return cleaned.split("/").at(-1) || cleaned;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripShellWrapper(raw: string): string {
  const trimmed = raw.trim();
  const match = /^(?:\/bin\/|\/usr\/bin\/)?(?:bash|zsh|sh)\s+-[a-z]*c\s+(['"])([\s\S]+)\1$/i.exec(trimmed);
  return match ? match[2]!.trim() : trimmed;
}

/**
 * Turns technical LaTeX / regex search patterns (e.g. `\\includegraphics|logo`, `\\cite\{.*\}`, `'foo'`)
 * into plain everyday words so non-technical users understand what the AI is looking for.
 */
function humanizeSearchQuery(rawQuery: string): string {
  const unquoted = stripQuotes(rawQuery);
  const lower = unquoted.toLowerCase();

  if (/includegraphics|\\begin\{figure\}|figure\b/.test(lower)) return "images";
  if (/\\(?:cite|autocite|parencite|textcite|bibliography|addbibresource)\b/.test(lower)) return "citations";
  if (/\\(?:input|include|subfile)\b/.test(lower)) return "linked files";
  if (/\\(?:section|subsection|chapter|part)\b/.test(lower)) return "headings";
  if (/\\(?:usepackage|documentclass)\b/.test(lower)) return "document packages";
  if (/\\(?:begin\{table\}|tabular|caption)\b/.test(lower)) return "tables";
  if (/\\(?:begin\{equation\}|align|math)\b/.test(lower)) return "equations";
  if (/\\(?:label|ref|eqref|autoref)\b/.test(lower)) return "cross-references";

  // Strip regex operators, backslashes, and extra alternatives (`a|b|c` -> `a`)
  const firstAlt = unquoted.split("|")[0] ?? unquoted;
  const cleaned = firstAlt
    .replace(/\\+/g, "")
    .replace(/[\^$*?+[\](){}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "matching text";
  const clipped = cleaned.length > 36 ? `${cleaned.slice(0, 35).trimEnd()}…` : cleaned;
  return `"${clipped}"`;
}

/** Extracts the first project-like filename (e.g. `cover.tex`, `figures/uet.jpg`, `refs.bib`) from a raw command string. */
function extractFileMention(text: string): string | undefined {
  const tokenRegex = /(?:^|[\s'"(=])((?:[\w./-]+\/)?[\w.-]+\.(?:tex|bib|sty|cls|ltx|pdf|png|jpe?g|webp|svg|eps|md|txt|csv|json|ya?ml|toml|ts|tsx|js|jsx|py|css))(?=$|[\s'"|;:,)])/gi;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(text)) !== null) {
    const candidate = stripQuotes(match[1]!);
    if (candidate && !candidate.startsWith("-")) {
      return candidate;
    }
  }
  return undefined;
}

/** Extracts a folder target from `ls`, `find`, `tree`, `mkdir` commands (e.g. `ls -la figures/` -> `figures`). */
function extractFolderFromCommand(cmd: string): string | undefined {
  const tokens = cmd
    .split(/\s+/)
    .slice(1)
    .map(stripQuotes)
    .filter(token => token.length > 0 && !token.startsWith("-") && !/^[|&;><]/.test(token));
  for (const token of tokens) {
    if (token === "." || token === "./" || token === "..") continue;
    if (/^\d+$/.test(token)) continue;
    if (token.includes("*")) continue;
    if (/\.[a-z0-9]{1,5}$/i.test(token)) continue;
    return basenameOf(token);
  }
  return undefined;
}

function isLikelyShellCommand(raw: string): boolean {
  const trimmed = raw.trim();
  if (/^(?:\/bin\/|\/usr\/bin\/)?(?:bash|zsh|sh|rg|grep|egrep|fgrep|sed|awk|nl|cat|head|tail|less|more|wc|ls|find|tree|fd|file|sips|identify|pdfinfo|pdftoppm|gs|mkdir|cp|mv|rm|touch|chmod|pwd|du|stat|git|python3?|node|perl|ruby|pdflatex|xelatex|lualatex|latexmk|bibtex|biber|echo|printf)\b/i.test(trimmed)) {
    return true;
  }
  return /[|;&]{1,2}|2>&1|\$\(|--[a-z]+|\s-[a-z]{1,3}\b/.test(trimmed);
}

/**
 * Translates raw shell commands (e.g., `nl -ba cover.tex | sed -n '1,40p'`, `rg -n "\\includegraphics" .`)
 * into friendly, everyday English with zero terminal jargon.
 */
function describeShellCommand(
  rawCommand: string,
  isRunning: boolean,
  fallbackPath?: string
): { verb: string; subject: string; detectedPath?: string | undefined } {
  const cmd = stripShellWrapper(rawCommand).trim();
  const primarySegment = (cmd.split(/\s*(?:\||&&|;)\s*/)[0] ?? cmd).trim();
  const firstToken = primarySegment.split(/\s+/)[0]?.replace(/^.*\//, "").toLowerCase() ?? "";
  const mentionedFile = fallbackPath ?? extractFileMention(cmd);

  // Reading / viewing a file (`cat`, `nl`, `sed -n`, `head`, `tail`, `less`, `more`, `wc`, `awk`)
  if (["cat", "nl", "head", "tail", "less", "more", "wc"].includes(firstToken) || (firstToken === "sed" && /\s-n\b/.test(cmd))) {
    return {
      verb: isRunning ? "Reading" : "Read",
      subject: mentionedFile ? "" : "a project file",
      detectedPath: mentionedFile
    };
  }

  // Searching text (`rg`, `grep`, `egrep`, `fgrep`, `ag`, `ack`)
  if (["rg", "grep", "egrep", "fgrep", "ag", "ack"].includes(firstToken)) {
    // Try to pull the first non-flag argument as the search query
    const afterCmd = primarySegment.slice(firstToken.length).trim();
    const quotedQuery = /(['"])([^'"]{1,80})\1/.exec(afterCmd)?.[2];
    const bareTokens = afterCmd
      .replace(/(['"])[^'"]*\1/g, " ")
      .split(/\s+/)
      .filter(t => t && !t.startsWith("-"));
    const rawQuery = quotedQuery ?? bareTokens.find(t => !mentionedFile || !mentionedFile.endsWith(t));
    const friendlyQuery = rawQuery ? humanizeSearchQuery(rawQuery) : "";

    if (friendlyQuery && mentionedFile) {
      return {
        verb: isRunning ? "Looking for" : "Looked for",
        subject: `${friendlyQuery} in`,
        detectedPath: mentionedFile
      };
    }
    if (friendlyQuery) {
      return {
        verb: isRunning ? "Looking for" : "Looked for",
        subject: `${friendlyQuery} in project files`
      };
    }
    return {
      verb: isRunning ? "Searching" : "Searched",
      subject: mentionedFile ? "" : "project files",
      detectedPath: mentionedFile
    };
  }

  // Browsing / listing folders (`ls`, `find`, `tree`, `fd`, `du`, `pwd`)
  if (["ls", "find", "tree", "fd", "du", "pwd"].includes(firstToken)) {
    const folder = extractFolderFromCommand(primarySegment);
    return {
      verb: isRunning ? "Checking" : "Checked",
      subject: folder ? `files in ${folder}` : "project files"
    };
  }

  // Inspecting images or PDFs (`file`, `sips`, `identify`, `exiftool`, `pdfinfo`, `pdftoppm`, `gs`)
  if (["file", "sips", "identify", "exiftool", "stat"].includes(firstToken)) {
    return {
      verb: isRunning ? "Checking" : "Checked",
      subject: mentionedFile ? "details of" : "file details",
      detectedPath: mentionedFile
    };
  }
  if (["pdfinfo", "pdftoppm", "gs"].includes(firstToken)) {
    return {
      verb: isRunning ? "Checking" : "Checked",
      subject: "PDF output",
      detectedPath: mentionedFile
    };
  }

  // LaTeX build tools
  if (["pdflatex", "xelatex", "lualatex", "latexmk", "bibtex", "biber"].includes(firstToken)) {
    return {
      verb: isRunning ? "Building" : "Built",
      subject: "PDF"
    };
  }

  // File / folder operations (`mkdir`, `cp`, `mv`, `rm`, `touch`, `sed -i`)
  if (firstToken === "mkdir") {
    const folder = extractFolderFromCommand(primarySegment);
    return {
      verb: isRunning ? "Creating" : "Created",
      subject: folder ? `folder ${folder}` : "a folder"
    };
  }
  if (firstToken === "cp") {
    return {
      verb: isRunning ? "Copying" : "Copied",
      subject: mentionedFile ? "" : "a file",
      detectedPath: mentionedFile
    };
  }
  if (firstToken === "mv") {
    return {
      verb: isRunning ? "Moving" : "Moved",
      subject: mentionedFile ? "" : "a file",
      detectedPath: mentionedFile
    };
  }
  if (firstToken === "rm") {
    return {
      verb: isRunning ? "Removing" : "Removed",
      subject: mentionedFile ? "" : "a file",
      detectedPath: mentionedFile
    };
  }
  if (firstToken === "sed" || firstToken === "awk" || firstToken === "touch") {
    return {
      verb: isRunning ? "Updating" : "Updated",
      subject: mentionedFile ? "" : "a file",
      detectedPath: mentionedFile
    };
  }

  // Git checks
  if (firstToken === "git") {
    return {
      verb: isRunning ? "Checking" : "Checked",
      subject: "file changes"
    };
  }

  // Any other script / command — never expose raw terminal syntax
  if (mentionedFile) {
    return {
      verb: isRunning ? "Checking" : "Checked",
      subject: "",
      detectedPath: mentionedFile
    };
  }

  return {
    verb: isRunning ? "Checking" : "Checked",
    subject: "the project"
  };
}

export function isInternalNoiseTool(toolCall: AiToolCallRecord): boolean {
  if (toolCall.status === "error") return false;
  const idLower = toolCall.id.toLowerCase();
  const summaryLower = toolCall.summary.trim().toLowerCase();
  return idLower.startsWith("guardian_assessment:") || summaryLower === "guardian review";
}

export function filterVisibleToolCalls(toolCalls: AiToolCallRecord[]): AiToolCallRecord[] {
  const visible = toolCalls.filter(tc => !isInternalNoiseTool(tc));
  return visible.length > 0 ? visible : toolCalls;
}

export function getFileBadge(filePath: string): FileBadgeInfo | undefined {
  const base = basenameOf(filePath);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return undefined;
  const ext = base.slice(dot + 1).toLowerCase();
  if (["tex", "sty", "cls", "ltx", "dtx"].includes(ext)) return { label: "TEX", tone: "tex" };
  if (["bib", "bst"].includes(ext)) return { label: "BIB", tone: "bib" };
  if (ext === "pdf") return { label: "PDF", tone: "pdf" };
  if (["png", "jpg", "jpeg", "webp", "svg", "eps", "gif"].includes(ext)) return { label: "IMG", tone: "img" };
  if (["ts", "tsx", "js", "jsx", "py", "sh", "css", "html", "json", "toml", "yaml", "yml"].includes(ext)) {
    return { label: ext.toUpperCase(), tone: "code" };
  }
  if (/^[a-z0-9]{2,4}$/.test(ext)) {
    return { label: ext.toUpperCase(), tone: "neutral" };
  }
  return undefined;
}

export function formatActivityDuration(ms?: number): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms < 1000) return undefined;
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

export function extractThinkingHeadline(thinking?: string): string | undefined {
  if (!thinking) return undefined;
  const lines = thinking.split(/\r?\n/);
  let latestHeading: string | undefined;
  for (const line of lines) {
    const boldMatch = /^\s*\*\*([^*]{4,80})\*\*\s*$/.exec(line);
    if (boldMatch) {
      const candidate = boldMatch[1]!.replace(/[`_]/g, "").trim().replace(/[.:]+$/, "");
      if (candidate.length >= 4) {
        latestHeading = candidate;
      }
    }
  }
  return latestHeading;
}

function resolveMcpRule(toolCall: AiToolCallRecord): FriendlyMcpRule | undefined {
  const candidates = [toolCall.summary.trim(), toolCall.name.trim()];
  for (const candidate of candidates) {
    const mcpMatch = /^mcp\.easy-latex\.([a-z0-9_]+)$/i.exec(candidate);
    if (mcpMatch) {
      const rule = FRIENDLY_MCP_TOOLS[mcpMatch[1]!.toLowerCase()];
      if (rule) return rule;
    }
    const direct = FRIENDLY_MCP_TOOLS[candidate.toLowerCase()];
    if (direct) return direct;
  }
  return undefined;
}

function buildStatusNote(toolCall: AiToolCallRecord): { statusNote?: string; isErrorNote?: boolean } {
  if (toolCall.status === "error") {
    return { statusNote: "Could not complete", isErrorNote: true };
  }
  if (toolCall.status === "rejected") {
    return { statusNote: "Skipped" };
  }
  if (toolCall.status === "awaiting-approval") {
    return { statusNote: "Waiting for your approval" };
  }
  if (toolCall.compile && toolCall.status === "completed" && (!toolCall.compile.success || toolCall.compile.errorCount > 0)) {
    return {
      statusNote:
        toolCall.compile.errorCount > 0
          ? `${toolCall.compile.errorCount} ${toolCall.compile.errorCount === 1 ? "error" : "errors"}`
          : "Build failed",
      isErrorNote: true
    };
  }
  return {};
}

export function formatToolActivity(toolCall: AiToolCallRecord): FormattedToolActivity {
  const isRunning = toolCall.status === "running";
  const rawSummary = stripShellWrapper(toolCall.summary || toolCall.name);
  const filePath = toolCall.targetPath;
  const fileName = filePath ? basenameOf(filePath) : undefined;
  const { statusNote, isErrorNote } = buildStatusNote(toolCall);

  const makeFileFields = (overridePath?: string) => {
    const effectivePath = overridePath ?? filePath;
    const effectiveName = effectivePath ? basenameOf(effectivePath) : undefined;
    const effectiveBadge = effectivePath ? getFileBadge(effectivePath) : undefined;
    return {
      ...(effectivePath ? { filePath: effectivePath } : {}),
      ...(effectiveName ? { fileName: effectiveName } : {}),
      ...(toolCall.targetLine ? { fileLine: toolCall.targetLine } : {}),
      ...(effectiveBadge ? { fileBadge: effectiveBadge } : {}),
      ...(statusNote ? { statusNote } : {}),
      ...(isErrorNote ? { isErrorNote } : {})
    };
  };

  // 0. Internal safety check if it errored
  if (toolCall.id.toLowerCase().startsWith("guardian_assessment:") || rawSummary.toLowerCase() === "guardian review") {
    return {
      verb: isRunning ? "Checking" : "Checked",
      subject: "action safety",
      ...(statusNote ? { statusNote } : {}),
      ...(isErrorNote ? { isErrorNote } : {})
    };
  }

  // 1. Friendly Easy LaTeX MCP tools (when raw summary is still the raw tool identifier)
  const mcpRule = resolveMcpRule(toolCall);
  const summaryIsRawMcp =
    /^mcp\.easy-latex\.[a-z0-9_]+$/i.test(rawSummary) ||
    rawSummary.toLowerCase() === toolCall.name.trim().toLowerCase();
  if (mcpRule && summaryIsRawMcp) {
    let verb = isRunning ? mcpRule.runningVerb : mcpRule.doneVerb;
    let subject = mcpRule.subject;
    if (mcpRule.kind === "config") {
      const argEngine = typeof toolCall.arguments?.engine === "string" ? toolCall.arguments.engine : "";
      if (argEngine in engineLabels) {
        subject = `compiler to ${engineLabels[argEngine as LatexEngine]}`;
      } else if (typeof toolCall.arguments?.enabled === "boolean") {
        verb = toolCall.arguments.enabled
          ? (isRunning ? "Enabling" : "Enabled")
          : (isRunning ? "Disabling" : "Disabled");
        subject = "Auto Compile";
      }
    }
    return {
      verb,
      subject,
      ...makeFileFields()
    };
  }
  const unknownMcpMatch = /^mcp\.[^.]+\.([a-z0-9_]+)$/i.exec(rawSummary);
  if (unknownMcpMatch) {
    return {
      verb: isRunning ? "Checking" : "Checked",
      subject: unknownMcpMatch[1]!.replace(/_/g, " ").toLowerCase(),
      ...makeFileFields()
    };
  }

  // 1b. Native build / diagnostics summaries ("Compile LaTeX project", "Check compile diagnostics", "Diagnostics (2)")
  if (/^compil(?:e|ing|ed)\s+latex\s+project$/i.test(rawSummary)) {
    return {
      verb: isRunning ? "Building" : "Built",
      subject: "PDF",
      ...makeFileFields()
    };
  }
  if (/^check(?:ing)?\s+compile\s+diagnostics$/i.test(rawSummary)) {
    return {
      verb: isRunning ? "Checking" : "Checked",
      subject: "build issues",
      ...makeFileFields()
    };
  }
  const diagCountMatch = /^diagnostics\s*\((\d+)\)$/i.exec(rawSummary);
  if (diagCountMatch) {
    const count = Number(diagCountMatch[1]);
    return {
      verb: "Checked",
      subject: "build issues",
      ...(!statusNote && count > 0 ? { statusNote: `${count} ${count === 1 ? "issue" : "issues"}` } : {}),
      ...(statusNote ? { statusNote } : {}),
      ...(isErrorNote ? { isErrorNote } : {})
    };
  }

  // 2. Generic edit / create / delete tools ("Editing files", "Edited cover.tex", "Wrote cover.tex", "apply_patch", etc.)
  if (/^(?:editing|edit|edited|updating|update|updated|apply_patch|edit_file_patch|write_file)\b(?:\s+files?)?$/i.test(rawSummary)) {
    return {
      verb: isRunning ? "Updating" : "Updated",
      subject: fileName ? "" : "document",
      ...makeFileFields()
    };
  }
  const editTargetMatch = /^(?:edit(?:ing|ed)?|updat(?:e|ing|ed)|writ(?:e|ing)|wrote)\s+(?:file\s+)?(.+)$/i.exec(rawSummary);
  if (editTargetMatch) {
    const target = stripQuotes(editTargetMatch[1]!);
    const detected = filePath ?? (/\.[a-z0-9]{1,5}$/i.test(target) ? target : undefined);
    return {
      verb: isRunning ? "Updating" : "Updated",
      subject: detected ? "" : target,
      ...makeFileFields(detected)
    };
  }
  const createMatch = /^(?:creat(?:e|ing|ed))\s+(?:file\s+)?(.+)$/i.exec(rawSummary);
  if (createMatch) {
    const target = stripQuotes(createMatch[1]!);
    const detected = filePath ?? (/\.[a-z0-9]{1,5}$/i.test(target) ? target : undefined);
    return {
      verb: isRunning ? "Creating" : "Created",
      subject: detected ? "" : target,
      ...makeFileFields(detected)
    };
  }
  const deleteMatch = /^(?:delet(?:e|ing|ed)|remov(?:e|ing|ed))\s+(?:file\s+|path\s+)?(.+)$/i.exec(rawSummary);
  if (deleteMatch) {
    const target = stripQuotes(deleteMatch[1]!);
    const detected = filePath ?? (/\.[a-z0-9]{1,5}$/i.test(target) ? target : undefined);
    return {
      verb: isRunning ? "Removing" : "Removed",
      subject: detected ? "" : target,
      ...makeFileFields(detected)
    };
  }

  // 3. Codex/ACP & native search titles
  const searchQuotedMatch = /^search(?:ing|ed)?\s+(['"])(.+?)\1(?:\s+\((\d+\s+match(?:es)?)\))?$/i.exec(rawSummary);
  if (searchQuotedMatch) {
    const friendlyQuery = humanizeSearchQuery(searchQuotedMatch[2]!);
    const matchNote = searchQuotedMatch[3];
    return {
      verb: isRunning ? "Looking for" : "Looked for",
      subject: filePath ? `${friendlyQuery} in` : `${friendlyQuery} in project files`,
      ...makeFileFields(),
      ...(!statusNote && matchNote ? { statusNote: matchNote } : {})
    };
  }
  const searchForMatch = /^(?:search(?:ing|ed)?|find(?:ing)?)\s+for\s+(.+?)(?:\s+in\s+(.+))?$/i.exec(rawSummary);
  if (searchForMatch) {
    const friendlyQuery = humanizeSearchQuery(searchForMatch[1]!);
    const inTarget = searchForMatch[2] ? stripQuotes(searchForMatch[2]) : undefined;
    const isFileTarget = Boolean(filePath || (inTarget && /\.[a-z0-9]{1,5}$/i.test(inTarget)));
    if (isFileTarget) {
      return {
        verb: isRunning ? "Looking for" : "Looked for",
        subject: `${friendlyQuery} in`,
        ...makeFileFields(filePath ?? inTarget)
      };
    }
    const folderLabel = inTarget && inTarget !== "." ? basenameOf(inTarget) : "project files";
    return {
      verb: isRunning ? "Looking for" : "Looked for",
      subject: `${friendlyQuery} in ${folderLabel}`,
      ...(statusNote ? { statusNote } : {}),
      ...(isErrorNote ? { isErrorNote } : {})
    };
  }
  const searchInMatch = /^(?:search(?:ing)?)\s+in\s+(.+)$/i.exec(rawSummary);
  if (searchInMatch) {
    const target = stripQuotes(searchInMatch[1]!);
    if (filePath || /\.[a-z0-9]{1,5}$/i.test(target)) {
      return {
        verb: isRunning ? "Searching" : "Searched",
        subject: "",
        ...makeFileFields(filePath ?? target)
      };
    }
    return {
      verb: isRunning ? "Searching" : "Searched",
      subject: target === "." ? "project files" : `folder ${basenameOf(target)}`,
      ...(statusNote ? { statusNote } : {}),
      ...(isErrorNote ? { isErrorNote } : {})
    };
  }
  if (/^search(?:ing)?(?:\s+files)?$/i.test(rawSummary)) {
    return {
      verb: isRunning ? "Searching" : "Searched",
      subject: "project files",
      ...makeFileFields()
    };
  }

  // 4. Codex/ACP & native read titles: "Read file '/Users/.../cover.tex'", "Read cover.tex (1-40)", "Inspect main.tex"
  const readMatch = /^(?:read(?:ing)?|view(?:ing)?|open(?:ing)?|inspect(?:ing)?|analyz(?:e|ing))\s+(?:file\s+)?(.+)$/i.exec(rawSummary);
  if (readMatch) {
    const target = stripQuotes(readMatch[1]!.replace(/\s*\(\d+-\d+\)$/, ""));
    const effectivePath = filePath ?? (/\.[a-z0-9]{1,5}$/i.test(target) ? target : undefined);
    const effectiveName = effectivePath ? basenameOf(effectivePath) : undefined;
    const targetMatchesFile =
      Boolean(effectiveName) &&
      (target === effectiveName ||
        target === effectivePath ||
        new RegExp(`^${escapeRegExp(effectiveName!)}(?::\\d+)?$`).test(basenameOf(target)));
    return {
      verb: isRunning ? "Reading" : "Read",
      subject: targetMatchesFile ? "" : basenameOf(target),
      ...makeFileFields(effectivePath)
    };
  }

  // 5. Codex/ACP & native list titles: "List files in '/Users/.../figures'", "List figures/", "Listed 8 files, 2 folders"
  const listInMatch = /^list(?:ing|ed)?\s+files?\s+in\s+(.+)$/i.exec(rawSummary);
  if (listInMatch) {
    const folder = basenameOf(listInMatch[1]!);
    return {
      verb: isRunning ? "Checking" : "Checked",
      subject: folder && folder !== "." ? `files in ${folder}` : "project files",
      ...(statusNote ? { statusNote } : {}),
      ...(isErrorNote ? { isErrorNote } : {})
    };
  }
  const listFolderMatch = /^list(?:ing)?\s+([^\s]+)\/$/i.exec(rawSummary);
  if (listFolderMatch) {
    const folder = basenameOf(listFolderMatch[1]!);
    return {
      verb: isRunning ? "Checking" : "Checked",
      subject: folder && folder !== "." ? `files in ${folder}` : "project files",
      ...(statusNote ? { statusNote } : {}),
      ...(isErrorNote ? { isErrorNote } : {})
    };
  }
  if (/^list(?:ing|ed)?(?:\s+(?:files|project\s+workspace|workspace|\d+\s+files?.*))?$/i.test(rawSummary)) {
    return {
      verb: isRunning ? "Checking" : "Checked",
      subject: "project files",
      ...(statusNote ? { statusNote } : {}),
      ...(isErrorNote ? { isErrorNote } : {})
    };
  }

  // 6. Raw shell commands (`nl -ba cover.tex | sed -n ...`, `rg -n ...`, `ls -la`, `Run ...`)
  const runPrefixMatch = /^(?:run(?:ning)?|execut(?:e|ing))\s+(.+)$/i.exec(rawSummary);
  if (runPrefixMatch) {
    const inner = runPrefixMatch[1]!.trim();
    if (/^command$/i.test(inner)) {
      return {
        verb: isRunning ? "Checking" : "Checked",
        subject: "the project",
        ...makeFileFields()
      };
    }
    const described = describeShellCommand(inner, isRunning, filePath);
    return {
      verb: described.verb,
      subject: described.subject,
      ...makeFileFields(described.detectedPath)
    };
  }

  if (isLikelyShellCommand(rawSummary)) {
    const described = describeShellCommand(rawSummary, isRunning, filePath);
    return {
      verb: described.verb,
      subject: described.subject,
      ...makeFileFields(described.detectedPath)
    };
  }

  // 7. Generic raw snake_case tool names (e.g. `list_project_files`, `get_document_outline`)
  if (/^[a-z0-9]+(?:_[a-z0-9]+)+$/i.test(rawSummary)) {
    const readable = rawSummary.replace(/_/g, " ").toLowerCase();
    return {
      verb: isRunning ? "Running" : "Completed",
      subject: readable,
      ...makeFileFields()
    };
  }

  // 8. Preserve already-clear or localized human summaries (e.g., "Sửa main.tex (+1 -1)", "Compile pdflatex · Success (1.2s)")
  return {
    subject: rawSummary,
    ...makeFileFields()
  };
}

export function formatToolCallSummary(toolCall: AiToolCallRecord): string {
  const formatted = formatToolActivity(toolCall);
  const parts: string[] = [];
  if (formatted.verb) parts.push(formatted.verb);
  if (formatted.subject) parts.push(formatted.subject);
  if (formatted.fileName && !formatted.subject.includes(formatted.fileName)) {
    parts.push(formatted.fileName);
  }
  return parts.join(" ").trim() || toolCall.summary || toolCall.name;
}

function formatFileCountList(fileNames: string[]): string {
  if (fileNames.length === 1) return fileNames[0]!;
  if (fileNames.length === 2) return `${fileNames[0]!} and ${fileNames[1]!}`;
  return `${fileNames.length} files`;
}

export function buildActivityHeadline(message: AiChatMessage, isStreaming: boolean): string {
  const visibleTools = filterVisibleToolCalls(message.toolCalls ?? []);
  const plan = message.plan ?? [];
  const hasThinking = Boolean(message.thinking?.trim());
  const thinkingHeading = extractThinkingHeadline(message.thinking);

  if (isStreaming) {
    const activeTool = [...visibleTools]
      .reverse()
      .find(tc => tc.status === "running" || tc.status === "awaiting-approval");
    if (activeTool) return formatToolCallSummary(activeTool);

    const activePlan = plan.find(item => item.status === "in_progress");
    if (activePlan?.content.trim()) return activePlan.content.trim();

    if (thinkingHeading) return thinkingHeading;

    const latestTool = visibleTools.at(-1);
    if (latestTool) return formatToolCallSummary(latestTool);

    return "Thinking…";
  }

  if (visibleTools.length === 0 && plan.length === 0 && hasThinking) {
    return thinkingHeading ?? "Thought";
  }

  if (visibleTools.length === 0 && plan.length > 0) {
    return plan.length === 1 ? plan[0]!.content : `Planned ${plan.length} steps`;
  }

  if (visibleTools.length === 1) {
    return formatToolCallSummary(visibleTools[0]!);
  }

  // Multi-step turn: produce a natural everyday summary of what the AI did
  const editedFiles = new Set<string>();
  const readFiles = new Set<string>();
  let compiled = false;
  let compileFailed = false;
  let failedCount = 0;
  let switchedEngineSummary: string | undefined;
  let readAppGuide = false;

  for (const change of message.checkpoint?.changes ?? []) {
    editedFiles.add(basenameOf(change.path));
  }

  for (const tc of visibleTools) {
    if (tc.status === "error") failedCount += 1;
    const rule = resolveMcpRule(tc);
    const formatted = formatToolActivity(tc);
    if (rule?.kind === "config" && tc.status === "completed") {
      switchedEngineSummary = formatToolCallSummary(tc);
      continue;
    }
    if (/(?:^|[._:/-])get_easy_latex_guide$/i.test(tc.name.trim()) || formatted.subject === "Easy LaTeX guide") {
      readAppGuide = true;
      continue;
    }
    if (rule?.kind === "compile" || tc.compile || formatted.subject === "PDF") {
      compiled = true;
      compileFailed =
        tc.status === "error" ||
        Boolean(tc.compile && (!tc.compile.success || tc.compile.errorCount > 0));
      continue;
    }
    const lowerName = tc.name.toLowerCase();
    const lowerSummary = tc.summary.toLowerCase();
    const isEdit =
      /(?:edit|write|create|patch|delete|move|rename)/.test(lowerName) ||
      /^(?:edit|editing|write|writing|creat|delet|remov|sửa|updat)/.test(lowerSummary) ||
      formatted.verb === "Updated" ||
      formatted.verb === "Created" ||
      formatted.verb === "Removed";
    const resolvedName = formatted.fileName ?? (tc.targetPath ? basenameOf(tc.targetPath) : undefined);
    if (isEdit) {
      if (resolvedName) editedFiles.add(resolvedName);
    } else if (resolvedName) {
      readFiles.add(resolvedName);
    }
  }

  const editedList = [...editedFiles];
  const readList = [...readFiles].filter(f => !editedFiles.has(f));

  if (editedList.length > 0 && compiled) {
    const filesLabel = formatFileCountList(editedList);
    return compileFailed
      ? `Updated ${filesLabel}, PDF build failed`
      : `Updated ${filesLabel} and built PDF`;
  }

  if (editedList.length > 0) {
    const filesLabel = formatFileCountList(editedList);
    return failedCount > 0
      ? `Updated ${filesLabel} (${failedCount} issue${failedCount === 1 ? "" : "s"})`
      : `Updated ${filesLabel}`;
  }

  if (switchedEngineSummary && compiled) {
    return compileFailed
      ? `${switchedEngineSummary}, PDF build failed`
      : `${switchedEngineSummary} and built PDF`;
  }

  if (switchedEngineSummary) {
    return switchedEngineSummary;
  }

  if (compiled) {
    return compileFailed
      ? "Checked project, PDF build failed"
      : "Checked project and built PDF";
  }

  if (thinkingHeading) {
    return thinkingHeading;
  }

  if (readList.length > 0) {
    const filesLabel = formatFileCountList(readList);
    return `Reviewed ${filesLabel}`;
  }

  if (readAppGuide) {
    return "Read Easy LaTeX guide";
  }

  return failedCount > 0
    ? `Checked project (${failedCount} issue${failedCount === 1 ? "" : "s"})`
    : "Checked project files";
}
