import type { VisualBlock, VisualDocument } from './visualDocument';

const headingLevels = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
const standaloneBlocks = new Set(['Table', 'Figure', 'Diagram', 'Equation', 'Equations', 'Question']);

export interface VisualSection {
  index: number;
  endIndex: number;
  level: number;
  parent: number | undefined;
}

/** End indexes are exclusive. Section commands inside a wrapper are left alone. */
export function visualSections(blocks: VisualBlock[]): Map<number, VisualSection> {
  const result = new Map<number, VisualSection>();
  const stack: VisualSection[] = [];
  blocks.forEach((block, index) => {
    if (block.kind !== 'heading' || block.container) return;
    const level = headingLevels.indexOf(block.command?.replace(/\*$/, '') ?? '');
    if (level < 0) return;
    while (stack.length && stack.at(-1)!.level >= level) stack.pop()!.endIndex = index;
    const section = {index, endIndex: blocks.length, level, parent: stack.at(-1)?.index};
    result.set(index, section);
    stack.push(section);
  });
  return result;
}

interface SourceRange { from: number; to: number; }
export interface VisualDrop {
  index: number;
  side: 'before' | 'after';
  offset: number;
  sectionIndex?: number;
}

export interface VisualMove {
  range: SourceRange;
  drops: VisualDrop[];
}

function lineRange(source: string, document: VisualDocument, from: number, to: number): SourceRange | null {
  if (from >= to) return null;
  const start = source.lastIndexOf('\n', from - 1) + 1;
  const newline = source.indexOf('\n', to);
  const end = newline < 0 ? source.length : source[newline - 1] === '\r' ? newline - 1 : newline;
  if (start < document.bodyFrom || end > document.bodyTo || source.slice(start, from).trim() || source.slice(to, end).trim()) return null;
  return {from: start, to: end};
}

function sectionRange(source: string, document: VisualDocument, section: VisualSection): SourceRange | null {
  const from = document.blocks[section.index]!.from;
  const next = document.blocks[section.endIndex]?.from ?? document.bodyTo;
  const to = from + source.slice(from, next).trimEnd().length;
  return lineRange(source, document, from, to);
}

function labelEnd(document: VisualDocument, index: number): number {
  let end = index;
  while (document.blocks[end + 1]?.label === 'Label' && !document.blocks[end + 1]?.container) end++;
  return end;
}

export function canMoveVisualBlock(block: VisualBlock): boolean {
  if (block.container || block.list || block.from >= block.to) return false;
  if (block.kind === 'heading' || block.kind === 'paragraph') return true;
  return block.kind === 'protected' && standaloneBlocks.has(block.label ?? '');
}

export function planVisualMove(source: string, document: VisualDocument, index: number, sections = visualSections(document.blocks)): VisualMove | null {
  const block = document.blocks[index];
  if (!document.complete || !block || !canMoveVisualBlock(block)) return null;
  const section = sections.get(index);
  const last = document.blocks[labelEnd(document, index)]!;
  const range = section ? sectionRange(source, document, section) : lineRange(source, document, block.from, last.to);
  if (!range) return null;

  const drops: VisualDrop[] = [];
  if (section) {
    for (const peer of sections.values()) {
      if (peer.index === index || peer.level !== section.level || peer.parent !== section.parent) continue;
      const target = sectionRange(source, document, peer);
      if (!target) continue;
      drops.push({index: peer.index, side: 'before', offset: target.from});
      drops.push({index: peer.endIndex - 1, side: 'after', offset: target.to, sectionIndex: peer.index});
    }
  } else {
    document.blocks.forEach((target, targetIndex) => {
      if (index === targetIndex || target.kind === 'item' || target.list || target.container || target.label === 'Incomplete LaTeX block') return;
      const targetRange = lineRange(source, document, target.from, target.to);
      if (!targetRange) return;
      // Keep standalone labels with the heading or environment they identify.
      if (target.label !== 'Label' && target.label !== 'Comment') drops.push({index: targetIndex, side: 'before', offset: targetRange.from});
      if (document.blocks[targetIndex + 1]?.label !== 'Label') drops.push({index: targetIndex, side: 'after', offset: targetRange.to});
    });
  }

  const valid = drops.filter(({offset}) => {
    if (offset >= range.from && offset <= range.to) return false;
    const between = offset < range.from ? source.slice(offset, range.from) : source.slice(range.to, offset);
    return Boolean(between.trim());
  });
  return valid.length ? {range, drops: valid} : null;
}

export function moveVisualBlock(source: string, move: VisualMove, drop: VisualDrop): {source: string; offset: number} | null {
  if (!move.drops.includes(drop)) return null;
  const {from, to} = move.range;
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const payload = source.slice(from, to);
  const trailingLines = /^(?:[ \t]*\r?\n)+/.exec(source.slice(to))?.[0] ?? '';
  const removedEnd = Math.min(to + trailingLines.length, drop.offset > to ? drop.offset : source.length);
  const remaining = source.slice(0, from) + source.slice(removedEnd);
  const at = drop.offset < from ? drop.offset : drop.offset - (removedEnd - from);
  const before = remaining.slice(0, at), after = remaining.slice(at);
  const gap = newline.repeat(2);
  // A structural command may sit only one newline away from its neighbor.
  // Give the inserted block a paragraph boundary on both sides in that case.
  const beforeGap = drop.side === 'after' ? gap
    : before.trim() && !/\r?\n[ \t]*\r?\n$|\\begin\{document\}[ \t]*\r?\n$/.test(before) ? newline : '';
  const afterGap = drop.side === 'before' ? gap
    : after.trim() && !/^\r?\n[ \t]*\r?\n|^\s*\\end\{document\}/.test(after) ? newline : '';
  return {
    source: before + beforeGap + payload + afterGap + after,
    offset: at + beforeGap.length + (payload.match(/^[ \t]*/)?.[0].length ?? 0)
  };
}
