import type { LatexSourceFile } from "../parser/rootDocument";

export type LatexReferenceCommand =
  | "input"
  | "include"
  | "subfile"
  | "includegraphics"
  | "bibliography"
  | "addbibresource";

export interface LatexReference {
  command: LatexReferenceCommand;
  sourceFile: string;
  rawTarget: string;
  line: number;
  column: number;
  /** Offset of the start of this individual target token inside the source string. */
  targetStart: number;
  /** Offset of the end of this individual target token inside the source string. */
  targetEnd: number;
}

export interface LatexPathReference {
  file: string;
  line: number;
  column: number;
  command: LatexReferenceCommand;
  target: string;
  resolvedPath: string;
}

const VERBATIM_ENVIRONMENTS = new Set(["verbatim", "verbatim*", "lstlisting", "minted", "comment"]);
const TEX_EXTENSIONS = [".tex"];
const BIB_EXTENSIONS = [".bib"];
const GRAPHIC_EXTENSIONS = [".pdf", ".png", ".jpg", ".jpeg", ".svg", ".eps"];

function isEscaped(source: string, index: number): boolean {
  let slashes = 0;
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === "\\"; cursor -= 1) {
    slashes += 1;
  }
  return slashes % 2 === 1;
}

/**
 * Masks comments, verbatim environments, and `\verb|...|` with spaces while preserving
 * exact character offsets and newlines so regex matches yield accurate line/column/offsets.
 */
function maskNonExecutableLatex(source: string): string {
  const chars = source.split("");
  let index = 0;
  const length = source.length;

  const blankRange = (start: number, end: number): void => {
    for (let cursor = start; cursor < end; cursor += 1) {
      if (chars[cursor] !== "\n" && chars[cursor] !== "\r") {
        chars[cursor] = " ";
      }
    }
  };

  while (index < length) {
    const ch = source[index] ?? "";

    if (ch === "%" && !isEscaped(source, index)) {
      const nextNewline = source.indexOf("\n", index + 1);
      const stop = nextNewline === -1 ? length : nextNewline;
      blankRange(index, stop);
      index = stop + 1;
      continue;
    }

    if (ch === "\\" && !isEscaped(source, index)) {
      if (source.startsWith("\\verb", index)) {
        const afterVerb = index + 5;
        const isStarred = source[afterVerb] === "*";
        const delimIndex = isStarred ? afterVerb + 1 : afterVerb;
        const delim = source[delimIndex];
        if (delim && !/[a-zA-Z]/.test(delim) && delim !== "\n" && delim !== "\r") {
          const closing = source.indexOf(delim, delimIndex + 1);
          const lineEnd = source.indexOf("\n", delimIndex + 1);
          const stop = closing !== -1 && (lineEnd === -1 || closing < lineEnd)
            ? closing + 1
            : lineEnd !== -1
              ? lineEnd
              : length;
          blankRange(index, stop);
          index = stop;
          continue;
        }
      }

      if (source.startsWith("\\begin", index)) {
        const match = /^\s*\{([a-zA-Z0-9*._-]+)\}/.exec(source.slice(index + 6));
        if (match && VERBATIM_ENVIRONMENTS.has(match[1]!)) {
          const envName = match[1]!;
          const endToken = `\\end{${envName}}`;
          const endIndex = source.indexOf(endToken, index + 6 + match[0].length);
          const stop = endIndex === -1 ? length : endIndex + endToken.length;
          blankRange(index, stop);
          index = stop;
          continue;
        }
      }
    }

    index += 1;
  }

  return chars.join("");
}

function buildLineStarts(source: string): number[] {
  const starts = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === "\n") starts.push(index + 1);
  }
  return starts;
}

function offsetToLocation(lineStarts: number[], offset: number): { line: number; column: number } {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if ((lineStarts[mid] ?? 0) <= offset) low = mid + 1;
    else high = mid - 1;
  }
  const lineIndex = Math.max(0, high);
  return {
    line: lineIndex + 1,
    column: offset - (lineStarts[lineIndex] ?? 0) + 1
  };
}

function normalizePosixPath(value: string): string | null {
  const cleaned = value.replace(/\\/g, "/").trim();
  if (!cleaned || cleaned.startsWith("/") || /^[a-zA-Z]:/.test(cleaned)) return null;
  const parts: string[] = [];
  for (const segment of cleaned.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.length > 0 ? parts.join("/") : null;
}

function dirnamePosix(relativePath: string): string {
  const slash = relativePath.lastIndexOf("/");
  return slash === -1 ? "" : relativePath.slice(0, slash);
}

function joinPosix(dir: string, target: string): string | null {
  return normalizePosixPath(dir ? `${dir}/${target}` : target);
}

function defaultExtensionsFor(command: LatexReferenceCommand): readonly string[] {
  switch (command) {
    case "input":
    case "include":
    case "subfile":
      return TEX_EXTENSIONS;
    case "bibliography":
    case "addbibresource":
      return BIB_EXTENSIONS;
    case "includegraphics":
      return GRAPHIC_EXTENSIONS;
  }
}

function hasExplicitExtension(target: string): boolean {
  const base = target.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 && dot < base.length - 1;
}

function candidatePathsFor(sourceFile: string, command: LatexReferenceCommand, rawTarget: string): string[] {
  const trimmed = rawTarget.trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return [];

  const bases: string[] = [];
  const rootRelative = normalizePosixPath(trimmed);
  if (rootRelative) bases.push(rootRelative);

  const sourceDir = dirnamePosix(sourceFile);
  if (sourceDir) {
    const localRelative = joinPosix(sourceDir, trimmed);
    if (localRelative && !bases.includes(localRelative)) {
      bases.push(localRelative);
    }
  }

  const results: string[] = [];
  const exts = defaultExtensionsFor(command);
  for (const base of bases) {
    if (!results.includes(base)) results.push(base);
    if (!hasExplicitExtension(base)) {
      for (const ext of exts) {
        const withExt = `${base}${ext}`;
        if (!results.includes(withExt)) results.push(withExt);
      }
    }
  }
  return results;
}

function matchesTargetPath(candidate: string, targetPath: string): boolean {
  return candidate === targetPath || candidate.startsWith(`${targetPath}/`);
}

function readBalancedGroup(masked: string, openIndex: number, openChar: string, closeChar: string): number {
  let depth = 1;
  let cursor = openIndex + 1;
  while (cursor < masked.length && depth > 0) {
    const ch = masked[cursor];
    if ((ch === openChar || ch === closeChar) && isEscaped(masked, cursor)) {
      cursor += 1;
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) depth -= 1;
    cursor += 1;
  }
  return depth === 0 ? cursor - 1 : -1;
}

/**
 * Extracts all `\input`, `\include`, `\subfile`, `\includegraphics`, `\bibliography`, and `\addbibresource`
 * references from a LaTeX document (skipping comments and verbatim regions).
 */
export function extractLatexReferences(source: string, sourceFile: string): LatexReference[] {
  const masked = maskNonExecutableLatex(source);
  const lineStarts = buildLineStarts(source);
  const references: LatexReference[] = [];
  const pattern = /\\(input|include|subfile|includegraphics|bibliography|addbibresource)\b/g;

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(masked)) !== null) {
    if (isEscaped(masked, match.index)) continue;
    const command = match[1] as LatexReferenceCommand;
    let cursor = pattern.lastIndex;

    // Optional star on \includegraphics*
    if (command === "includegraphics" && masked[cursor] === "*") {
      cursor += 1;
    }

    // Skip whitespace and optional [...] arguments
    while (cursor < masked.length) {
      while (cursor < masked.length && /\s/.test(masked[cursor] ?? "")) cursor += 1;
      if (masked[cursor] === "[") {
        const closeBracket = readBalancedGroup(masked, cursor, "[", "]");
        if (closeBracket === -1) break;
        cursor = closeBracket + 1;
        continue;
      }
      break;
    }

    if (masked[cursor] !== "{") continue;
    const closeBrace = readBalancedGroup(masked, cursor, "{", "}");
    if (closeBrace === -1) continue;

    const argStart = cursor + 1;
    const argEnd = closeBrace;
    const rawArg = source.slice(argStart, argEnd);

    if (command === "bibliography") {
      // \bibliography{ref1, ref2} supports comma-separated targets
      let segmentStart = 0;
      for (let idx = 0; idx <= rawArg.length; idx += 1) {
        if (idx === rawArg.length || rawArg[idx] === ",") {
          const piece = rawArg.slice(segmentStart, idx);
          const leadingWs = piece.length - piece.trimStart().length;
          const trimmed = piece.trim();
          if (trimmed) {
            const targetStart = argStart + segmentStart + leadingWs;
            const targetEnd = targetStart + trimmed.length;
            const loc = offsetToLocation(lineStarts, match.index);
            references.push({
              command,
              sourceFile,
              rawTarget: trimmed,
              line: loc.line,
              column: loc.column,
              targetStart,
              targetEnd
            });
          }
          segmentStart = idx + 1;
        }
      }
    } else {
      const leadingWs = rawArg.length - rawArg.trimStart().length;
      const trimmed = rawArg.trim();
      if (trimmed) {
        const targetStart = argStart + leadingWs;
        const targetEnd = targetStart + trimmed.length;
        const loc = offsetToLocation(lineStarts, match.index);
        references.push({
          command,
          sourceFile,
          rawTarget: trimmed,
          line: loc.line,
          column: loc.column,
          targetStart,
          targetEnd
        });
      }
    }

    pattern.lastIndex = closeBrace + 1;
  }

  return references;
}

/**
 * Finds all LaTeX commands across the project that reference `targetPath`
 * (or any descendant path inside `targetPath/` when `targetPath` is a directory).
 */
export function findReferencesToPath(
  sources: readonly LatexSourceFile[],
  targetPath: string
): LatexPathReference[] {
  const normalizedTarget = normalizePosixPath(targetPath);
  if (!normalizedTarget) return [];

  const matches: LatexPathReference[] = [];
  for (const source of sources) {
    const refs = extractLatexReferences(source.content, source.path);
    for (const ref of refs) {
      const candidates = candidatePathsFor(source.path, ref.command, ref.rawTarget);
      const matchedCandidate = candidates.find(candidate => matchesTargetPath(candidate, normalizedTarget));
      if (matchedCandidate) {
        matches.push({
          file: source.path,
          line: ref.line,
          column: ref.column,
          command: ref.command,
          target: ref.rawTarget,
          resolvedPath: matchedCandidate
        });
      }
    }
  }
  return matches;
}

function formatRewrittenTarget(
  originalRaw: string,
  command: LatexReferenceCommand,
  sourceFile: string,
  oldResolved: string,
  newResolved: string
): string {
  const hadDotSlash = originalRaw.startsWith("./");
  const cleanOriginal = originalRaw.replace(/\\/g, "/");
  const sourceDir = dirnamePosix(sourceFile);

  // Determine whether the original target was written relative to sourceFile's directory
  // rather than project root.
  const rootNorm = normalizePosixPath(cleanOriginal);
  const localNorm = sourceDir ? joinPosix(sourceDir, cleanOriginal) : null;
  const exts = defaultExtensionsFor(command);

  const matchesRoot = Boolean(
    rootNorm && (rootNorm === oldResolved || exts.some(ext => `${rootNorm}${ext}` === oldResolved))
  );
  const matchesLocal = Boolean(
    sourceDir && localNorm && (localNorm === oldResolved || exts.some(ext => `${localNorm}${ext}` === oldResolved))
  );

  let rewritten = newResolved;
  if (!matchesRoot && matchesLocal && sourceDir) {
    const prefix = `${sourceDir}/`;
    if (newResolved.startsWith(prefix)) {
      rewritten = newResolved.slice(prefix.length);
    }
  }

  // Preserve omission of implicit extension (e.g. \input{chapters/intro} -> \input{sections/intro})
  if (!hasExplicitExtension(cleanOriginal)) {
    for (const ext of exts) {
      if (rewritten.toLowerCase().endsWith(ext)) {
        rewritten = rewritten.slice(0, -ext.length);
        break;
      }
    }
  }

  if (hadDotSlash && !rewritten.startsWith("./")) {
    rewritten = `./${rewritten}`;
  }

  return rewritten;
}

/**
 * Rewrites LaTeX references in `source` when a file or folder moves from `oldPath` to `newPath`.
 */
export function rewriteLatexReferences(
  source: string,
  sourceFile: string,
  oldPath: string,
  newPath: string
): { content: string; replacements: number } {
  const normalizedOld = normalizePosixPath(oldPath);
  const normalizedNew = normalizePosixPath(newPath);
  if (!normalizedOld || !normalizedNew || normalizedOld === normalizedNew) {
    return { content: source, replacements: 0 };
  }

  const refs = extractLatexReferences(source, sourceFile);
  const edits: Array<{ start: number; end: number; text: string }> = [];

  for (const ref of refs) {
    const candidates = candidatePathsFor(sourceFile, ref.command, ref.rawTarget);
    const matched = candidates.find(candidate => matchesTargetPath(candidate, normalizedOld));
    if (!matched) continue;

    const remapped = matched === normalizedOld
      ? normalizedNew
      : `${normalizedNew}${matched.slice(normalizedOld.length)}`;
    const replacement = formatRewrittenTarget(ref.rawTarget, ref.command, sourceFile, matched, remapped);
    if (replacement !== ref.rawTarget) {
      edits.push({ start: ref.targetStart, end: ref.targetEnd, text: replacement });
    }
  }

  if (edits.length === 0) {
    return { content: source, replacements: 0 };
  }

  // Apply edits from end to start so earlier offsets remain valid.
  edits.sort((left, right) => right.start - left.start);
  let updated = source;
  for (const edit of edits) {
    updated = `${updated.slice(0, edit.start)}${edit.text}${updated.slice(edit.end)}`;
  }

  return { content: updated, replacements: edits.length };
}
