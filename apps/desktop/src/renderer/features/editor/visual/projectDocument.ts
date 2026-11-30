import { parseVisualDocument } from '@easy-latex/latex';

export interface VisualSourcePosition {path: string; line: number; column: number;}

interface SourceSpan {
  path: string;
  sourceStart: number;
  start: number;
  end: number;
}

export interface VisualProjectDocument {
  text: string;
  spans: SourceSpan[];
  sources: ReadonlyMap<string, string>;
  repeated: Set<string>;
}

const maxProjectionLength = 768_000;
const maxInclusions = 128;

export function resolveVisualInclude(included: string, current: string, exists: (candidate: string) => boolean): string | undefined {
  if (!included || /[\\{}%#$~:]/.test(included) || included.startsWith('/')) return undefined;
  const requested = /\.tex$/i.test(included) ? included : `${included}.tex`;
  const directory = current.slice(0, current.lastIndexOf('/') + 1);
  for (const candidate of [requested, directory + requested]) {
    const parts: string[] = [];
    let valid = true;
    for (const part of candidate.split('/')) {
      if (part === '..') {if (!parts.pop()) {valid = false; break;}}
      else if (part && part !== '.') parts.push(part);
    }
    const resolved = parts.join('/');
    if (valid && resolved !== current && exists(resolved)) return resolved;
  }
}

/** Fold static includes into a read/write projection without changing any source file. */
export function composeVisualProject(root: string, sources: ReadonlyMap<string, string>): VisualProjectDocument | null {
  const rootSource = sources.get(root);
  if (rootSource === undefined || rootSource.length > maxProjectionLength) return null;
  const spans: SourceSpan[] = [];
  const chunks: string[] = [];
  const expanded = new Set<string>();
  const repeated = new Set<string>();
  let offset = 0;
  let remaining = maxProjectionLength - rootSource.length;
  let includes = 0;
  function append(chunk: string) {
    chunks.push(chunk);
    offset += chunk.length;
  }
  function appendSource(path: string, source: string, from: number, to: number) {
    if (from === to && source.length !== 0) return;
    spans.push({path, sourceStart: from, start: offset, end: offset + to - from});
    append(source.slice(from, to));
  }
  function expand(path: string, source: string, ancestors: ReadonlySet<string>) {
    if (expanded.has(path)) repeated.add(path);
    expanded.add(path);
    const lineage = new Set(ancestors).add(path);
    let from = 0;
    for (const block of parseVisualDocument(source).blocks) {
      if (!block.includedPath || block.container) continue;
      const target = resolveVisualInclude(block.includedPath, path, candidate => sources.has(candidate));
      if (!target || lineage.has(target) || lineage.size >= 20 || includes >= maxInclusions) continue;
      const child = sources.get(target)!;
      const parsedChild = parseVisualDocument(child);
      if (child.length + 32 > remaining || parsedChild.bodyFrom > 0 || !parsedChild.complete) continue;
      remaining -= child.length + 32;
      includes++;
      appendSource(path, source, from, block.from);
      const boundary = source.startsWith('\\include', block.from) ? '\n\n\\clearpage\n\n' : '\n\n';
      append(boundary);
      expand(target, child, lineage);
      append(boundary);
      from = block.to;
    }
    appendSource(path, source, from, source.length);
  }
  expand(root, rootSource, new Set());
  return {text: chunks.join(''), spans, sources, repeated};
}

export function visualLineOffset(text: string, line: number, column = 1): number {
  let start = 0;
  for (let index = 1; index < line; index++) {
    const next = text.indexOf('\n', start);
    if (next < 0) return text.length;
    start = next + 1;
  }
  const end = text.indexOf('\n', start);
  return Math.min(end < 0 ? text.length : end, start + Math.max(0, column - 1));
}

export function visualLineColumn(text: string, offset: number): {line: number; column: number} {
  const before = text.slice(0, offset);
  return {line: before.split('\n').length, column: before.length - before.lastIndexOf('\n')};
}

export function sourceAtVisualOffset(document: VisualProjectDocument, offset: number): VisualSourcePosition | null {
  const span = document.spans.find(item => item.start <= offset && offset < item.end)
    ?? document.spans.find(item => item.end === offset);
  if (!span) return null;
  const source = document.sources.get(span.path)!;
  return {path: span.path, ...visualLineColumn(source, span.sourceStart + offset - span.start)};
}

export function visualOffsetForSource(document: VisualProjectDocument, position: VisualSourcePosition): number | null {
  const source = document.sources.get(position.path);
  if (source === undefined) return null;
  const offset = visualLineOffset(source, position.line, position.column);
  const matching = document.spans.filter(span => span.path === position.path);
  const span = matching.find(item => item.sourceStart <= offset && offset < item.sourceStart + item.end - item.start)
    ?? matching.find(item => item.sourceStart >= offset) ?? matching.at(-1);
  return span ? span.start + Math.max(0, Math.min(span.end - span.start, offset - span.sourceStart)) : null;
}

export function editVisualProject(document: VisualProjectDocument, next: string, activePath: string): string | null {
  if (document.repeated.has(activePath)) return null;
  const current = document.text;
  let start = 0;
  while (start < current.length && start < next.length && current[start] === next[start]) start++;
  let end = current.length, nextEnd = next.length;
  while (end > start && nextEnd > start && current[end - 1] === next[nextEnd - 1]) {end--; nextEnd--;}
  const matching = document.spans.filter(item => item.path === activePath);
  let span = matching.find(item => item.start <= start && end <= item.end);
  // Identical trailing newlines can shift a diff across an include boundary.
  // Slide it back while it still represents exactly the same edit.
  while (!span && start > 0 && current[end - 1] === next[nextEnd - 1]) {
    start--; end--; nextEnd--;
    span = matching.find(item => item.start <= start && end <= item.end);
  }
  const source = document.sources.get(activePath);
  if (!span || source === undefined) return null;
  const offset = span.sourceStart - span.start;
  return source.slice(0, start + offset) + next.slice(start, nextEnd) + source.slice(end + offset);
}

export function canEditVisualRange(document: VisualProjectDocument, from: number, to: number, activePath: string): boolean {
  return !document.repeated.has(activePath) && document.spans.some(span => span.path === activePath && span.start <= from && to <= span.end);
}
