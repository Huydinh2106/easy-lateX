import { examZeroArgPartCommands, getExamHeadingSpec, parseExamPreamble, parseOutline, parseVisualDocument, type OutlineItem } from '@easy-latex/latex';
import { visualLineColumn, type VisualProjectDocument } from './projectDocument';

export type OutlineEntry = OutlineItem & {visualOffset?: number};

export interface ProjectOutline {
  root: string;
  activePath: string;
  items: OutlineEntry[];
}

export function parseProjectOutline(document: VisualProjectDocument, root: string): OutlineEntry[] {
  const preamble = parseExamPreamble(document.text);
  const blocks = parseVisualDocument(document.text, preamble).blocks;
  const hasExam = blocks.some(
    block => Boolean(block.exam)
      || (block.kind === 'heading' && Boolean(block.command && getExamHeadingSpec(block.command, preamble)))
      || (block.kind === 'protected' && Boolean(block.label && [...examZeroArgPartCommands.values()].includes(block.label)))
  );
  const validOffsets = new Set(blocks
    .filter(block => block.kind === 'heading' || (hasExam && (Boolean(block.exam) || block.kind === 'paragraph' || (block.kind === 'protected' && Boolean(block.label && [...examZeroArgPartCommands.values()].includes(block.label))))))
    .map(block => block.from));
  return parseOutline(document.text, root).flatMap(item => {
    if (!validOffsets.has(item.offset)) return [];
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
