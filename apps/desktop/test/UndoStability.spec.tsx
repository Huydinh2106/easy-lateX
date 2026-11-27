// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { undoDepth, redoDepth } from '@codemirror/commands';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { VisualEditor } from '../src/renderer/features/editor/visual/VisualEditor';
import { DocumentEditor } from '../src/renderer/features/editor/DocumentEditor';
import { LatexEditor } from '../src/renderer/features/editor/LatexEditor';
import { serializeInline } from '../src/renderer/features/editor/visual/inlineDom';
import { parseVisualDocument } from '@easy-latex/latex';

// JSDOM does not implement range geometry needed by CodeMirror when rendering/switching modes.
Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });

vi.mock('mathlive', () => {
  class MathfieldElement extends HTMLElement {
    value = '';
    errors: unknown[] = [];
    setValue(value: string) { this.value = value; }
  }
  if (!customElements.get('math-field')) customElements.define('math-field', MathfieldElement);
  return { MathfieldElement };
});

const baseSource = String.raw`\documentclass{article}
\newcommand{\myMacro}{Leave me alone}
\begin{document}
\section{Introduction}
An editable \textbf{paragraph} with $x^2$ and \cite{key}.

Second paragraph.
\end{document}
% Tail preserved`;

function VisualHarness({
  initial = baseSource,
  readOnly = false,
  onSave = vi.fn(),
  onChangeSpy,
}: {
  initial?: string;
  readOnly?: boolean;
  onSave?: () => void;
  onChangeSpy?: (next: string) => void | false;
}) {
  const [value, setValue] = useState(initial);
  const [isReadOnly, setIsReadOnly] = useState(readOnly);
  return (
    <>
      <VisualEditor
        path="main.tex"
        value={value}
        onChange={(next) => {
          const res = onChangeSpy?.(next);
          if (res === false) return false;
          setValue(next);
        }}
        onSave={onSave}
        onOpenCode={vi.fn()}
        readOnly={isReadOnly}
      />
      <textarea aria-label="Buffer" value={value} readOnly />
      <button type="button" onClick={() => setIsReadOnly((v) => !v)}>Toggle ReadOnly</button>
      <button type="button" onClick={() => setValue(initial + '\n% External edit')}>External Reload</button>
    </>
  );
}

function DocumentHarness({
  initial = baseSource,
  readOnly = false,
  onSave = vi.fn(),
}: {
  initial?: string;
  readOnly?: boolean;
  onSave?: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <DocumentEditor
        path="main.tex"
        value={value}
        diagnostics={[]}
        readOnly={readOnly}
        onChange={setValue}
        onSave={onSave}
      />
      <textarea aria-label="Buffer" value={value} readOnly />
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function getBuffer(): string {
  return screen.getByLabelText<HTMLTextAreaElement>('Buffer').value;
}

function typeText(host: HTMLElement, text: string) {
  fireEvent.focus(host);
  host.textContent = text;
  fireEvent.input(host);
}

function selectAllIn(host: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(host);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  act(() => { document.dispatchEvent(new Event('selectionchange')); });
}

function expandSection(title = 'Introduction') {
  const heading = screen.getAllByRole('textbox', { name: /^Heading / }).find((el) => el.textContent === title);
  expect(heading).toBeDefined();
  fireEvent.click(within(heading!.closest<HTMLElement>('.visual-block-heading')!).getByRole('button', { name: 'Expand section' }));
}

async function enterFormula(dialog: HTMLElement, value: string) {
  const field = await waitFor(() => {
    const input = dialog.querySelector<HTMLElement & { value: string }>('math-field');
    expect(input).toBeInTheDocument();
    return input!;
  });
  field.value = value;
  fireEvent.input(field);
  return field;
}

describe('Visual Mode — Core Undo Button & Ctrl+Z / Redo Shortcuts', () => {
  it('starts with Undo/Redo disabled and safely swallows Ctrl+Z on empty history', () => {
    const onChangeSpy = vi.fn();
    render(<VisualHarness onChangeSpy={onChangeSpy} />);
    expandSection();
    const undoBtn = screen.getByRole('button', { name: 'Undo' });
    const redoBtn = screen.getByRole('button', { name: 'Redo' });
    expect(undoBtn).toBeDisabled();
    expect(redoBtn).toBeDisabled();

    const host = screen.getByRole('textbox', { name: 'Paragraph 3' });
    fireEvent.focus(host);
    const ev = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    act(() => { host.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    expect(onChangeSpy).not.toHaveBeenCalled();
    expect(getBuffer()).toBe(baseSource);
  });

  it('supports Undo button, Redo button, Ctrl+Z, Cmd+Z, Ctrl+Shift+Z, Ctrl+Y, and CapsLock Ctrl+Z', () => {
    render(<VisualHarness />);
    expandSection();
    const host = screen.getByRole('textbox', { name: 'Paragraph 3' });
    const undoBtn = screen.getByRole('button', { name: 'Undo' });
    const redoBtn = screen.getByRole('button', { name: 'Redo' });
    const edited = baseSource.replace('Second paragraph.', 'Modified once.');

    typeText(host, 'Modified once.');
    expect(getBuffer()).toBe(edited);
    expect(undoBtn).toBeEnabled();
    expect(redoBtn).toBeDisabled();

    fireEvent.click(undoBtn);
    expect(getBuffer()).toBe(baseSource);
    expect(undoBtn).toBeDisabled();
    expect(redoBtn).toBeEnabled();

    fireEvent.click(redoBtn);
    expect(getBuffer()).toBe(edited);
    expect(undoBtn).toBeEnabled();
    expect(redoBtn).toBeDisabled();

    fireEvent.keyDown(host, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(baseSource);

    fireEvent.keyDown(host, { key: 'Z', ctrlKey: true, shiftKey: true });
    expect(getBuffer()).toBe(edited);

    fireEvent.keyDown(host, { key: 'z', metaKey: true });
    expect(getBuffer()).toBe(baseSource);

    fireEvent.keyDown(host, { key: 'y', ctrlKey: true });
    expect(getBuffer()).toBe(edited);

    fireEvent.keyDown(host, { key: 'Z', ctrlKey: true, shiftKey: false });
    expect(getBuffer()).toBe(baseSource);

    fireEvent.keyDown(host, { key: 'z', metaKey: true, shiftKey: true });
    expect(getBuffer()).toBe(edited);
  });

  it('tracks multi-step LIFO undo/redo across multiple blocks accurately', () => {
    render(<VisualHarness />);
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });
    const h1 = screen.getByRole('textbox', { name: 'Heading 1' });

    const s1 = baseSource.replace('Second paragraph.', 'Step 1');
    typeText(p3, 'Step 1');
    expect(getBuffer()).toBe(s1);

    const s2 = s1.replace('\\section{Introduction}', '\\section{Step 2}');
    typeText(h1, 'Step 2');
    expect(getBuffer()).toBe(s2);

    const s3 = s2.replace('Step 1', 'Step 3');
    typeText(screen.getByRole('textbox', { name: 'Paragraph 3' }), 'Step 3');
    expect(getBuffer()).toBe(s3);

    fireEvent.keyDown(p3, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(s2);
    fireEvent.keyDown(p3, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(s1);
    fireEvent.keyDown(p3, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(baseSource);
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();

    fireEvent.keyDown(p3, { key: 'y', ctrlKey: true });
    expect(getBuffer()).toBe(s1);
    fireEvent.keyDown(p3, { key: 'y', ctrlKey: true });
    expect(getBuffer()).toBe(s2);
    fireEvent.keyDown(p3, { key: 'y', ctrlKey: true });
    expect(getBuffer()).toBe(s3);
    expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled();
  });

  it('clears redo stack when a new edit branches after undo, even after renaming a heading', () => {
    render(<VisualHarness />);
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });
    const h1 = screen.getByRole('textbox', { name: 'Heading 1' });

    typeText(p3, 'Edit A');
    const afterA = getBuffer();
    typeText(h1, 'Heading B');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(afterA);
    expect(screen.getByRole('button', { name: 'Redo' })).toBeEnabled();

    // Section stays expanded after undoing heading rename, so Paragraph 3 remains accessible
    typeText(screen.getByRole('textbox', { name: 'Paragraph 3' }), 'Edit C');
    const afterC = getBuffer();
    expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled();

    fireEvent.keyDown(p3, { key: 'y', ctrlKey: true });
    expect(getBuffer()).toBe(afterC);

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(afterA);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(baseSource);
  });

  it('coalesces rapid edits in the same block within 700ms and splits after >700ms or after undo', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    render(<VisualHarness />);
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });

    typeText(p3, 'A');
    vi.advanceTimersByTime(200);
    typeText(p3, 'AB');
    vi.advanceTimersByTime(200);
    typeText(p3, 'ABC');
    expect(getBuffer()).toBe(baseSource.replace('Second paragraph.', 'ABC'));

    vi.advanceTimersByTime(800);
    typeText(p3, 'ABCD');
    expect(getBuffer()).toBe(baseSource.replace('Second paragraph.', 'ABCD'));

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(baseSource.replace('Second paragraph.', 'ABC'));

    vi.advanceTimersByTime(100);
    typeText(p3, 'ABCE');
    expect(getBuffer()).toBe(baseSource.replace('Second paragraph.', 'ABCE'));

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(baseSource.replace('Second paragraph.', 'ABC'));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(baseSource);
  });

  it('disables Undo/Redo buttons and ignores Ctrl+Z when readOnly becomes true', () => {
    render(<VisualHarness />);
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });
    typeText(p3, 'Edited before lock');
    const edited = getBuffer();

    fireEvent.click(screen.getByRole('button', { name: 'Toggle ReadOnly' }));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
    fireEvent.keyDown(p3, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(edited);

    fireEvent.click(screen.getByRole('button', { name: 'Toggle ReadOnly' }));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();
    fireEvent.keyDown(p3, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(baseSource);
  });

  it('ignores Ctrl+Z during active Vietnamese IME composition', () => {
    render(<VisualHarness />);
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });
    typeText(p3, 'Before IME');
    const edited = getBuffer();

    fireEvent.compositionStart(p3);
    const ev = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, isComposing: true, bubbles: true, cancelable: true });
    act(() => { p3.dispatchEvent(ev); });
    expect(getBuffer()).toBe(edited);
    fireEvent.compositionEnd(p3);
  });

  it('does not corrupt history stack when onChange rejects the undo', () => {
    let reject = false;
    render(<VisualHarness onChangeSpy={() => (reject ? false : undefined)} />);
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });
    typeText(p3, 'Valid edit');
    const edited = getBuffer();

    reject = true;
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(edited);
    expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled();

    reject = false;
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(baseSource);
  });

  it('clears visual undo/redo history when an external reload replaces value', () => {
    render(<VisualHarness />);
    expandSection();
    typeText(screen.getByRole('textbox', { name: 'Paragraph 3' }), 'Local edit');
    expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'External Reload' }));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled();
  });
});

describe('Visual Mode — All Edit Operations Undo/Redo Round-Trip', () => {
  it('undoes and redoes Vietnamese text with special LaTeX chars and opaque tokens intact', () => {
    render(<VisualHarness />);
    expandSection();
    const p2 = screen.getByRole('textbox', { name: 'Paragraph 2' });
    fireEvent.focus(p2);
    p2.append(document.createTextNode(' Tiếng Việt 100% & $5_a.'));
    fireEvent.input(p2);
    const edited = baseSource.replace('\\cite{key}.', '\\cite{key}. Tiếng Việt 100\\% \\& \\$5\\_a.');
    expect(getBuffer()).toBe(edited);

    fireEvent.keyDown(p2, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(baseSource);
    expect(serializeInline(screen.getByRole('textbox', { name: 'Paragraph 2' }))).toBe(
      String.raw`An editable \textbf{paragraph} with $x^2$ and \cite{key}.`
    );

    fireEvent.keyDown(p2, { key: 'Z', ctrlKey: true, shiftKey: true });
    expect(getBuffer()).toBe(edited);
  });

  it('undoes and redoes Bold, Heading style, and Lists step-by-step', () => {
    render(<VisualHarness />);
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });

    fireEvent.focus(p3);
    selectAllIn(p3);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    const sBold = baseSource.replace('Second paragraph.', '\\textbf{Second paragraph.}');
    expect(getBuffer()).toBe(sBold);

    fireEvent.change(screen.getByLabelText('Text style'), { target: { value: 'subsection' } });
    const sHead = baseSource.replace('Second paragraph.', '\\subsection{\\textbf{Second paragraph.}}');
    expect(getBuffer()).toBe(sHead);

    fireEvent.click(screen.getByRole('button', { name: 'Bulleted list' }));
    const sList = baseSource.replace('Second paragraph.', '\\begin{itemize}\n\\item \\textbf{Second paragraph.}\n\\end{itemize}');
    expect(getBuffer()).toBe(sList);

    fireEvent.click(screen.getByRole('button', { name: 'Numbered list' }));
    const sEnum = baseSource.replace('Second paragraph.', '\\begin{enumerate}\n\\item \\textbf{Second paragraph.}\n\\end{enumerate}');
    expect(getBuffer()).toBe(sEnum);

    for (const expected of [sList, sHead, sBold, baseSource]) {
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      expect(getBuffer()).toBe(expected);
    }
    for (const expected of [sBold, sHead, sList, sEnum]) {
      fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
      expect(getBuffer()).toBe(expected);
    }
  });

  it('undoes and redoes Enter split, Shift+Enter line break, Backspace merge, and Paste', () => {
    const initial = 'First paragraph.\n\nSecond paragraph.';
    render(<VisualHarness initial={initial} />);

    const p1 = screen.getByRole('textbox', { name: 'Paragraph 1' });
    fireEvent.focus(p1);
    const splitRange = document.createRange();
    splitRange.setStart(p1.firstChild!.firstChild!, 5);
    splitRange.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(splitRange);
    fireEvent.keyDown(p1, { key: 'Enter' });
    expect(getBuffer()).toBe('First\n\n paragraph.\n\nSecond paragraph.');
    fireEvent.keyDown(p1, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(initial);

    const p1Again = screen.getByRole('textbox', { name: 'Paragraph 1' });
    fireEvent.focus(p1Again);
    const endRange = document.createRange();
    endRange.selectNodeContents(p1Again);
    endRange.collapse(false);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(endRange);
    fireEvent.keyDown(p1Again, { key: 'Enter', shiftKey: true });
    expect(getBuffer()).toBe('First paragraph.\\\\\n\n\nSecond paragraph.');
    fireEvent.keyDown(p1Again, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(initial);

    const p2 = screen.getByRole('textbox', { name: 'Paragraph 2' });
    fireEvent.focus(p2);
    const startRange = document.createRange();
    startRange.selectNodeContents(p2);
    startRange.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(startRange);
    fireEvent.keyDown(p2, { key: 'Backspace' });
    expect(getBuffer()).toBe('First paragraph.Second paragraph.');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(initial);

    const p2Again = screen.getByRole('textbox', { name: 'Paragraph 2' });
    fireEvent.focus(p2Again);
    selectAllIn(p2Again);
    fireEvent.paste(p2Again, { clipboardData: { getData: () => '<b>100% & $5</b>' } });
    expect(getBuffer()).toBe('First paragraph.\n\n<b>100\\% \\& \\$5</b>');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(initial);
  });

  it('undoes and redoes context-menu deletions (heading+label, list environment, inline formula)', () => {
    const initial = [
      '\\documentclass{article}',
      '\\begin{document}',
      '\\section{Alpha}',
      '\\label{sec:alpha}',
      'Text with $a+b$.',
      '',
      '\\begin{itemize}',
      '\\item Only item',
      '\\end{itemize}',
      '\\end{document}',
    ].join('\n');
    render(<VisualHarness initial={initial} />);
    expandSection('Alpha');

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Edit inline formula' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete inline formula' }));
    expect(getBuffer()).toBe(initial.replace('$a+b$', ''));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(initial);
    expect(screen.getByRole('button', { name: 'Edit inline formula' })).toBeInTheDocument();

    fireEvent.contextMenu(screen.getByRole('textbox', { name: /List item/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete list item' }));
    expect(getBuffer()).not.toContain('\\begin{itemize}');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(initial);

    fireEvent.contextMenu(screen.getByRole('textbox', { name: 'Heading 1' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete heading' }));
    expect(getBuffer()).not.toContain('\\section{Alpha}');
    expect(getBuffer()).not.toContain('\\label{sec:alpha}');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(initial);
  });

  it('supports Ctrl+Z directly from table cells and preserves cell-by-cell undo/redo', () => {
    const tableDoc = String.raw`\begin{tabular}{lr}
A & 1 \\
B & 2 \\
\end{tabular}`;
    render(<VisualHarness initial={tableDoc} />);
    const c11 = screen.getByRole('textbox', { name: 'Row 1, column 1' });
    const c22 = screen.getByRole('textbox', { name: 'Row 2, column 2' });

    typeText(c11, 'A1');
    const after1 = tableDoc.replace('A & 1', 'A1 & 1');
    expect(getBuffer()).toBe(after1);

    typeText(c22, '22');
    const after2 = after1.replace('B & 2', 'B & 22');
    expect(getBuffer()).toBe(after2);

    fireEvent.keyDown(c22, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(after1);
    expect(c22).toHaveTextContent('2');

    fireEvent.keyDown(c22, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(tableDoc);
    expect(c11).toHaveTextContent('A');

    fireEvent.keyDown(c11, { key: 'Z', ctrlKey: true, shiftKey: true });
    expect(getBuffer()).toBe(after1);
  });

  it('isolates Ctrl+Z inside DocumentDetails and FormulaDialog, and undoes applied edits cleanly', async () => {
    const initial = '\\documentclass{article}\n\\title{Original Title}\n\\author{Alice}\n\\begin{document}\n\\maketitle\nBody.\n\\end{document}';
    render(<VisualHarness initial={initial} />);

    typeText(screen.getByRole('textbox', { name: 'Paragraph 2' }), 'Body edited.');
    const afterBody = getBuffer();

    fireEvent.click(screen.getByRole('button', { name: 'Document details' }));
    const authorInput = screen.getByLabelText('Author');
    fireEvent.keyDown(authorInput, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(afterBody);

    fireEvent.change(authorInput, { target: { value: 'Bob' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply changes' }));
    const afterAuthor = afterBody.replace('Alice', 'Bob');
    expect(getBuffer()).toBe(afterAuthor);

    fireEvent.click(screen.getByRole('button', { name: 'Formula' }));
    const dialog = screen.getByRole('dialog', { name: 'Insert formula' });
    const field = await enterFormula(dialog, 'x^2');
    fireEvent.keyDown(field, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(afterAuthor);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(afterBody);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(initial);
  });

  it('handles FormulaRecognition Draw canvas Ctrl+Z mid-stroke, Alt+Ctrl+Z, and empty canvas cleanly', async () => {
    render(<VisualHarness />);
    expandSection();
    typeText(screen.getByRole('textbox', { name: 'Paragraph 3' }), 'Keep this');
    const edited = getBuffer();

    fireEvent.click(screen.getByRole('button', { name: 'Formula' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Insert formula' }));
    const drawBtn = dialog.getByRole('button', { name: 'Draw' });
    await waitFor(() => expect(drawBtn).toBeEnabled());
    fireEvent.click(drawBtn);

    const canvas = dialog.getByLabelText<HTMLCanvasElement>('Drawing area');
    const ctx = {
      beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), clearRect: vi.fn(),
    };
    vi.spyOn(canvas, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 150));
    Object.defineProperty(canvas, 'setPointerCapture', { value: vi.fn() });
    Object.defineProperty(canvas, 'hasPointerCapture', { value: vi.fn(() => true) });

    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 10, clientY: 20 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, clientX: 20, clientY: 30 });
    fireEvent.pointerDown(canvas, { pointerId: 2, button: 0, clientX: 40, clientY: 20 });
    fireEvent.pointerMove(canvas, { pointerId: 2, buttons: 1, clientX: 50, clientY: 30 });

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, altKey: true });
    expect(ctx.clearRect).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(ctx.clearRect).toHaveBeenCalledTimes(1);
    fireEvent.pointerMove(canvas, { pointerId: 2, buttons: 1, clientX: 60, clientY: 40 });
    fireEvent.pointerUp(canvas, { pointerId: 2, button: 0, clientX: 60, clientY: 40 });
    expect(dialog.getByRole('button', { name: 'Undo stroke' })).toBeEnabled();

    fireEvent.click(dialog.getByRole('button', { name: 'Undo stroke' }));
    expect(dialog.getByRole('button', { name: 'Undo stroke' })).toBeDisabled();
    expect(getBuffer()).toBe(edited);

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(edited);
  });

  it('preserves visual undo history after pressing Ctrl+S (Save)', () => {
    const onSave = vi.fn();
    render(<VisualHarness onSave={onSave} />);
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });

    typeText(p3, 'Saved edit');
    fireEvent.keyDown(p3, { key: 's', ctrlKey: true });
    expect(onSave).toHaveBeenCalledOnce();

    fireEvent.keyDown(p3, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(baseSource);
  });
});

describe('Code Mode (LatexEditor / CodeMirror 6) — Ctrl+Z & Redo', () => {
  function renderCodeEditor(initial = 'Line 1\nLine 2\n', readOnly = false) {
    const onChange = vi.fn();
    function Wrapper() {
      const [val, setVal] = useState(initial);
      const [filePath, setFilePath] = useState('main.tex');
      const [ro, setRo] = useState(readOnly);
      return (
        <>
          <LatexEditor
            path={filePath}
            value={val}
            diagnostics={[]}
            readOnly={ro}
            onChange={(next) => { onChange(next); setVal(next); }}
            onSave={vi.fn()}
          />
          <textarea aria-label="Buffer" value={val} readOnly />
          <button type="button" onClick={() => { setFilePath('other.tex'); setVal('Other file content'); }}>Switch File</button>
          <button type="button" onClick={() => setVal('External disk update')}>External Update</button>
          <button type="button" onClick={() => setRo((r) => !r)}>Toggle ReadOnly</button>
        </>
      );
    }
    render(<Wrapper />);
    const getView = () => {
      const content = document.querySelector<HTMLElement>('.cm-content')!;
      return { content, view: EditorView.findFromDOM(content)! };
    };
    return { getView, onChange };
  }

  it('supports Ctrl+Z, Ctrl+Shift+Z, and Ctrl+Y in CodeMirror on Windows and syncs buffer', () => {
    const { getView } = renderCodeEditor('Hello');
    const { content, view } = getView();

    act(() => {
      view.dispatch({ changes: { from: 5, insert: ' world' }, userEvent: 'input.type' });
    });
    expect(getBuffer()).toBe('Hello world');
    expect(undoDepth(view.state)).toBeGreaterThan(0);

    fireEvent.keyDown(content, { key: 'z', code: 'KeyZ', keyCode: 90, ctrlKey: true });
    expect(getBuffer()).toBe('Hello');
    expect(redoDepth(view.state)).toBeGreaterThan(0);

    fireEvent.keyDown(content, { key: 'Z', code: 'KeyZ', keyCode: 90, ctrlKey: true, shiftKey: true });
    expect(getBuffer()).toBe('Hello world');

    // CapsLock Ctrl+Z (uppercase 'Z' with shiftKey: false) still triggers Undo
    fireEvent.keyDown(content, { key: 'Z', code: 'KeyZ', keyCode: 90, ctrlKey: true, shiftKey: false });
    expect(getBuffer()).toBe('Hello');

    fireEvent.keyDown(content, { key: 'y', code: 'KeyY', keyCode: 89, ctrlKey: true });
    expect(getBuffer()).toBe('Hello world');
  });

  it('handles multi-step undo/redo and branching history in CodeMirror', () => {
    vi.useFakeTimers();
    const { getView } = renderCodeEditor('Start');
    const { content, view } = getView();

    act(() => { view.dispatch({ changes: { from: 5, insert: ' 1' }, userEvent: 'input.type' }); });
    vi.advanceTimersByTime(600);
    act(() => { view.dispatch({ changes: { from: 7, insert: ' 2' }, userEvent: 'input.type' }); });
    expect(getBuffer()).toBe('Start 1 2');

    fireEvent.keyDown(content, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe('Start 1');

    vi.advanceTimersByTime(600);
    act(() => { view.dispatch({ changes: { from: 7, insert: ' 3' }, userEvent: 'input.type' }); });
    expect(getBuffer()).toBe('Start 1 3');
    expect(redoDepth(view.state)).toBe(0);

    fireEvent.keyDown(content, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe('Start 1');
    fireEvent.keyDown(content, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe('Start');
  });

  it('blocks Ctrl+Z and Ctrl+Shift+Z in CodeMirror when readOnly is true', () => {
    const { getView } = renderCodeEditor('Initial', false);
    const { content, view } = getView();

    act(() => { view.dispatch({ changes: { from: 7, insert: ' edited' }, userEvent: 'input.type' }); });
    expect(getBuffer()).toBe('Initial edited');

    fireEvent.click(screen.getByRole('button', { name: 'Toggle ReadOnly' }));
    fireEvent.keyDown(content, { key: 'z', code: 'KeyZ', keyCode: 90, ctrlKey: true });
    expect(getBuffer()).toBe('Initial edited');
    fireEvent.keyDown(content, { key: 'Z', code: 'KeyZ', keyCode: 90, ctrlKey: true, shiftKey: true });
    expect(getBuffer()).toBe('Initial edited');
  });

  it('isolates CodeMirror undo history when switching files', () => {
    const { getView } = renderCodeEditor('File A');
    const { view } = getView();
    act(() => { view.dispatch({ changes: { from: 6, insert: ' edit' }, userEvent: 'input.type' }); });
    expect(getBuffer()).toBe('File A edit');

    fireEvent.click(screen.getByRole('button', { name: 'Switch File' }));
    const { content: contentB, view: viewB } = getView();
    expect(undoDepth(viewB.state)).toBe(0);
    fireEvent.keyDown(contentB, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe('Other file content');
  });

  it('resets CodeMirror undo history on external value update so Ctrl+Z never reverts a disk reload', () => {
    const { getView } = renderCodeEditor('Old disk content');
    const { content, view } = getView();

    fireEvent.click(screen.getByRole('button', { name: 'External Update' }));
    expect(getBuffer()).toBe('External disk update');

    fireEvent.keyDown(content, { key: 'z', ctrlKey: true });
    expect(undoDepth(view.state)).toBe(0);
    expect(getBuffer()).toBe('External disk update');
  });
});

describe('Mode Switching (Code <-> Visual) & Multi-File Projection', () => {
  it('preserves Visual undo after Code round-trip and Code undo after Visual round-trip', () => {
    render(<DocumentHarness />);
    const toggle = screen.getByRole('switch', { name: 'Visual mode' });

    const cmContent = document.querySelector<HTMLElement>('.cm-content')!;
    const view = EditorView.findFromDOM(cmContent)!;
    const idx = baseSource.indexOf('Second paragraph.');
    act(() => {
      view.dispatch({ changes: { from: idx, to: idx + 'Second paragraph.'.length, insert: 'Code edit.' }, userEvent: 'input.type' });
    });
    expect(getBuffer()).toBe(baseSource.replace('Second paragraph.', 'Code edit.'));

    fireEvent.click(toggle);
    fireEvent.click(toggle);
    fireEvent.keyDown(cmContent, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(baseSource);

    fireEvent.click(toggle);
    expandSection();
    typeText(screen.getByRole('textbox', { name: 'Paragraph 3' }), 'Visual edit.');
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(baseSource);
  });

  it('does not resurrect an undone Visual edit when switching to Code and pressing Ctrl+Z', () => {
    vi.useFakeTimers();
    render(<DocumentHarness />);
    const toggle = screen.getByRole('switch', { name: 'Visual mode' });

    fireEvent.click(toggle);
    expandSection();
    typeText(screen.getByRole('textbox', { name: 'Paragraph 3' }), 'Mistake in visual');
    vi.advanceTimersByTime(600);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(baseSource);

    fireEvent.click(toggle);
    const cmContent = document.querySelector<HTMLElement>('.cm-content')!;
    fireEvent.keyDown(cmContent, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(baseSource);
  });

  it('undoes and redoes in chapter1.tex without affecting sibling included files', () => {
    const root = '\\documentclass{article}\n\\begin{document}\n\\input{chapter1}\n\\input{chapter2}\n\\end{document}';
    function MultiFileHarness() {
      const [files, setFiles] = useState<Map<string, string>>(
        () => new Map([['main.tex', root], ['chapter1.tex', 'Chapter one.'], ['chapter2.tex', 'Chapter two.']])
      );
      return (
        <>
          <DocumentEditor
            path="chapter1.tex"
            value={files.get('chapter1.tex')!}
            diagnostics={[]}
            visualRoot="main.tex"
            visualSources={files}
            onChange={(next) => setFiles((prev) => new Map(prev).set('chapter1.tex', next))}
            onSave={vi.fn()}
          />
          <textarea aria-label="Ch1" value={files.get('chapter1.tex') ?? ''} readOnly />
          <textarea aria-label="Ch2" value={files.get('chapter2.tex') ?? ''} readOnly />
        </>
      );
    }
    render(<MultiFileHarness />);
    fireEvent.click(screen.getByRole('switch', { name: 'Visual mode' }));
    const p1 = screen.getByRole('textbox', { name: 'Paragraph 1' });
    typeText(p1, 'Chapter one revised.');
    expect(screen.getByLabelText('Ch1')).toHaveValue('Chapter one revised.');
    expect(screen.getByLabelText('Ch2')).toHaveValue('Chapter two.');

    fireEvent.keyDown(p1, { key: 'z', ctrlKey: true });
    expect(screen.getByLabelText('Ch1')).toHaveValue('Chapter one.');
    expect(screen.getByLabelText('Ch2')).toHaveValue('Chapter two.');

    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(screen.getByLabelText('Ch1')).toHaveValue('Chapter one revised.');
  });

  it('resets Visual undo history when switching from chapter1.tex to chapter2.tex in a multi-file projection', () => {
    const root = '\\documentclass{article}\n\\begin{document}\n\\input{chapter1}\n\\input{chapter2}\n\\end{document}';
    function MultiFileHarness() {
      const [activePath, setActivePath] = useState<'chapter1.tex' | 'chapter2.tex'>('chapter1.tex');
      const [files, setFiles] = useState<Map<string, string>>(
        () => new Map([['main.tex', root], ['chapter1.tex', 'Chapter one.'], ['chapter2.tex', 'Chapter two.']])
      );
      const activeValue = files.get(activePath) ?? '';
      return (
        <>
          <DocumentEditor
            path={activePath}
            value={activeValue}
            diagnostics={[]}
            visualRoot="main.tex"
            visualSources={files}
            onOpenProjectFile={(p) => { setActivePath(p as 'chapter1.tex' | 'chapter2.tex'); }}
            onChange={(next) => setFiles((prev) => new Map(prev).set(activePath, next))}
            onSave={vi.fn()}
          />
          <button type="button" onClick={() => setActivePath('chapter2.tex')}>Open Chapter 2</button>
          <textarea aria-label="Ch1" value={files.get('chapter1.tex') ?? ''} readOnly />
          <textarea aria-label="Ch2" value={files.get('chapter2.tex') ?? ''} readOnly />
        </>
      );
    }

    render(<MultiFileHarness />);
    fireEvent.click(screen.getByRole('switch', { name: 'Visual mode' }));
    typeText(screen.getByRole('textbox', { name: 'Paragraph 1' }), 'Chapter one edited.');
    expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Open Chapter 2' }));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();

    // New edits in chapter2.tex still undo cleanly without affecting chapter1.tex
    typeText(screen.getByRole('textbox', { name: 'Paragraph 2' }), 'Chapter two edited.');
    expect(screen.getByLabelText('Ch2')).toHaveValue('Chapter two edited.');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByLabelText('Ch2')).toHaveValue('Chapter two.');
    expect(screen.getByLabelText('Ch1')).toHaveValue('Chapter one edited.');
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
  });
});

describe('Focus, Timing, Modifier & Edge-Case Stability Regressions', () => {
  it('keeps editor focus on Undo/Redo mouse click and still handles Ctrl+Shift+Z/Ctrl+Z if focus drops to body without hijacking external textareas', () => {
    render(<DocumentHarness />);
    fireEvent.click(screen.getByRole('switch', { name: 'Visual mode' }));
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });
    typeText(p3, 'Single edit');
    const edited = getBuffer();

    const undoBtn = screen.getByRole('button', { name: 'Undo' });
    // Mouse down is prevented so clicking Undo does not steal focus from the active block
    expect(fireEvent.mouseDown(undoBtn)).toBe(false);
    fireEvent.click(undoBtn);
    expect(getBuffer()).toBe(baseSource);
    expect(undoBtn).toBeDisabled();

    // Even if focus drops to document.body (e.g. keyboard activation disabled Undo), Ctrl+Shift+Z still works
    document.body.focus();
    fireEvent.keyDown(document.body, { key: 'Z', ctrlKey: true, shiftKey: true });
    expect(getBuffer()).toBe(edited);

    // Must NOT hijack Ctrl+Z when focus is in an external textarea (e.g. AI chat input)
    const externalTextarea = screen.getByLabelText('Buffer');
    externalTextarea.focus();
    fireEvent.keyDown(externalTextarea, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(edited);
  });

  it('keeps Ctrl+Z working immediately after deleting the last block in DocumentEditor (portaled toolbar)', async () => {
    const singleBlock = '\\documentclass{article}\n\\begin{document}\nOnly paragraph.\n\\end{document}';
    render(<DocumentHarness initial={singleBlock} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Visual mode' }));

    fireEvent.contextMenu(screen.getByRole('textbox', { name: 'Paragraph 1' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete paragraph' }));
    expect(getBuffer()).toBe('\\documentclass{article}\n\\begin{document}\n\n\\end{document}');

    await new Promise((r) => setTimeout(r, 50));

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Undo' }));
    fireEvent.keyDown(document.activeElement!, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(singleBlock);
  });

  it('keeps an expanded section open when undoing and redoing a heading rename', () => {
    render(<VisualHarness initial={'\\section{First}\nBody text.\n\\section{Second}\nOther.'} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Expand section' })[0]!);
    expect(screen.getByRole('textbox', { name: 'Paragraph 2' })).toBeVisible();

    typeText(screen.getByRole('textbox', { name: 'Heading 1' }), 'Renamed');
    expect(screen.getByRole('textbox', { name: 'Paragraph 2' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByRole('textbox', { name: 'Heading 1' })).toHaveTextContent('First');
    expect(screen.getByRole('textbox', { name: 'Paragraph 2' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(screen.getByRole('textbox', { name: 'Heading 1' })).toHaveTextContent('Renamed');
    expect(screen.getByRole('textbox', { name: 'Paragraph 2' })).toBeVisible();
  });

  it('keeps Ctrl+B (Bold) within 700ms of typing as its own Undo step without erasing typed text', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    render(<VisualHarness />);
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });

    typeText(p3, 'Typed sentence');
    vi.advanceTimersByTime(200);
    selectAllIn(p3);
    fireEvent.keyDown(p3, { key: 'b', ctrlKey: true });
    expect(getBuffer()).toBe(baseSource.replace('Second paragraph.', '\\textbf{Typed sentence}'));

    fireEvent.keyDown(p3, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(baseSource.replace('Second paragraph.', 'Typed sentence'));

    fireEvent.keyDown(p3, { key: 'z', ctrlKey: true });
    expect(getBuffer()).toBe(baseSource);
  });

  it('does not trigger Undo on Ctrl+Alt+Z (AltGr) in Visual mode', () => {
    render(<VisualHarness />);
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });
    typeText(p3, 'Keep me');
    const edited = getBuffer();

    fireEvent.keyDown(p3, { key: 'z', ctrlKey: true, altKey: true });
    expect(getBuffer()).toBe(edited);
  });

  it('handles two rapid different input events before React re-renders without corrupting \\end{document}', () => {
    render(<VisualHarness />);
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });

    act(() => {
      fireEvent.focus(p3);
      p3.textContent = 'A';
      p3.dispatchEvent(new Event('input', { bubbles: true }));
      p3.textContent = 'AB';
      p3.dispatchEvent(new Event('input', { bubbles: true }));
    });

    expect(getBuffer()).toContain('\\end{document}');
    expect(getBuffer()).toBe(baseSource.replace('Second paragraph.', 'AB'));

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(baseSource);
  });

  it('undoes empty document Start writing -> type in one clean step without leaving phantom blank lines', () => {
    const emptyDoc = '\\begin{document}\n\\end{document}';
    render(<VisualHarness initial={emptyDoc} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start writing' }));
    const p1 = screen.getByRole('textbox', { name: 'Paragraph 1' });
    typeText(p1, 'Hello');
    const afterHello = getBuffer();
    expect(afterHello).toContain('Hello');

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getBuffer()).toBe(emptyDoc);
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(getBuffer()).toBe(afterHello);
  });
});

describe('Stress & Randomized Fuzz Stability Tests', () => {
  it('handles 150 distinct edits smoothly, enforces 100-entry history cap, and redoes all 100 accurately', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    render(<VisualHarness />);
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });

    const snapshots: string[] = [baseSource];
    for (let i = 1; i <= 150; i++) {
      vi.advanceTimersByTime(800);
      typeText(p3, `Version ${i}`);
      snapshots.push(getBuffer());
    }
    expect(getBuffer()).toBe(baseSource.replace('Second paragraph.', 'Version 150'));

    const undoBtn = screen.getByRole('button', { name: 'Undo' });
    const redoBtn = screen.getByRole('button', { name: 'Redo' });
    for (let step = 1; step <= 100; step++) {
      expect(undoBtn).toBeEnabled();
      fireEvent.click(undoBtn);
      expect(getBuffer()).toBe(snapshots[150 - step]);
    }
    expect(undoBtn).toBeDisabled();

    for (let extra = 0; extra < 10; extra++) {
      fireEvent.keyDown(p3, { key: 'z', ctrlKey: true });
    }
    expect(getBuffer()).toBe(snapshots[50]);

    for (let step = 1; step <= 100; step++) {
      expect(redoBtn).toBeEnabled();
      fireEvent.click(redoBtn);
      expect(getBuffer()).toBe(snapshots[50 + step]);
    }
    expect(redoBtn).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Paragraph 3' })).toHaveTextContent('Version 150');
  });

  it('survives rapid repeated Ctrl+Z / Ctrl+Shift+Z hammering beyond bounds without errors', () => {
    vi.useFakeTimers();
    render(<VisualHarness />);
    expandSection();
    const p3 = screen.getByRole('textbox', { name: 'Paragraph 3' });

    for (let i = 1; i <= 30; i++) {
      vi.advanceTimersByTime(800);
      typeText(p3, `Edit ${i}`);
    }
    const finalBuf = getBuffer();

    for (let i = 0; i < 50; i++) {
      fireEvent.keyDown(p3, { key: 'z', ctrlKey: true });
    }
    expect(getBuffer()).toBe(baseSource);
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();

    for (let i = 0; i < 50; i++) {
      fireEvent.keyDown(p3, { key: 'Z', ctrlKey: true, shiftKey: true });
    }
    expect(getBuffer()).toBe(finalBuf);
    expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled();
  });

  it('maintains document invariants and exact undo/redo state across an 80-step randomized fuzz sequence', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    render(<DocumentHarness />);
    const toggle = screen.getByRole('switch', { name: 'Visual mode' });
    fireEvent.click(toggle);
    expandSection();

    let seed = 421337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    const pastOracle: string[] = [];
    let currentOracle = baseSource;
    let futureOracle: string[] = [];

    const recordOracle = (next: string) => {
      if (next === currentOracle) return;
      pastOracle.push(currentOracle);
      if (pastOracle.length > 100) pastOracle.shift();
      futureOracle = [];
      currentOracle = next;
    };

    const words = ['Xin chào', '100% & $5', 'LaTeX_test', 'Alpha beta', 'Đoạn văn mới', 'Simple text'];

    for (let step = 0; step < 80; step++) {
      vi.advanceTimersByTime(800);
      const r = rand();
      const undoBtn = screen.getByRole('button', { name: 'Undo' });
      const redoBtn = screen.getByRole('button', { name: 'Redo' });
      const editorTextboxes = () =>
        screen.queryAllByRole('textbox').filter((el) => el.getAttribute('aria-label') !== 'Buffer');

      if (r < 0.30) {
        const p3 = screen.queryByRole('textbox', { name: 'Paragraph 3' });
        if (p3) {
          typeText(p3, `${words[step % words.length]} #${step}`);
          recordOracle(getBuffer());
        }
      } else if (r < 0.42) {
        const p3 = screen.queryByRole('textbox', { name: 'Paragraph 3' });
        if (p3 && p3.textContent) {
          fireEvent.focus(p3);
          selectAllIn(p3);
          fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
          recordOracle(getBuffer());
        }
      } else if (r < 0.52) {
        const target = editorTextboxes().at(-1);
        if (target) {
          fireEvent.focus(target);
          fireEvent.click(screen.getByRole('button', { name: step % 2 === 0 ? 'Bulleted list' : 'Numbered list' }));
          recordOracle(getBuffer());
        }
      } else if (r < 0.72) {
        const target = editorTextboxes().at(-1);
        if (step % 2 === 0) fireEvent.click(undoBtn);
        else if (target) fireEvent.keyDown(target, { key: 'z', ctrlKey: true });

        if (pastOracle.length > 0 && (step % 2 === 0 || target)) {
          futureOracle.push(currentOracle);
          currentOracle = pastOracle.pop()!;
        }
      } else if (r < 0.88) {
        const target = editorTextboxes().at(-1);
        if (step % 3 === 0) fireEvent.click(redoBtn);
        else if (step % 3 === 1 && target) fireEvent.keyDown(target, { key: 'Z', ctrlKey: true, shiftKey: true });
        else if (target) fireEvent.keyDown(target, { key: 'y', ctrlKey: true });

        if (futureOracle.length > 0 && (step % 3 === 0 || target)) {
          pastOracle.push(currentOracle);
          currentOracle = futureOracle.pop()!;
        }
      } else {
        fireEvent.click(toggle);
        fireEvent.click(toggle);
      }

      const buf = getBuffer();
      expect(buf).toBe(currentOracle);
      expect(buf).toContain('\\documentclass{article}');
      expect(buf).toContain('\\newcommand{\\myMacro}{Leave me alone}');
      expect(buf).toContain('\\begin{document}');
      expect(buf).toContain('\\end{document}');
      expect(buf).toContain('% Tail preserved');
      expect(parseVisualDocument(buf).complete).toBe(true);
      expect(screen.getByRole('button', { name: 'Undo' }).hasAttribute('disabled')).toBe(pastOracle.length === 0);
      expect(screen.getByRole('button', { name: 'Redo' }).hasAttribute('disabled')).toBe(futureOracle.length === 0);
    }

    while (pastOracle.length > 0) {
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      currentOracle = pastOracle.pop()!;
      expect(getBuffer()).toBe(currentOracle);
    }
    expect(getBuffer()).toBe(baseSource);
  }, 30_000);
});
