import type { VisualDocument } from '@easy-latex/latex';

export function visualBlockDeletionRange(source: string, document: VisualDocument, index: number): {from: number; to: number} | null {
  const block = document.blocks[index];
  if (!document.complete || !block || block.from < document.bodyFrom || block.to > document.bodyTo || block.from >= block.to) return null;
  if (block.kind === 'protected' && ['Document setup', 'Incomplete LaTeX block', 'LaTeX block'].includes(block.label ?? '')) return null;

  const {from, to, listFrom, listTo} = block;
  if ((block.kind === 'item' || block.list === 'questions') && listFrom !== undefined && listTo !== undefined) {
    const hasOtherItems = document.blocks.some(item => item !== block && item.listFrom === listFrom);
    return hasOtherItems ? {from, to} : {from: listFrom, to: listTo};
  }

  // A label directly after a heading, question or float belongs to it. Leaving it behind
  // would make the same reference silently point to a different label target.
  if (block.kind === 'heading' || ['Table', 'Figure', 'Diagram', 'Equation', 'Equations', 'Question'].includes(block.label ?? '')) {
    let end = to;
    for (let next = index + 1; next < document.blocks.length; next++) {
      const label = document.blocks[next]!;
      if (label.label !== 'Label' || !/^[ \t]*(?:\r?\n[ \t]*)?$/.test(source.slice(end, label.from))) break;
      end = label.to;
    }
    return {from, to: end};
  }
  return {from, to};
}
