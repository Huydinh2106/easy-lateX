import { describe, expect, it } from 'vitest';
import { parseVisualDocument, parseDocumentDetails } from '../src/parser/visualDocument';
import { setVisualList, setVisualStyle, splitVisualBlock, mergeVisualBlocks } from '../src/parser/visualEdits';

describe('visual structure edits', () => {
  it('keeps unnumbered headings unnumbered', () => {
    const source = '\\section*{A title}';
    expect(setVisualStyle(source, parseVisualDocument(source).blocks[0]!, 'subsection')).toBe('\\subsection*{A title}');
  });
  it('toggles a list off while preserving inline markup and neighboring source', () => {
    const source = '\\begin{itemize}\n\\item First \\textbf{item}\n\\item Second\n\\end{itemize}\n\nAfter.';
    const block = parseVisualDocument(source).blocks[0]!;
    expect(setVisualList(source, block, 'itemize')).toBe('First \\textbf{item}\n\nSecond\n\nAfter.');
  });
  it('does not mistake an item command inside a macro argument for another item', () => {
    const source = '\\begin{itemize}\n\\item \\custom{\\item literal}\n\\item Real\n\\end{itemize}';
    expect(parseVisualDocument(source).blocks).toHaveLength(2);
  });
  it('exits a single empty list without leaving an invalid empty environment', () => {
    const source = '\\begin{itemize}\n\\item \n\\end{itemize}';
    const result = splitVisualBlock(source, parseVisualDocument(source).blocks, 0, '', '');
    expect(result?.source).not.toContain('itemize');
    expect(result?.emptyAt).toBeDefined();
  });
  it('joins prose without crossing protected environment boundaries', () => {
    const source = 'First.\n\nSecond.';
    const [first, second] = parseVisualDocument(source).blocks;
    expect(mergeVisualBlocks(source, first!, second!)).toBe('First.Second.');
    const wrapped = 'First.\n\n\\begin{quote}Second.\\end{quote}';
    const blocks = parseVisualDocument(wrapped).blocks;
    expect(mergeVisualBlocks(wrapped, blocks[0]!, blocks[1]!)).toBeNull();
  });
  it('parses document metadata without reading comments or macro bodies, including whitespace and optional short titles', () => {
    const source = '% \\title{Comment}\n\\newcommand{\\foo}{\\title{Hidden}}\n\\title {Actual title}\n\\author[Short]{Real Author}\n\\begin{document}\\title{Body}\\end{document}';
    expect(parseDocumentDetails(source).map(detail => [detail.name, detail.content])).toEqual([
      ['title', 'Actual title'],
      ['author', 'Real Author']
    ]);
  });
  it('keeps closing braces outside trailing comments when converting a paragraph to a heading', () => {
    const source = '\\documentclass{article}\n\\begin{document}\nHello % trailing comment\n\\end{document}';
    const next = setVisualStyle(source, parseVisualDocument(source).blocks[0]!, 'section');
    expect(next).not.toMatch(/%[^\n]*\}/);
    const reparsed = parseVisualDocument(next);
    expect(reparsed.complete).toBe(true);
    expect(reparsed.blocks[0]?.kind).toBe('heading');
  });
  it('creates an editable empty slot above a paragraph when splitting at its start', () => {
    const source = 'Hello world.';
    const result = splitVisualBlock(source, parseVisualDocument(source).blocks, 0, '', 'Hello world.');
    expect(result?.emptyAt).toBe(0);
    expect(result?.focusIndex).toBe(1);
    expect(result?.source).toBe('\n\nHello world.');
  });
  it('guards leading brackets when creating or splitting list items and preserves spaces when merging split paragraphs', () => {
    const bracketPara = '[Note] hello';
    expect(setVisualList(bracketPara, parseVisualDocument(bracketPara).blocks[0]!, 'itemize')).toBe('\\begin{itemize}\n\\item {[}Note] hello\n\\end{itemize}');
    const list = '\\begin{itemize}\n\\item One [two]\n\\end{itemize}';
    expect(splitVisualBlock(list, parseVisualDocument(list).blocks, 0, 'One ', '[two]')?.source).toBe('\\begin{itemize}\n\\item One \n\\item {[}two]\n\\end{itemize}');

    const splitSpace = 'Inside\n\n one.';
    const splitBlocks = parseVisualDocument(splitSpace).blocks;
    expect(mergeVisualBlocks(splitSpace, splitBlocks[0]!, splitBlocks[1]!)).toBe('Inside one.');

    const indented = '  First.\n\n  Second.';
    const indentedBlocks = parseVisualDocument(indented).blocks;
    expect(mergeVisualBlocks(indented, indentedBlocks[0]!, indentedBlocks[1]!)).toBe('  First.Second.');
  });
});
