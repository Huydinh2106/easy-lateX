// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopApi } from '@easy-latex/shared-types';
import { DocumentEditor } from '../src/renderer/features/editor/DocumentEditor';
import { VisualMediaPreview } from '../src/renderer/features/editor/visual/VisualMediaPreview';
import { createVisualMedia, resolveVisualImage, visualGraphicWidth } from '../src/renderer/features/editor/visual/visualMedia';

const imageUrl = 'data:image/png;base64,AQID';
const diagramUrl = 'data:image/png;base64,BAUG';
const diagram = '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}';
const overlay = '\\begin{tikzpicture}[overlay,remember picture]\\draw (current page.north west) rectangle (current page.south east);\\end{tikzpicture}';
const readImage = vi.fn<DesktopApi['visual']['readImage']>();
const previewTikz = vi.fn<DesktopApi['visual']['previewTikz']>();
const renderTikzImage = vi.hoisted(() => vi.fn());

vi.mock('../src/renderer/features/editor/visual/visualTikzImage', () => ({renderTikzImage}));
Object.defineProperty(Range.prototype, 'getClientRects', {configurable: true, value: () => []});

beforeEach(() => {
  readImage.mockReset().mockResolvedValue(imageUrl);
  previewTikz.mockReset().mockResolvedValue(Uint8Array.of(1, 2, 3));
  renderTikzImage.mockReset().mockResolvedValue(diagramUrl);
  vi.stubGlobal('desktop', {visual: {readImage, previewTikz}});
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function documentSource(preamble: string, body: string) {
  return [preamble, '\\begin{document}', body, '\\end{document}'].join('\n');
}

describe('Visual media in project documents', () => {
  const articleImage = '\\includegraphics[width=3cm]{assets/plot.png}';
  const coverImage = '\\includegraphics[width=.2\\linewidth]{figures/logo}';
  const bookImage = '\\includegraphics{đồ thị}';
  const cases = [
    {
      name: 'article with a PNG in editable prose',
      preamble: '\\documentclass{article}\n\\usepackage{graphicx}',
      text: 'Results before the plot',
      body: 'Results before the plot ' + articleImage + '.',
      asset: 'assets/plot.png',
      alt: 'plot.png',
      width: '3cm'
    },
    {
      name: 'report with an extensionless JPEG and TikZ page overlay',
      preamble: '\\documentclass[a4paper]{report}\n\\usepackage{tikz}',
      text: 'Đề tài tốt nghiệp',
      body: ['\\begin{center}', overlay, coverImage + ' Đề tài tốt nghiệp.', '\\end{center}'].join('\n'),
      asset: 'figures/logo.jpg',
      alt: 'logo',
      width: '20%',
      tikz: overlay
    },
    {
      name: 'book with a Unicode figure from an included chapter',
      preamble: '\\documentclass{book}\n\\usepackage{graphicx}\n\\graphicspath{{unused/}{figures/}}',
      text: 'Nội dung chương',
      body: ['Nội dung chương.', '', '\\begin{figure}', '\\centering', bookImage,
        '\\caption{Kết quả thử nghiệm}', '\\end{figure}', '', diagram].join('\n'),
      asset: 'figures/đồ thị.png',
      alt: 'đồ thị',
      chapter: 'chapters/results.tex',
      tikz: diagram,
      caption: 'Kết quả thử nghiệm'
    }
  ];

  it.each(cases)('shows and preserves media in $name', async entry => {
    const root = 'main.tex';
    const rootSource = documentSource(entry.preamble, entry.chapter ? '\\input{chapters/results}\\clearpage' : entry.body);
    const activeFile = entry.chapter ?? root;
    const activeSource = entry.chapter ? entry.body : rootSource;
    const sources = new Map([[root, rootSource], [activeFile, activeSource]]);
    const onChange = vi.fn();
    render(<DocumentEditor value={activeSource} path={activeFile} diagnostics={[]} visualRoot={root} visualSources={sources}
      projectFiles={[root, activeFile, entry.asset]} visualMediaWorkspace="/paper" onSave={vi.fn()} onChange={onChange}/>);
    expect(readImage).not.toHaveBeenCalled();
    expect(previewTikz).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('switch', {name: 'Visual mode'}));
    const image = await screen.findByRole('img', {name: entry.alt});
    expect(image).toHaveAttribute('src', imageUrl);
    expect(readImage).toHaveBeenCalledExactlyOnceWith('/paper', entry.asset);
    if (entry.width) expect(image.style.width).toBe(entry.width);
    if (entry.caption) expect(screen.getByText(entry.caption)).toBeVisible();
    if (entry.tikz) {
      const preview = await screen.findByRole('img', {name: 'TikZ diagram'});
      expect(preview).toHaveAttribute('src', diagramUrl);
      expect(Boolean(preview.closest('[data-page-overlay]'))).toBe(entry.tikz === overlay);
      expect(previewTikz).toHaveBeenCalledExactlyOnceWith({
        workspacePath: '/paper', engine: 'pdflatex', preamble: entry.preamble + '\n', source: entry.tikz
      });
    }

    expect(onChange).not.toHaveBeenCalled();
    const host = screen.getAllByRole('textbox', {name: /^Paragraph /}).find(item => item.textContent?.includes(entry.text))!;
    expect(host).toHaveAttribute('contenteditable', 'true');
    fireEvent.focus(host);
    const words = [...host.querySelectorAll('[data-original]')].find(node => node.textContent?.includes(entry.text))!;
    words.textContent = words.textContent!.replace(entry.text, 'Revised text');
    fireEvent.input(host);
    expect(onChange).toHaveBeenLastCalledWith(activeSource.replace(entry.text, 'Revised text'));
  });

  it('keeps prose editable when both media previews fail', async () => {
    const missing = '\\includegraphics{missing.png}';
    const source = documentSource('\\documentclass{article}', 'Editable ' + missing + '.\n\n' + diagram);
    const onChange = vi.fn();
    previewTikz.mockRejectedValueOnce(new Error('Compiler unavailable'));
    render(<DocumentEditor path="main.tex" value={source} diagnostics={[]} projectFiles={['main.tex']}
      visualMediaWorkspace="/paper" onSave={vi.fn()} onChange={onChange}/>);

    fireEvent.click(screen.getByRole('switch', {name: 'Visual mode'}));
    expect(await screen.findByText('Image unavailable')).toBeVisible();
    const unavailable = await screen.findByText('Preview unavailable');
    const fallback = within(unavailable.closest<HTMLElement>('.visual-fallback')!);
    expect(fallback.getByText('TikZ diagram')).toBeVisible();
    expect(fallback.getByRole('button', {name: 'Code'})).toBeVisible();
    expect(readImage).not.toHaveBeenCalled();
    const paragraph = screen.getByRole('textbox', {name: /^Paragraph /});
    paragraph.append(document.createTextNode(' Still editable.'));
    fireEvent.input(paragraph);
    expect(onChange).toHaveBeenLastCalledWith(source.replace(missing + '.', missing + '. Still editable.'));
  });

  it('ignores a pending preview from the previous project', async () => {
    let completeFirst!: (url: string) => void;
    const first = {image: vi.fn(), diagram: vi.fn(() => new Promise<string>(resolve => { completeFirst = resolve; }))};
    const next = {image: vi.fn(), diagram: vi.fn().mockResolvedValue(diagramUrl)};
    const item = {kind: 'tikz' as const, source: diagram};
    const view = render(<VisualMediaPreview item={item} context={first} sourcePath="main.tex" enabled={false}/>);
    expect(first.diagram).not.toHaveBeenCalled();
    view.rerender(<VisualMediaPreview item={item} context={first} sourcePath="main.tex" enabled/>);
    expect(first.diagram).toHaveBeenCalledOnce();

    view.rerender(<VisualMediaPreview item={item} context={next} sourcePath="main.tex" enabled/>);
    expect(await screen.findByRole('img', {name: 'TikZ diagram'})).toHaveAttribute('src', diagramUrl);
    await act(async () => { completeFirst(imageUrl); });
    expect(screen.getByRole('img', {name: 'TikZ diagram'})).toHaveAttribute('src', diagramUrl);
  });
});

describe('Visual image lookup and retry', () => {
  const files = new Set(['figures/logo.jpeg', 'figures/schematic.webp', 'chapters/chart.png', 'figures/vector.pdf']);

  it.each([
    ['figures/logo', 'main.tex', 'figures/logo.jpeg'],
    ['chart.png', 'chapters/results.tex', 'chapters/chart.png'],
    ['../figures/logo', 'chapters/results.tex', 'figures/logo.jpeg'],
    ['schematic', 'main.tex', 'figures/schematic.webp'],
    ['figures/vector.pdf', 'main.tex', undefined],
    ['../../figures/logo', 'chapters/results.tex', undefined],
    ['https://example.test/logo.png', 'main.tex', undefined]
  ])('resolves %s relative to %s', (name, source, expected) => {
    expect(resolveVisualImage(name!, source!, files, ['figures/'])).toBe(expected);
  });

  it('retries failed loads and shares an in-flight request for the same asset', async () => {
    const context = createVisualMedia([...files], {
      workspacePath: '/paper', engine: 'pdflatex', preamble: '\\graphicspath{{figures/}}'
    });
    readImage.mockRejectedValueOnce(new Error('Image temporarily unavailable'));
    await expect(context.image('logo', 'main.tex')).rejects.toThrow('temporarily unavailable');
    await expect(Promise.all([
      context.image('logo', 'main.tex'),
      context.image('figures/logo.jpeg', 'chapters/results.tex')
    ])).resolves.toEqual([imageUrl, imageUrl]);
    expect(readImage.mock.calls).toEqual([['/paper', 'figures/logo.jpeg'], ['/paper', 'figures/logo.jpeg']]);
  });

  it('uses the active graphics path when a later path is commented out', async () => {
    const context = createVisualMedia([...files], {
      workspacePath: '/paper', engine: 'pdflatex',
      preamble: '\\graphicspath{{figures/}}\n% \\graphicspath{{obsolete/}}'
    });
    await expect(context.image('logo', 'main.tex')).resolves.toBe(imageUrl);
  });

  it.each([
    ['\\linewidth', '100%'],
    ['0.4\\textwidth', '40%'],
    ['25mm', '25mm'],
    ['\\customwidth', undefined]
  ])('maps a LaTeX image width of %s', (width, expected) => {
    expect(visualGraphicWidth(width)).toBe(expected);
  });
});
