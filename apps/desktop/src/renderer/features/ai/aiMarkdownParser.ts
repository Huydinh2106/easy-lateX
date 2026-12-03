export type TableAlignment = "left" | "center" | "right" | null;

export type InlineNode =
  | { type: "text"; value: string }
  | { type: "break" }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] }
  | { type: "del"; children: InlineNode[] }
  | { type: "code"; value: string }
  | { type: "math"; content: string; raw: string; display?: boolean | undefined }
  | { type: "link"; href: string; title?: string | undefined; children: InlineNode[] };

export interface ListItemNode {
  checked?: boolean | undefined;
  blocks: MarkdownBlock[];
}

export type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[] }
  | { type: "paragraph"; children: InlineNode[] }
  | { type: "code"; language: string; info: string; content: string; closed: boolean }
  | { type: "math"; content: string; raw: string; closed: boolean }
  | { type: "blockquote"; blocks: MarkdownBlock[] }
  | { type: "list"; ordered: boolean; start: number; items: ListItemNode[] }
  | { type: "table"; alignments: TableAlignment[]; headers: InlineNode[][]; rows: InlineNode[][][] }
  | { type: "hr" };

const MAX_RECURSION_DEPTH = 16;
const ASCII_PUNCTUATION = new Set(Array.from("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"));

interface InlineParseOptions {
  insideLink?: boolean;
  depth?: number;
}

export function sanitizeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[\p{L}\p{N}]/u.test(ch);
}

function isWhitespace(ch: string | undefined): boolean {
  return ch !== undefined && /\s/.test(ch);
}

function isAsciiDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= "0" && ch <= "9";
}

function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

/**
 * Matches a CommonMark backtick inline code span starting at `start` (where `text[start] === '`'`).
 * Preserves whitespace, newlines, and backslashes verbatim.
 */
function matchCodeSpan(text: string, start: number): { end: number; value: string } | null {
  let tickCount = 0;
  while (start + tickCount < text.length && text[start + tickCount] === "`") {
    tickCount++;
  }
  if (tickCount === 0) return null;

  let cursor = start + tickCount;
  while (cursor < text.length) {
    if (text[cursor] === "`") {
      let closeCount = 0;
      while (cursor + closeCount < text.length && text[cursor + closeCount] === "`") {
        closeCount++;
      }
      if (closeCount === tickCount) {
        let value = text.slice(start + tickCount, cursor);
        // Strip a single guard space pair only when wrapping literal backticks (e.g. `` `x` ``).
        if (
          value.length >= 2 &&
          value.startsWith(" ") &&
          value.endsWith(" ") &&
          value.includes("`")
        ) {
          value = value.slice(1, -1);
        }
        return { end: cursor + closeCount, value };
      }
      cursor += closeCount;
      continue;
    }
    cursor++;
  }

  return null;
}

function hasUnbalancedTrailingOpener(inner: string): boolean {
  let parens = 0;
  let brackets = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "\\" && i + 1 < inner.length) {
      i++;
      continue;
    }
    if (ch === "(") parens++;
    else if (ch === ")") parens = Math.max(0, parens - 1);
    else if (ch === "[") brackets++;
    else if (ch === "]") brackets = Math.max(0, brackets - 1);
  }
  const last = inner[inner.length - 1];
  return (last === "(" && parens > 0) || (last === "[" && brackets > 0);
}

/**
 * Matches inline `$...$` math while keeping currency expressions like `$5`, `$5 đến $10`,
 * and `$5, sau đó tính $x^2$` as plain text.
 */
function matchInlineDollarMath(text: string, start: number): { end: number; content: string; raw: string } | null {
  if (text[start] !== "$") return null;
  if (text[start + 1] === "$") return null;
  if (isEscapedAt(text, start)) return null;

  const prev = start > 0 ? text[start - 1] : undefined;
  const next = text[start + 1];
  if (isAsciiDigit(prev)) return null;
  if (!next || isWhitespace(next)) return null;

  let cursor = start + 1;
  while (cursor < text.length && text[cursor] !== "\n") {
    if (text[cursor] === "\\") {
      cursor += 2;
      continue;
    }
    if (text[cursor] === "$") {
      // Do not close with `$$`.
      if (text[cursor + 1] === "$") return null;

      const beforeClose = text[cursor - 1];
      const afterClose = text[cursor + 1];
      if (isWhitespace(beforeClose)) return null;
      if (isAsciiDigit(afterClose)) return null;

      const inner = text.slice(start + 1, cursor);
      if (!inner.trim()) return null;

      // Reject currency bleed-over such as `($5) và ($x + 1$)` or `$5 USD ($x$)`.
      if (
        hasUnbalancedTrailingOpener(inner) &&
        afterClose !== undefined &&
        (isWordChar(afterClose) || afterClose === "\\")
      ) {
        return null;
      }

      const startsWithCurrencyNumber =
        /^\d+(?:[.,]\d+)?(?:[%kKmMbB])?(?:[)\],.;:!?]|\s)/.test(inner);
      if (startsWithCurrencyNumber) {
        const hasTexCommand = /\\[a-zA-Z]+/.test(inner);
        const hasMathOperator = /[=<>+\-*/^_{}|]/.test(inner);
        const hasProseWord = /\p{L}{2,}/u.test(inner);
        if (!hasTexCommand && !hasMathOperator && hasProseWord) {
          return null;
        }
      }

      return {
        end: cursor + 1,
        content: inner,
        raw: text.slice(start, cursor + 1)
      };
    }
    cursor++;
  }

  return null;
}

function matchInlineParenMath(text: string, start: number): { end: number; content: string; raw: string } | null {
  if (!text.startsWith("\\(", start)) return null;
  if (isEscapedAt(text, start)) return null;

  let cursor = start + 2;
  while (cursor < text.length && text[cursor] !== "\n") {
    if (text[cursor] === "\\" && text[cursor + 1] === ")" && !isEscapedAt(text, cursor)) {
      const inner = text.slice(start + 2, cursor);
      if (!inner.trim()) return null;
      return {
        end: cursor + 2,
        content: inner,
        raw: text.slice(start, cursor + 2)
      };
    }
    if (text[cursor] === "\\") {
      cursor += 2;
      continue;
    }
    cursor++;
  }
  return null;
}

function matchMarkdownLink(
  text: string,
  start: number,
  depth: number
): { end: number; node: InlineNode | InlineNode[] } | null {
  if (text[start] !== "[") return null;

  let cursor = start + 1;
  let bracketDepth = 1;
  while (cursor < text.length && bracketDepth > 0) {
    const ch = text[cursor];
    if (ch === "\\") {
      cursor += 2;
      continue;
    }
    if (ch === "`") {
      const codeSpan = matchCodeSpan(text, cursor);
      if (codeSpan) {
        cursor = codeSpan.end;
        continue;
      }
    }
    if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth--;
    cursor++;
  }

  if (bracketDepth !== 0) return null;
  const labelEnd = cursor - 1;
  if (text[cursor] !== "(") return null;

  let destStart = cursor + 1;
  while (destStart < text.length && (text[destStart] === " " || text[destStart] === "\t")) {
    destStart++;
  }

  let rawUrl = "";
  let pos = destStart;
  if (text[pos] === "<") {
    pos++;
    const angleStart = pos;
    while (pos < text.length && text[pos] !== ">" && text[pos] !== "\n") {
      if (text[pos] === "\\") {
        pos += 2;
        continue;
      }
      pos++;
    }
    if (text[pos] !== ">") return null;
    rawUrl = text.slice(angleStart, pos);
    pos++;
  } else {
    let parenDepth = 0;
    const urlStart = pos;
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === "\\") {
        pos += 2;
        continue;
      }
      if (ch === "(") {
        parenDepth++;
      } else if (ch === ")") {
        if (parenDepth === 0) break;
        parenDepth--;
      } else if (isWhitespace(ch)) {
        break;
      }
      pos++;
    }
    rawUrl = text.slice(urlStart, pos);
  }

  while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) {
    pos++;
  }

  let title: string | undefined;
  if (text[pos] === '"' || text[pos] === "'") {
    const quote = text[pos];
    pos++;
    const titleStart = pos;
    while (pos < text.length && text[pos] !== quote && text[pos] !== "\n") {
      if (text[pos] === "\\") {
        pos += 2;
        continue;
      }
      pos++;
    }
    if (text[pos] !== quote) return null;
    title = text.slice(titleStart, pos);
    pos++;
    while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) {
      pos++;
    }
  }

  if (text[pos] !== ")") return null;

  const label = text.slice(start + 1, labelEnd);
  const children = parseInline(label, { insideLink: true, depth: depth + 1 });
  const safeHref = sanitizeHref(rawUrl);

  if (!safeHref) {
    return { end: pos + 1, node: children };
  }

  return {
    end: pos + 1,
    node: {
      type: "link",
      href: safeHref,
      ...(title !== undefined ? { title } : {}),
      children
    }
  };
}

function matchAngleAutolink(text: string, start: number): { end: number; node: InlineNode } | null {
  if (text[start] !== "<") return null;
  const close = text.indexOf(">", start + 1);
  if (close === -1) return null;
  const candidate = text.slice(start + 1, close);
  if (/\s/.test(candidate)) return null;
  const safeHref = sanitizeHref(candidate);
  if (!safeHref) return null;
  const display = candidate.startsWith("mailto:") ? candidate.slice("mailto:".length) : candidate;
  return {
    end: close + 1,
    node: {
      type: "link",
      href: safeHref,
      children: [{ type: "text", value: display }]
    }
  };
}

function matchBareAutolink(text: string, start: number): { end: number; node: InlineNode } | null {
  const prev = start > 0 ? text[start - 1] : undefined;
  if (prev !== undefined && !isWhitespace(prev) && !/[(["'<{—–-]/.test(prev)) {
    return null;
  }
  const rest = text.slice(start);
  const match = /^https?:\/\/[^\s<>]+/i.exec(rest);
  if (!match) return null;

  let urlText = match[0];
  while (urlText.length > 0) {
    const last = urlText[urlText.length - 1];
    if (last === "." || last === "," || last === ";" || last === ":" || last === "!" || last === "?" || last === "'" || last === '"') {
      urlText = urlText.slice(0, -1);
      continue;
    }
    if (last === ")") {
      const opens = (urlText.match(/\(/g) ?? []).length;
      const closes = (urlText.match(/\)/g) ?? []).length;
      if (closes > opens) {
        urlText = urlText.slice(0, -1);
        continue;
      }
    }
    if (last === "]") {
      const opens = (urlText.match(/\[/g) ?? []).length;
      const closes = (urlText.match(/\]/g) ?? []).length;
      if (closes > opens) {
        urlText = urlText.slice(0, -1);
        continue;
      }
    }
    break;
  }

  const safeHref = sanitizeHref(urlText);
  if (!safeHref) return null;

  return {
    end: start + urlText.length,
    node: {
      type: "link",
      href: safeHref,
      children: [{ type: "text", value: urlText }]
    }
  };
}

/**
 * Finds the closing delimiter for emphasis / strong / strikethrough, skipping over
 * inline code spans, inline math spans, and backslash escapes.
 */
function findClosingDelimiter(text: string, start: number, delimiter: string): number {
  const len = delimiter.length;
  const ch = delimiter[0]!;
  let cursor = start;

  while (cursor <= text.length - len) {
    const current = text[cursor];
    if (current === "\\") {
      cursor += 2;
      continue;
    }
    if (current === "`") {
      const codeSpan = matchCodeSpan(text, cursor);
      if (codeSpan) {
        cursor = codeSpan.end;
        continue;
      }
    }
    if (current === "$") {
      const mathSpan = matchInlineDollarMath(text, cursor);
      if (mathSpan) {
        cursor = mathSpan.end;
        continue;
      }
    }
    if (text.startsWith(delimiter, cursor)) {
      const before = text[cursor - 1];
      const after = text[cursor + len];
      const validClose =
        !isWhitespace(before) &&
        (ch !== "_" || !isWordChar(after)) &&
        // Avoid matching the first `*` of `**` when looking for single `*` unless flanked by valid closer.
        !(len === 1 && ch === "*" && text[cursor + 1] === "*" && text[cursor + 2] !== "*");
      if (validClose && cursor > start) {
        return cursor;
      }
    }
    cursor++;
  }

  return -1;
}

function pushText(nodes: InlineNode[], value: string): void {
  if (!value) return;
  const previous = nodes[nodes.length - 1];
  if (previous && previous.type === "text") {
    previous.value += value;
  } else {
    nodes.push({ type: "text", value });
  }
}

export function parseInline(text: string, options: InlineParseOptions = {}): InlineNode[] {
  const depth = options.depth ?? 0;
  if (depth >= MAX_RECURSION_DEPTH || !text) {
    return text ? [{ type: "text", value: text }] : [];
  }

  const nodes: InlineNode[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i]!;

    if (ch === "\n") {
      nodes.push({ type: "break" });
      i++;
      continue;
    }

    if (ch === "\\") {
      const parenMath = matchInlineParenMath(text, i);
      if (parenMath) {
        nodes.push({ type: "math", content: parenMath.content, raw: parenMath.raw });
        i = parenMath.end;
        continue;
      }
      const next = text[i + 1];
      if (next && ASCII_PUNCTUATION.has(next)) {
        pushText(nodes, next);
        i += 2;
        continue;
      }
      pushText(nodes, ch);
      i++;
      continue;
    }

    if (ch === "`") {
      const codeSpan = matchCodeSpan(text, i);
      if (codeSpan) {
        nodes.push({ type: "code", value: codeSpan.value });
        i = codeSpan.end;
        continue;
      }
      let ticks = 0;
      while (text[i + ticks] === "`") ticks++;
      pushText(nodes, text.slice(i, i + ticks));
      i += ticks;
      continue;
    }

    if (ch === "$") {
      if (text[i + 1] === "$") {
        const close = findUnescapedDoubleDollar(text, i + 2);
        if (close !== -1) {
          const inner = text.slice(i + 2, close);
          if (inner.trim().length > 0) {
            nodes.push({
              type: "math",
              content: inner.trim(),
              raw: text.slice(i, close + 2),
              display: true
            });
            i = close + 2;
            continue;
          }
        }
      }
      const mathSpan = matchInlineDollarMath(text, i);
      if (mathSpan) {
        nodes.push({ type: "math", content: mathSpan.content, raw: mathSpan.raw });
        i = mathSpan.end;
        continue;
      }
      pushText(nodes, "$");
      i++;
      continue;
    }

    if (!options.insideLink && ch === "[") {
      const linkMatch = matchMarkdownLink(text, i, depth);
      if (linkMatch) {
        if (Array.isArray(linkMatch.node)) {
          nodes.push(...linkMatch.node);
        } else {
          nodes.push(linkMatch.node);
        }
        i = linkMatch.end;
        continue;
      }
    }

    if (!options.insideLink && ch === "<") {
      const autolink = matchAngleAutolink(text, i);
      if (autolink) {
        nodes.push(autolink.node);
        i = autolink.end;
        continue;
      }
    }

    if (!options.insideLink && (ch === "h" || ch === "H") && (text.startsWith("https://", i) || text.startsWith("http://", i) || text.slice(i, i + 8).toLowerCase() === "https://" || text.slice(i, i + 7).toLowerCase() === "http://")) {
      const bare = matchBareAutolink(text, i);
      if (bare) {
        nodes.push(bare.node);
        i = bare.end;
        continue;
      }
    }

    if (ch === "*" || ch === "_" || ch === "~") {
      const prev = i > 0 ? text[i - 1] : undefined;

      // Bold + italic (`***` or `___`)
      if ((ch === "*" || ch === "_") && text.startsWith(ch.repeat(3), i)) {
        const canOpen = !isWhitespace(text[i + 3]) && (ch !== "_" || !isWordChar(prev));
        if (canOpen) {
          const close = findClosingDelimiter(text, i + 3, ch.repeat(3));
          if (close !== -1) {
            const inner = parseInline(text.slice(i + 3, close), {
              insideLink: options.insideLink ?? false,
              depth: depth + 1
            });
            nodes.push({ type: "strong", children: [{ type: "em", children: inner }] });
            i = close + 3;
            continue;
          }
        }
      }

      // Strong (`**` or `__`) or strikethrough (`~~`)
      if (text.startsWith(ch.repeat(2), i)) {
        const canOpen = !isWhitespace(text[i + 2]) && (ch !== "_" || !isWordChar(prev));
        if (canOpen) {
          const close = findClosingDelimiter(text, i + 2, ch.repeat(2));
          if (close !== -1) {
            const inner = parseInline(text.slice(i + 2, close), {
              insideLink: options.insideLink ?? false,
              depth: depth + 1
            });
            nodes.push({
              type: ch === "~" ? "del" : "strong",
              children: inner
            });
            i = close + 2;
            continue;
          }
        }
      }

      // Emphasis (`*` or `_`)
      if (ch === "*" || ch === "_") {
        const canOpen =
          !isWhitespace(text[i + 1]) &&
          text[i + 1] !== ch &&
          (ch !== "_" || !isWordChar(prev));
        if (canOpen) {
          const close = findClosingDelimiter(text, i + 1, ch);
          if (close !== -1) {
            const inner = parseInline(text.slice(i + 1, close), {
              insideLink: options.insideLink ?? false,
              depth: depth + 1
            });
            nodes.push({ type: "em", children: inner });
            i = close + 1;
            continue;
          }
        }
      }
    }

    pushText(nodes, ch);
    i++;
  }

  return nodes;
}

function isThematicBreak(line: string): boolean {
  return /^[ ]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);
}

interface FenceMatch {
  indent: number;
  char: "`" | "~";
  length: number;
  info: string;
  language: string;
}

function matchOpeningFence(line: string): FenceMatch | null {
  const match = /^([ ]{0,3})(`{3,}|~{3,})([^\n]*)$/.exec(line);
  if (!match) return null;
  const fence = match[2]!;
  const char = fence[0] as "`" | "~";
  const rawInfo = match[3] ?? "";
  // CommonMark: backtick fence info strings cannot contain backticks.
  if (char === "`" && rawInfo.includes("`")) return null;
  const info = rawInfo.trim();
  const language = (info.split(/\s+/)[0] ?? "").toLowerCase();
  return {
    indent: match[1]!.length,
    char,
    length: fence.length,
    info,
    language
  };
}

function isClosingFence(line: string, fence: FenceMatch): boolean {
  const match = /^([ ]{0,3})(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (!match) return false;
  const closing = match[2]!;
  return closing[0] === fence.char && closing.length >= fence.length;
}

function stripIndent(line: string, maxSpaces: number): string {
  if (maxSpaces <= 0) return line;
  let count = 0;
  while (count < maxSpaces && count < line.length && line[count] === " ") {
    count++;
  }
  return line.slice(count);
}

function matchHeading(line: string): { level: 1 | 2 | 3 | 4 | 5 | 6; content: string } | null {
  const match = /^[ ]{0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
  if (!match) return null;
  const level = match[1]!.length as 1 | 2 | 3 | 4 | 5 | 6;
  const content = (match[2] ?? "").replace(/[ \t]+#+[ \t]*$/, "").trim();
  return { level, content };
}

interface ListMarkerMatch {
  indent: number;
  ordered: boolean;
  start: number;
  contentIndent: number;
  rest: string;
}

function matchListMarker(line: string): ListMarkerMatch | null {
  if (isThematicBreak(line)) return null;

  const unordered = /^([ ]*)([-*+])[ \t]+(.*)$/.exec(line);
  if (unordered) {
    const indent = unordered[1]!.length;
    return {
      indent,
      ordered: false,
      start: 1,
      contentIndent: indent + 2,
      rest: unordered[3] ?? ""
    };
  }

  const ordered = /^([ ]*)(\d{1,9})([.)])[ \t]+(.*)$/.exec(line);
  if (ordered) {
    const indent = ordered[1]!.length;
    const markerLen = ordered[2]!.length + ordered[3]!.length + 1;
    return {
      indent,
      ordered: true,
      start: Number.parseInt(ordered[2]!, 10),
      contentIndent: indent + markerLen,
      rest: ordered[4] ?? ""
    };
  }

  return null;
}

function countLeadingSpaces(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === " ") count++;
    else if (line[i] === "\t") count += 2;
    else break;
  }
  return count;
}

function stripLeadingIndentColumns(line: string, columns: number): string {
  let removed = 0;
  let i = 0;
  while (i < line.length && removed < columns) {
    if (line[i] === " ") {
      removed++;
      i++;
    } else if (line[i] === "\t") {
      removed += 2;
      i++;
    } else {
      break;
    }
  }
  return line.slice(i);
}

/**
 * Splits a GFM table row into trimmed cell strings while respecting inline code spans,
 * inline math spans (preserving `|` and `\|`), and escaped pipes (`\|`).
 */
export function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith("|") && !isEscapedAt(trimmed, trimmed.length - 1)) {
    trimmed = trimmed.slice(0, -1);
  }

  const cells: string[] = [];
  let current = "";
  let i = 0;

  while (i < trimmed.length) {
    const ch = trimmed[i]!;

    if (ch === "`") {
      const codeSpan = matchCodeSpan(trimmed, i);
      if (codeSpan) {
        current += trimmed.slice(i, codeSpan.end);
        i = codeSpan.end;
        continue;
      }
    }

    if (ch === "$") {
      if (trimmed[i + 1] === "$") {
        const close = findUnescapedDoubleDollar(trimmed, i + 2);
        if (close !== -1) {
          current += trimmed.slice(i, close + 2);
          i = close + 2;
          continue;
        }
      }
      const mathSpan = matchInlineDollarMath(trimmed, i);
      if (mathSpan) {
        current += trimmed.slice(i, mathSpan.end);
        i = mathSpan.end;
        continue;
      }
    }

    if (ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 2;
      continue;
    }

    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      i++;
      continue;
    }

    current += ch;
    i++;
  }

  cells.push(current.trim());
  return cells;
}

function hasUnescapedPipe(line: string): boolean {
  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      const codeSpan = matchCodeSpan(line, i);
      if (codeSpan) {
        i = codeSpan.end;
        continue;
      }
    }
    if (ch === "$") {
      const mathSpan = matchInlineDollarMath(line, i);
      if (mathSpan) {
        i = mathSpan.end;
        continue;
      }
    }
    if (ch === "|") return true;
    i++;
  }
  return false;
}

function parseTableDelimiterRow(line: string): TableAlignment[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  if (!/^[|:\-\s]+$/.test(trimmed)) return null;

  const rawCells = splitTableRow(trimmed);
  if (rawCells.length === 0) return null;

  const alignments: TableAlignment[] = [];
  for (const cell of rawCells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) alignments.push("center");
    else if (right) alignments.push("right");
    else if (left) alignments.push("left");
    else alignments.push(null);
  }
  return alignments;
}

function matchTableStart(lines: string[], index: number): {
  alignments: TableAlignment[];
  headerCells: string[];
} | null {
  if (index + 1 >= lines.length) return null;
  const headerLine = lines[index] ?? "";
  const delimiterLine = lines[index + 1] ?? "";
  if (!hasUnescapedPipe(headerLine)) return null;
  const alignments = parseTableDelimiterRow(delimiterLine);
  if (!alignments) return null;
  const headerCells = splitTableRow(headerLine);
  if (headerCells.length !== alignments.length) return null;
  return { alignments, headerCells };
}

function findUnescapedDoubleDollar(text: string, from: number): number {
  let i = from;
  while (i < text.length - 1) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === "$" && text[i + 1] === "$") {
      return i;
    }
    i++;
  }
  return -1;
}

function isDisplayMathStart(line: string): boolean {
  return (
    /^[ ]{0,3}\$\$/.test(line) ||
    /^[ ]{0,3}\\\[[ \t]*$/.test(line) ||
    /^[ ]{0,3}\\\[.+\\\][ \t]*$/.test(line)
  );
}

/**
 * Splits a paragraph containing inline `$$...$$` display math into separate
 * paragraph and display-math blocks, ignoring `$$` inside backtick code spans.
 */
function splitParagraphDisplayMath(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let segmentStart = 0;
  let i = 0;

  const flushParagraph = (end: number) => {
    const chunk = text.slice(segmentStart, end).replace(/^\n+|\n+$/g, "");
    if (chunk.trim().length > 0) {
      blocks.push({ type: "paragraph", children: parseInline(chunk) });
    }
  };

  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      const codeSpan = matchCodeSpan(text, i);
      if (codeSpan) {
        i = codeSpan.end;
        continue;
      }
    }
    if (ch === "$" && text[i + 1] === "$") {
      const close = findUnescapedDoubleDollar(text, i + 2);
      if (close !== -1) {
        const inner = text.slice(i + 2, close);
        if (inner.trim().length > 0) {
          flushParagraph(i);
          blocks.push({
            type: "math",
            content: inner.trim(),
            raw: text.slice(i, close + 2),
            closed: true
          });
          i = close + 2;
          segmentStart = i;
          continue;
        }
      }
      i += 2;
      continue;
    }
    i++;
  }

  flushParagraph(text.length);
  return blocks;
}

function isBlockStarter(lines: string[], index: number): boolean {
  const line = lines[index] ?? "";
  if (/^\s*$/.test(line)) return true;
  if (matchOpeningFence(line)) return true;
  if (isDisplayMathStart(line)) return true;
  if (matchHeading(line)) return true;
  if (isThematicBreak(line)) return true;
  if (/^[ ]{0,3}>/.test(line)) return true;
  if (matchTableStart(lines, index)) return true;
  if (matchListMarker(line)) return true;
  return false;
}

function parseBlocks(source: string, depth: number): MarkdownBlock[] {
  if (depth >= MAX_RECURSION_DEPTH) {
    return source.trim() ? [{ type: "paragraph", children: [{ type: "text", value: source }] }] : [];
  }

  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";

    if (/^\s*$/.test(line)) {
      index++;
      continue;
    }

    // 1. Fenced code block (``` or ~~~)
    const fence = matchOpeningFence(line);
    if (fence) {
      const codeLines: string[] = [];
      let closed = false;
      index++;
      while (index < lines.length) {
        const current = lines[index] ?? "";
        if (isClosingFence(current, fence)) {
          closed = true;
          index++;
          break;
        }
        codeLines.push(stripIndent(current, fence.indent));
        index++;
      }
      blocks.push({
        type: "code",
        language: fence.language,
        info: fence.info,
        content: codeLines.join("\n"),
        closed
      });
      continue;
    }

    // 2. Display math blocks: $$...$$
    const dollarBlock = /^[ ]{0,3}\$\$(.*)$/.exec(line);
    if (dollarBlock) {
      const rest = dollarBlock[1] ?? "";
      const sameLineClose = rest.length > 0 ? findUnescapedDoubleDollar(rest, 0) : -1;

      if (sameLineClose !== -1) {
        const afterClose = rest.slice(sameLineClose + 2);
        if (/^[ \t]*$/.test(afterClose)) {
          const inner = rest.slice(0, sameLineClose);
          if (inner.trim().length > 0) {
            blocks.push({
              type: "math",
              content: inner.trim(),
              raw: `$$${inner}$$`,
              closed: true
            });
            index++;
            continue;
          }
        }
        // Trailing text after `$$...$$` on same line — let paragraph splitter handle it cleanly.
      } else {
        const mathLines: string[] = [];
        if (rest.trim().length > 0) {
          mathLines.push(rest);
        }
        let closed = false;
        index++;
        while (index < lines.length) {
          const current = lines[index] ?? "";
          if (/^[ ]{0,3}\$\$[ \t]*$/.test(current)) {
            closed = true;
            index++;
            break;
          }
          const endPos = findUnescapedDoubleDollar(current, 0);
          if (endPos !== -1 && /^[ \t]*$/.test(current.slice(endPos + 2))) {
            const beforeClose = current.slice(0, endPos);
            if (beforeClose.trim().length > 0) {
              mathLines.push(beforeClose);
            }
            closed = true;
            index++;
            break;
          }
          mathLines.push(current);
          index++;
        }
        const joined = mathLines.join("\n");
        blocks.push({
          type: "math",
          content: joined.trim(),
          raw: closed
            ? (joined ? `$$\n${joined}\n$$` : "$$$$")
            : (joined ? `$$\n${joined}` : "$$"),
          closed
        });
        continue;
      }
    }

    // 3. Display math blocks: \[...\]
    const singleBracketMath = /^[ ]{0,3}\\\[(.+?)\\\][ \t]*$/.exec(line);
    if (singleBracketMath && singleBracketMath[1]!.trim().length > 0) {
      const inner = singleBracketMath[1]!;
      blocks.push({
        type: "math",
        content: inner.trim(),
        raw: `\\[${inner}\\]`,
        closed: true
      });
      index++;
      continue;
    }

    if (/^[ ]{0,3}\\\[[ \t]*$/.test(line)) {
      const mathLines: string[] = [];
      let closed = false;
      index++;
      while (index < lines.length) {
        const current = lines[index] ?? "";
        if (/^[ ]{0,3}\\\][ \t]*$/.test(current)) {
          closed = true;
          index++;
          break;
        }
        const closeMatch = /^(.*?)\\\][ \t]*$/.exec(current);
        if (closeMatch && !isEscapedAt(current, closeMatch[1]!.length)) {
          if (closeMatch[1]!.trim().length > 0) {
            mathLines.push(closeMatch[1]!);
          }
          closed = true;
          index++;
          break;
        }
        mathLines.push(current);
        index++;
      }
      const joined = mathLines.join("\n");
      blocks.push({
        type: "math",
        content: joined.trim(),
        raw: closed ? `\\[\n${joined}\n\\]` : `\\[\n${joined}`,
        closed
      });
      continue;
    }

    // 4. ATX Headings
    const heading = matchHeading(line);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading.level,
        children: parseInline(heading.content)
      });
      index++;
      continue;
    }

    // 5. Thematic break / horizontal rule
    if (isThematicBreak(line)) {
      blocks.push({ type: "hr" });
      index++;
      continue;
    }

    // 6. Blockquote
    if (/^[ ]{0,3}>/.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length && /^[ ]{0,3}>/.test(lines[index] ?? "")) {
        quoteLines.push((lines[index] ?? "").replace(/^[ ]{0,3}>[ ]?/, ""));
        index++;
      }
      blocks.push({
        type: "blockquote",
        blocks: parseBlocks(quoteLines.join("\n"), depth + 1)
      });
      continue;
    }

    // 7. GFM Table
    const tableStart = matchTableStart(lines, index);
    if (tableStart) {
      const { alignments, headerCells } = tableStart;
      const columnCount = alignments.length;
      const headers = headerCells.map((cell) => parseInline(cell));
      const rows: InlineNode[][][] = [];
      index += 2;

      while (index < lines.length) {
        const rowLine = lines[index] ?? "";
        if (/^\s*$/.test(rowLine)) break;
        if (matchOpeningFence(rowLine)) break;
        if (matchHeading(rowLine)) break;
        if (isThematicBreak(rowLine)) break;
        if (/^[ ]{0,3}\$\$/.test(rowLine) || /^[ ]{0,3}\\\[[ \t]*$/.test(rowLine)) break;
        if (/^[ ]{0,3}>/.test(rowLine) && !rowLine.trim().startsWith("|")) break;
        if (!hasUnescapedPipe(rowLine)) break;

        const cells = splitTableRow(rowLine);
        const normalized: InlineNode[][] = [];
        for (let col = 0; col < columnCount; col++) {
          normalized.push(parseInline(cells[col] ?? ""));
        }
        rows.push(normalized);
        index++;
      }

      blocks.push({ type: "table", alignments, headers, rows });
      continue;
    }

    // 8. Lists (unordered / ordered, nested, task lists)
    const listStart = matchListMarker(line);
    if (listStart) {
      const ordered = listStart.ordered;
      const start = listStart.start;
      const baseIndent = listStart.indent;
      const items: ListItemNode[] = [];

      while (index < lines.length) {
        const current = lines[index] ?? "";
        const marker = matchListMarker(current);
        if (!marker || marker.ordered !== ordered || Math.abs(marker.indent - baseIndent) > 1) {
          break;
        }

        let firstLine = marker.rest;
        let checked: boolean | undefined;
        const taskMatch = /^\[( |x|X)\][ \t]+(.*)$/.exec(firstLine);
        if (taskMatch) {
          checked = taskMatch[1]!.toLowerCase() === "x";
          firstLine = taskMatch[2] ?? "";
        }

        const itemLines: string[] = [firstLine];
        const itemContentIndent = marker.contentIndent;
        index++;

        while (index < lines.length) {
          const nextLine = lines[index] ?? "";

          if (/^\s*$/.test(nextLine)) {
            // Peek ahead past consecutive blank lines.
            let lookAhead = index + 1;
            while (lookAhead < lines.length && /^\s*$/.test(lines[lookAhead] ?? "")) {
              lookAhead++;
            }
            if (lookAhead >= lines.length) {
              index = lookAhead;
              break;
            }
            const afterBlank = lines[lookAhead] ?? "";
            const afterIndent = countLeadingSpaces(afterBlank);
            const afterMarker = matchListMarker(afterBlank);

            if (afterIndent >= marker.indent + 2) {
              itemLines.push("");
              index++;
              continue;
            }
            if (afterMarker && afterMarker.ordered === ordered && Math.abs(afterMarker.indent - baseIndent) <= 1) {
              index = lookAhead;
              break;
            }
            index = lookAhead;
            break;
          }

          const nextIndent = countLeadingSpaces(nextLine);
          const nextMarker = matchListMarker(nextLine);

          if (nextIndent >= marker.indent + 2) {
            itemLines.push(stripLeadingIndentColumns(nextLine, Math.min(nextIndent, itemContentIndent)));
            index++;
            continue;
          }

          if (nextMarker) {
            break;
          }

          // Lazy continuation line belonging to the current item if it does not start a new block.
          if (!isBlockStarter(lines, index)) {
            itemLines.push(nextLine.trim());
            index++;
            continue;
          }

          break;
        }

        items.push({
          ...(checked !== undefined ? { checked } : {}),
          blocks: parseBlocks(itemLines.join("\n"), depth + 1)
        });
      }

      blocks.push({ type: "list", ordered, start, items });
      continue;
    }

    // 9. Paragraph (splitting embedded `$$...$$` display math onto its own block)
    const paragraphLines: string[] = [line];
    index++;
    while (index < lines.length && !isBlockStarter(lines, index)) {
      paragraphLines.push(lines[index] ?? "");
      index++;
    }
    blocks.push(...splitParagraphDisplayMath(paragraphLines.join("\n")));
  }

  return blocks;
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  if (!source) return [];
  return parseBlocks(source, 0);
}
