import { describe, expect, it } from 'vitest';
import { readArticleLayout } from '../src/renderer/features/editor/visual/articleLayout';
import { canEditVisualRange, composeVisualProject, editVisualProject, sourceAtVisualOffset, visualOffsetForSource } from '../src/renderer/features/editor/visual/projectDocument';

const root = String.raw`\documentclass[11pt,a4paper]{article}
\usepackage[margin=2.3cm]{geometry}
\setlength{\parindent}{0pt}
\setlength{\parskip}{0.55em}
\begin{document}
Start.

\input{sections/first}
\include{second}

End.
\end{document}`;

describe('article layout', () => {
  it('estimates A4 geometry and reads the effective margins from the TeX report', () => {
    const estimate = readArticleLayout(root)!;
    expect(estimate.width * 25.4 / 96).toBeCloseTo(210);
    expect((estimate.width - estimate.left - estimate.right) * 25.4 / 96).toBeCloseTo(164);
    expect(estimate.indent).toBe(0);
    expect(estimate.paragraphGap).toBeCloseTo(estimate.font * 0.55);
    const log = '*geometry* verbose mode - [ preamble ] result:\n* h-part:(L,W,R)=(72.27pt, 450pt, 75.23pt)\n* v-part:(T,H,B)=(65pt, 715pt, 65pt)\n* \\paperwidth=597.5pt\n* \\paperheight=845pt';
    const measured = readArticleLayout(root, log)!;
    expect(measured.geometryFromLog).toBe(true);
    expect(measured.left).toBeCloseTo(96);
    expect(readArticleLayout(root.replace('a4paper', 'a4paper,twocolumn'))).toBeNull();
  });

});

describe('one visual document across TeX files', () => {
  it('expands nested files in source order and maps an edit to the original accented location', () => {
    const sources = new Map([
      ['main.tex', root], ['sections/first.tex', '\\section{Giới thiệu}\n\nTiếng Việt.\n\n\\input{nested}'],
      ['sections/nested.tex', 'Nested.'], ['second.tex', 'Second.']
    ]);
    const document = composeVisualProject('main.tex', sources)!;
    const offset = document.text.indexOf('Việt');
    expect(document.text).toMatch(/Start\.[\s\S]*Tiếng Việt\.[\s\S]*Nested\.[\s\S]*\\clearpage[\s\S]*Second\.[\s\S]*End\./);
    expect(sourceAtVisualOffset(document, offset)).toEqual({path: 'sections/first.tex', line: 3, column: 7});
    expect(visualOffsetForSource(document, {path: 'sections/first.tex', line: 3, column: 7})).toBe(offset);
    expect(editVisualProject(document, document.text.replace('Tiếng Việt.', 'Tiếng Việt mới.'), 'sections/first.tex')).toBe('\\section{Giới thiệu}\n\nTiếng Việt mới.\n\n\\input{nested}');
    expect(editVisualProject(document, document.text.replace('Tiếng Việt.', 'Tiếng Việt mới.'), 'main.tex')).toBeNull();
    expect(canEditVisualRange(document, offset, document.text.indexOf('End.'), 'sections/first.tex')).toBe(false);
  });

  it('keeps cyclic includes as links and disallows edits to repeated file expansions', () => {
    const source = root.replace('\\include{second}', '\\input{sections/first}');
    const document = composeVisualProject('main.tex', new Map([['main.tex', source], ['sections/first.tex', 'Repeated.\n\n\\input{main}']]))!;
    expect(document.text.match(/Repeated\./g)).toHaveLength(2);
    expect(document.text).toContain('\\input{main}');
    expect(editVisualProject(document, document.text.replace('Repeated.', 'Changed.'), 'sections/first.tex')).toBeNull();
  });

  it('preserves the insertion location of an included file after deleting all its text', () => {
    const files = new Map([['main.tex', root], ['sections/first.tex', 'Only paragraph.']]);
    const original = composeVisualProject('main.tex', files)!;
    const blank = composeVisualProject('main.tex', new Map(files).set('sections/first.tex', ''))!;
    expect(editVisualProject(original, blank.text, 'sections/first.tex')).toBe('');
    expect(editVisualProject(blank, original.text, 'sections/first.tex')).toBe('Only paragraph.');
  });

  it('expands included fragments with commented preamble commands and single-newline includes, and ignores commented layout switches', () => {
    const singleLineRoot = '\\documentclass[a4paper]{article}\n\\begin{document}\n% \\twocolumn\nIntro line.\n\\input{chapter1}\n\\end{document}';
    const fragment = '% \\usepackage{amsmath}\n\\section{Chapter 1}\nBody text.';
    const projected = composeVisualProject('main.tex', new Map([['main.tex', singleLineRoot], ['chapter1.tex', fragment]]))!;
    expect(projected.text).toContain('Body text.');
    expect(readArticleLayout(singleLineRoot)).not.toBeNull();
  });
});
