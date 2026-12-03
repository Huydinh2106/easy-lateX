import { parseVisualDocument } from "./visualDocument";
import { examZeroArgPartCommands, getExamHeadingSpec, parseExamPreamble, visualExamNumbers } from "./visualExam";

export type OutlineKind = "part" | "chapter" | "section" | "subsection" | "subsubsection";

export interface OutlineItem {
  type: OutlineKind;
  title: string;
  file: string;
  line: number;
  column: number;
  offset: number;
  sourceRange: { start: number; end: number };
}

function maskComments(source: string): string {
  const characters = source.split("");
  let escaped = false;
  let comment = false;
  for (let index = 0; index < characters.length; index += 1) {
    const character = characters[index] ?? "";
    if (character === "\n") {
      comment = false;
      escaped = false;
      continue;
    }
    if (comment) {
      characters[index] = character === "\r" ? "\r" : " ";
      continue;
    }
    if (character === "%" && !escaped) {
      characters[index] = " ";
      comment = true;
      continue;
    }
    if (character === "\\") escaped = !escaped;
    else escaped = false;
  }
  return characters.join("");
}

function isEscapedCommand(source: string, commandOffset: number): boolean {
  let slashes = 0;
  for (let index = commandOffset - 1; index >= 0 && source[index] === "\\"; index -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function isEscapedBrace(source: string, braceOffset: number): boolean {
  let slashes = 0;
  for (let index = braceOffset - 1; index >= 0 && source[index] === "\\"; index -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function lineStartsFor(source: string): number[] {
  const starts = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === "\n") starts.push(index + 1);
  }
  return starts;
}

function locationAt(lineStarts: number[], offset: number): { line: number; column: number } {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const start = lineStarts[middle] ?? 0;
    if (start <= offset) low = middle + 1;
    else high = middle - 1;
  }
  const lineIndex = Math.max(0, high);
  return { line: lineIndex + 1, column: offset - (lineStarts[lineIndex] ?? 0) + 1 };
}

function cleanSnippet(raw: string, maxLength = 46): string {
  const text = raw
    .replace(/%[^\r\n]*/g, " ")
    .replace(/\\textcolor\*?(?:\[[^\]]*\])?\{[^{}]*\}\s*\{/g, " ")
    .replace(/\\(?:fontsize)\s*\{[^{}]*\}\s*\{[^{}]*\}/g, " ")
    .replace(/\\(?:color|hspace\*?|vspace\*?)(?:\[[^\]]*\])?\s*\{[^{}]*\}/g, " ")
    .replace(/\\(?:noindent|indent|centering|raggedright|raggedleft|bfseries|bf|mdseries|itshape|it|upshape|slshape|scshape|sffamily|rmfamily|ttfamily|selectfont|normalfont|displaystyle|textstyle|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)\b/g, " ")
    .replace(/\\(?:textbf|textit|emph|underline|uline|textnormal|textrm|textsf|texttt|MakeUppercase|MakeLowercase)\s*\{/g, "")
    .replace(/\\\\(?:\[[^\]]*\])?/g, " ")
    .replace(/[{}]/g, "")
    .replace(/\$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

const examTitleLinePattern = /^(?:ĐỀ\s+(?:SỐ\s+)?\d+[^\r\n.]*|BÀI\s+KIỂM\s+TRA[^\r\n.]*)/i;
const examPartLinePattern = /^(?:PHẦN\s+[IVX\d]+(?:\s*[.:–-]\s*[^.\r\n]{1,60})?)/i;

export function parseOutline(source: string, file: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  const masked = maskComments(source);
  const lineStarts = lineStartsFor(source);
  const pattern = /\\(part|chapter|section|subsection|subsubsection)\*?\s*(?:\[[^\]\n]*\]\s*)?\{/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(masked))) {
    if (isEscapedCommand(masked, match.index)) continue;
    const openingBrace = pattern.lastIndex - 1;
    let depth = 1;
    let cursor = openingBrace + 1;
    for (; cursor < masked.length && depth > 0; cursor += 1) {
      const character = masked[cursor];
      if ((character === "{" || character === "}") && isEscapedBrace(masked, cursor)) continue;
      if (character === "{") depth += 1;
      if (character === "}") depth -= 1;
    }
    if (depth !== 0) continue;

    const title = masked.slice(openingBrace + 1, cursor - 1).replace(/\s+/g, " ").trim();
    const location = locationAt(lineStarts, match.index);
    items.push({
      type: match[1] as OutlineKind,
      title,
      file,
      line: location.line,
      column: location.column,
      offset: match.index,
      sourceRange: { start: match.index, end: cursor }
    });
    pattern.lastIndex = cursor;
  }

  // Enrich outline with math exam structure (exams, parts, questions) when exam constructs exist.
  const preamble = parseExamPreamble(source);
  const visual = parseVisualDocument(source, preamble);
  const hasExamBlocks = visual.blocks.some(
    (block) => Boolean(block.exam)
      || (block.kind === "heading" && Boolean(block.command && getExamHeadingSpec(block.command, preamble)))
      || (block.kind === "protected" && Boolean(block.label && [...examZeroArgPartCommands.values()].includes(block.label)))
  );
  if (!hasExamBlocks) return items;

  const seenOffsets = new Set(items.map((item) => item.offset));
  const examNumbers = visualExamNumbers(source, visual.blocks);
  let hasSubTopic = false;

  for (const block of visual.blocks) {
    if (seenOffsets.has(block.from)) continue;

    if (block.kind === "heading" && block.command && getExamHeadingSpec(block.command, preamble)) {
      const spec = getExamHeadingSpec(block.command, preamble)!;
      const rawTitle = cleanSnippet(source.slice(block.contentFrom, block.contentTo), 64);
      const prefix = spec.prefix && !rawTitle.toUpperCase().startsWith(spec.prefix.trim()) ? spec.prefix : "";
      const title = `${prefix}${rawTitle}`.trim() || block.command;
      const kind: OutlineKind = spec.level === "part" ? "chapter" : spec.level;
      if (spec.level === "subsection") hasSubTopic = true;
      else hasSubTopic = false;
      const location = locationAt(lineStarts, block.from);
      items.push({
        type: kind,
        title,
        file,
        line: location.line,
        column: location.column,
        offset: block.from,
        sourceRange: { start: block.from, end: block.to }
      });
      seenOffsets.add(block.from);
      continue;
    }

    if (block.kind === "protected" && block.label && [...examZeroArgPartCommands.values()].includes(block.label)) {
      hasSubTopic = false;
      const location = locationAt(lineStarts, block.from);
      items.push({
        type: "section",
        title: block.label,
        file,
        line: location.line,
        column: location.column,
        offset: block.from,
        sourceRange: { start: block.from, end: block.to }
      });
      seenOffsets.add(block.from);
      continue;
    }

    if (block.kind === "paragraph") {
      const cleaned = cleanSnippet(source.slice(block.contentFrom, block.contentTo), 72);
      const examTitle = examTitleLinePattern.exec(cleaned)?.[0]?.trim();
      const examPart = !examTitle ? examPartLinePattern.exec(cleaned)?.[0]?.trim() : undefined;
      if (examTitle || examPart) {
        hasSubTopic = false;
        const location = locationAt(lineStarts, block.from);
        items.push({
          type: examTitle ? "chapter" : "section",
          title: examTitle ?? examPart!,
          file,
          line: location.line,
          column: location.column,
          offset: block.from,
          sourceRange: { start: block.from, end: block.to }
        });
        seenOffsets.add(block.from);
      }
      continue;
    }

    if (block.exam) {
      const numberLabel = examNumbers.get(block.from);
      const snippet = cleanSnippet(source.slice(block.exam.stemFrom, block.exam.stemTo), 42);
      const title = numberLabel
        ? (snippet ? `${numberLabel} · ${snippet}` : numberLabel)
        : (snippet || "Câu hỏi");
      const location = locationAt(lineStarts, block.from);
      items.push({
        type: hasSubTopic ? "subsubsection" : "subsection",
        title,
        file,
        line: location.line,
        column: location.column,
        offset: block.from,
        sourceRange: { start: block.from, end: block.to }
      });
      seenOffsets.add(block.from);
    }
  }

  items.sort((a, b) => a.offset - b.offset);
  return items;
}
