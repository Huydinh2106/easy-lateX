import type { AiDiffHunk, AiDiffLine, AiFileChangeKind, AiFileDiff } from "@easy-latex/shared-types";

export interface UnifiedDiffOptions {
  contextLines?: number | undefined;
  maxDisplayLines?: number | undefined;
  oldPath?: string | undefined;
  kind?: AiFileChangeKind | undefined;
}

const DEFAULT_CONTEXT_LINES = 3;
const DEFAULT_MAX_DISPLAY_LINES = 400;
const MAX_LCS_CELLS = 1_500_000;

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  // Drop the trailing empty segment caused by a standard trailing newline.
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

interface RawOp {
  type: "context" | "add" | "remove";
  content: string;
  oldLine?: number;
  newLine?: number;
}

function diffMiddleLines(
  oldLines: string[],
  newLines: string[],
  oldBaseLine: number,
  newBaseLine: number
): RawOp[] {
  const m = oldLines.length;
  const n = newLines.length;

  if (m === 0 && n === 0) return [];
  if (m === 0) {
    return newLines.map((content, idx) => ({ type: "add", content, newLine: newBaseLine + idx }));
  }
  if (n === 0) {
    return oldLines.map((content, idx) => ({ type: "remove", content, oldLine: oldBaseLine + idx }));
  }

  // Guard against quadratic blowup on massive rewrites while keeping exact line counts.
  if (m * n > MAX_LCS_CELLS) {
    const ops: RawOp[] = [];
    for (let i = 0; i < m; i += 1) {
      ops.push({ type: "remove", content: oldLines[i]!, oldLine: oldBaseLine + i });
    }
    for (let j = 0; j < n; j += 1) {
      ops.push({ type: "add", content: newLines[j]!, newLine: newBaseLine + j });
    }
    return ops;
  }

  // Standard DP LCS table stored in flat Uint32Array for <2ms performance.
  const stride = n + 1;
  const dp = new Uint32Array((m + 1) * stride);
  for (let i = m - 1; i >= 0; i -= 1) {
    const rowOffset = i * stride;
    const nextRowOffset = (i + 1) * stride;
    const oldLine = oldLines[i]!;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (oldLine === newLines[j]!) {
        dp[rowOffset + j] = (dp[nextRowOffset + j + 1] ?? 0) + 1;
      } else {
        const down = dp[nextRowOffset + j] ?? 0;
        const right = dp[rowOffset + j + 1] ?? 0;
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  const ops: RawOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      ops.push({
        type: "context",
        content: oldLines[i]!,
        oldLine: oldBaseLine + i,
        newLine: newBaseLine + j
      });
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + j + 1] ?? 0)) {
      ops.push({ type: "remove", content: oldLines[i]!, oldLine: oldBaseLine + i });
      i += 1;
    } else {
      ops.push({ type: "add", content: newLines[j]!, newLine: newBaseLine + j });
      j += 1;
    }
  }
  while (i < m) {
    ops.push({ type: "remove", content: oldLines[i]!, oldLine: oldBaseLine + i });
    i += 1;
  }
  while (j < n) {
    ops.push({ type: "add", content: newLines[j]!, newLine: newBaseLine + j });
    j += 1;
  }

  return ops;
}

/**
 * Computes a structured line-level unified diff suitable for rendering in `AiDiffView`.
 */
export function computeUnifiedDiff(
  path: string,
  before: string | null,
  after: string | null,
  options: UnifiedDiffOptions = {}
): AiFileDiff {
  const contextLines = Math.max(0, options.contextLines ?? DEFAULT_CONTEXT_LINES);
  const maxDisplayLines = Math.max(20, options.maxDisplayLines ?? DEFAULT_MAX_DISPLAY_LINES);

  const kind: AiFileChangeKind = options.kind ?? (
    before === null ? "created" : after === null ? "deleted" : "modified"
  );

  const oldLines = before === null ? [] : splitLines(before);
  const newLines = after === null ? [] : splitLines(after);

  // Trim identical prefix & suffix before computing LCS.
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const ops: RawOp[] = [];
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ type: "context", content: oldLines[i]!, oldLine: i + 1, newLine: i + 1 });
  }
  const middleOps = diffMiddleLines(
    oldLines.slice(prefix, oldLines.length - suffix),
    newLines.slice(prefix, newLines.length - suffix),
    prefix + 1,
    prefix + 1
  );
  ops.push(...middleOps);
  for (let i = 0; i < suffix; i += 1) {
    const oldIdx = oldLines.length - suffix + i;
    const newIdx = newLines.length - suffix + i;
    ops.push({ type: "context", content: oldLines[oldIdx]!, oldLine: oldIdx + 1, newLine: newIdx + 1 });
  }

  let addedLines = 0;
  let removedLines = 0;
  const changeIndices: number[] = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    const op = ops[idx]!;
    if (op.type === "add") {
      addedLines += 1;
      changeIndices.push(idx);
    } else if (op.type === "remove") {
      removedLines += 1;
      changeIndices.push(idx);
    }
  }

  if (changeIndices.length === 0) {
    return {
      path,
      kind,
      ...(options.oldPath ? { oldPath: options.oldPath } : {}),
      addedLines: 0,
      removedLines: 0,
      hunks: []
    };
  }

  // Group nearby changes into hunks separated by > 2 * contextLines of unchanged lines.
  const ranges: Array<{ start: number; end: number }> = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  const hunks: AiDiffHunk[] = [];
  let displayedLines = 0;
  let truncated = false;

  for (const range of ranges) {
    if (displayedLines >= maxDisplayLines) {
      truncated = true;
      break;
    }

    const lines: AiDiffLine[] = [];
    let oldStart = 0;
    let newStart = 0;
    let oldCount = 0;
    let newCount = 0;

    for (let idx = range.start; idx <= range.end; idx += 1) {
      if (displayedLines >= maxDisplayLines) {
        truncated = true;
        break;
      }
      const op = ops[idx]!;
      if (op.type !== "add") {
        if (oldStart === 0 && op.oldLine !== undefined) oldStart = op.oldLine;
        oldCount += 1;
      }
      if (op.type !== "remove") {
        if (newStart === 0 && op.newLine !== undefined) newStart = op.newLine;
        newCount += 1;
      }
      lines.push({
        type: op.type,
        content: op.content,
        ...(op.oldLine !== undefined ? { oldLineNumber: op.oldLine } : {}),
        ...(op.newLine !== undefined ? { newLineNumber: op.newLine } : {})
      });
      displayedLines += 1;
    }

    if (lines.length > 0) {
      hunks.push({
        oldStart: oldStart || (oldCount === 0 ? 0 : 1),
        oldLines: oldCount,
        newStart: newStart || (newCount === 0 ? 0 : 1),
        newLines: newCount,
        lines
      });
    }
  }

  return {
    path,
    kind,
    ...(options.oldPath ? { oldPath: options.oldPath } : {}),
    addedLines,
    removedLines,
    hunks,
    ...(truncated ? { truncated: true } : {})
  };
}

/**
 * Formats a structured `AiFileDiff` into standard textual unified diff syntax.
 */
export function formatUnifiedDiff(diff: AiFileDiff): string {
  const fromPath = diff.kind === "created" ? "/dev/null" : `a/${diff.oldPath ?? diff.path}`;
  const toPath = diff.kind === "deleted" ? "/dev/null" : `b/${diff.path}`;
  const output: string[] = [`--- ${fromPath}`, `+++ ${toPath}`];

  for (const hunk of diff.hunks) {
    output.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) {
      const prefix = line.type === "add" ? "+" : line.type === "remove" ? "-" : " ";
      output.push(`${prefix}${line.content}`);
    }
  }

  if (diff.truncated) {
    output.push("... (diff truncated)");
  }

  return output.join("\n");
}
