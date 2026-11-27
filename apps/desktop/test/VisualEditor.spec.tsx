// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRef, useState } from 'react';
import { VisualEditor, type VisualEditorHandle } from '../src/renderer/features/editor/visual/VisualEditor';
import { DocumentEditor } from '../src/renderer/features/editor/DocumentEditor';
import type { LatexEditorHandle } from '../src/renderer/features/editor/LatexEditor';
import { readArticleLayout } from '../src/renderer/features/editor/visual/articleLayout';
import { inlineSourceOffset, renderInline, serializeInline } from '../src/renderer/features/editor/visual/inlineDom';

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
function expandSection(title = 'Introduction') {
  const heading = screen.getAllByRole('textbox', {name: /^Heading /}).find(element => element.textContent === title);
  expect(heading).toBeDefined();
  fireEvent.click(within(heading!.closest<HTMLElement>('.visual-block-heading')!).getByRole('button', {name: 'Expand section'}));
}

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
    render(<DocumentEditor value={source} path="main.tex" diagnostics={[]} visualRoot="main.tex"
      visualSources={new Map([['main.tex', source]])} onChange={vi.fn()} onSave={save}/>);
    const toggle = screen.getByRole('switch', {name: 'Visual mode'});
    const header = within(toggle.closest<HTMLElement>('.document-mode-bar')!);
    expect(header.queryByRole('toolbar')).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(header.queryByText('Document')).not.toBeInTheDocument();
    expect(within(header.getByRole('toolbar', {name: 'Document formatting'})).getByRole('button', {name: 'Formula'})).toBeVisible();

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
    expandSection();
    fireEvent.focus(screen.getByRole('textbox', {name: 'Paragraph 2'}));
    fireEvent.click(toggle); fireEvent.click(toggle);
    expect(change).not.toHaveBeenCalled();
  });
  it('edits only the selected paragraph and escapes typed LaTeX characters', () => {
    render(<Harness/>);
    expandSection();
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    typeText(host, 'Tiếng Việt: 100% & $5.');
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', 'Tiếng Việt: 100\\% \\& \\$5.'));
  });
  it('retains opaque inline math, citations and original formatting after adjacent text changes', () => {
    render(<Harness/>);
    expandSection();
    const host = screen.getByRole('textbox', {name: 'Paragraph 2'});
    fireEvent.focus(host);
    host.append(document.createTextNode(' New & safe.')); fireEvent.input(host);
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('\\cite{key}.', '\\cite{key}. New \\& safe.'));
  });
  it('deduplicates synchronous browser input notifications for the same change', () => {
    render(<Harness/>);
    expandSection();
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
    expandSection();
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    fireEvent.compositionStart(host); host.textContent = 'Tiếng Việt'; fireEvent.input(host);
    expect(screen.getByLabelText('Buffer')).toHaveValue(source);
    fireEvent.compositionEnd(host);
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', 'Tiếng Việt'));
  });
  it('supports undo/redo and save shortcuts from the visual editor', () => {
    render(<Harness/>);
    expandSection();
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    typeText(host, 'Changed');
    fireEvent.keyDown(host, {key: 'z', ctrlKey: true}); expect(screen.getByLabelText('Buffer')).toHaveValue(source);
    fireEvent.click(screen.getByRole('button', {name: 'Redo'})); expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', 'Changed'));
    fireEvent.keyDown(host, {key: 's', metaKey: true}); expect(save).toHaveBeenCalledOnce();
  });
  it('formats selected text and converts a paragraph to a heading and a list', () => {
    render(<Harness/>);
    expandSection();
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
    expandSection();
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
    expandSection();
    typeText(screen.getByRole('textbox', {name: 'Paragraph 3'}), '');
    const empty = screen.getByRole('textbox', {name: 'Paragraph 3'});
    expect(empty).toBeEmptyDOMElement(); typeText(empty, 'Replacement');
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', 'Replacement'));
  });
  it('edits title metadata without rewriting document setup or escaping unchanged formatting', () => {
    const text = '\\documentclass{article}\n\\title{Old \\textbf{title}}\n\\author{A Name}\n\\begin{document}\n\\maketitle\nBody.\n\\end{document}';
    render(<Harness initial={text}/>);
    fireEvent.click(screen.getByRole('button', {name: 'Document details'}));
    fireEvent.change(screen.getByLabelText('Author'), {target: {value: 'Huy & team'}});
    fireEvent.click(screen.getByRole('button', {name: 'Apply changes'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(text.replace('A Name', 'Huy \\& team'));
  });
  it('preserves visual undo when switching to Code and back', () => {
    function Editor() {const [value, setValue] = useState(source); return <DocumentEditor value={value} path="main.tex" diagnostics={[]} onChange={setValue} onSave={save}/>;}
    render(<Editor/>);
    const toggle = screen.getByRole('switch', {name: 'Visual mode'}); fireEvent.click(toggle);
    expandSection();
    typeText(screen.getByRole('textbox', {name: 'Paragraph 3'}), 'Changed');
    fireEvent.click(toggle); fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByRole('textbox', {name: 'Paragraph 3'})).toHaveTextContent('Second paragraph.');
  });
  it('moves a collapsed section by its handle and undoes the exact change', () => {
    const first = '\\section{First}\nFirst text.\n\n\\subsection{Nested}\nNested text.';
    const second = '\\section{Second}\nSecond text.';
    const {container} = render(<Harness initial={`${first}\n\n${second}`}/>);
    const numbering = () => [...container.querySelectorAll('.visual-heading-number')].map(node => node.textContent);
    expect(numbering()).toEqual(['1', '1.1', '2']);
    expect(screen.queryByRole('textbox', {name: 'Paragraph 2'})).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('button', {name: 'Move section 1'}), {key: 'ArrowDown'});
    expect(screen.getByLabelText('Buffer')).toHaveValue(`${second}\n\n${first}`);
    expect(numbering()).toEqual(['1', '2', '2.1']);
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(`${first}\n\n${second}`);
    expect(numbering()).toEqual(['1', '1.1', '2']);
  });
  it('starts sections collapsed and expands content in place between adjacent headings', () => {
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
    const first = screen.getByRole('textbox', {name: 'Heading 1'}).closest<HTMLElement>('.visual-block')!;
    const second = screen.getByRole('textbox', {name: 'Heading 6'}).closest<HTMLElement>('.visual-block')!;
    const toggle = within(first).getByRole('button', {name: 'Expand section'});
    expect(first.parentElement).toBe(article);
    expect(second.parentElement).toBe(article);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getAllByRole('button', {name: 'Expand section'})).toHaveLength(2);
    expect(screen.queryByRole('textbox', {name: 'Paragraph 2'})).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('textbox', {name: 'Paragraph 2'})).toHaveTextContent('Opening text.');
    expect(screen.getByRole('textbox', {name: 'Heading 3'})).toBeVisible();
    expect(screen.queryByRole('textbox', {name: 'Paragraph 4'})).not.toBeInTheDocument();
    expect(within(second).getByRole('button', {name: 'Expand section'})).toBeVisible();
    expect(screen.getByText('Page break')).not.toBeVisible();
    fireEvent.click(toggle);
    expect(screen.queryByRole('textbox', {name: 'Heading 3'})).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', {name: 'Heading 6'})).toBeVisible();
    act(() => editor.current?.jumpTo(6));
    expect(screen.getByRole('textbox', {name: 'Paragraph 4'})).toHaveTextContent('Nested text.');
    expect(within(second).getByRole('button', {name: 'Expand section'})).toHaveAttribute('aria-expanded', 'false');
    expect(change).not.toHaveBeenCalled();
  });
  it('keeps the current section expanded while renaming it', () => {
    render(<Harness initial={'\\section{First}\nBody.\n\\section{Second}\nOther body.'}/>);
    fireEvent.click(screen.getAllByRole('button', {name: 'Expand section'})[0]!);
    typeText(screen.getByRole('textbox', {name: 'Heading 1'}), 'Renamed');
    expect(screen.getByRole('button', {name: 'Collapse section'})).toHaveAttribute('aria-expanded', 'true');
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
    expandSection('First');
    const headings = screen.getAllByRole('textbox', {name: /^Heading /});
    expect(headings.map(heading => heading.textContent)).toEqual(['First', 'Method', 'Acknowledgments', 'Last']);
    expect(headings.map(heading => heading.getAttribute('aria-description'))).toEqual(['Heading number 1', 'Heading number 1.1', null, 'Heading number 2']);
    expect(screen.queryByText('Included file')).not.toBeInTheDocument();
    expect(screen.getByText('Comment')).not.toBeVisible();
    expect(screen.getAllByText('Document settings').every(element => element.closest('[hidden]'))).toBe(true);
    typeText(headings[0]!, 'Revised');
    expect(change).toHaveBeenCalledWith(root.replace('{First}', '{Revised}'));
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
  it('shows the text inside font commands and retains it and hidden comments in source', () => {
    const source = String.raw`\large{\textbf{Lời cảm ơn}}` + '% source note\r\n' + String.raw`\label{thanks} Thank you.`;
    const host = document.createElement('div');
    renderInline(host, source);
    expect(host.querySelector('strong')).toHaveTextContent('Lời cảm ơn');
    expect(host.querySelectorAll('[hidden]')).toHaveLength(2);
    expect(serializeInline(host)).toBe(source);
  });
  it('shows inline images and TikZ while preserving their LaTeX when editing adjacent text', async () => {
    const picture = '\\begin{tikzpicture}\n\\draw (0,0) -- (1,1);\n\\end{tikzpicture}';
    const image = '\\includegraphics[width=.2\\linewidth]{figures/uet}';
    const source = 'Caption ' + image + '.\n\n' + picture;
    const png = 'data:image/png;base64,AQID';
    const media = {image: vi.fn().mockResolvedValue(png), diagram: vi.fn().mockResolvedValue(png)};
    const change = vi.fn();
    render(<VisualEditor path="main.tex" media={media} value={source} onChange={change} onSave={save} onOpenCode={code}/>);
    expect(await screen.findByRole('img', {name: 'uet'})).toHaveAttribute('src', png);
    expect(await screen.findByRole('img', {name: 'TikZ diagram'})).toHaveAttribute('src', png);
    expect(media.image).toHaveBeenCalledWith('figures/uet', 'main.tex');
    expect(media.diagram).toHaveBeenCalledWith(picture);
    const paragraph = screen.getByRole('textbox', {name: 'Paragraph 1'});
    fireEvent.focus(paragraph);
    paragraph.append(document.createTextNode(' Revised.'));
    fireEvent.input(paragraph);
    expect(change).toHaveBeenCalledWith('Caption ' + image + '. Revised.\n\n' + picture);
  });
  it('restores italic formatting for selected text in Visual', () => {
    render(<Harness/>);
    expandSection();
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    fireEvent.focus(host); selectText(host);
    fireEvent.click(screen.getByRole('button', {name: 'Italic'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', '\\textit{Second paragraph.}'));
  });
  it('deletes only the right-clicked paragraph and restores it with undo', () => {
    render(<Harness/>);
    expandSection();
    fireEvent.contextMenu(screen.getByRole('textbox', {name: 'Paragraph 3'}));
    fireEvent.click(screen.getByRole('menuitem', {name: 'Delete paragraph'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(source.replace('Second paragraph.', ''));
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(source);
  });
  it('removes an inline formula without removing its paragraph', () => {
    render(<Harness/>);
    expandSection();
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
    expandSection();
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
    expandSection();
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    expect(host).toHaveAttribute('contenteditable', 'false');
    typeText(host, 'Not allowed'); expect(change).not.toHaveBeenCalled();
    expect(screen.getByRole('button', {name: 'Text'})).toBeDisabled();
    rerender(<VisualEditor path="main.tex" value={source.replace('Second paragraph.', 'Updated by agent')} onChange={change} onSave={save} onOpenCode={code} readOnly/>);
    expect(screen.getByRole('textbox', {name: 'Paragraph 3'})).toHaveTextContent('Updated by agent');
  });
  it('navigates advanced blocks to their actual source line', () => {
    const text = '\\begin{document}\n\\begin{figure}\n\\includegraphics{plot}\n\\end{figure}\n\\end{document}';
    render(<Harness initial={text}/>);
    fireEvent.click(screen.getByRole('button', {name: 'Code'})); expect(code).toHaveBeenCalledWith(2);
  });
  it('highlights the targeted visual block with visual-synctex-highlight and stays in Visual mode on jumpTo', () => {
    const editorRef = createRef<LatexEditorHandle>();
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
    const editorRef = createRef<LatexEditorHandle>();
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
    expandSection();
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    fireEvent.click(host, { altKey: true });
    expect(syncToPdf).toHaveBeenCalledWith(7);
  });
  it('triggers forward sync to PDF with Mod-Alt-J shortcut in Visual editor', () => {
    const syncToPdf = vi.fn();
    render(<VisualEditor path="main.tex" value={source} onChange={vi.fn()} onSave={save} onOpenCode={code} onSyncToPdf={syncToPdf}/>);
    expandSection();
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

    expandSection();
    const host = screen.getByRole('textbox', {name: 'Paragraph 3'});
    fireEvent.focus(host);

    fireEvent.click(host, {altKey: true});
    expect(syncToPdf).toHaveBeenCalledWith(7);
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
