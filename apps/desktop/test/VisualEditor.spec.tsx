// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRef, useRef, useState } from 'react';
import { VisualEditor, type VisualEditorHandle } from '../src/renderer/features/editor/visual/VisualEditor';
import { DocumentEditor, type DocumentEditorHandle } from '../src/renderer/features/editor/DocumentEditor';
import { FileOutline } from '../src/renderer/features/project/FileOutline';
import { useDocumentOutline } from '../src/renderer/hooks/useDocumentOutline';
import { readArticleLayout } from '../src/renderer/features/editor/visual/articleLayout';
import { inlineSourceOffset, renderInline, serializeInline } from '../src/renderer/features/editor/visual/inlineDom';
import { isVisualFormula } from '../src/renderer/features/editor/visual/mathPreview';
import { parseVisualDocument } from '@easy-latex/latex';

// JSDOM does not implement the range measurement CodeMirror uses when switching modes.
Object.defineProperty(Range.prototype, 'getClientRects', {configurable: true, value: () => []});

vi.mock('mathlive', () => {
  class MathfieldElement extends HTMLElement {
    value = '';
    errors: unknown[] = [];
    setValue(value: string) {this.value = value;}
  }
  customElements.define('math-field', MathfieldElement);
  return {MathfieldElement};
});

const source = String.raw`\documentclass{article}
\newcommand{\myMacro}{Leave me alone}
\begin{document}
\section{Introduction}
An editable \textbf{paragraph} with $x^2$ and \cite{key}.

Second paragraph.
\end{document}
% Tail preserved`;
const save = vi.fn(), code = vi.fn();
function Harness({initial = source, readOnly = false}: {initial?: string; readOnly?: boolean}) {
  const [value, setValue] = useState(initial);
  return <><VisualEditor path="main.tex" value={value} onChange={setValue} onSave={save} onOpenCode={code} readOnly={readOnly}/><textarea aria-label="Buffer" value={value} readOnly/></>;
}
afterEach(() => {cleanup(); vi.clearAllMocks();});
function typeText(host: HTMLElement, text: string) {fireEvent.focus(host); host.textContent = text; fireEvent.input(host);}
function selectText(host: HTMLElement) {const range = document.createRange(); range.selectNodeContents(host); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); void act(() => document.dispatchEvent(new Event('selectionchange')));}
async function enterFormula(dialog: HTMLElement, value: string) {
  const field = await waitFor(() => {
    const input = dialog.querySelector<HTMLElement & {value: string}>('math-field');
    expect(input).toBeInTheDocument();
    return input!;
  });
  field.value = value;
  fireEvent.input(field);
  return field;
}

describe('Visual mode source safety and editing', () => {
  it('shows formatting actions and the mode switch in the Visual header, with the filename in Code mode', () => {
    const titledSource = source.replace('\\begin{document}', '\\title{Example}\n\\begin{document}\n\\maketitle');
    render(<DocumentEditor value={titledSource} path="main.tex" diagnostics={[]} visualRoot="main.tex"
      visualSources={new Map([['main.tex', titledSource]])} onChange={vi.fn()} onSave={save}/>);
    const toggle = screen.getByRole('switch', {name: 'Visual mode'});
    expect(toggle.querySelector('svg')).toBeNull();
    expect(toggle).toHaveTextContent('CodeVisual');
    const header = within(toggle.closest<HTMLElement>('.document-mode-bar')!);
    expect(header.queryByRole('toolbar')).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(header.queryByText('Document')).not.toBeInTheDocument();
    const toolbar = within(header.getByRole('toolbar', {name: 'Document formatting'}));
    for (const name of ['Undo', 'Redo', 'Bold', 'Italic', 'Underline', 'Bulleted list', 'Numbered list', 'Formula']) {
      expect(toolbar.getByRole('button', {name})).toBeVisible();
    }
    expect(toolbar.getByRole('combobox', {name: 'Text style'})).toBeVisible();
    expect(toolbar.queryByLabelText('More formatting')).not.toBeInTheDocument();
    expect(toolbar.queryByRole('button', {name: /^(Text|Document details)$/})).not.toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Edit details'})).toBeVisible();

    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(header.getByText('main.tex')).toBeVisible();
    expect(header.queryByRole('toolbar')).not.toBeInTheDocument();
  });
  it('does not modify source by opening, switching modes or focusing text', () => {
    const change = vi.fn();
    render(<DocumentEditor value={source} path="main.tex" diagnostics={[]} onChange={change} onSave={save}/>);
    const toggle = screen.getByRole('switch', {name: 'Visual mode'});
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    fireEvent.focus(screen.getByRole('textbox', {name: 'Paragraph 2'}));
    fireEvent.click(toggle); fireEvent.click(toggle);
    expect(change).not.toHaveBeenCalled();
  });
  it('edits only the selected paragraph and escapes typed LaTeX characters', () => {
    render(<Harness/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    typeText(host, 'Tiếng Việt: 100% & $5.');
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', 'Tiếng Việt: 100\\% \\& \\$5.'));
  });
  it('retains opaque inline math, citations and original formatting after adjacent text changes', () => {
    render(<Harness/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 2'});
    fireEvent.focus(host);
    host.append(document.createTextNode(' New & safe.')); fireEvent.input(host);
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('\\cite{key}.', '\\cite{key}. New \\& safe.'));
  });
  it('deduplicates synchronous browser input notifications for the same change', () => {
    render(<Harness/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    void act(() => {
      host.textContent = 'A much longer paragraph.';
      host.dispatchEvent(new Event('input', {bubbles: true}));
      host.dispatchEvent(new Event('input', {bubbles: true}));
    });
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', 'A much longer paragraph.'));
  });
  it('waits for Vietnamese IME composition to finish before updating the buffer', () => {
    render(<Harness/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    fireEvent.compositionStart(host); host.textContent = 'Tiếng Việt'; fireEvent.input(host);
    expect(screen.getByLabelText('Buffer')).toHaveValue(source);
    fireEvent.compositionEnd(host);
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', 'Tiếng Việt'));
  });
  it('supports undo/redo and save shortcuts from the visual editor', () => {
    render(<Harness/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    typeText(host, 'Changed');
    fireEvent.keyDown(host, {key: 'z', ctrlKey: true}); expect(screen.getByLabelText('Buffer')).toHaveValue(source);
    fireEvent.click(screen.getByRole('button', {name: 'Redo'})); expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', 'Changed'));
    fireEvent.keyDown(host, {key: 's', metaKey: true}); expect(save).toHaveBeenCalledOnce();
  });
  it('formats selected text and converts a paragraph to a heading and a list', () => {
    render(<Harness/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'}); fireEvent.focus(host); selectText(host);
    fireEvent.click(screen.getByRole('button', {name: 'Bold'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', '\\textbf{Second paragraph.}'));
    fireEvent.change(screen.getByLabelText('Text style'), {target: {value: 'subsection'}});
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', '\\subsection{\\textbf{Second paragraph.}}'));
    fireEvent.click(screen.getByRole('button', {name: 'Bulleted list'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', '\\begin{itemize}\n\\item \\textbf{Second paragraph.}\n\\end{itemize}'));
  });
  it('commits native browser formatting only once when execCommand emits an input event', () => {
    render(<Harness/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'}); fireEvent.focus(host); selectText(host);
    Object.defineProperty(document, 'execCommand', {configurable: true, value: () => {
      const mark = document.createElement('b'); mark.textContent = host.textContent;
      host.replaceChildren(mark); host.dispatchEvent(new Event('input', {bubbles: true})); return true;
    }});
    try {fireEvent.click(screen.getByRole('button', {name: 'Bold'}));
      expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', '\\textbf{Second paragraph.}'));
    } finally {Reflect.deleteProperty(document, 'execCommand');}
  });
  it('keeps a cleared paragraph ready for new text', () => {
    render(<Harness/>);
    typeText(screen.getByRole('textbox', {name: 'Paragraph 3'}), '');
    const empty = screen.getByRole('textbox', {name: 'Paragraph 3'});
    expect(empty).toBeEmptyDOMElement(); typeText(empty, 'Replacement');
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', 'Replacement'));
  });
  it('edits title metadata without rewriting document setup or escaping unchanged formatting', () => {
    const text = '\\documentclass{article}\n\\title{Old \\textbf{title}}\n\\author{A Name}\n\\begin{document}\n\\maketitle\nBody.\n\\end{document}';
    render(<Harness initial={text}/>);
    fireEvent.click(screen.getByRole('button', {name: 'Edit details'}));
    fireEvent.change(screen.getByLabelText('Author'), {target: {value: 'Huy & team'}});
    fireEvent.click(screen.getByRole('button', {name: 'Apply changes'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(text.replace('A Name', 'Huy \\& team'));
  });
  it('preserves visual undo when switching to Code and back', () => {
    function Editor() {const [value, setValue] = useState(source); return <DocumentEditor value={value} path="main.tex" diagnostics={[]} onChange={setValue} onSave={save}/>;}
    render(<Editor/>);
    const toggle = screen.getByRole('switch', {name: 'Visual mode'}); fireEvent.click(toggle);
    typeText(screen.getByRole('textbox', {name: 'Paragraph 3'}), 'Changed');
    fireEvent.click(toggle); fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByRole('textbox', {name: 'Paragraph 3'})).toHaveTextContent('Second paragraph.');
  });
  it('moves a section with its nested content and undoes the exact change', () => {
    const first = '\\section{First}\nFirst text.\n\n\\subsection{Nested}\nNested text.';
    const second = '\\section{Second}\nSecond text.';
    const {container} = render(<Harness initial={`${first}\n\n${second}`}/>);
    const numbering = () => [...container.querySelectorAll('.visual-heading-number')].map(node => node.textContent);
    expect(numbering()).toEqual(['1', '1.1', '2']);
    expect(screen.getByRole('textbox', {name: 'Paragraph 2'})).toBeVisible();
    fireEvent.keyDown(screen.getByRole('button', {name: 'Move section 1'}), {key: 'ArrowDown'});
    expect(screen.getByLabelText('Buffer')).toHaveValue(`${second}\n\n${first}`);
    expect(numbering()).toEqual(['1', '2', '2.1']);
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(`${first}\n\n${second}`);
    expect(numbering()).toEqual(['1', '1.1', '2']);
  });
  it('opens sections by default and lets readers collapse them on the same canvas', () => {
    const initial = String.raw`\documentclass{article}
\begin{document}
\section{First}
Opening text.
\subsection{Nested}
Nested text.

\clearpage
\section{Second}
Closing text.
\section{Empty}
\end{document}`;
    const change = vi.fn();
    const editor = createRef<VisualEditorHandle>();
    render(<VisualEditor ref={editor} value={initial} path="main.tex" layout={readArticleLayout(initial)}
      onChange={change} onSave={save} onOpenCode={code}/>);
    const article = screen.getByRole('article');
    const fields = within(article).getAllByRole('textbox');
    expect(fields.map(field => field.textContent)).toEqual(['First', 'Opening text.', 'Nested', 'Nested text.', 'Second', 'Closing text.', 'Empty']);
    expect(fields.every(field => field.closest('.visual-block')?.parentElement === article)).toBe(true);
    expect([...article.querySelectorAll('.visual-heading-number')].map(number => number.textContent)).toEqual(['1', '1.1', '2', '3']);
    expect(screen.getByText('Page break')).not.toBeVisible();

    const first = within(fields[0]!.closest<HTMLElement>('.visual-block')!);
    const nested = within(fields[2]!.closest<HTMLElement>('.visual-block')!);
    const empty = within(fields[6]!.closest<HTMLElement>('.visual-block')!);
    const firstToggle = first.getByRole('button', {name: 'Collapse section'});
    const nestedToggle = nested.getByRole('button', {name: 'Collapse section'});
    expect(firstToggle).toHaveAttribute('aria-expanded', 'true');
    expect(empty.queryByRole('button', {name: 'Collapse section'})).not.toBeInTheDocument();

    fireEvent.click(nestedToggle);
    fireEvent.click(firstToggle);
    expect(first.getByRole('button', {name: 'Expand section'})).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('textbox', {name: 'Paragraph 2'})).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', {name: 'Paragraph 7'})).toHaveTextContent('Closing text.');

    fireEvent.click(firstToggle);
    expect(screen.getByRole('textbox', {name: 'Paragraph 2'})).toBeVisible();
    expect(nestedToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('textbox', {name: 'Paragraph 4'})).not.toBeInTheDocument();
    fireEvent.click(firstToggle);

    act(() => editor.current?.jumpTo(6));
    expect(firstToggle).toHaveAttribute('aria-expanded', 'true');
    expect(nestedToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('textbox', {name: 'Paragraph 4'}).closest('.visual-block')).toHaveClass('visual-synctex-highlight');
    expect(change).not.toHaveBeenCalled();
  });
  it('keeps a heading numbered and its body visible while renaming it', () => {
    render(<Harness initial={'\\section{First}\nBody.\n\\section{Second}\nOther body.'}/>);
    typeText(screen.getByRole('textbox', {name: 'Heading 1'}), 'Renamed');
    expect(screen.getByRole('textbox', {name: 'Heading 1'})).toHaveAttribute('aria-description', 'Heading number 1');
    expect(screen.getByRole('textbox', {name: 'Paragraph 2'})).toBeVisible();
    expect(screen.getByLabelText('Buffer')).toHaveValue('\\section{Renamed}\nBody.\n\\section{Second}\nOther body.');
  });
  it('shows consecutive heading numbers across includes followed by page commands on the same line', () => {
    const root = String.raw`\documentclass{article}
\begin{document}
% \input{draft}
\setcounter{page}{1}\pagenumbering{arabic}
\section{First}
\input{chapters/method}\newpage\cleardoublepage
\section*{Acknowledgments}
\section{Last}
\end{document}`;
    const sources = new Map([['main.tex', root], ['chapters/method.tex', String.raw`\subsection{Method}`]]);
    const change = vi.fn();
    render(<DocumentEditor value={root} path="main.tex" diagnostics={[]} visualRoot="main.tex" visualSources={sources}
      onChange={change} onSave={save}/>);
    fireEvent.click(screen.getByRole('switch', {name: 'Visual mode'}));
    const headings = screen.getAllByRole('textbox', {name: /^Heading /});
    expect(headings.map(heading => heading.textContent)).toEqual(['First', 'Method', 'Acknowledgments', 'Last']);
    expect(headings.map(heading => heading.getAttribute('aria-description'))).toEqual(['Heading number 1', 'Heading number 1.1', null, 'Heading number 2']);
    expect(screen.queryByText('Included file')).not.toBeInTheDocument();
    expect(screen.getByText('Comment')).not.toBeVisible();
    expect(screen.getAllByText('Document settings').every(element => element.closest('[hidden]'))).toBe(true);
    typeText(headings[0]!, 'Revised');
    expect(change).toHaveBeenCalledWith(root.replace('{First}', '{Revised}'));
  });
  it('switches from a file outline to the complete project and navigates to a repeated include in Visual', async () => {
    const appendix = '\\chapter*{Appendix}\n\\section{Install}';
    const root = 'main.tex';
    const path = 'chapters/appendix.tex';
    const sources = new Map([
      [root, '\\documentclass{book}\n\\begin{document}\n\\chapter{Introduction}\n\\input{chapters/first}\n\\include{chapters/second}\n\\appendix\n\\input{chapters/appendix}\n\\end{document}'],
      ['chapters/first.tex', '\\chapter{First chapter}\n\\input{details}'],
      ['chapters/second.tex', '\\chapter{Second chapter}\n\\input{details}'],
      ['chapters/details.tex', '\\section{Details}\nSome text.'],
      [path, appendix]
    ]);
    function Editor() {
      const editor = useRef<DocumentEditorHandle>(null);
      const outline = useDocumentOutline(root, path, appendix);
      return <>
        <FileOutline filePath={path} projectRoot={outline.projectRoot} items={outline.items} activeVisualOffset={outline.activeVisualOffset}
          height={260} onHeightChange={vi.fn()} onSelect={item => editor.current?.jumpToOutline(item)}/>
        <DocumentEditor ref={editor} path={path} value={appendix} diagnostics={[]} visualRoot={root} visualSources={sources}
          onProjectOutlineChange={outline.setProject} onVisualOutlineOffsetChange={outline.setVisualOffset} onChange={vi.fn()} onSave={save}/>
      </>;
    }
    render(<Editor/>);
    const fileTree = screen.getByRole('tree', {name: 'Outline of chapters/appendix.tex'});
    expect(within(fileTree).getAllByRole('treeitem')).toHaveLength(2);

    const toggle = screen.getByRole('switch', {name: 'Visual mode'});
    fireEvent.click(toggle);
    const projectTree = await screen.findByRole('tree', {name: 'Project outline of main.tex'});
    expect(within(projectTree).getAllByRole('treeitem').map(row => row.querySelector('.outline-item span')?.textContent))
      .toEqual(['Introduction', 'First chapter', 'Details', 'Second chapter', 'Details', 'Appendix', 'Install']);

    const canvas = screen.getByRole('article', {name: 'Visual editor for main.tex'});
    const title = (name: string, index = 0) => within(canvas).getAllByRole('textbox', {name: /^Heading /})
      .filter(field => field.textContent === name)[index]!;
    await waitFor(() => expect(title('Appendix').closest('.visual-block')).toHaveClass('visual-synctex-highlight'));
    fireEvent.click(within(title('Second chapter').closest<HTMLElement>('.visual-block')!).getByRole('button', {name: 'Collapse section'}));

    const secondDetails = within(projectTree).getAllByRole('button', {name: 'Details, chapters/details.tex, line 1'})[1]!;
    fireEvent.click(secondDetails);
    expect(title('Details', 1).closest('.visual-block')).toHaveClass('visual-synctex-highlight');
    expect(secondDetails.closest('[role="treeitem"]')).toHaveClass('outline-row-selected');

    fireEvent.click(within(projectTree).getByRole('button', {name: 'Install, chapters/appendix.tex, line 2'}));
    await waitFor(() => expect(title('Install')).toHaveFocus());
    fireEvent.click(toggle);
    expect(await screen.findByRole('tree', {name: 'Outline of chapters/appendix.tex'})).toBeVisible();
  });
  it('opens and edits a TeX file that the current root does not include', () => {
    const change = vi.fn();
    render(<DocumentEditor value="Standalone draft." path="draft.tex" diagnostics={[]} visualRoot="main.tex"
      visualSources={new Map([['main.tex', source]])} onChange={change} onSave={save}/>);
    fireEvent.click(screen.getByRole('switch', {name: 'Visual mode'}));
    const paragraph = screen.getByRole('textbox', {name: 'Paragraph 1'});
    expect(paragraph).toHaveTextContent('Standalone draft.');
    typeText(paragraph, 'Revised draft.');
    expect(change).toHaveBeenCalledWith('Revised draft.');
  });
  it('focuses clicked text and table cells across source files without scrolling the canvas', async () => {
    const root = 'main.tex';
    const chapter = 'chapter.tex';
    const sources = new Map([
      [root, String.raw`\begin{document}
Opening paragraph.

\begin{tabular}{ll}
First cell & Second cell \\
\end{tabular}
\input{chapter}
\end{document}`],
      [chapter, 'Included paragraph.']
    ]);
    function Editor() {
      const [path, setPath] = useState(root);
      return <DocumentEditor path={path} value={sources.get(path)!} visualRoot={root} visualSources={sources}
        diagnostics={[]} onChange={vi.fn()} onSave={save} onOpenProjectFile={setPath}/>;
    }
    render(<Editor/>);
    fireEvent.click(screen.getByRole('switch', {name: 'Visual mode'}));
    const paragraphWith = (text: string) => screen.getAllByRole('textbox').find(field => field.textContent === text)!;
    await waitFor(() => expect(paragraphWith('Opening paragraph.')).toHaveFocus());

    const paragraph = paragraphWith('Included paragraph.');
    const cell = screen.getByRole('textbox', {name: 'Row 1, column 2'});
    for (const field of [paragraph, cell]) {
      const row = field.closest<HTMLElement>('.visual-block')!;
      row.scrollIntoView = vi.fn();
      expect(field).toHaveAttribute('contenteditable', 'false');
      fireEvent.pointerDown(field, {button: 0});
      await waitFor(() => expect(field).toHaveFocus());
      expect(field).toHaveAttribute('contenteditable', 'true');
      expect(row.scrollIntoView).not.toHaveBeenCalled();
      expect(row).not.toHaveClass('visual-synctex-highlight');
    }
  });
  it('shows the text inside font commands and retains it and hidden comments in source', () => {
    const source = String.raw`\large{\textbf{Lời cảm ơn}}` + '% source note\r\n' + String.raw`\label{thanks} Thank you.`;
    const host = document.createElement('div');
    renderInline(host, source);
    expect(host.querySelector('strong')).toHaveTextContent('Lời cảm ơn');
    expect(host.querySelectorAll('[hidden]')).toHaveLength(2);
    expect(serializeInline(host)).toBe(source);
  });
  it('edits only the text of a formatted cover while preserving LaTeX and the second cover', () => {
    const cover = [
      '\\begin{center}',
      '\\large{\\textbf{TÊN ĐỀ TÀI\\\\ALPHA CINEMA}}',
      '\\\\[2.6cm]',
      '\\normalsize{\\textbf{KHOÁ LUẬN TỐT NGHIỆP',
      '\t\\\\[2mm]',
      '\tNgành: Công nghệ thông tin}}',
      '\\end{center}'
    ].join('\r\n');
    const initial = `${cover}\r\n\r\n${cover}`;
    const change = vi.fn();
    function Editor({readOnly = false}: {readOnly?: boolean}) {
      const [value, setValue] = useState(initial);
      return <VisualEditor path="cover.tex" value={value} readOnly={readOnly} onSave={save} onOpenCode={code}
        onChange={next => {change(next); setValue(next);}}/>;
    }
    const {rerender} = render(<Editor readOnly/>);
    const title = screen.getAllByText('ALPHA CINEMA')[0]!;
    const titleField = title.closest<HTMLElement>('[data-visual-font-text]')!;
    expect(titleField).toHaveAttribute('contenteditable', 'false');
    rerender(<Editor/>);
    expect(titleField).toHaveAttribute('contenteditable', 'plaintext-only');
    expect(titleField.closest('[data-visual-font]')).toHaveAttribute('contenteditable', 'false');

    act(() => titleField.focus());
    fireEvent.keyDown(titleField, {key: 'a', ctrlKey: true});
    expect(window.getSelection()?.toString()).toBe('ALPHA CINEMA');
    fireEvent.paste(titleField, {clipboardData: {getData: () => 'Beta\nCinema & Co'}});
    const renamed = cover.replace('ALPHA CINEMA', 'Beta Cinema \\& Co');
    expect(change).toHaveBeenLastCalledWith(`${renamed}\r\n\r\n${cover}`);

    const thesis = screen.getAllByText('KHOÁ LUẬN TỐT NGHIỆP')[0]!;
    const thesisField = thesis.closest<HTMLElement>('[data-visual-font-text]')!;
    act(() => thesisField.focus());
    fireEvent.compositionStart(thesisField);
    thesis.textContent = 'ĐỒ ÁN TỐT NGHIỆP ';
    fireEvent.input(thesisField);
    expect(change).toHaveBeenCalledTimes(1);
    fireEvent.compositionEnd(thesisField);
    const edited = renamed.replace('KHOÁ LUẬN TỐT NGHIỆP', 'ĐỒ ÁN TỐT NGHIỆP');
    expect(change).toHaveBeenLastCalledWith(`${edited}\r\n\r\n${cover}`);
    expect(fireEvent.keyDown(thesisField, {key: 'Enter'})).toBe(false);
    expect(change).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(change).toHaveBeenLastCalledWith(`${renamed}\r\n\r\n${cover}`);
    const restored = screen.getAllByText('KHOÁ LUẬN TỐT NGHIỆP');
    expect(restored).toHaveLength(2);
    expect(restored[0]!.closest('[data-visual-font-text]')).toHaveFocus();
  });
  it('hides spacing commands in Visual and preserves them when the title text changes', () => {
    const line = '\\vfill \\hspace*{1em}\\textbf{HÀ NỘI - 2026} \\vspace{2cm}';
    const source = ['\\medskip \\vspace*{2cm}', '', line].join('\r\n');
    const {container} = render(<Harness initial={source}/>);
    const title = screen.getByText('HÀ NỘI - 2026');
    const paragraph = title.closest<HTMLElement>('[role="textbox"]')!;

    expect(title).toBeVisible();
    expect(container.querySelector('.visual-block-protected:not([hidden])')).toBeNull();
    expect(paragraph.querySelector('.visual-inline-token')).toBeNull();
    expect(serializeInline(paragraph)).toBe(line);
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace(/\r\n/g, '\n'));

    fireEvent.focus(paragraph);
    title.textContent = 'HÀ NỘI - 2027';
    fireEvent.input(paragraph);
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('2026', '2027').replace(/\r\n/g, '\n'));
  });
  it('shows inline images and a static TikZ block while preserving adjacent LaTeX', async () => {
    const picture = '\\begin{tikzpicture}\n\\draw (0,0) -- (1,1);\n\\end{tikzpicture}';
    const image = '\\includegraphics[width=.2\\linewidth]{figures/uet}';
    const source = 'Caption ' + image + '.\n\n' + picture;
    const png = 'data:image/png;base64,AQID';
    const media = {image: vi.fn().mockResolvedValue(png)};
    const change = vi.fn();
    render(<VisualEditor path="main.tex" media={media} value={source} onChange={change} onSave={save} onOpenCode={code}/>);
    expect(await screen.findByRole('img', {name: 'uet'})).toHaveAttribute('src', png);
    const diagram = within(screen.getByText('TikZ diagram').closest<HTMLElement>('.visual-fallback')!);
    expect(media.image).toHaveBeenCalledWith('figures/uet', 'main.tex');
    const paragraph = screen.getByRole('textbox', {name: 'Paragraph 1'});
    fireEvent.focus(paragraph);
    paragraph.append(document.createTextNode(' Revised.'));
    fireEvent.input(paragraph);
    expect(change).toHaveBeenCalledWith('Caption ' + image + '. Revised.\n\n' + picture);
    fireEvent.click(screen.getByText('TikZ diagram'));
    expect(code).toHaveBeenCalledTimes(1);
    expect(code).toHaveBeenLastCalledWith(3);
    fireEvent.click(diagram.getByRole('button', {name: 'Code'}));
    expect(code).toHaveBeenCalledTimes(2);
    expect(code).toHaveBeenLastCalledWith(3);
  });
  it('restores italic formatting for selected text in Visual', () => {
    render(<Harness/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    fireEvent.focus(host); selectText(host);
    fireEvent.click(screen.getByRole('button', {name: 'Italic'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', '\\textit{Second paragraph.}'));
  });
  it('deletes only the right-clicked paragraph and restores it with undo', () => {
    render(<Harness/>);
    fireEvent.contextMenu(screen.getByRole('textbox', {name: 'Paragraph 3'}));
    fireEvent.click(screen.getByRole('menuitem', {name: 'Delete paragraph'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', ''));
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(source);
  });
  it('removes an inline formula without removing its paragraph', () => {
    render(<Harness/>);
    fireEvent.contextMenu(screen.getByRole('button', {name: 'Edit inline formula'}));
    fireEvent.click(screen.getByRole('menuitem', {name: 'Delete inline formula'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('$x^2$', ''));
  });
  it('undoes one drawing stroke on Ctrl+Z or Command+Z without changing the document', async () => {
    render(<Harness/>);
    fireEvent.click(screen.getByRole('button', {name: 'Formula'}));
    const dialog = within(screen.getByRole('dialog', {name: 'Insert formula'}));
    const draw = dialog.getByRole('button', {name: 'Draw'});
    await waitFor(() => expect(draw).toBeEnabled());
    fireEvent.click(draw);
    const canvas = dialog.getByLabelText<HTMLCanvasElement>('Drawing area');
    const context = {beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), clearRect: vi.fn()};
    vi.spyOn(canvas, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 150));
    Object.defineProperty(canvas, 'setPointerCapture', {value: vi.fn()});
    for (const clientX of [10, 30]) {
      fireEvent.pointerDown(canvas, {pointerId: 1, button: 0, clientX, clientY: 20});
      fireEvent.pointerUp(canvas, {pointerId: 1, button: 0, clientX, clientY: 30});
    }
    const undo = dialog.getByRole('button', {name: 'Undo stroke'});
    expect(undo).toBeEnabled();
    fireEvent.keyDown(draw, {key: 'Z', ctrlKey: true, shiftKey: true});
    expect(context.clearRect).not.toHaveBeenCalled();
    fireEvent.keyDown(draw, {key: 'z', ctrlKey: true});
    expect(context.clearRect).toHaveBeenCalledTimes(1);
    expect(undo).toBeEnabled();
    fireEvent.keyDown(draw, {key: 'z', metaKey: true});
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    expect(undo).toBeDisabled();
    expect(screen.getByLabelText('Buffer')).toHaveValue(source);
  });
  it('accepts a clipboard image from the mode button while Upload image is active', async () => {
    const createObjectURL = vi.fn(() => 'blob:formula-image');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL = createObjectURL;
      static override revokeObjectURL = revokeObjectURL;
    });
    const {unmount} = render(<Harness/>);
    try {
      fireEvent.click(screen.getByRole('button', {name: 'Formula'}));
      const dialog = within(screen.getByRole('dialog', {name: 'Insert formula'}));
      const upload = dialog.getByRole('button', {name: 'Upload image'});
      await waitFor(() => expect(upload).toBeEnabled());

      const image = new File(['image data'], 'formula.png', {type: 'image/png'});
      const paste = {clipboardData: {files: [image]}};
      expect(fireEvent.paste(upload, paste)).toBe(true);
      fireEvent.click(upload);
      upload.focus();
      const convert = dialog.getByRole('button', {name: 'Convert to formula'});
      expect(fireEvent.paste(upload, {clipboardData: {files: []}})).toBe(true);
      expect(convert).toBeDisabled();
      expect(fireEvent.paste(upload, paste)).toBe(false);
      expect(createObjectURL).toHaveBeenCalledWith(image);
      expect(dialog.getByRole('img', {name: 'Formula image preview'})).toBeVisible();
      expect(convert).toBeEnabled();

      fireEvent.click(dialog.getByRole('button', {name: 'Type'}));
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:formula-image');
      expect(fireEvent.paste(upload, paste)).toBe(true);
    } finally {
      unmount();
      vi.unstubAllGlobals();
    }
  });
  it('inserts inline at the cursor inside formatted text and undoes the insertion in one step', async () => {
    render(<Harness initial={String.raw`Before \textbf{alpha beta} after.`}/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 1'});
    host.focus();
    window.getSelection()!.collapse(host.querySelector('strong')!.firstChild!.firstChild, 5);
    fireEvent.click(screen.getByRole('button', {name: 'Formula'}));
    const dialog = screen.getByRole('dialog', {name: 'Insert formula'});
    expect(within(dialog).getByRole('radio', {name: 'Inline at cursor'})).toBeChecked();
    const field = await enterFormula(dialog, String.raw`\frac{1}{2}`);
    fireEvent.keyDown(field, {key: 'Enter', ctrlKey: true});
    expect(screen.getByLabelText('Buffer')).toHaveValue(String.raw`Before \textbf{alpha\(\frac{1}{2}\) beta} after.`);
    expect(screen.getByRole('button', {name: 'Edit inline formula'})).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(String.raw`Before \textbf{alpha beta} after.`);
  });
  it('keeps inline insertion available when there is no editable display location', async () => {
    const change = vi.fn();
    render(<VisualEditor path="main.tex" value="Hello world." onChange={change} onSave={save} onOpenCode={code}
      canEditRange={(from, to) => from !== to || from === 5}/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 1'});
    host.focus();
    window.getSelection()!.collapse(host.firstChild!.firstChild, 5);
    fireEvent.click(screen.getByRole('button', {name: 'Formula'}));
    const dialog = screen.getByRole('dialog', {name: 'Insert formula'});
    expect(within(dialog).getByRole('radio', {name: 'Separate line'})).toBeDisabled();
    await enterFormula(dialog, 'x');
    fireEvent.click(within(dialog).getByRole('button', {name: 'Insert'}));
    expect(change).toHaveBeenCalledWith(String.raw`Hello\(x\) world.`);
  });
  it('writes a display formula after a CRLF comment and preserves its delimiters when edited', async () => {
    const initial = ['\\begin{document}', 'Before. % comment', '\\end{document}'].join('\r\n');
    const change = vi.fn();
    function Editor() {
      const [value, setValue] = useState(initial);
      return <VisualEditor path="main.tex" value={value} onSave={save} onOpenCode={code} onChange={next => {change(next); setValue(next);}}/>;
    }
    render(<Editor/>);
    fireEvent.click(screen.getByRole('button', {name: 'Formula'}));
    const insert = screen.getByRole('dialog', {name: 'Insert formula'});
    await enterFormula(insert, String.raw`\placeholder{}`);
    fireEvent.click(within(insert).getByRole('button', {name: 'Insert'}));
    expect(within(insert).getByRole('alert')).toHaveTextContent('Complete');
    expect(change).not.toHaveBeenCalled();
    await enterFormula(insert, 'x^2');
    fireEvent.click(within(insert).getByRole('button', {name: 'Insert'}));
    fireEvent.click(screen.getByRole('button', {name: 'Edit formula'}));
    const edit = screen.getByRole('dialog', {name: 'Edit formula'});
    await enterFormula(edit, 'y^2');
    fireEvent.click(within(edit).getByRole('button', {name: 'Apply'}));
    expect(change).toHaveBeenLastCalledWith(['\\begin{document}', 'Before. % comment', '\\[', 'y^2', '\\]', '\\end{document}'].join('\r\n'));
  });
  it('inserts and undoes a display formula at the end of an included file', async () => {
    const initial = 'Included text.';
    const root = '\\begin{document}\n\\input{chapter}\n\\end{document}';
    const change = vi.fn();
    function Editor() {
      const [value, setValue] = useState(initial);
      return <DocumentEditor path="chapter.tex" value={value} diagnostics={[]} visualRoot="main.tex"
        visualSources={new Map([['main.tex', root], ['chapter.tex', value]])} onSave={save} onChange={next => {change(next); setValue(next);}}/>;
    }
    render(<Editor/>);
    fireEvent.click(screen.getByRole('switch', {name: 'Visual mode'}));
    fireEvent.click(screen.getByRole('button', {name: 'Formula'}));
    const dialog = screen.getByRole('dialog', {name: 'Insert formula'});
    fireEvent.click(within(dialog).getByRole('radio', {name: 'Separate line'}));
    await enterFormula(dialog, 'y');
    fireEvent.click(within(dialog).getByRole('button', {name: 'Insert'}));
    expect(change).toHaveBeenLastCalledWith(`${initial}\n\\[\ny\n\\]`);
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(change).toHaveBeenLastCalledWith(initial);
  });
  it('rejects a formula draft when the active source file changes', async () => {
    const change = vi.fn();
    const editor = (sourcePath: string) => <VisualEditor path="main.tex" sourcePath={sourcePath} value={source} onChange={change} onSave={save} onOpenCode={code}/>;
    const {rerender} = render(editor('one.tex'));
    fireEvent.click(screen.getByRole('button', {name: 'Formula'}));
    const dialog = screen.getByRole('dialog', {name: 'Insert formula'});
    await enterFormula(dialog, 'x');
    rerender(editor('two.tex'));
    const insert = within(dialog).getByRole('button', {name: 'Insert'});
    expect(insert).toBeDisabled();
    fireEvent.click(insert);
    expect(change).not.toHaveBeenCalled();
  });
  it('edits just the selected table cell, keeps the LaTeX structure and undoes edits cell by cell', () => {
    const initial = String.raw`\begin{table}
\caption{Kết quả}
\label{tab:result}
\begin{tabular}{lr}
\toprule
Hạng mục & Điểm \\
\midrule
Cơ bản & 8.0 \\
\bottomrule
\end{tabular}
\end{table}`;
    render(<Harness initial={initial}/>);
    const table = within(screen.getByRole('table', {name: 'Kết quả'}));
    expect(table.getByRole('columnheader', {name: /Hạng mục/})).toBeInTheDocument();
    typeText(table.getByRole('textbox', {name: 'Row 2, column 1'}), 'Sửa tiếng Việt & 100%');
    const firstEdit = initial.replace('Cơ bản', 'Sửa tiếng Việt \\& 100\\%');
    expect(screen.getByLabelText('Buffer')).toHaveValue(firstEdit);
    typeText(table.getByRole('textbox', {name: 'Row 2, column 2'}), '10.0');
    expect(screen.getByLabelText('Buffer')).toHaveValue(firstEdit.replace('8.0', '10.0'));
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(firstEdit);
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(initial);
  });
  it('renders read-only table cells without granting edit access', () => {
    const initial = '\\begin{tabular}{lr}Right here & 30 \\\\\\end{tabular}';
    render(<Harness initial={initial} readOnly/>);
    const cell = screen.getByRole('textbox', {name: 'Row 1, column 1'});
    expect(cell).toHaveAttribute('contenteditable', 'false');
    typeText(cell, 'Do not save this');
    expect(screen.getByLabelText('Buffer')).toHaveValue(initial);
  });
  it('deletes a heading and its label while keeping the section body and nested heading', () => {
    const initial = 'Before.\n\\section{Title}\n\\label{sec:title}\nBody.\n\\subsection{Nested}\nNested text.';
    render(<Harness initial={initial}/>);
    fireEvent.contextMenu(screen.getByRole('textbox', {name: 'Heading 2'}));
    fireEvent.click(screen.getByRole('menuitem', {name: 'Delete heading'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue('Before.\n\nBody.\n\\subsection{Nested}\nNested text.');
  });
  it('removes the list environment when deleting its last item', () => {
    const list = '\\begin{itemize}\n\\item One\n\\end{itemize}';
    const initial = `Before.\n\n${list}\n\nAfter.`;
    render(<Harness initial={initial}/>);
    fireEvent.contextMenu(screen.getByRole('textbox', {name: 'List item 2'}));
    fireEvent.click(screen.getByRole('menuitem', {name: 'Delete list item'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(initial.replace(list, ''));
  });
  it('dismisses the context menu when the source changes or becomes read only', () => {
    const change = vi.fn();
    const {rerender} = render(<VisualEditor path="main.tex" value={source} onChange={change} onSave={save} onOpenCode={code}/>);
    fireEvent.contextMenu(screen.getByRole('textbox', {name: 'Paragraph 3'}));
    expect(screen.getByRole('menu', {name: 'Block actions'})).toBeInTheDocument();
    const next = source.replace('Second paragraph.', 'Updated text.');
    rerender(<VisualEditor path="main.tex" value={next} onChange={change} onSave={save} onOpenCode={code}/>);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    rerender(<VisualEditor path="main.tex" value={next} onChange={change} onSave={save} onOpenCode={code} readOnly/>);
    fireEvent.contextMenu(screen.getByRole('textbox', {name: 'Paragraph 3'}));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
  });
  it('starts writing in an empty body without inserting placeholder text into source', () => {
    render(<Harness initial={'\\begin{document}\n\\end{document}'}/>);
    fireEvent.click(screen.getByRole('button', {name: 'Start writing'}));
    const host = screen.getByRole('textbox', {name: 'Paragraph 1'});
    expect(host).toBeEmptyDOMElement();
    expect((screen.getByLabelText<HTMLTextAreaElement>('Buffer')).value).not.toContain('New paragraph');
    typeText(host, 'First words');
    expect((screen.getByLabelText<HTMLTextAreaElement>('Buffer')).value).toContain('First words');
  });
  it('splits a paragraph with Enter and keeps the new paragraph editable', () => {
    render(<Harness initial={'Hello world.'}/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 1'}); fireEvent.focus(host);
    const range = document.createRange(); range.selectNodeContents(host); range.collapse(false);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    fireEvent.keyDown(host, {key: 'Enter'});
    const next = screen.getByRole('textbox', {name: 'Paragraph 2'});
    typeText(next, 'Next line.');
    expect(screen.getByLabelText('Buffer')).toHaveValue('Hello world.\n\nNext line.');
  });
  it('uses a real LaTeX line break for Shift+Enter', () => {
    render(<Harness initial="First"/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 1'}); fireEvent.focus(host);
    const range = document.createRange(); range.selectNodeContents(host); range.collapse(false);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    fireEvent.keyDown(host, {key: 'Enter', shiftKey: true});
    expect(screen.getByLabelText('Buffer')).toHaveValue('First' + '\\\\' + '\n');
  });
  it('joins paragraphs with Backspace without removing neighboring content', () => {
    render(<Harness initial={'First.\n\nSecond.'}/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 2'}); fireEvent.focus(host);
    const range = document.createRange(); range.selectNodeContents(host); range.collapse(true);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    fireEvent.keyDown(host, {key: 'Backspace'});
    expect(screen.getByLabelText('Buffer')).toHaveValue('First.Second.');
  });
  it('pastes HTML-looking content as plain text', () => {
    render(<Harness initial={'Text'}/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 1'}); fireEvent.focus(host); selectText(host);
    fireEvent.paste(host, {clipboardData: {getData: () => '<img src=x onerror=alert(1)> & 100%'}});
    expect(host.querySelector('img')).toBeNull();
    expect(screen.getByLabelText('Buffer')).toHaveValue('<img src=x onerror=alert(1)> \\& 100\\%');
  });
  it('protects shared View access and reloads external/AI edits', () => {
    const change = vi.fn();
    const {rerender} = render(<VisualEditor path="main.tex" value={source} onChange={change} onSave={save} onOpenCode={code} readOnly/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    expect(host).toHaveAttribute('contenteditable', 'false');
    typeText(host, 'Not allowed'); expect(change).not.toHaveBeenCalled();
    expect(screen.getByRole('button', {name: 'Formula'})).toBeDisabled();
    expect(screen.getByRole('combobox', {name: 'Text style'})).toBeDisabled();
    expect(screen.queryByRole('button', {name: 'Add a paragraph'})).not.toBeInTheDocument();
    rerender(<VisualEditor path="main.tex" value={source.replace('Second paragraph.', 'Updated by agent')} onChange={change} onSave={save} onOpenCode={code} readOnly/>);
    expect(screen.getByRole('textbox', {name: 'Paragraph 3'})).toHaveTextContent('Updated by agent');
  });
  it('navigates advanced blocks to their actual source line', () => {
    const text = '\\begin{document}\n\\begin{figure}\n\\includegraphics{plot}\n\\end{figure}\n\\end{document}';
    render(<Harness initial={text}/>);
    const button = screen.getByRole('button', {name: 'Code'});
    expect(button.textContent).toBe('');
    expect(button.querySelectorAll('svg')).toHaveLength(1);
    fireEvent.click(button);
    expect(code).toHaveBeenCalledWith(2);
  });
  it('highlights the targeted visual block with visual-synctex-highlight and stays in Visual mode on jumpTo', () => {
    const editorRef = createRef<DocumentEditorHandle>();
    render(<DocumentEditor ref={editorRef} value={source} path="main.tex" diagnostics={[]} onChange={vi.fn()} onSave={save}/>);
    const toggle = screen.getByRole('switch', {name: 'Visual mode'});
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();

    act(() => {
      editorRef.current?.jumpTo(7); // "Second paragraph." is at line 7
    });

    // Stays in visual mode
    expect(toggle).toBeChecked();
    const paragraph = screen.getByRole('textbox', {name: 'Paragraph 3'});
    const blockRow = paragraph.closest('.visual-block');
    expect(blockRow).toHaveClass('visual-synctex-highlight');
  });
  it('switches to Code mode on jumpTo when target line is in preamble', () => {
    const editorRef = createRef<DocumentEditorHandle>();
    render(<DocumentEditor ref={editorRef} value={source} path="main.tex" diagnostics={[]} onChange={vi.fn()} onSave={save}/>);
    const toggle = screen.getByRole('switch', {name: 'Visual mode'});
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();

    act(() => {
      editorRef.current?.jumpTo(2); // preamble: \newcommand
    });

    // Switched to code mode
    expect(toggle).not.toBeChecked();
  });
  it('triggers forward sync to PDF when Alt-clicking a visual block', () => {
    const syncToPdf = vi.fn();
    render(<VisualEditor path="main.tex" value={source} onChange={vi.fn()} onSave={save} onOpenCode={code} onSyncToPdf={syncToPdf}/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    fireEvent.click(host, { altKey: true });
    expect(syncToPdf).toHaveBeenCalledWith(7);
  });
  it('triggers forward sync to PDF with Mod-Alt-J shortcut in Visual editor', () => {
    const syncToPdf = vi.fn();
    render(<VisualEditor path="main.tex" value={source} onChange={vi.fn()} onSave={save} onOpenCode={code} onSyncToPdf={syncToPdf}/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    fireEvent.focus(host);
    fireEvent.keyDown(host, { key: 'j', altKey: true, metaKey: true });
    expect(syncToPdf).toHaveBeenCalledWith(7);
  });
  it('passes the source line when Alt-clicking a block in DocumentEditor Visual mode', () => {
    const syncToPdf = vi.fn();
    render(<DocumentEditor value={source} path="main.tex" diagnostics={[]} onChange={vi.fn()} onSave={save} onSyncToPdf={syncToPdf}/>);
    const toggle = screen.getByRole('switch', {name: 'Visual mode'});
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();

    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    fireEvent.focus(host);

    fireEvent.click(host, {altKey: true});
    expect(syncToPdf).toHaveBeenCalledWith(7, undefined, 'main.tex');
  });
  it('jumps to the clicked source position in an included file from the Visual context menu', () => {
    const root = 'main.tex';
    const child = 'chapters/intro.tex';
    const main = '\\begin{document}\n\\input{chapters/intro}\n\\end{document}';
    const chapter = 'Lead in to the chapter.\n\\textbf{Find this text} after it.';
    const syncToPdf = vi.fn();
    const openFile = vi.fn();
    const change = vi.fn();
    render(<DocumentEditor value={main} path={root} diagnostics={[]} visualRoot={root}
      visualSources={new Map([[root, main], [child, chapter]])} onOpenProjectFile={openFile}
      onChange={change} onSave={save} onSyncToPdf={syncToPdf}/>);
    fireEvent.click(screen.getByRole('switch', {name: 'Visual mode'}));
    const text = screen.getByText('Find this text');
    const caret = document.createRange();
    caret.setStart(text.firstChild!, 5);
    caret.collapse(true);
    Object.defineProperty(document, 'caretRangeFromPoint', {configurable: true, value: () => caret});
    try {
      fireEvent.contextMenu(text, {clientX: 35, clientY: 50});
      const goToPdf = screen.getByRole('menuitem', {name: 'Go to PDF'});
      expect(goToPdf).toHaveFocus();
      expect(screen.queryByRole('menuitem', {name: 'Delete paragraph'})).not.toBeInTheDocument();
      expect(syncToPdf).not.toHaveBeenCalled();
      fireEvent.click(goToPdf);
      expect(syncToPdf).toHaveBeenCalledExactlyOnceWith(2, 14, child);
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      expect(openFile).not.toHaveBeenCalled();
      expect(change).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(document, 'caretRangeFromPoint');
    }
  });
  it('keeps closing braces outside trailing comments when formatting bold', () => {
    const initial = '\\documentclass{article}\n\\begin{document}\nHello % trailing comment\n\\end{document}';
    render(<Harness initial={initial}/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 1'});
    fireEvent.focus(host);
    selectText(host);
    fireEvent.click(screen.getByRole('button', {name: 'Bold'}));
    const next = screen.getByLabelText<HTMLTextAreaElement>('Buffer').value;
    expect(next).not.toMatch(/%[^\n]*\}/);
    expect(parseVisualDocument(next).complete).toBe(true);
  });
  it('rejects unescaped $ or % after line breaks in visual formulas while keeping escaped symbols valid', () => {
    expect(isVisualFormula('50\\% + \\$5')).toBe(true);
    expect(isVisualFormula('a \\\\$ b')).toBe(false);
    expect(isVisualFormula('a \\\\% b')).toBe(false);
    expect(isVisualFormula('a \\\\\\\\% b')).toBe(false);
  });
  it('collapses multiline pasted text in headings so \\section never contains blank lines', () => {
    const initial = '\\documentclass{article}\n\\begin{document}\n\\section{Title}\nBody.\n\\end{document}';
    render(<Harness initial={initial}/>);
    const heading = screen.getByRole('textbox', {name: 'Heading 1'});
    fireEvent.focus(heading);
    selectText(heading);
    fireEvent.paste(heading, {clipboardData: {getData: () => 'Line 1\n\nLine 2'}});
    expect(screen.getByLabelText('Buffer')).toHaveValue(initial.replace('Title', 'Line 1 Line 2'));
  });
  it('preserves trailing spaces while typing in paragraphs and table cells without stranding extra spaces', () => {
    const initial = '\\begin{document}\nOld\n\n\\begin{tabular}{lr}\nA & 1 \\\\\n\\end{tabular}\n\\end{document}';
    render(<Harness initial={initial}/>);
    const p1 = screen.getByRole('textbox', {name: 'Paragraph 1'});
    fireEvent.focus(p1);
    p1.textContent = 'New ';
    fireEvent.input(p1);
    expect(p1.textContent).toBe('New ');
    p1.textContent = 'New world';
    fireEvent.input(p1);
    expect(screen.getByLabelText('Buffer')).toHaveValue(initial.replace('Old', 'New world'));

    const cell = screen.getByRole('textbox', {name: 'Row 1, column 1'});
    fireEvent.focus(cell);
    cell.textContent = 'Foo ';
    fireEvent.input(cell);
    expect(cell.textContent).toBe('Foo ');
    cell.textContent = 'Foo Bar';
    fireEvent.input(cell);
    expect(screen.getByLabelText('Buffer')).toHaveValue(initial.replace('Old', 'New world').replace('A & 1', 'Foo Bar & 1'));
  });
  it('does not merge paragraphs when pressing Backspace after a loaded inline image or Delete before a line break', async () => {
    const png = 'data:image/png;base64,AQID';
    const media = {image: vi.fn().mockResolvedValue(png)};
    const initial = 'First\\\\\n\n\n\\includegraphics{a.png} Hello';
    function MediaHarness() {
      const [value, setValue] = useState(initial);
      return <><VisualEditor path="main.tex" media={media} value={value} onChange={setValue} onSave={save} onOpenCode={code}/><textarea aria-label="Buffer" value={value} readOnly/></>;
    }
    render(<MediaHarness/>);
    await screen.findByRole('img', {name: 'a.png'});

    const p1 = screen.getByRole('textbox', {name: 'Paragraph 1'});
    fireEvent.focus(p1);
    const delRange = document.createRange();
    delRange.setStart(p1.firstChild!.firstChild!, 'First'.length);
    delRange.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(delRange);
    const delEv = new KeyboardEvent('keydown', {key: 'Delete', bubbles: true, cancelable: true});
    act(() => { p1.dispatchEvent(delEv); });
    expect(delEv.defaultPrevented).toBe(false);
    expect(screen.getByLabelText('Buffer')).toHaveValue(initial);

    const p2 = screen.getByRole('textbox', {name: 'Paragraph 2'});
    fireEvent.focus(p2);
    const textSpan = [...p2.childNodes].find(node => node.textContent?.includes('Hello'))!;
    const bsRange = document.createRange();
    bsRange.setStart(textSpan.firstChild!, 0);
    bsRange.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(bsRange);
    const bsEv = new KeyboardEvent('keydown', {key: 'Backspace', bubbles: true, cancelable: true});
    act(() => { p2.dispatchEvent(bsEv); });
    expect(bsEv.defaultPrevented).toBe(false);
    expect(screen.getByLabelText('Buffer')).toHaveValue(initial);
  });
  it('reverts an empty paragraph created by Enter on immediate Backspace without phantom newlines or no-op undo', () => {
    const initial = 'Hello world.';
    render(<Harness initial={initial}/>);
    const p1 = screen.getByRole('textbox', {name: 'Paragraph 1'});
    fireEvent.focus(p1);
    const endRange = document.createRange();
    endRange.selectNodeContents(p1);
    endRange.collapse(false);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(endRange);
    fireEvent.keyDown(p1, {key: 'Enter'});

    const p2 = screen.getByRole('textbox', {name: 'Paragraph 2'});
    fireEvent.focus(p2);
    const startRange = document.createRange();
    startRange.selectNodeContents(p2);
    startRange.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(startRange);
    fireEvent.keyDown(p2, {key: 'Backspace'});

    expect(screen.getByLabelText('Buffer')).toHaveValue(initial);
    expect(screen.getByRole('button', {name: 'Undo'})).toBeDisabled();
  });
  it('keeps lists editable when typing % or leading [Note], and preserves abstract wrapper when cleared', () => {
    const listDoc = '\\begin{document}\n\\begin{itemize}\n\\item Progress\n\\end{itemize}\n\\end{document}';
    render(<Harness initial={listDoc}/>);
    typeText(screen.getByRole('textbox', {name: 'List item 1'}), 'Progress 100%');
    expect(screen.queryByText('Custom list')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', {name: 'List item 1'})).toHaveTextContent('Progress 100%');
    typeText(screen.getByRole('textbox', {name: 'List item 1'}), '[Note] item');
    expect(screen.queryByText('Custom list')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', {name: 'List item 1'})).toHaveTextContent('[Note] item');
    expect(screen.getByLabelText('Buffer')).toHaveValue(listDoc.replace('Progress', '{[}Note] item'));

    cleanup();
    const abstractDoc = '\\begin{document}\n\\begin{abstract}\nOnly paragraph.\n\\end{abstract}\n\\end{document}';
    render(<Harness initial={abstractDoc}/>);
    typeText(screen.getByRole('textbox', {name: 'Paragraph 1'}), '');
    expect(screen.queryByRole('button', {name: 'Code'})).not.toBeInTheDocument();
    typeText(screen.getByRole('textbox', {name: 'Paragraph 1'}), 'Rewritten abstract.');
    expect(screen.getByLabelText('Buffer')).toHaveValue(abstractDoc.replace('Only paragraph.', 'Rewritten abstract.'));
  });
  it('keeps table cells editable with unmatched brackets after %, formats on immediate Ctrl+B, and cancels start-of-paragraph Enter scaffold on Backspace', () => {
    render(<Harness initial={'\\begin{tabular}{ll}\nA & B \\\\\n\\end{tabular}'}/>);
    typeText(screen.getByRole('textbox', {name: 'Row 1, column 1'}), '50% [0, 1)');
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('textbox', {name: 'Row 1, column 1'})).toHaveTextContent('50% [0, 1)');

    cleanup();
    render(<Harness initial={'Hello world.'}/>);
    const p1 = screen.getByRole('textbox', {name: 'Paragraph 1'});
    fireEvent.focus(p1);
    const allRange = document.createRange();
    allRange.selectNodeContents(p1);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(allRange);
    // Do not fire selectionchange first; Ctrl+B must read the live selection.
    fireEvent.keyDown(p1, {key: 'b', ctrlKey: true});
    expect(screen.getByLabelText('Buffer')).toHaveValue('\\textbf{Hello world.}');
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));

    const p1Reset = screen.getByRole('textbox', {name: 'Paragraph 1'});
    fireEvent.focus(p1Reset);
    const startRange = document.createRange();
    startRange.setStart(p1Reset.firstChild!.firstChild!, 0);
    startRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(startRange);
    fireEvent.keyDown(p1Reset, {key: 'Enter'});
    const shifted = screen.getByRole('textbox', {name: 'Paragraph 2'});
    fireEvent.focus(shifted);
    const shiftedStart = document.createRange();
    shiftedStart.setStart(shifted.firstChild!.firstChild!, 0);
    shiftedStart.collapse(true);
    sel.removeAllRanges();
    sel.addRange(shiftedStart);
    fireEvent.keyDown(shifted, {key: 'Backspace'});
    expect(screen.getByLabelText('Buffer')).toHaveValue('Hello world.');
    expect(screen.getByRole('button', {name: 'Undo'})).toBeDisabled();
  });
  it('allows adding a paragraph into an empty included file in multi-file Visual mode', () => {
    const root = '\\documentclass{article}\n\\begin{document}\n\\section{Main}\n\\input{chapter1}\n\\end{document}';
    function MultiFileEmpty() {
      const [ch1, setCh1] = useState('');
      const sources = new Map([['main.tex', root], ['chapter1.tex', ch1]]);
      return <>
        <DocumentEditor path="chapter1.tex" value={ch1} diagnostics={[]} visualRoot="main.tex" visualSources={sources} onChange={setCh1} onSave={save}/>
        <textarea aria-label="Chapter 1" value={ch1} readOnly/>
      </>;
    }
    render(<MultiFileEmpty/>);
    fireEvent.click(screen.getByRole('switch', {name: 'Visual mode'}));
    fireEvent.click(screen.getByRole('button', {name: 'Add a paragraph'}));
    const editableParagraph = screen.getAllByRole('textbox', {name: /^Paragraph /}).find(el => el.getAttribute('contenteditable') === 'true');
    expect(editableParagraph).toBeDefined();
    typeText(editableParagraph!, 'First chapter paragraph.');
    expect(screen.getByLabelText('Chapter 1')).toHaveValue('First chapter paragraph.');
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Chapter 1')).toHaveValue('');
  });
  it('targets typeset lines for protected equations, figures, and tables from the Visual context menu', () => {
    const doc = [
      '\\begin{document}',
      '\\begin{equation}',
      '  a^2 + b^2 = c^2',
      '\\end{equation}',
      '',
      '\\begin{figure}[h]',
      '\\centering',
      '\\includegraphics{diagram.png}',
      '\\caption{System overview}',
      '\\end{figure}',
      '',
      '\\begin{table}[h]',
      '\\centering',
      '\\caption{Results table}',
      '\\begin{tabular}{ll}',
      'A & B \\\\',
      '\\end{tabular}',
      '\\end{table}',
      '\\end{document}'
    ].join('\n');
    const syncToPdf = vi.fn();
    render(<VisualEditor path="main.tex" value={doc} onChange={vi.fn()} onSave={save} onOpenCode={code} onSyncToPdf={syncToPdf}/>);

    // Equation block -> targets closing \end{equation} (line 4), where TeX emits math SyncTeX records
    const equationBlock = screen.getByText('Equation').closest('.visual-block')!;
    fireEvent.contextMenu(equationBlock);
    fireEvent.click(screen.getByRole('menuitem', {name: 'Go to PDF'}));
    expect(syncToPdf).toHaveBeenLastCalledWith(4, 1);

    // Figure block -> targets \includegraphics (line 8) instead of \begin{figure} (line 6)
    const figureBlock = screen.getByText(/Figure/).closest('.visual-block')!;
    fireEvent.contextMenu(figureBlock);
    fireEvent.click(screen.getByRole('menuitem', {name: 'Go to PDF'}));
    expect(syncToPdf).toHaveBeenLastCalledWith(8, 1);

    // Table caption -> targets \caption (line 14) instead of \begin{table} (line 12)
    const tableCaption = screen.getByText('Results table');
    fireEvent.contextMenu(tableCaption);
    fireEvent.click(screen.getByRole('menuitem', {name: 'Go to PDF'}));
    expect(syncToPdf).toHaveBeenLastCalledWith(14, 1);
  });
  it('uses exact source line and column for Mod-Alt-J after inline formatting in Visual mode', () => {
    const doc = [
      '\\begin{document}',
      'First line with \\textbf{bold text} and more.',
      'Second line target.',
      '\\end{document}'
    ].join('\n');
    const syncToPdf = vi.fn();
    render(<VisualEditor path="main.tex" value={doc} onChange={vi.fn()} onSave={save} onOpenCode={code} onSyncToPdf={syncToPdf}/>);
    const host = screen.getByRole('textbox', {name: 'Paragraph 1'});
    fireEvent.focus(host);
    const secondText = [...host.querySelectorAll('span')].find(el => el.textContent?.includes('Second line target.'))!;
    const range = document.createRange();
    range.setStart(secondText.firstChild!, secondText.textContent.indexOf('target'));
    range.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    fireEvent.keyDown(host, {key: 'j', altKey: true, ctrlKey: true});
    expect(syncToPdf).toHaveBeenCalledExactlyOnceWith(3, 'Second line '.length + 1);
  });
  it('targets closing lines for amsmath gather/multline, column 1 for single-line equations, and token starts for opaque inline tokens', () => {
    const doc = [
      '\\begin{document}',
      'See \\cite{ref1} and break\\\\',
      'next line.',
      '',
      '\\begin{gather}',
      '  a = b \\\\',
      '  c = d',
      '\\end{gather}',
      '',
      '\\begin{equation} a + b = c \\end{equation}',
      '\\end{document}'
    ].join('\n');
    const syncToPdf = vi.fn();
    render(<VisualEditor path="main.tex" value={doc} onChange={vi.fn()} onSave={save} onOpenCode={code} onSyncToPdf={syncToPdf}/>);

    // Right-click on \cite opaque token -> start of \cite (col 5), not end (col 16)
    const citeToken = screen.getByText('Citation');
    const citeRange = document.createRange();
    citeRange.setStart(citeToken.firstChild!, 2);
    citeRange.collapse(true);
    Object.defineProperty(document, 'caretRangeFromPoint', {configurable: true, value: () => citeRange});
    try {
      fireEvent.contextMenu(citeToken, {clientX: 40, clientY: 40});
      fireEvent.click(screen.getByRole('menuitem', {name: 'Go to PDF'}));
      expect(syncToPdf).toHaveBeenLastCalledWith(2, 'See '.length + 1);

      // Right-click on <br> (\\) -> stays on line 2 at start of \\, not pushed to line 3
      const br = screen.getByRole('textbox', {name: 'Paragraph 1'}).querySelector('br')!;
      const brRange = document.createRange();
      brRange.setStart(br, 0);
      brRange.collapse(true);
      Object.defineProperty(document, 'caretRangeFromPoint', {configurable: true, value: () => brRange});
      fireEvent.contextMenu(br, {clientX: 40, clientY: 60});
      fireEvent.click(screen.getByRole('menuitem', {name: 'Go to PDF'}));
      expect(syncToPdf).toHaveBeenLastCalledWith(2, 'See \\cite{ref1} and break'.length + 1);
    } finally {
      Reflect.deleteProperty(document, 'caretRangeFromPoint');
    }

    // gather block -> targets closing \end{gather} (line 8)
    const gatherBlock = screen.getByText('gather').closest('.visual-block')!;
    fireEvent.contextMenu(gatherBlock);
    fireEvent.click(screen.getByRole('menuitem', {name: 'Go to PDF'}));
    expect(syncToPdf).toHaveBeenLastCalledWith(8, 1);

    // single-line equation -> targets line 10, column 1 (not \end{equation})
    const eqBlock = screen.getByText('Equation').closest('.visual-block')!;
    fireEvent.contextMenu(eqBlock);
    fireEvent.click(screen.getByRole('menuitem', {name: 'Go to PDF'}));
    expect(syncToPdf).toHaveBeenLastCalledWith(10, 1);
  });
});

describe('safe inline DOM conversion', () => {
  it('finds a source caret after escaped text and collapsed newlines, including inside a style', () => {
    const source = '100\\%\r\n  \\textbf{ab} and $x^2$.';
    const host = document.createElement('div');
    renderInline(host, source);
    const strong = host.querySelector('strong')!;
    const token = host.querySelector('.visual-inline-math')!;
    expect(inlineSourceOffset(host, strong.firstChild!.firstChild!, 1)).toBe(source.indexOf('ab') + 1);
    expect(inlineSourceOffset(host, host, [...host.childNodes].indexOf(token))).toBe(source.indexOf('$x^2$'));
  });
  it('round trips text, marks, comments, escaped symbols and macros exactly', () => {
    for (const text of [String.raw`Text \textbf{bold \emph{italic}}.`, String.raw`100\% \& \$5 \_ \{x\} \textbackslash{} ~end.`, 'A % keep comment\n B', String.raw`Math $x^2$ \cite[2]{key} \custom{<img src=x>}`, 'Text \\custom{one\n\n\ntwo}']) {
      const host = document.createElement('div'); renderInline(host, text); expect(serializeInline(host)).toBe(text); expect(host.querySelector('img')).toBeNull();
    }
  });
});
