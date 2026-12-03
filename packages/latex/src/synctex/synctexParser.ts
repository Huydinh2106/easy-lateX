export interface SyncTeXRecord {
  tag: number;
  line: number;
  column?: number | undefined;
  page: number;
  x: number;      // pt from left (origin top-left)
  y: number;      // pt from top (origin top-left)
  width: number;  // pt
  height: number; // pt
  type: string;
}

export interface SyncTeXData {
  version: number;
  files: Map<number, string>;
  records: SyncTeXRecord[];
  magnification: number;
  unit: number;
  xOffset: number;
  yOffset: number;
}

export interface SyncTeXForwardResult {
  available: boolean;
  reason?: string | undefined;
  page?: number | undefined;
  x?: number | undefined;
  y?: number | undefined;
}

export interface SyncTeXInverseResult {
  available: boolean;
  reason?: string | undefined;
  file?: string | undefined;
  line?: number | undefined;
  column?: number | undefined;
}

export interface SyncTeXFootnoteSpan {
  from: number;     // 1-based inclusive column of \footnote
  to: number;       // 1-based exclusive end column after closing }
  bodyFrom: number; // 1-based inclusive column of footnote text after {
  bodyTo: number;   // 1-based inclusive column of last char before }
}

export interface SyncTeXLineSpan {
  start: number;  // 1-based column where readable content starts on the line
  length: number; // trimmed-end line length (in UTF-16 code units)
  footnotes?: SyncTeXFootnoteSpan[] | undefined;
}

export interface SyncTeXForwardOptions {
  lineSpan?: SyncTeXLineSpan | undefined;
}

interface SyncTeXRecordMeta {
  emptyBox: boolean;
  insideHbox: boolean;
  shipoutChrome: boolean;
  foreignContainer: boolean;
  trailingArtifact: boolean;
}

const recordMetaStore = new WeakMap<readonly SyncTeXRecord[], SyncTeXRecordMeta[]>();

const SP_PER_PT = 65781.76;
const TEX_MAX_DIMEN_SP = 0x3fffffff; // 1073741823 (~16384pt); guards against TeX null_flag (-2^30)

function sanitizeSp(value: number): number {
  return Number.isFinite(value) && Math.abs(value) <= TEX_MAX_DIMEN_SP ? value : 0;
}

function isTexMacroFile(filePath: string | undefined): boolean {
  if (!filePath) return false;
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  return normalized.includes("/texmf-dist/") || normalized.includes("/texmf-var/")
    || /\.(?:sty|cls|def|ldf|fd|clo|cfg|ltx)$/.test(normalized);
}

function normalizeSyncPath(filePath: string): string {
  const segments: string[] = [];
  for (const segment of filePath.replace(/\\/g, "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length > 0 && segments[segments.length - 1] !== "..") segments.pop();
      else segments.push("..");
    } else {
      segments.push(segment);
    }
  }
  return segments.join("/").toLowerCase();
}

function findLineFootnotes(line: string): SyncTeXFootnoteSpan[] | undefined {
  if (!line.includes("\\footnote")) return undefined;
  const footnotes: SyncTeXFootnoteSpan[] = [];
  let at = 0;
  while (at < line.length) {
    if (line[at] === "%") break;
    if (line[at] === "\\") {
      if (line.startsWith("\\footnote", at) && !/[a-zA-Z@]/.test(line[at + 9] ?? "")) {
        let cursor = at + 9;
        while (cursor < line.length && (line[cursor] === " " || line[cursor] === "\t")) cursor++;
        if (line[cursor] === "[") {
          let bracketDepth = 1;
          cursor++;
          while (cursor < line.length && bracketDepth > 0) {
            if (line[cursor] === "\\") { cursor += 2; continue; }
            if (line[cursor] === "[") bracketDepth++;
            else if (line[cursor] === "]") bracketDepth--;
            cursor++;
          }
          while (cursor < line.length && (line[cursor] === " " || line[cursor] === "\t")) cursor++;
        }
        if (line[cursor] === "{") {
          const bodyFrom = cursor + 2; // 1-based column right after '{'
          let depth = 1;
          cursor++;
          while (cursor < line.length && depth > 0) {
            if (line[cursor] === "\\") { cursor += 2; continue; }
            if (line[cursor] === "{") depth++;
            else if (line[cursor] === "}") depth--;
            cursor++;
          }
          const closed = depth === 0;
          const bodyTo = closed ? cursor - 1 : line.length;
          footnotes.push({
            from: at + 1,
            to: cursor + 1,
            bodyFrom: Math.min(bodyFrom, Math.max(bodyFrom, bodyTo)),
            bodyTo: Math.max(bodyFrom - 1, bodyTo)
          });
          at = cursor;
          continue;
        }
      }
      at += 2;
      continue;
    }
    at++;
  }
  return footnotes.length > 0 ? footnotes : undefined;
}

/**
 * Computes 1-based content start column and trimmed length for every line of a TeX source file.
 * Used to map character columns on long single-line paragraphs to the corresponding PDF line.
 */
export function computeSourceLineSpans(content: string): SyncTeXLineSpan[] {
  const lines = content.split(/\r?\n/);
  return lines.map((rawLine) => {
    const line = rawLine.trimEnd();
    const length = line.length;
    if (length === 0) return { start: 1, length: 0 };
    const leadingSpaces = line.length - line.trimStart().length;
    const trimmed = line.slice(leadingSpaces);
    let prefix = leadingSpaces;
    const headingMatch = /^\\(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?(?:\[[^\]]*\])?\{/.exec(trimmed);
    if (headingMatch) {
      prefix += headingMatch[0].length;
    } else {
      const itemMatch = /^\\item(?:\[[^\]]*\])?[ \t]+/.exec(trimmed);
      if (itemMatch) prefix += itemMatch[0].length;
    }
    const footnotes = findLineFootnotes(line);
    return { start: Math.min(length, prefix + 1), length, ...(footnotes ? { footnotes } : {}) };
  });
}

interface BoxFrame {
  recordIndex: number;
  type: "[" | "(";
  tag: number;
  line: number;
  depth: number;
  x: number;
  width: number;
  emptyBox: boolean;
  hasOtherLineDescendant: boolean;
  hasEarlierSameFileDescendant: boolean;
  hasOwnRealContent: boolean;
  ownLeadingStrongIndices: number[];
  ownEdgeArtifactIndices: number[];
  ownTrailingLeafIndices: number[];
  deepestBodyVbox: { recordIndex: number; endIndex: number } | null;
}

/**
 * Parses raw uncompressed SyncTeX file content (from .synctex or gunzipped .synctex.gz).
 */
export function parseSyncTeX(content: string): SyncTeXData {
  const lines = content.split(/\r?\n/);
  const files = new Map<number, string>();
  const records: SyncTeXRecord[] = [];
  const metaList: SyncTeXRecordMeta[] = [];
  let version = 1;
  let magnification = 1000;
  let unit = 1;
  let xOffset = 0;
  let yOffset = 0;
  let inContent = false;
  let currentPage: number | null = null;
  let lastH = 0;
  let lastV = 0;
  let boxStack: BoxFrame[] = [];

  const finalizeBox = (frame: BoxFrame) => {
    const endIndex = records.length - 1;
    if (frame.type === "(") {
      // TeX's line breaker tags wrapped paragraph lines with the closing line (e.g. next \item or \caption)
      // and can emit a single leading 'x' node or centering edge-fill kerns before the earlier line's content.
      const leadingStrongArtifact =
        frame.hasEarlierSameFileDescendant &&
        !frame.hasOwnRealContent &&
        frame.ownLeadingStrongIndices.length === 1 &&
        records[frame.ownLeadingStrongIndices[0]!]?.type === "x";
      const hasOwnContent =
        frame.hasOwnRealContent ||
        (frame.ownLeadingStrongIndices.length > 0 && !leadingStrongArtifact);
      if (frame.hasOtherLineDescendant && !hasOwnContent) {
        const boxMeta = metaList[frame.recordIndex];
        if (boxMeta) boxMeta.foreignContainer = true;
        for (const leafIdx of frame.ownEdgeArtifactIndices) {
          const leafMeta = metaList[leafIdx];
          if (leafMeta) leafMeta.trailingArtifact = true;
        }
        for (const leafIdx of frame.ownTrailingLeafIndices) {
          const leafMeta = metaList[leafIdx];
          if (leafMeta) leafMeta.trailingArtifact = true;
        }
        if (leadingStrongArtifact) {
          const leafMeta = metaList[frame.ownLeadingStrongIndices[0]!];
          if (leafMeta) leafMeta.trailingArtifact = true;
        }
      } else if (!frame.emptyBox) {
        // Only propagate real content to enclosing same-(tag, line) hboxes once this box is verified non-foreign.
        for (let i = boxStack.length - 1; i >= 0; i--) {
          const ancestor = boxStack[i]!;
          if (ancestor.type === "(" && ancestor.tag === frame.tag && ancestor.line === frame.line) {
            ancestor.hasOwnRealContent = true;
          }
        }
      }
      return;
    }

    // Vbox closing: propagate deepest nested same-(tag, line) vbox that holds foreign-line content
    if (frame.hasOtherLineDescendant) {
      const candidateBody = frame.deepestBodyVbox ?? { recordIndex: frame.recordIndex, endIndex };
      if (frame.depth === 0) {
        // Page-root vbox containing content from other lines (e.g. \chapter or \end{align} shipping out the previous page).
        // Records of (frame.tag, frame.line) outside the deepest page-body vbox are page-shipout chrome (margins/header/footer).
        for (let i = frame.recordIndex; i <= endIndex; i++) {
          const rec = records[i];
          const recMeta = metaList[i];
          if (!rec || !recMeta) continue;
          if (rec.tag === frame.tag && rec.line === frame.line) {
            if (i <= candidateBody.recordIndex || i > candidateBody.endIndex) {
              recMeta.shipoutChrome = true;
            }
          }
        }
      } else {
        // Pass up to an enclosing same-(tag, line) root vbox if any
        for (let i = boxStack.length - 1; i >= 0; i--) {
          const ancestor = boxStack[i]!;
          if (ancestor.type === "[" && ancestor.tag === frame.tag && ancestor.line === frame.line) {
            if (!ancestor.deepestBodyVbox || (candidateBody.endIndex - candidateBody.recordIndex) < (ancestor.deepestBodyVbox.endIndex - ancestor.deepestBodyVbox.recordIndex)) {
              ancestor.deepestBodyVbox = candidateBody;
            }
            break;
          }
        }
      }
    }
  };

  const flushBoxStack = () => {
    while (boxStack.length > 0) {
      const frame = boxStack.pop();
      if (frame) finalizeBox(frame);
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("Input:")) {
      const match = trimmed.match(/^Input:(\d+):(.*)$/);
      if (match && match[1] && match[2] !== undefined) {
        files.set(parseInt(match[1], 10), match[2].trim());
      }
      continue;
    }

    if (!inContent) {
      if (trimmed.startsWith("SyncTeX Version:")) {
        version = parseInt(trimmed.slice("SyncTeX Version:".length).trim(), 10) || 1;
      } else if (trimmed.startsWith("Magnification:")) {
        magnification = parseInt(trimmed.slice("Magnification:".length).trim(), 10) || 1000;
      } else if (trimmed.startsWith("Unit:")) {
        unit = parseInt(trimmed.slice("Unit:".length).trim(), 10) || 1;
      } else if (trimmed.startsWith("X Offset:")) {
        xOffset = parseInt(trimmed.slice("X Offset:".length).trim(), 10) || 0;
      } else if (trimmed.startsWith("Y Offset:")) {
        yOffset = parseInt(trimmed.slice("Y Offset:".length).trim(), 10) || 0;
      } else if (trimmed === "Content:") {
        inContent = true;
      }
      continue;
    }

    if (trimmed.startsWith("Postamble:")) {
      flushBoxStack();
      break;
    }

    if (trimmed.startsWith("{")) {
      flushBoxStack();
      const pageNum = parseInt(trimmed.slice(1), 10);
      if (!isNaN(pageNum)) {
        currentPage = pageNum;
        lastH = 0;
        lastV = 0;
      }
      continue;
    }

    if (trimmed.startsWith("}")) {
      flushBoxStack();
      currentPage = null;
      continue;
    }

    if (currentPage === null || trimmed.startsWith("!")) {
      continue;
    }

    if (trimmed === "]" || trimmed === ")") {
      const expected = trimmed === "]" ? "[" : "(";
      for (let i = boxStack.length - 1; i >= 0; i--) {
        if (boxStack[i]!.type === expected) {
          const closed = boxStack.splice(i);
          for (let j = closed.length - 1; j >= 0; j--) finalizeBox(closed[j]!);
          break;
        }
      }
      continue;
    }

    // Record line format: <type><tag>,<line>[,<col>]:<h>,<v>[:<W>[,<H>,<D>]]
    const firstChar = trimmed[0] ?? "";
    const rest = trimmed.slice(1);
    const colonIndex = rest.indexOf(":");
    if (colonIndex === -1) continue;

    const linkPart = rest.slice(0, colonIndex);
    const coordsAndSize = rest.slice(colonIndex + 1);

    const linkSegments = linkPart.split(",");
    const tag = parseInt(linkSegments[0] ?? "", 10);
    const sourceLine = parseInt(linkSegments[1] ?? "", 10);
    const sourceCol = linkSegments[2] !== undefined ? parseInt(linkSegments[2], 10) : undefined;

    if (isNaN(tag) || isNaN(sourceLine)) continue;

    const parts = coordsAndSize.split(":");
    const coordParts = (parts[0] ?? "").split(",");
    const hStr = coordParts[0];
    const vStr = coordParts[1];

    let h = lastH;
    if (hStr !== "=" && hStr !== undefined) {
      const parsedH = parseInt(hStr, 10);
      if (!isNaN(parsedH)) {
        h = parsedH;
        lastH = h;
      }
    }

    let v = lastV;
    if (vStr !== "=" && vStr !== undefined) {
      const parsedV = parseInt(vStr, 10);
      if (!isNaN(parsedV)) {
        v = parsedV;
        lastV = v;
      }
    }

    let widthSp = 0;
    let heightSp = 0;
    let depthSp = 0;

    if (parts[1]) {
      const sizeParts = parts[1].split(",");
      widthSp = sanitizeSp(parseInt(sizeParts[0] ?? "", 10) || 0);
      heightSp = sanitizeSp(parseInt(sizeParts[1] ?? "", 10) || 0);
      depthSp = sanitizeSp(parseInt(sizeParts[2] ?? "", 10) || 0);
    }

    const scaleFactor = (unit / SP_PER_PT) * (1000 / magnification);
    const x = (h + xOffset) * scaleFactor;
    // For records without explicit height/depth (such as leaf nodes 'x', 'k', 'g'),
    // v represents the baseline. Give them a realistic font ascent (~8pt) and descent (~3pt)
    // so clicks anywhere on that line hit the record.
    const hasExplicitHeight = heightSp !== 0 || depthSp !== 0;
    const ascentSp = hasExplicitHeight ? heightSp : 8 * SP_PER_PT;
    const descentSp = hasExplicitHeight ? depthSp : 3 * SP_PER_PT;
    const y = (v - ascentSp + yOffset) * scaleFactor;
    const width = Math.max(1, Math.abs(widthSp) * scaleFactor);
    const height = Math.max(1, (Math.abs(ascentSp) + Math.abs(descentSp)) * scaleFactor);

    const isBoxType = firstChar === "(" || firstChar === "[" || firstChar === "h" || firstChar === "v";
    let nearestHbox: BoxFrame | null = null;
    for (let i = boxStack.length - 1; i >= 0; i--) {
      if (boxStack[i]!.type === "(") {
        nearestHbox = boxStack[i]!;
        break;
      }
    }
    const emptyBox = (isBoxType && (widthSp === 0 || (heightSp === 0 && depthSp === 0)))
      || ((firstChar === "k" || firstChar === "g") && Boolean(nearestHbox?.emptyBox));

    const recordIndex = records.length;
    const record: SyncTeXRecord = {
      tag,
      line: sourceLine,
      ...(sourceCol !== undefined && !isNaN(sourceCol) ? { column: sourceCol } : {}),
      page: currentPage,
      x,
      y,
      width,
      height,
      type: firstChar
    };
    const meta: SyncTeXRecordMeta = {
      emptyBox,
      insideHbox: nearestHbox !== null,
      shipoutChrome: false,
      foreignContainer: false,
      trailingArtifact: false
    };

    records.push(record);
    metaList.push(meta);

    const isMacroTag = isTexMacroFile(files.get(tag));
    if (firstChar === "[" || firstChar === "(") {
      for (let i = boxStack.length - 1; i >= 0; i--) {
        const ancestor = boxStack[i]!;
        if (ancestor.tag !== tag || ancestor.line !== sourceLine) {
          if (ancestor.type === "[") {
            ancestor.hasOtherLineDescendant = true;
          } else if ((ancestor.tag !== tag && !isMacroTag) || (ancestor.tag === tag && sourceLine < ancestor.line)) {
            ancestor.hasOtherLineDescendant = true;
            if (ancestor.tag === tag && sourceLine < ancestor.line) {
              ancestor.hasEarlierSameFileDescendant = true;
            }
          }
        }
      }
      boxStack.push({
        recordIndex,
        type: firstChar,
        tag,
        line: sourceLine,
        depth: boxStack.length,
        x,
        width,
        emptyBox,
        hasOtherLineDescendant: false,
        hasEarlierSameFileDescendant: false,
        hasOwnRealContent: false,
        ownLeadingStrongIndices: [],
        ownEdgeArtifactIndices: [],
        ownTrailingLeafIndices: [],
        deepestBodyVbox: null
      });
    } else {
      // Leaf record: update ancestor box accounting
      const isStrongContent = firstChar === "x" || firstChar === "$" || firstChar === "r" || (!emptyBox && (firstChar === "h" || firstChar === "v"));
      const rawWidthPt = Math.abs(widthSp) * scaleFactor;
      for (let i = boxStack.length - 1; i >= 0; i--) {
        const ancestor = boxStack[i]!;
        if (ancestor.tag !== tag || ancestor.line !== sourceLine) {
          if (ancestor.type === "[") {
            ancestor.hasOtherLineDescendant = true;
          } else if (firstChar !== "r" && ((ancestor.tag !== tag && !isMacroTag) || (ancestor.tag === tag && sourceLine < ancestor.line))) {
            ancestor.hasOtherLineDescendant = true;
            if (ancestor.tag === tag && sourceLine < ancestor.line) {
              ancestor.hasEarlierSameFileDescendant = true;
            }
          }
        } else if (ancestor.type === "(") {
          const isLeftEdgeFill = firstChar === "k" && rawWidthPt >= 3 && x - rawWidthPt <= ancestor.x + 1;
          const isRightEdgeFill = firstChar === "k" && ancestor.width > 10 && x >= ancestor.x + ancestor.width - 1;
          if (isLeftEdgeFill || isRightEdgeFill || firstChar === "g") {
            ancestor.ownEdgeArtifactIndices.push(recordIndex);
          } else if (isStrongContent) {
            if (!ancestor.hasOtherLineDescendant) {
              ancestor.ownLeadingStrongIndices.push(recordIndex);
            } else {
              ancestor.hasOwnRealContent = true;
            }
          } else if (!ancestor.hasOtherLineDescendant) {
            ancestor.hasOwnRealContent = true;
          } else {
            ancestor.ownTrailingLeafIndices.push(recordIndex);
          }
        }
      }
      // Also flag single trailing margin kerns/glue of a different line sitting at the right edge of a previous line's hbox
      if ((firstChar === "k" || firstChar === "g") && nearestHbox && (nearestHbox.tag !== tag || nearestHbox.line !== sourceLine)) {
        if (nearestHbox.width > 10 && x >= nearestHbox.x + nearestHbox.width - 1) {
          meta.trailingArtifact = true;
        }
      }
    }
  }

  flushBoxStack();

  const data: SyncTeXData = {
    version,
    files,
    records,
    magnification,
    unit,
    xOffset,
    yOffset
  };
  recordMetaStore.set(records, metaList);
  return data;
}

/**
 * Forward search: find the PDF (page, x, y) corresponding to a source file line.
 */
export function forwardSearch(
  data: SyncTeXData,
  file: string,
  line: number,
  column?: number,
  options?: SyncTeXForwardOptions
): SyncTeXForwardResult {
  const normalizedFile = normalizeSyncPath(file);
  let matchedTag: number | null = null;

  // 1. Exact match
  for (const [tag, filePath] of data.files.entries()) {
    if (normalizeSyncPath(filePath) === normalizedFile) {
      matchedTag = tag;
      break;
    }
  }

  // 2. Suffix match
  if (matchedTag === null) {
    for (const [tag, filePath] of data.files.entries()) {
      const normalizedPath = normalizeSyncPath(filePath);
      if (normalizedPath.endsWith(`/${normalizedFile}`) || normalizedFile.endsWith(`/${normalizedPath}`)) {
        matchedTag = tag;
        break;
      }
    }
  }

  // 3. Basename match
  if (matchedTag === null) {
    const targetBase = normalizedFile.split("/").pop();
    for (const [tag, filePath] of data.files.entries()) {
      const normalizedPath = normalizeSyncPath(filePath);
      if (targetBase && normalizedPath.split("/").pop() === targetBase) {
        matchedTag = tag;
        break;
      }
    }
  }

  if (matchedTag === null) {
    return { available: false, reason: `File "${file}" not found in SyncTeX data` };
  }

  const metaList = recordMetaStore.get(data.records);
  interface IndexedRecord {
    record: SyncTeXRecord;
    meta: SyncTeXRecordMeta | undefined;
  }

  const fileRecords: IndexedRecord[] = [];
  for (let i = 0; i < data.records.length; i++) {
    const record = data.records[i]!;
    if (record.tag === matchedTag) {
      fileRecords.push({ record, meta: metaList?.[i] });
    }
  }
  if (fileRecords.length === 0) {
    return { available: false, reason: `No typeset output found for "${file}"` };
  }

  const isRealContent = ({ record, meta }: IndexedRecord): boolean => {
    if (record.type === "[") return false;
    if (!meta) return true;
    return !meta.shipoutChrome && !meta.foreignContainer && !meta.trailingArtifact && !meta.emptyBox;
  };

  const selectNearestLine = (pool: IndexedRecord[]): IndexedRecord[] => {
    const exact = pool.filter((item) => item.record.line === line);
    if (exact.length > 0) return exact;
    let minDiff = Infinity;
    let bestLine = -1;
    for (const item of pool) {
      const diff = Math.abs(item.record.line - line);
      // Prefer lines forward (inside an environment/block) when equidistant
      if (diff < minDiff || (diff === minDiff && item.record.line > line && bestLine < line)) {
        minDiff = diff;
        bestLine = item.record.line;
      }
    }
    if (minDiff <= 50 && bestLine >= 0) {
      return pool.filter((item) => item.record.line === bestLine);
    }
    return [];
  };

  const realRecords = fileRecords.filter(isRealContent);
  let candidates = selectNearestLine(realRecords);
  if (candidates.length === 0) {
    candidates = selectNearestLine(fileRecords);
  }

  const firstCandidate = candidates[0];
  if (!firstCandidate) {
    return { available: false, reason: `No position found near line ${line}` };
  }
  const exactLineMatch = firstCandidate.record.line === line;

  const pickLineStart = (pool: IndexedRecord[]): IndexedRecord => {
    // Scope box/glyph preferences to the earliest visual line in the pool so a later
    // hbox (e.g. a footnote at the bottom of the page) or a later inline math formula
    // (e.g. in XeLaTeX where prose only emits k/g records) never hijacks line start.
    let minPage = Infinity;
    let minY = Infinity;
    for (const item of pool) {
      if (item.record.page < minPage || (item.record.page === minPage && item.record.y < minY)) {
        minPage = item.record.page;
        minY = item.record.y;
      }
    }
    const firstLine = pool.filter((item) => item.record.page === minPage && item.record.y <= minY + 8);
    const scope = firstLine.length > 0 ? firstLine : pool;
    // Prefer line-level horizontal boxes '(' (not nested inline boxes) or non-empty void hboxes 'h'
    const lineHbox = scope.find((c) => (c.record.type === "(" && !c.meta?.insideHbox) || c.record.type === "h");
    if (lineHbox) return lineHbox;
    // Next prefer actual glyph / math leaves ('x', '$') over glue/kerns
    const glyphLeaf = scope.find((c) => c.record.type === "x" || c.record.type === "$");
    if (glyphLeaf) return glyphLeaf;
    // Next any non-container leaf
    const leaf = scope.find((c) => c.record.type !== "[" && c.record.type !== "(");
    if (leaf) return leaf;
    return scope[0]!;
  };

  let best: IndexedRecord;
  const hasExplicitColumn = candidates.some((c) => c.record.column !== undefined && c.record.column > 0);
  if (exactLineMatch && column !== undefined && hasExplicitColumn) {
    let bestColDiff = Infinity;
    let tied: IndexedRecord[] = [];
    for (const c of candidates) {
      const colDiff = Math.abs((c.record.column ?? 1) - column);
      if (colDiff < bestColDiff) {
        bestColDiff = colDiff;
        tied = [c];
      } else if (colDiff === bestColDiff) {
        tied.push(c);
      }
    }
    best = pickLineStart(tied);
  } else {
    const lineSpan = options?.lineSpan;
    const contentStart = lineSpan?.start ?? 1;
    const contentLength = lineSpan?.length ?? 0;
    const wantsProportional = exactLineMatch && column !== undefined && column > contentStart && contentLength > contentStart;
    if (wantsProportional) {
      const allLeaves = candidates.filter((c) => c.record.type !== "(" && c.record.type !== "[");
      const glyphLeaves = allLeaves.filter((c) => c.record.type === "x" || c.record.type === "$");
      // Only prefer glyph/math leaves ('x', '$') when they actually span the full paragraph;
      // XeLaTeX emits 'k'/'g' for prose and only emits 'x'/'$' inside inline math formulas.
      const glyphCoversSpan =
        glyphLeaves.length >= 2 &&
        allLeaves.length >= 2 &&
        glyphLeaves[0]!.record.page === allLeaves[0]!.record.page &&
        glyphLeaves[glyphLeaves.length - 1]!.record.page === allLeaves[allLeaves.length - 1]!.record.page &&
        Math.abs(glyphLeaves[0]!.record.y - allLeaves[0]!.record.y) <= 18 &&
        Math.abs(glyphLeaves[glyphLeaves.length - 1]!.record.y - allLeaves[allLeaves.length - 1]!.record.y) <= 18;
      const baseLeaves = glyphCoversSpan ? glyphLeaves : allLeaves;

      let targetLeaves = baseLeaves;
      let effectiveColumn = column;
      let effectiveStart = contentStart;
      let effectiveLength = contentLength;

      if (lineSpan?.footnotes && lineSpan.footnotes.length > 0 && baseLeaves.length >= 2) {
        const bodyLeaves: IndexedRecord[] = [];
        const footnoteLeaves: IndexedRecord[] = [];
        let footnotePage: number | null = null;
        let prevBody: SyncTeXRecord | null = null;
        for (const item of baseLeaves) {
          const rec = item.record;
          if (footnotePage === rec.page) {
            footnoteLeaves.push(item);
            continue;
          }
          if (prevBody && rec.page === prevBody.page && rec.y - prevBody.y > 28) {
            footnotePage = rec.page;
            footnoteLeaves.push(item);
            continue;
          }
          footnotePage = null;
          prevBody = rec;
          bodyLeaves.push(item);
        }
        if (footnoteLeaves.length > 0 && bodyLeaves.length > 0) {
          const hitFootnote = lineSpan.footnotes.find((fn) => column >= fn.bodyFrom && column <= fn.bodyTo);
          if (hitFootnote) {
            targetLeaves = footnoteLeaves;
            effectiveStart = hitFootnote.bodyFrom;
            effectiveLength = hitFootnote.bodyTo;
            effectiveColumn = column;
          } else {
            targetLeaves = bodyLeaves;
            let skippedBefore = 0;
            let skippedTotal = 0;
            for (const fn of lineSpan.footnotes) {
              const spanLen = fn.to - fn.from;
              skippedTotal += spanLen;
              if (column >= fn.to) skippedBefore += spanLen;
              else if (column > fn.from) skippedBefore += column - fn.from;
            }
            effectiveColumn = Math.max(contentStart, column - skippedBefore);
            effectiveLength = Math.max(contentStart + 1, contentLength - skippedTotal);
          }
        }
      }

      if (targetLeaves.length >= 2) {
        const fraction = Math.max(0, Math.min(1, (effectiveColumn - effectiveStart) / Math.max(1, effectiveLength - effectiveStart)));
        const idx = Math.min(targetLeaves.length - 1, Math.round(fraction * (targetLeaves.length - 1)));
        best = targetLeaves[idx]!;
      } else if (targetLeaves.length === 1) {
        best = targetLeaves[0]!;
      } else {
        best = pickLineStart(candidates);
      }
    } else {
      best = pickLineStart(candidates);
    }
  }

  return {
    available: true,
    page: best.record.page,
    x: Math.round(best.record.x),
    y: Math.round(best.record.y)
  };
}

/**
 * Inverse search: find the source (file, line, column) corresponding to a point clicked on a PDF page.
 */
export function inverseSearch(
  data: SyncTeXData,
  page: number,
  x: number,
  y: number,
  workspaceRoot?: string
): SyncTeXInverseResult {
  const pageRecords = data.records.filter((r) => r.page === page);
  if (pageRecords.length === 0) {
    return { available: false, reason: `No SyncTeX records for page ${page}` };
  }

  // Prioritize leaf records (glyphs, kerns, glue, rules, math) over container boxes ('[' and '(')
  // because container boxes are frequently attributed to outer \input macros or enclosing pages,
  // whereas leaf records pinpoint the actual source file and line.
  const leafRecords = pageRecords.filter((r) => r.type !== "[" && r.type !== "(");

  let bestRecord: SyncTeXRecord | null = null;
  let minDistance = Infinity;
  let minArea = Infinity;

  const recordsToSearch = leafRecords.length > 0 ? leafRecords : pageRecords;

  for (const r of recordsToSearch) {
    const dx = Math.max(0, r.x - x, x - (r.x + r.width));
    const dy = Math.max(0, r.y - y, y - (r.y + r.height));
    const distSq = dx * dx + 4 * dy * dy;
    const area = r.width * r.height;

    if (distSq < minDistance) {
      minDistance = distSq;
      minArea = area;
      bestRecord = r;
    } else if (distSq === minDistance && area < minArea) {
      minArea = area;
      bestRecord = r;
    }
  }

  // If no leaf record was close enough (e.g. clicked in wide empty space/margin > 50pt away),
  // fallback to container boxes
  if (leafRecords.length > 0 && (!bestRecord || minDistance > 2500)) {
    let containerBest: SyncTeXRecord | null = null;
    let containerMinDist = Infinity;
    let containerMinArea = Infinity;

    for (const r of pageRecords) {
      const dx = Math.max(0, r.x - x, x - (r.x + r.width));
      const dy = Math.max(0, r.y - y, y - (r.y + r.height));
      const distSq = dx * dx + 4 * dy * dy;
      const area = r.width * r.height;

      if (distSq < containerMinDist) {
        containerMinDist = distSq;
        containerMinArea = area;
        containerBest = r;
      } else if (distSq === containerMinDist && area < containerMinArea) {
        containerMinArea = area;
        containerBest = r;
      }
    }

    if (containerBest && containerMinDist < minDistance) {
      bestRecord = containerBest;
    }
  }

  if (!bestRecord) {
    return { available: false, reason: `No match found on page ${page}` };
  }

  const rawPath = data.files.get(bestRecord.tag);
  if (!rawPath) {
    return { available: false, reason: "Source file mapping missing" };
  }

  let resolvedFile = rawPath.replace(/\\/g, "/");
  if (resolvedFile.startsWith("/workspace/")) {
    resolvedFile = resolvedFile.slice("/workspace/".length);
  } else if (workspaceRoot) {
    const normalizedRoot = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "");
    if (normalizedRoot && resolvedFile.toLowerCase().startsWith(`${normalizedRoot.toLowerCase()}/`)) {
      resolvedFile = resolvedFile.slice(normalizedRoot.length + 1);
    }
  }
  resolvedFile = resolvedFile.replace(/^(\.\/|\/)+/, "").replace(/\/\.\//g, "/");

  return {
    available: true,
    file: resolvedFile,
    line: bestRecord.line,
    column: bestRecord.column ?? 1
  };
}
