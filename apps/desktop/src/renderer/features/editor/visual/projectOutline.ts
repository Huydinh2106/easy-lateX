import { parseOutline, parseVisualDocument, type OutlineItem } from '@easy-latex/latex';
import { visualLineColumn, type VisualProjectDocument } from './projectDocument';

export type OutlineEntry = OutlineItem & {visualOffset?: number};

export interface ProjectOutline {
  root: string;
  activePath: string;
  items: OutlineEntry[];
}

export function parseProjectOutline(document: VisualProjectDocument, root: string): OutlineEntry[] {
  const headings = new Set(parseVisualDocument(document.text).blocks
    .filter(block => block.kind === 'heading').map(block => block.from));
  return parseOutline(document.text, root).flatMap(item => {
    if (!headings.has(item.offset)) return [];
    const span = document.spans.find(candidate => candidate.start <= item.offset && item.sourceRange.end <= candidate.end);
    if (!span) return [];
    const offset = span.sourceStart + item.offset - span.start;
    const end = span.sourceStart + item.sourceRange.end - span.start;
    return [{
      ...item,
      ...visualLineColumn(document.sources.get(span.path)!, offset),
      file: span.path,
      offset,
      sourceRange: {start: offset, end},
      visualOffset: item.offset
    }];
  });
}
