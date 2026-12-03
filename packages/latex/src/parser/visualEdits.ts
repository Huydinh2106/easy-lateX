import { endsWithActiveComment, parseVisualDocument, replaceVisualRange, type VisualBlock } from './visualDocument';

export interface VisualEditResult { source: string; focusIndex: number; emptyAt?: number; }

const standardHeadingCommands = new Set(['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph']);

export function setVisualStyle(source: string, block: VisualBlock, style: string): string {
  if (!['paragraph', 'section', 'subsection', 'subsubsection'].includes(style) || block.kind === 'protected' || block.kind === 'item') return source;
  if (block.kind === 'heading' && block.command && !standardHeadingCommands.has(block.command.replace(/\*$/, ''))) return source;
  const content = source.slice(block.contentFrom, block.contentTo);
  // Keep starred headings unnumbered when changing their level.
  const command = style + (block.command?.endsWith('*') ? '*' : '');
  const argumentsPrefix = block.command ? source.slice(block.from + block.command.length + 1, block.contentFrom) : '{';
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const safeContent = style !== 'paragraph' && endsWithActiveComment(content) ? `${content}${newline}` : content;
  return replaceVisualRange(source, block.from, block.to, style === 'paragraph' ? content : `\\${command}${argumentsPrefix}${safeContent}}`);
}
export function escapeListItemContent(content: string): string {
  return content.replace(/^([ \t]*)\[/, '$1{[}');
}
export function setVisualList(source: string, block: VisualBlock, type: 'itemize' | 'enumerate'): string {
  if (block.kind === 'protected') return source;
  if (block.kind === 'item' && block.listFrom !== undefined && block.listTo !== undefined) {
    if (block.list === type) {
      const content = parseVisualDocument(source).blocks.filter(item => item.kind === 'item' && item.listFrom === block.listFrom).map(item => source.slice(item.contentFrom, item.contentTo)).join('\n\n');
      return replaceVisualRange(source, block.listFrom, block.listTo, content);
    }
    const raw = source.slice(block.listFrom, block.listTo).replace(`\\begin{${block.list}}`, `\\begin{${type}}`).replace(`\\end{${block.list}}`, `\\end{${type}}`);
    return replaceVisualRange(source, block.listFrom, block.listTo, raw);
  }
  return replaceVisualRange(source, block.from, block.to, `\\begin{${type}}\n\\item ${escapeListItemContent(source.slice(block.contentFrom, block.contentTo))}\n\\end{${type}}`);
}
export function insertVisualParagraph(source: string, at: number, blocks: VisualBlock[]): VisualEditResult {
  return {source: replaceVisualRange(source, at, at, '\n\n\n\n'), emptyAt: at + 2, focusIndex: blocks.filter(block => block.from < at).length};
}
export function splitVisualBlock(source: string, blocks: VisualBlock[], index: number, before: string, after: string): VisualEditResult | null {
  const block = blocks[index];
  if (!block || block.kind === 'protected') return null;
  if (block.kind === 'item') {
    if (!before && !after && block.listTo !== undefined && block.listFrom !== undefined) {
      const listItems = blocks.filter(item => item.listFrom === block.listFrom);
      const removeFrom = listItems.length === 1 ? block.listFrom : block.from;
      const removeTo = listItems.length === 1 ? block.listTo : block.to;
      const withoutItem = replaceVisualRange(source, removeFrom, removeTo, '');
      const at = block.listTo - (removeTo - removeFrom);
      return insertVisualParagraph(withoutItem, at, parseVisualDocument(withoutItem).blocks);
    }
    return {source: replaceVisualRange(source, block.contentFrom, block.contentTo, `${escapeListItemContent(before)}\n\\item ${escapeListItemContent(after)}`), focusIndex: index + 1};
  }
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const safeBefore = block.kind === 'heading' && endsWithActiveComment(before) ? `${before}${newline}` : before;
  const left = block.kind === 'heading' ? `${source.slice(block.from, block.contentFrom)}${safeBefore}}` : before;
  const emptyAt = !after ? block.from + left.length + 2 : block.kind === 'paragraph' && !before ? block.from : undefined;
  return {
    source: replaceVisualRange(source, block.from, block.to, `${left}\n\n${after}`),
    focusIndex: before || after || block.kind === 'heading' ? index + 1 : index,
    ...(emptyAt !== undefined ? {emptyAt} : {})
  };
}
/** Backspace at a block boundary joins prose or neighboring items in the same list. */
export function mergeVisualBlocks(source: string, previous: VisualBlock, current: VisualBlock): string | null {
  const sameList = previous.kind === 'item' && current.kind === 'item' && previous.listFrom === current.listFrom;
  const prose = previous.kind === 'paragraph' && current.kind === 'paragraph' && previous.container === current.container;
  if (!sameList && !prose) return null;
  // Do not cross comments, commands or wrapper boundaries between paragraphs.
  const gap = source.slice(previous.to, current.from);
  if (prose && gap.trim()) return null;
  const before = source.slice(previous.contentFrom, previous.contentTo);
  const after = source.slice(current.contentFrom, current.contentTo);
  let joinSpace = '';
  if (prose && previous.to < current.from) {
    const trailingBeforeBreak = /^[ \t]+/.exec(gap)?.[0] ?? '';
    if (trailingBeforeBreak) {
      joinSpace = trailingBeforeBreak;
    } else {
      const leadingBeforeCurrent = /[ \t]+$/.exec(gap)?.[0] ?? '';
      if (leadingBeforeCurrent) {
        const prevLineStart = source.lastIndexOf('\n', previous.from - 1) + 1;
        const prevIndent = /^[ \t]*/.exec(source.slice(prevLineStart, previous.from))![0];
        joinSpace = leadingBeforeCurrent.startsWith(prevIndent)
          ? leadingBeforeCurrent.slice(prevIndent.length)
          : leadingBeforeCurrent;
      }
    }
  }
  return replaceVisualRange(source, previous.contentFrom, current.contentTo, before + joinSpace + after);
}
