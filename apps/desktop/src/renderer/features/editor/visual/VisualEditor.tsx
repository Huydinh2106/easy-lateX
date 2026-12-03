import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { AlignCenter, ArrowUpRight, Bold, Braces, ChevronDown, ChevronRight, FileCode2, FileText, FolderOpen, GripVertical, Image, Images, Italic, List, ListOrdered, LockKeyhole, Plus, Redo2, Sigma, Sparkles, Table2, TableOfContents, Trash2, Undo2, Underline, Waypoints, type LucideIcon } from 'lucide-react';
import { buildNewExamQuestionTemplate, canMoveVisualBlock, escapeListItemContent, examZeroArgPartCommands, getExamHeadingSpec, moveVisualBlock, parseExamPreamble, planVisualMove, switchExamChoiceLayout, toggleExamChoiceCorrect, visualExamNumbers, visualSections, visualHeadingNumbers, parseVisualDocument, parseDocumentDetails, parseInline, parseVisualMedia, replaceVisualRange, setVisualStyle, setVisualList, insertVisualParagraph, splitVisualBlock, mergeVisualBlocks, type ExamBodySegment, type ExamChoiceColumns, type ExamPreambleInfo, type InlineNode, type VisualBlock, type VisualDrop, type VisualMove } from '@easy-latex/latex';
import type { LatexEditorHandle } from '../LatexEditor';
import { DocumentDetails, documentTitle } from './DocumentDetails';
import { FormulaDialog } from './FormulaDialog';
import { visualBlockDeletionRange } from './blockDeletion';
import { editableFormula, renderMath } from './mathPreview';
import { focusInlineFontText, inlineFontTextEditor, inlineFontTextSelector, inlineSourceOffset, inlineTokenOffset, insertPlainText, insertLineBreak, renderInline, serializeInline, showInlineGraphics } from './inlineDom';
import { VisualDocumentCanvas } from './VisualDocumentCanvas';
import { tableCellAt, tableCellEditor, tableCellPosition, VisualTable } from './VisualTable';
import { examFieldAt, examFieldEditor, examFieldPosition, examFieldSelector, VisualExamQuestion, type ExamQuestionHandlers } from './VisualExamQuestion';
import { parseVisualTable, type TableCell } from './tableLayout';
import type { ArticleLayout } from './articleLayout';
import { resolveVisualInclude, visualLineColumn, visualLineOffset } from './projectDocument';
import { VisualMediaPreview } from './VisualMediaPreview';
import { VisualCodeAction, VisualFallback } from './VisualFallback';
import type { VisualMediaContext } from './visualMedia';

interface MediaProps {
  media?: VisualMediaContext | undefined;
  mediaEnabled: boolean;
  mediaSourcePath: string;
}

interface Props {
  value: string;
  path: string;
  sourcePath?: string | undefined;
  sourceValue?: string | undefined;
  projectSource?: ((source: string) => string | null) | undefined;
  extractSource?: ((projected: string) => string | null) | undefined;
  readOnly?: boolean | undefined;
  onChange(value: string): void | false;
  onSave(): void;
  onOpenCode(line: number): void;
  projectFiles?: readonly string[] | undefined;
  onOpenProjectFile?(path: string): void;
  onCursorLineChange?: ((line: number) => void) | undefined;
  onSyncToPdf?: ((line?: number, column?: number) => void) | undefined;
  onEditWithAi?: ((range: { from: number; to: number; label?: string }) => void) | undefined;
  layout?: ArticleLayout | null;
  toolbarHost?: HTMLElement | null;
  canEditRange?: ((from: number, to: number) => boolean) | undefined;
  defaultInsertOffset?: number | null | undefined;
  onSourcePosition?: ((offset: number, activate: boolean) => void) | undefined;
  media?: VisualMediaContext | undefined;
  mediaEnabled?: boolean;
  mediaSourceAt?: ((offset: number) => string) | undefined;
}
interface EditableHandlers {
  register(index: number, host: HTMLDivElement | null): void;
  onEdit(index: number, content: string, editGroup?: number | string): void;
  onFocus(index: number): void;
  onEnter(index: number, before: string, after: string): void;
  onBoundary(index: number, backward: boolean): void;
  onOpenFormula(index: number, token: HTMLElement): void;
  onAltClick(index: number, event: React.MouseEvent): void;
}
interface EditableProps extends MediaProps {
  source: string;
  index: number;
  kind: VisualBlock['kind'];
  command?: string | undefined;
  headingNumber?: string | undefined;
  mathMacros?: Readonly<Record<string, string>> | undefined;
  preamble?: ExamPreambleInfo | undefined;
  readOnly: boolean;
  hidden: boolean;
  handlers: EditableHandlers;
}

function setCaretAtOffset(host: HTMLElement, targetOffset: number) {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  let currentOffset = 0;
  let found = false;

  function walk(node: Node): boolean {
    if (node.nodeType === Node.TEXT_NODE) {
      const length = node.textContent?.length ?? 0;
      if (currentOffset + length >= targetOffset) {
        const offsetInNode = Math.max(0, Math.min(length, targetOffset - currentOffset));
        range.setStart(node, offsetInNode);
        range.collapse(true);
        found = true;
        return true;
      }
      currentOffset += length;
    } else {
      for (let i = 0; i < node.childNodes.length; i++) {
        const child = node.childNodes[i];
        if (child && walk(child)) return true;
      }
    }
    return false;
  }

  walk(host);
  if (!found) {
    range.selectNodeContents(host);
    range.collapse(false);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

function syncInlineControls(host: HTMLElement, readOnly: boolean) {
  const access = readOnly ? 'false' : 'plaintext-only';
  for (const field of host.querySelectorAll<HTMLElement>(inlineFontTextSelector)) {
    if (field.getAttribute('contenteditable') !== access) field.setAttribute('contenteditable', access);
    if (readOnly) field.removeAttribute('tabindex');
    else field.tabIndex = 0;
  }
  for (const token of host.querySelectorAll<HTMLElement>('.visual-inline-math')) {
    if (!readOnly && !token.closest('[data-visual-font]') && editableFormula(token.dataset.latex ?? '')) {
      token.tabIndex = 0;
      token.setAttribute('role', 'button');
      token.setAttribute('aria-label', 'Edit inline formula');
      token.title = 'Edit formula';
    } else {
      token.removeAttribute('tabindex');
      token.removeAttribute('role');
      token.removeAttribute('aria-label');
      token.title = 'Equation';
    }
  }
}

function renderEditableInline(host: HTMLElement, source: string, readOnly: boolean, mathMacros?: Readonly<Record<string, string>>, preamble?: ExamPreambleInfo) {
  const focused = inlineFontTextEditor(document.activeElement);
  const fieldIndex = !readOnly && focused && host.contains(focused)
    ? [...host.querySelectorAll(inlineFontTextSelector)].indexOf(focused) : -1;
  const selection = fieldIndex >= 0 ? window.getSelection() : null;
  let caretOffset = 0;
  if (focused && selection?.focusNode && focused.contains(selection.focusNode)) {
    const prefix = document.createRange();
    prefix.selectNodeContents(focused);
    prefix.setEnd(selection.focusNode, selection.focusOffset);
    caretOffset = prefix.toString().length;
  }
  renderInline(host, source, {fontText: true, ...(mathMacros ? {mathMacros} : {}), ...(preamble ? {preamble} : {})});
  syncInlineControls(host, readOnly);
  if (fieldIndex < 0) return;
  const field = host.querySelectorAll<HTMLElement>(inlineFontTextSelector)[fieldIndex];
  if (field) {
    field.focus({preventScroll: true});
    setCaretAtOffset(field, caretOffset);
  }
}

function touchesFontGroup(host: HTMLElement, range: Range): boolean {
  return [...host.querySelectorAll('[data-visual-font]')].some(group => range.intersectsNode(group));
}

function compositionHost(target: EventTarget | null): EventTarget | null {
  if (!target) return null;
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  return element?.closest('.visual-editable, .visual-table-cell-editor, .visual-exam-field, [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable=""], input, textarea, math-field') ?? target;
}

function blockContentEnd(source: string, block: VisualBlock): number {
  if (block.kind !== 'paragraph' && block.kind !== 'item') return block.contentTo;
  let end = block.contentTo;
  while (end < source.length && (source[end] === ' ' || source[end] === '\t')) end++;
  return end === source.length || source[end] === '\r' || source[end] === '\n' ? end : block.contentTo;
}

function headingFontWeight(source: string): 'bold' | 'normal' | undefined {
  if (!/\\(?:textbf|textmd|textnormal)\{/.test(source)) return;
  const weights = new Set<'bold' | 'normal' | undefined>();
  const collect = (nodes: InlineNode[], weight?: 'bold' | 'normal') => {
    for (const node of nodes) {
      if (node.children) {
        if (node.kind === 'bold') collect(node.children, 'bold');
        else if (node.command === 'textmd' || node.command === 'textnormal') collect(node.children, 'normal');
        else collect(node.children, weight);
      } else if (node.text?.trim() && (node.kind !== 'opaque' || !['Comment', 'Label', 'Line break'].includes(node.text))) {
        weights.add(weight);
      }
    }
  };
  collect(parseInline(source));
  return weights.size === 1 ? weights.values().next().value : undefined;
}

function isEmptyBoundary(boundary: Range): boolean {
  if (boundary.toString()) return false;
  const fragment = boundary.cloneContents();
  return !fragment.querySelector('img, br, [data-latex]:not([hidden])');
}

const EditableBlock = memo(function EditableBlock({source, index, kind, command, headingNumber, mathMacros, preamble, readOnly, hidden, handlers, media, mediaEnabled, mediaSourcePath}: EditableProps) {
  const host = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const composingSource = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!host.current || composing.current || hidden) return;
    const current = serializeInline(host.current);
    const effective = kind === 'item' ? escapeListItemContent(current) : current;
    const focused = document.activeElement === host.current || host.current.contains(document.activeElement);
    const matchesTrailing = focused && (kind === 'paragraph' || kind === 'item')
      && effective.startsWith(source) && /^[ \t]*$/.test(effective.slice(source.length));
    if (effective !== source && !matchesTrailing) renderEditableInline(host.current, source, readOnly, mathMacros, preamble);
    else syncInlineControls(host.current, readOnly);
  }, [source, readOnly, kind, hidden, mathMacros, preamble]);
  useEffect(() => {
    if (!host.current || composing.current || hidden || !media || !mediaEnabled) return;
    return showInlineGraphics(host.current, media, mediaSourcePath);
  }, [source, readOnly, hidden, media, mediaEnabled, mediaSourcePath]);
  const commit = (discrete = false) => {if (host.current && !composing.current && !readOnly) handlers.onEdit(index, serializeInline(host.current), discrete ? -1 : index);};
  const headingLevel = command?.replace(/\*$/, '');
  return <div ref={element => {host.current = element; handlers.register(index, element);}}
    className={`visual-editable${kind === 'heading' ? ` visual-heading visual-${headingLevel}` : ''}`}
    contentEditable={!readOnly} suppressContentEditableWarning role="textbox" aria-multiline="true"
    aria-label={kind === 'heading' ? `Heading ${index + 1}` : kind === 'item' ? `List item ${index + 1}` : `Paragraph ${index + 1}`}
    aria-description={headingNumber ? `Heading number ${headingNumber}` : undefined}
    aria-readonly={readOnly} data-placeholder={kind === 'heading' ? 'Heading' : 'Write something…'}
    onFocus={() => handlers.onFocus(index)} onInput={() => commit()}
    onClick={event => {
      if (event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        handlers.onAltClick(index, event);
        return;
      }
      const token = (event.target as Element).closest<HTMLElement>('.visual-inline-math[role="button"]');
      if (!readOnly && token) handlers.onOpenFormula(index, token);
    }}
    onCompositionStart={() => {composing.current = true; composingSource.current = source;}}
    onCompositionEnd={() => {
      composing.current = false;
      if (host.current && composingSource.current !== source) renderEditableInline(host.current, source, readOnly, mathMacros, preamble);
      else commit();
      composingSource.current = null;
    }}
    onPaste={event => {
      event.preventDefault();
      if (readOnly || !host.current) return;
      const selection = window.getSelection();
      if (!selection?.rangeCount) return;
      const range = selection.getRangeAt(0);
      if (!host.current.contains(range.commonAncestorContainer)) return;
      const field = inlineFontTextEditor(event.target as Node);
      if (field && !field.contains(range.commonAncestorContainer)) return;
      const raw = event.clipboardData.getData('text/plain');
      const text = field || kind === 'heading' ? raw.replace(/[\r\n\t]+/g, ' ') : raw.replace(/\r\n?/g, '\n');
      insertPlainText(text);
      commit(true);
    }}
    onDrop={event => event.preventDefault()}
    onKeyDown={event => {
      if (readOnly || event.nativeEvent.isComposing) return;
      const field = inlineFontTextEditor(event.target as Node);
      if (field) {
        if (event.key === 'Enter') event.preventDefault();
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'a') {
          event.preventDefault();
          const selection = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(field);
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
        return;
      }
      const token = (event.target as Element).closest<HTMLElement>('.visual-inline-math[role="button"]');
      if (token && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        handlers.onOpenFormula(index, token);
        return;
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (host.current && range?.collapsed && host.current.contains(range.commonAncestorContainer)) {
          const boundary = document.createRange(); boundary.selectNodeContents(host.current);
          if (event.key === 'Backspace') boundary.setEnd(range.startContainer, range.startOffset);
          else boundary.setStart(range.endContainer, range.endOffset);
          if (isEmptyBoundary(boundary)) {event.preventDefault(); handlers.onBoundary(index, event.key === 'Backspace');}
        }
        return;
      }
      if (event.key !== 'Enter') return;
      event.preventDefault();
      if (event.shiftKey) {insertLineBreak(); commit(true); return;}
      const selection = window.getSelection();
      if (!host.current || !selection?.rangeCount) return;
      const caret = selection.getRangeAt(0);
      if (!host.current.contains(caret.commonAncestorContainer)) return;
      caret.deleteContents();
      const before = document.createRange(); before.selectNodeContents(host.current); before.setEnd(caret.startContainer, caret.startOffset);
      const after = document.createRange(); after.selectNodeContents(host.current); after.setStart(caret.startContainer, caret.startOffset);
      const left = document.createElement('div'); left.append(before.cloneContents());
      const right = document.createElement('div'); right.append(after.cloneContents());
      handlers.onEnter(index, serializeInline(left), serializeInline(right));
    }}/>;
});

const styles = [
  ['paragraph', 'Text'], ['section', 'Heading 1'], ['subsection', 'Heading 2'], ['subsubsection', 'Heading 3']
] as const;

type FormulaTarget = {snapshot: string; path: string} & (
  {inlineAt: number | null; displayAt: number | null; afterSelection: boolean; returnTo: Range | null}
  | {from: number; to: number; formula: NonNullable<ReturnType<typeof editableFormula>>});

interface VisualJumpOptions {
  preserveScroll?: boolean;
}

export interface VisualEditorHandle extends LatexEditorHandle {
  jumpTo(line: number, column?: number, options?: VisualJumpOptions): void;
  visibleSelectionOffset(): number | null;
  visibleBlockOffset(): number | null;
}

interface BlockMenu {
  index: number;
  x: number;
  y: number;
  snapshot: string;
  sourcePath: string;
  deletion: {range: {from: number; to: number}; label: string} | null;
  aiRange: {from: number; to: number; label: string} | null;
  pdfOffset: number | null;
  pdfExactColumn: boolean;
  returnFocus: HTMLElement | null;
}

const blockDeleteActions: Record<string, string> = {
  heading: 'Delete heading', paragraph: 'Delete paragraph', item: 'Delete list item',
  Question: 'Delete question',
  Table: 'Delete table', Figure: 'Delete figure', Diagram: 'Delete diagram',
  Equation: 'Delete formula', Equations: 'Delete formulas', 'Included file': 'Remove file link'
};

const examPartLabels = new Set(examZeroArgPartCommands.values());

function latexBlockPreviewDetail(raw: string): string | undefined {
  const text = raw
    .replace(/%[^\r\n]*/g, ' ')
    .replace(/\\(?:def|gdef|edef|xdef|let|newcommand|renewcommand|providecommand|setcounter|addtocounter|setlength|fontsize|selectfont|linespread|color|textcolor|hspace\*?|vspace\*?)\*?(?:\[[^\]]*\])?(?:\{[^{}]*\})*/g, ' ')
    .replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?/g, ' ')
    .replace(/[{}&$~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length < 3) return undefined;
  return text.length > 72 ? `${text.slice(0, 71).trimEnd()}…` : text;
}

const containerOpenPattern = /^\\begin\{(abstract|quote|quotation|center)\}/;
let cachedDocument: {source: string; emptyAt: number | null; result: ReturnType<typeof parseVisualDocument>} | null = null;

function documentWithPendingParagraph(source: string, emptyAt: number | null, preamble?: ExamPreambleInfo) {
  if (cachedDocument && cachedDocument.source === source && cachedDocument.emptyAt === emptyAt) {
    return cachedDocument.result;
  }
  const document = parseVisualDocument(source, preamble);
  if (emptyAt !== null && emptyAt <= document.bodyTo) {
    const wrapperIndex = document.blocks.findIndex(block =>
      block.kind === 'protected' && block.from < emptyAt && emptyAt < block.to
      && containerOpenPattern.test(source.slice(block.from, block.to))
    );
    if (wrapperIndex >= 0) {
      const wrapper = document.blocks[wrapperIndex]!;
      const container = containerOpenPattern.exec(source.slice(wrapper.from, wrapper.to))![1]!;
      const empty: VisualBlock = {kind: 'paragraph', from: emptyAt, to: emptyAt, contentFrom: emptyAt, contentTo: emptyAt, container};
      document.blocks.splice(wrapperIndex, 1, empty);
    } else {
      const empty: VisualBlock = {kind: 'paragraph', from: emptyAt, to: emptyAt, contentFrom: emptyAt, contentTo: emptyAt};
      const index = document.blocks.findIndex(block => block.from >= emptyAt);
      document.blocks.splice(index < 0 ? document.blocks.length : index, 0, empty);
    }
  }
  cachedDocument = {source, emptyAt, result: document};
  return document;
}

function isHiddenMetadata(block: VisualBlock) {
  return block.label === 'Page break' || block.label === 'Comment' || block.label === 'Label' || block.label === 'Document settings'
    || block.label === 'Layout spacing';
}

function firstContentOffset(source: string, block: VisualBlock): number {
  let offset = block.contentFrom;
  while (offset < block.contentTo && /\s/.test(source[offset]!)) offset++;
  return offset < block.contentTo ? offset : block.contentFrom;
}

function protectedBlockPdfOffset(source: string, block: VisualBlock, target?: EventTarget | null): number {
  const raw = source.slice(block.from, block.to);
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  // TeX and amsmath emit display-math SyncTeX records on the closing line (\] or \end{...}),
  // while opening/body lines only carry empty pre-display spacing boxes or no records at all.
  const isDisplayMath = block.label === 'Equation' || block.label === 'Equations'
    || /^\\begin\{(?:equation|align|gather|multline|flalign|alignat|eqnarray|displaymath)\*?\}/.test(raw);
  if (isDisplayMath) {
    const closeMatch = /(?:\\\]|\\end\{[^}]+\}|\$\$)\s*$/.exec(raw);
    if (closeMatch) return raw.slice(0, closeMatch.index).includes('\n') ? block.from + closeMatch.index : block.from;
    return block.contentFrom;
  }
  if (block.label === 'Figure' || block.label === 'Image') {
    const captionMatch = /^[ \t]*\\caption(?:\[[^\]\r\n]*\])?[ \t]*\{/m.exec(raw);
    if (element?.closest('figcaption') && captionMatch) return block.from + captionMatch.index;
    const mediaMatch = /^[ \t]*\\(?:includegraphics\*?|rule)\b/m.exec(raw);
    if (mediaMatch) return block.from + mediaMatch.index;
    if (captionMatch) return block.from + captionMatch.index;
  }
  if (block.label === 'Table') {
    const captionMatch = /^[ \t]*\\caption(?:\[[^\]\r\n]*\])?[ \t]*\{/m.exec(raw);
    if (element?.closest('caption') && captionMatch) return block.from + captionMatch.index;
    if (captionMatch) return block.from + captionMatch.index;
    const table = parseVisualTable(raw);
    const firstCell = table?.rows.flatMap(row => row.cells)[0];
    if (firstCell) return block.from + firstCell.from;
  }
  if (/^\\begin\{[^}]+\}/.test(raw)) {
    const firstNewline = raw.indexOf('\n');
    if (firstNewline >= 0) {
      let cursor = firstNewline + 1;
      while (cursor < raw.length) {
        const lineEnd = raw.indexOf('\n', cursor);
        const end = lineEnd < 0 ? raw.length : lineEnd;
        const lineText = raw.slice(cursor, end);
        const trimmed = lineText.trim();
        if (trimmed && !trimmed.startsWith('%') && !/^\\(?:centering|raggedright|raggedleft|label\{[^}]*\}|end\{[^}]+\})$/.test(trimmed)) {
          return block.from + cursor + (lineText.length - lineText.trimStart().length);
        }
        if (lineEnd < 0) break;
        cursor = lineEnd + 1;
      }
    }
  }
  return block.contentFrom;
}

function foldableSectionKeys(source: string, blocks: VisualBlock[], sections: ReturnType<typeof visualSections>) {
  const counts = new Map<string, number>();
  const keys = new Map<number, string>();
  for (const {index, endIndex} of sections.values()) {
    const {from, to} = blocks[index]!;
    const heading = source.slice(from, to);
    const count = counts.get(heading) ?? 0;
    counts.set(heading, count + 1);
    if (blocks.slice(index + 1, endIndex).some(block => !isHiddenMetadata(block))) keys.set(index, `${count}:${heading}`);
  }
  return keys;
}

export const VisualEditor = forwardRef<VisualEditorHandle, Props>(function VisualEditor({value, path, sourcePath = path, sourceValue = value, projectSource, extractSource, readOnly = false, onChange, onSave, onOpenCode, onCursorLineChange, onSyncToPdf, onEditWithAi, projectFiles, onOpenProjectFile, layout = null, toolbarHost, canEditRange, defaultInsertOffset = null, onSourcePosition, media, mediaEnabled = true, mediaSourceAt}, forwardedRef) {
  const [pendingParagraph, setPendingParagraph] = useState<number | null>(null);
  const pendingParagraphRef = useRef<number | null>(null);
  const pendingScaffold = useRef<number | null>(null);
  const setPending = (next: number | null) => { pendingParagraphRef.current = next; setPendingParagraph(next); };
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null);
  const highlightTimer = useRef<number | null>(null);
  const scrollFrame = useRef<number | null>(null);
  const examPreamble = useMemo(() => parseExamPreamble(value), [value]);
  const documentModel = useMemo(() => documentWithPendingParagraph(value, pendingParagraph, examPreamble), [value, pendingParagraph, examPreamble]);
  const [active, setActive] = useState<number | null>(null);
  const [selectionExists, setSelectionExists] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [formulaTarget, setFormulaTarget] = useState<FormulaTarget | null>(null);
  const [blockMenu, setBlockMenu] = useState<BlockMenu | null>(null);
  const [collapsedKeys, setCollapsedKeys] = useState(() => new Set<string>());
  useEffect(() => setCollapsedKeys(keys => keys.size ? new Set() : keys), [path]);
  const [drag, setDrag] = useState<{snapshot: string; index: number; move: VisualMove} | null>(null);
  const [dropMarker, setDropMarker] = useState<{index: number; side: VisualDrop['side']} | null>(null);
  const sections = useMemo(() => visualSections(documentModel.blocks), [documentModel]);
  const headingNumbers = useMemo(() => visualHeadingNumbers(value, documentModel), [value, documentModel]);
  const examNumbers = useMemo(() => visualExamNumbers(value, documentModel.blocks), [value, documentModel]);
  const examQuestions = useMemo(() => documentModel.blocks.filter(block => block.exam).map(block => block.exam!), [documentModel]);
  const hasExamQuestions = examQuestions.length > 0;
  const [expandSolutionTarget, setExpandSolutionTarget] = useState<{index: number; signal: number} | null>(null);
  const activeExamField = useRef<{index: number; host: HTMLElement} | null>(null);
  const sectionKeys = useMemo(() => foldableSectionKeys(value, documentModel.blocks, sections), [value, documentModel, sections]);
  const collapsedSections = useMemo(() => {
    const indexes = new Set<number>();
    for (const [index, key] of sectionKeys) {
      if (collapsedKeys.has(key)) indexes.add(index);
    }
    return indexes;
  }, [collapsedKeys, sectionKeys]);
  const hiddenRows = useMemo(() => {
    const hidden = new Set<number>();
    let foldedUntil = 0;
    documentModel.blocks.forEach((block, index) => {
      if (index < foldedUntil || isHiddenMetadata(block)) hidden.add(index);
      else if (collapsedSections.has(index)) foldedUntil = sections.get(index)!.endIndex;
    });
    return hidden;
  }, [documentModel, collapsedSections, sections]);
  const details = useMemo(() => parseDocumentDetails(value), [value]);
  const canEditDetails = !readOnly && details.some(detail => canEditRange?.(detail.from, detail.to) ?? true);
  const title = useMemo(() => documentTitle(value), [value]);
  const [, setHistoryVersion] = useState(0);
  const hosts = useRef(new Map<number, HTMLDivElement>());
  const rows = useRef(new Map<number, HTMLDivElement>());
  const editorRoot = useRef<HTMLDivElement>(null);
  const undoButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const savedSelection = useRef<Range | null>(null);
  const formatting = useRef(false);
  const composingNodes = useRef(new Set<EventTarget>());
  const hasActiveComposition = () => {
    for (const node of composingNodes.current) {
      if (node instanceof Node && !node.isConnected) composingNodes.current.delete(node);
    }
    return composingNodes.current.size > 0;
  };
  const lastInlineEdit = useRef<{source: string; from: number; content: string} | null>(null);
  const history = useRef<{
    past: string[];
    future: string[];
    sourcePast: string[];
    sourceFuture: string[];
    pastPending: Array<number | null>;
    futurePending: Array<number | null>;
    pastScaffold: boolean[];
    futureScaffold: boolean[];
    expected: string;
    expectedSource: string;
    sourcePath: string;
    lastEdit: number;
    lastBlock: number | string;
  }>({
    past: [], future: [], sourcePast: [], sourceFuture: [],
    pastPending: [], futurePending: [], pastScaffold: [], futureScaffold: [],
    expected: value, expectedSource: sourceValue, sourcePath, lastEdit: 0, lastBlock: -1
  });
  const latest = useRef(value); latest.current = value;
  const latestSource = useRef(sourceValue); latestSource.current = sourceValue;
  const projectSourceRef = useRef(projectSource); projectSourceRef.current = projectSource;
  const model = useRef(documentModel); model.current = documentModel;
  const activeBlock = active === null ? undefined : documentModel.blocks[active];
  const formulaDisabled = formulaTarget !== null && (readOnly || formulaTarget.snapshot !== value || formulaTarget.path !== sourcePath);
  const canChangeBlock = (block: VisualBlock) => !readOnly && (canEditRange?.(block.from, block.to) ?? true);
  const editable = Boolean(activeBlock && activeBlock.kind !== 'protected' && canChangeBlock(activeBlock));
  const examFieldEditable = Boolean(activeBlock?.exam && canChangeBlock(activeBlock));
  const canFormatInline = editable || examFieldEditable;
  const isCustomExamHeading = Boolean(activeBlock?.kind === 'heading' && activeBlock.command && getExamHeadingSpec(activeBlock.command, examPreamble));
  const historyAligned = history.current.sourcePath === sourcePath && history.current.expected === value;
  const canUndo = !readOnly && historyAligned && history.current.past.length > 0;
  const canRedo = !readOnly && historyAligned && history.current.future.length > 0;
  const lineAt = (offset: number) => value.slice(0, offset).split('\n').length;
  const update = (next: string, editGroup: number | string = -1, replacePending = false) => {
    if (readOnly || next === latest.current || onChange(next) === false) return false;
    const nextSource = extractSource ? extractSource(next) : next;
    const state = history.current;
    if (state.sourcePath !== sourcePath || state.expected !== latest.current) {
      state.past = []; state.future = []; state.sourcePast = []; state.sourceFuture = [];
      state.pastPending = []; state.futurePending = []; state.pastScaffold = []; state.futureScaffold = [];
      state.sourcePath = sourcePath; state.lastEdit = 0; state.lastBlock = -1;
    }
    if (!replacePending && (editGroup === -1 || state.lastBlock !== editGroup || Date.now() - state.lastEdit > 700)) {
      state.past.push(latest.current);
      state.sourcePast.push(latestSource.current);
      state.pastPending.push(pendingParagraphRef.current);
      state.pastScaffold.push(pendingScaffold.current !== null && pendingScaffold.current === pendingParagraphRef.current);
    }
    state.past = state.past.slice(-100);
    state.sourcePast = state.sourcePast.slice(-100);
    state.pastPending = state.pastPending.slice(-100);
    state.pastScaffold = state.pastScaffold.slice(-100);
    state.future = []; state.sourceFuture = [];
    state.futurePending = []; state.futureScaffold = [];
    state.expected = next;
    state.expectedSource = nextSource ?? next;
    state.lastEdit = Date.now(); state.lastBlock = editGroup;
    latest.current = next;
    if (nextSource !== null) latestSource.current = nextSource;
    pendingScaffold.current = null;
    setHistoryVersion(version => version + 1);
    return true;
  };
  useEffect(() => {
    const state = history.current;
    if (state.expected === value && state.sourcePath === sourcePath) return;
    // Preserve history across async multi-file projection load or sibling-file updates when the active source file itself is unchanged.
    if (state.sourcePath === sourcePath && state.expectedSource === sourceValue) {
      const mapSnapshot = projectSourceRef.current ?? ((snapshot: string) => snapshot);
      const nextPast = state.sourcePast.map(mapSnapshot);
      const nextFuture = state.sourceFuture.map(mapSnapshot);
      if (nextPast.every((item): item is string => item !== null) && nextFuture.every((item): item is string => item !== null)) {
        state.past = nextPast;
        state.future = nextFuture;
        state.pastPending = nextPast.map(() => null);
        state.futurePending = nextFuture.map(() => null);
        state.pastScaffold = nextPast.map(() => false);
        state.futureScaffold = nextFuture.map(() => false);
        state.expected = value;
        state.expectedSource = sourceValue;
        state.lastBlock = -1;
        latest.current = value;
        latestSource.current = sourceValue;
        pendingScaffold.current = null;
        savedSelection.current = null; setPending(null); setActive(null); setSelectionExists(false);
        setHistoryVersion(version => version + 1);
        return;
      }
    }
    // Disk reloads, AI updates, conflict resolutions and switching source files in a projection invalidate old history.
    history.current = {
      past: [], future: [], sourcePast: [], sourceFuture: [],
      pastPending: [], futurePending: [], pastScaffold: [], futureScaffold: [],
      expected: value, expectedSource: sourceValue, sourcePath, lastEdit: 0, lastBlock: -1
    };
    pendingScaffold.current = null;
    savedSelection.current = null; setPending(null); setActive(null); setSelectionExists(false); setHistoryVersion(version => version + 1);
  }, [value, sourceValue, sourcePath]);
  useEffect(() => {
    if (!blockMenu) return;
    if (blockMenu.snapshot !== value || blockMenu.sourcePath !== sourcePath || (readOnly && blockMenu.deletion)) {
      setBlockMenu(null);
      return;
    }
    menuRef.current?.querySelector('button')?.focus({preventScroll: true});
    const dismiss = () => setBlockMenu(null);
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) dismiss();
    };
    window.addEventListener('pointerdown', dismissOutside, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      window.removeEventListener('pointerdown', dismissOutside, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
    };
  }, [blockMenu, readOnly, sourcePath, value]);
  useEffect(() => {
    return () => {
      if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
      if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    };
  }, []);
  useEffect(() => {
    const remember = () => {
      const selection = window.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      const examHost = range ? examFieldEditor(range.commonAncestorContainer) : null;
      if (examHost && editorRoot.current?.contains(examHost) && range) {
        savedSelection.current = range.cloneRange();
        const resolvedOffset = examFieldPosition(examHost, range.startContainer, range.startOffset);
        onSourcePosition?.(resolvedOffset, false);
        onCursorLineChange?.(lineAt(resolvedOffset));
        setSelectionExists(Boolean(!range.collapsed && !touchesFontGroup(examHost, range)));
        return;
      }
      const host = active === null ? null : hosts.current.get(active);
      const inside = Boolean(range && host?.contains(range.commonAncestorContainer));
      if (inside && range) {
        savedSelection.current = range.cloneRange();
        const block = active !== null ? documentModel.blocks[active] : undefined;
        if (host && block && block.kind !== 'protected') {
          const sourceOffset = inlineSourceOffset(host, range.startContainer, range.startOffset);
          const resolvedOffset = block.contentFrom + (sourceOffset ?? 0);
          onSourcePosition?.(resolvedOffset, false);
          onCursorLineChange?.(lineAt(resolvedOffset));
        }
      }
      setSelectionExists(Boolean(host && range && inside && !range.collapsed && !touchesFontGroup(host, range)));
    };
    document.addEventListener('selectionchange', remember);
    return () => document.removeEventListener('selectionchange', remember);
  }, [active, documentModel, value, onCursorLineChange, onSourcePosition]);
  const revealBlock = (index: number) => {
    if (index < 0 || collapsedKeys.size === 0) return;
    const source = latest.current;
    const isCurrent = source === value && pendingParagraphRef.current === pendingParagraph;
    const blocks = isCurrent ? documentModel.blocks : documentWithPendingParagraph(source, pendingParagraphRef.current).blocks;
    const ranges = isCurrent ? sections : visualSections(blocks);
    const keys = isCurrent ? sectionKeys : foldableSectionKeys(source, blocks, ranges);
    const ancestors = [...ranges.values()]
      .filter(section => section.index < index && index < section.endIndex)
      .map(section => keys.get(section.index))
      .filter((key): key is string => key !== undefined && collapsedKeys.has(key));
    if (ancestors.length) {
      setCollapsedKeys(current => {
        const next = new Set(current);
        for (const key of ancestors) next.delete(key);
        return next;
      });
    }
  };
  const focusBlock = (index: number, end = false) => {
    if (index < 0) return;
    revealBlock(index);
    setActive(index);
    requestAnimationFrame(() => {
      const host = hosts.current.get(index);
      host?.focus();
      if (host) {const range = document.createRange(); range.selectNodeContents(host); range.collapse(!end); const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);}
    });
  };
  const visibleBlockOffset = (): number | null => {
    const frame = editorRoot.current?.querySelector('.visual-scroll')?.getBoundingClientRect();
    if (!frame?.height) return null;
    const anchor = frame.top + frame.height / 3;
    let nearest: {index: number; distance: number} | null = null;
    for (const [index, row] of rows.current) {
      const bounds = row.getBoundingClientRect();
      if (bounds.height === 0 || bounds.bottom <= frame.top || bounds.top >= frame.bottom) continue;
      const distance = Math.max(bounds.top - anchor, anchor - bounds.bottom, 0);
      if (!nearest || distance < nearest.distance) nearest = {index, distance};
    }
    return nearest ? documentModel.blocks[nearest.index]?.contentFrom ?? null : null;
  };
  useImperativeHandle(forwardedRef, () => ({
    visibleBlockOffset,
    visibleSelectionOffset() {
      const selection = window.getSelection();
      const focus = selection?.focusNode;
      if (!focus) return null;
      const cell = tableCellEditor(focus);
      const viewport = editorRoot.current?.querySelector('.visual-scroll')?.getBoundingClientRect();
      if (cell && editorRoot.current?.contains(cell)) {
        const bounds = cell.getBoundingClientRect();
        if (viewport?.height && (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom)) return null;
        return tableCellPosition(cell, focus, selection.focusOffset);
      }
      const examField = examFieldEditor(focus);
      if (examField && editorRoot.current?.contains(examField)) {
        const bounds = examField.getBoundingClientRect();
        if (viewport?.height && (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom)) return null;
        return examFieldPosition(examField, focus, selection.focusOffset);
      }
      const row = [...hosts.current].find(([, host]) => host.contains(focus));
      if (!row) return null;
      const [index, host] = row;
      if (hiddenRows.has(index)) return null;
      const bounds = host.getBoundingClientRect();
      if (viewport?.height && (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom)) return null;
      const block = documentModel.blocks[index];
      const offset = inlineSourceOffset(host, focus, selection.focusOffset);
      return block && offset !== null ? block.contentFrom + offset : null;
    },
    jumpTo(line, column, {preserveScroll = false} = {}) {
      const offset = visualLineOffset(value, line, column);
      const index = documentModel.blocks.findIndex(block => (block.to > offset || block.from === offset) && !isHiddenMetadata(block));
      let target = index;
      if (target < 0) {
        target = documentModel.blocks.length - 1;
        while (target >= 0 && isHiddenMetadata(documentModel.blocks[target]!)) target--;
      }
      const block = documentModel.blocks[target];
      if (!block) return;

      revealBlock(target);
      if (!preserveScroll) {
        setHighlightedIndex(target);
        if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
        highlightTimer.current = window.setTimeout(() => setHighlightedIndex(null), 2200);
      }
      onSourcePosition?.(Math.max(block.contentFrom, Math.min(offset, block.contentTo)), false);
      if (block.kind !== 'protected' || block.exam) setActive(target);
      if (block.exam?.solution && offset >= block.exam.solution.from && offset <= block.exam.solution.to) {
        setExpandSolutionTarget(current => ({index: target, signal: (current?.signal ?? 0) + 1}));
      }
      requestAnimationFrame(() => {
        const row = rows.current.get(target);
        if (!row || row.hidden) return;
        const host = hosts.current.get(target);
        if (host) {
          const relative = Math.max(0, offset - block.contentFrom);
          if (!focusInlineFontText(host, relative)) {
            host.focus({preventScroll: true});
            setCaretAtOffset(host, relative);
          }
        } else {
          const examField = examFieldAt(row, offset) ?? row.querySelector<HTMLElement>(examFieldSelector);
          const cell = !examField ? tableCellAt(row, offset) : undefined;
          if (examField) {
            const relative = Math.max(0, offset - Number(examField.dataset.visualExamFrom));
            if (!focusInlineFontText(examField, relative)) {
              examField.focus({preventScroll: true});
              setCaretAtOffset(examField, relative);
            }
          } else if (cell) {
            cell.focus({preventScroll: true});
            setCaretAtOffset(cell, offset - tableCellPosition(cell));
          } else if (!preserveScroll) row.querySelector<HTMLElement>('button')?.focus({preventScroll: true});
        }
        if (!preserveScroll) row.scrollIntoView?.({block: 'center', behavior: 'smooth'});
      });
      onCursorLineChange?.(line);
    },
    focus() {focusBlock(active ?? documentModel.blocks.findIndex(block => block.kind !== 'protected'));},
    runCommand(command) {
      if (command === 'selectAll') {
        const paper = editorRoot.current?.querySelector('.visual-paper');
        if (paper) window.getSelection()?.selectAllChildren(paper);
        return;
      }
      travel(command === 'undo' ? 'past' : 'future');
    }
  }));
  const currentDocumentModel = () => latest.current === value && pendingParagraphRef.current === pendingParagraph
    ? model.current
    : documentWithPendingParagraph(latest.current, pendingParagraphRef.current);
  const edit = (index: number, content: string, editGroup: number | string = index) => {
    if (formatting.current) return;
    const previous = latest.current;
    const currentModel = currentDocumentModel();
    const block = currentModel.blocks[index];
    if (!block || block.kind === 'protected' || !canChangeBlock(block)) return;
    const normalizedContent = block.kind === 'item' ? escapeListItemContent(content) : content;
    const last = lastInlineEdit.current;
    if (last?.source === previous && last.from === block.contentFrom && last.content === normalizedContent) return;
    const contentTo = blockContentEnd(previous, block);
    const next = replaceVisualRange(previous, block.contentFrom, contentTo, normalizedContent);
    const replacesScaffold = pendingScaffold.current !== null && block.from === pendingScaffold.current
      && history.current.sourcePath === sourcePath && history.current.expected === previous && history.current.past.length > 0;
    if (!update(next, editGroup, replacesScaffold)) {
      const host = hosts.current.get(index);
      if (host && next !== latest.current) {
        renderEditableInline(host, latest.current.slice(block.contentFrom, blockContentEnd(latest.current, block)), false, examPreamble.mathMacros, examPreamble);
        if (media && mediaEnabled) showInlineGraphics(host, media, mediaSourceAt?.(block.contentFrom) ?? path);
      }
      return;
    }
    pendingScaffold.current = null;
    if (block.kind === 'paragraph' && !normalizedContent.trim()) setPending(block.from);
    else if (pendingParagraphRef.current !== null) setPending(null);
    lastInlineEdit.current = {source: next, from: block.contentFrom, content: normalizedContent};
  };
  const editTableCell = (index: number, cell: TableCell, replacement: string, row: number, discrete = false) => {
    const currentModel = currentDocumentModel();
    const block = currentModel.blocks[index];
    if (!block || block.kind !== 'protected' || block.label !== 'Table' || !canChangeBlock(block)) return false;
    const table = parseVisualTable(latest.current.slice(block.from, block.to));
    const currentCell = table?.rows[row]?.cells.find(candidate => candidate.column === cell.column);
    if (!currentCell || !currentCell.editable) return false;
    const from = block.from + currentCell.from, to = block.from + currentCell.to;
    const normalized = replacement.replace(/^[ \t]+|[ \t]+$/g, '');
    if (latest.current.slice(from, to) === normalized) return true;
    if (!update(replaceVisualRange(latest.current, from, to, normalized), discrete ? -1 : `table:${index}:${row}:${cell.column}`)) return false;
    pendingScaffold.current = null;
    if (pendingParagraphRef.current !== null) setPending(null);
    return true;
  };
  const editExamRange = (index: number, from: number, to: number, replacement: string, editGroup: string, discrete = false) => {
    if (formatting.current) return true;
    const currentModel = currentDocumentModel();
    const block = currentModel.blocks[index];
    if (!block?.exam || !canChangeBlock(block)) return false;
    if (from < block.from || to > block.to || from > to) return false;
    if (canEditRange && !canEditRange(from, to)) return false;
    if (latest.current.slice(from, to) === replacement) return true;
    if (!update(replaceVisualRange(latest.current, from, to, replacement), discrete ? -1 : editGroup)) return false;
    pendingScaffold.current = null;
    if (pendingParagraphRef.current !== null) setPending(null);
    return true;
  };
  const toggleExamCorrect = (index: number, choiceIndex: number) => {
    const currentModel = currentDocumentModel();
    const block = currentModel.blocks[index];
    if (!block?.exam || !canChangeBlock(block)) return;
    const next = toggleExamChoiceCorrect(latest.current, block.exam, choiceIndex);
    if (next !== null && update(next, -1)) {
      pendingScaffold.current = null;
      if (pendingParagraphRef.current !== null) setPending(null);
    }
  };
  const switchExamLayout = (index: number, columns: ExamChoiceColumns) => {
    const currentModel = currentDocumentModel();
    const block = currentModel.blocks[index];
    if (!block?.exam || !canChangeBlock(block)) return;
    const next = switchExamChoiceLayout(latest.current, block.exam, columns, examPreamble);
    if (next !== null && update(next, -1)) {
      pendingScaffold.current = null;
      if (pendingParagraphRef.current !== null) setPending(null);
    }
  };
  const addExamQuestion = () => {
    const currentModel = currentDocumentModel();
    const existing = currentModel.blocks.filter(block => block.exam).map(block => block.exam!);
    const activeCurrent = active === null ? undefined : currentModel.blocks[active];
    const target = canEditRange
      ? (activeCurrent?.exam && canChangeBlock(activeCurrent) ? activeCurrent : [...currentModel.blocks].reverse().find(block => block.exam && canChangeBlock(block)) ?? [...currentModel.blocks].reverse().find(canChangeBlock))
      : activeCurrent?.exam ? activeCurrent : [...currentModel.blocks].reverse().find(block => block.exam);
    const fallbackAt = defaultInsertOffset !== null ? defaultInsertOffset : currentModel.bodyTo;
    const at = target ? target.to : fallbackAt;
    if (canEditRange && !canEditRange(at, at)) return;
    const newline = latest.current.includes('\r\n') ? '\r\n' : '\n';
    const template = buildNewExamQuestionTemplate(existing, examPreamble, newline);
    const before = latest.current.slice(0, at);
    const after = latest.current.slice(at);
    const prefixGap = before.trim() ? (before.endsWith(newline + newline) ? '' : before.endsWith(newline) ? newline : newline + newline) : '';
    const suffixGap = after.trim() && !after.startsWith(newline) ? newline + newline : '';
    const insertion = `${prefixGap}${template}${suffixGap}`;
    const next = replaceVisualRange(latest.current, at, at, insertion);
    if (!update(next, -1)) return;
    pendingScaffold.current = null;
    if (pendingParagraphRef.current !== null) setPending(null);
    const insertedAt = at + prefixGap.length;
    requestAnimationFrame(() => {
      const nextBlocks = documentWithPendingParagraph(latest.current, null).blocks;
      const newIndex = nextBlocks.findIndex(block => block.from === insertedAt);
      if (newIndex < 0) return;
      setActive(newIndex);
      const row = rows.current.get(newIndex);
      const stemField = row?.querySelector<HTMLElement>('[data-visual-exam-field="stem"]');
      if (stemField) {
        stemField.focus();
        const range = document.createRange();
        range.selectNodeContents(stemField);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      row?.scrollIntoView?.({block: 'center', behavior: 'smooth'});
    });
  };
  const syncMountedEditorsToSource = (source: string, nextBlocks: VisualBlock[]) => {
    const nextPreamble = parseExamPreamble(source);
    const nextMacros = nextPreamble.mathMacros;
    const collectSegmentFields = (segments: ExamBodySegment[], prefix: 'stem' | 'sol', fieldSources: Map<string, string>) => {
      segments.forEach((segment, segIdx) => {
        if (segment.kind === 'text') {
          fieldSources.set(`${prefix}:${segIdx}`, source.slice(segment.from, segment.to));
        } else if (segment.kind === 'list') {
          segment.items.forEach((item, itemIdx) => {
            fieldSources.set(`${prefix}:list:${segIdx}:${itemIdx}`, source.slice(item.contentFrom, item.contentTo));
          });
        }
      });
    };
    for (const [index, host] of hosts.current) {
      if (host.closest('[hidden]')) continue;
      const block = nextBlocks[index];
      if (!block || block.kind === 'protected') continue;
      const content = source.slice(block.contentFrom, blockContentEnd(source, block));
      if (serializeInline(host) !== content) {
        renderEditableInline(host, content, !canChangeBlock(block), nextMacros, nextPreamble);
      }
    }
    for (const [index, rowEl] of rows.current) {
      if (rowEl.hidden) continue;
      const block = nextBlocks[index];
      if (!block || block.kind !== 'protected') continue;
      if (block.exam) {
        const q = block.exam;
        const fieldSources = new Map<string, string>([['stem', source.slice(q.stemFrom, q.stemTo)]]);
        if (q.stemSegments) collectSegmentFields(q.stemSegments, 'stem', fieldSources);
        if (q.choices) {
          for (const item of q.choices.items) {
            fieldSources.set(`choice:${item.index}`, source.slice(item.contentFrom, item.contentTo));
          }
        }
        if (q.shortAnswer) {
          fieldSources.set('shortans', source.slice(q.shortAnswer.contentFrom, q.shortAnswer.contentTo));
        }
        if (q.solution) {
          if (q.solution.segments) collectSegmentFields(q.solution.segments, 'sol', fieldSources);
          else if (q.solution.editable) fieldSources.set('solution', source.slice(q.solution.contentFrom, q.solution.contentTo));
        }
        for (const fieldEl of rowEl.querySelectorAll<HTMLElement>(examFieldSelector)) {
          const fieldId = fieldEl.dataset.visualExamField;
          const fieldSource = fieldId ? fieldSources.get(fieldId) : undefined;
          if (fieldSource !== undefined && serializeInline(fieldEl) !== fieldSource) {
            renderEditableInline(fieldEl, fieldSource, !canChangeBlock(block), nextMacros, nextPreamble);
          }
        }
        // Also sync any embedded table cells inside segmented exam stems/solutions
        const tableSegments = [
          ...(q.stemSegments?.filter(s => s.kind === 'table') ?? []),
          ...(q.solution?.segments?.filter(s => s.kind === 'table') ?? [])
        ];
        if (tableSegments.length) {
          const tableWraps = rowEl.querySelectorAll<HTMLElement>('.visual-exam-table');
          tableSegments.forEach((seg, segIdx) => {
            const tableWrap = tableWraps[segIdx];
            const table = tableWrap ? parseVisualTable(source.slice(seg.from, seg.to)) : null;
            if (!table || !tableWrap) return;
            table.rows.forEach((tableRow, rowIndex) => {
              for (const cell of tableRow.cells) {
                const cellEl = tableWrap.querySelector<HTMLElement>(`[aria-label="Row ${rowIndex + 1}, column ${cell.column + 1}"]`);
                const cellSource = source.slice(seg.from + cell.from, seg.from + cell.to);
                if (cellEl && serializeInline(cellEl) !== cellSource) {
                  renderInline(cellEl, cellSource, {mathMacros: nextMacros, preamble: nextPreamble});
                }
              }
            });
          });
        }
        continue;
      }
      if (block.label !== 'Table') continue;
      const table = parseVisualTable(source.slice(block.from, block.to));
      if (!table) continue;
      table.rows.forEach((tableRow, rowIndex) => {
        for (const cell of tableRow.cells) {
          const cellEl = rowEl.querySelector<HTMLElement>(`[aria-label="Row ${rowIndex + 1}, column ${cell.column + 1}"]`);
          const cellSource = source.slice(block.from + cell.from, block.from + cell.to);
          if (cellEl && serializeInline(cellEl) !== cellSource) renderInline(cellEl, cellSource, {mathMacros: nextMacros, preamble: nextPreamble});
        }
      });
    }
  };
  const travel = (direction: 'past' | 'future') => {
    if (readOnly || hasActiveComposition()) return;
    const state = history.current;
    if (state.sourcePath !== sourcePath || state.expected !== latest.current) return;
    const next = state[direction].at(-1);
    const sourceBucket = direction === 'past' ? 'sourcePast' : 'sourceFuture';
    const oppositeSourceBucket = direction === 'past' ? 'sourceFuture' : 'sourcePast';
    const pendingBucket = direction === 'past' ? 'pastPending' : 'futurePending';
    const oppositePendingBucket = direction === 'past' ? 'futurePending' : 'pastPending';
    const scaffoldBucket = direction === 'past' ? 'pastScaffold' : 'futureScaffold';
    const oppositeScaffoldBucket = direction === 'past' ? 'futureScaffold' : 'pastScaffold';
    const nextSource = state[sourceBucket].at(-1);
    const nextPending = state[pendingBucket].at(-1) ?? null;
    const nextScaffold = state[scaffoldBucket].at(-1) ?? false;
    if (next === undefined || onChange(next) === false) return;
    const previous = latest.current;
    const previousSource = latestSource.current;
    const previousPending = pendingParagraphRef.current;
    const previousScaffold = pendingScaffold.current !== null && pendingScaffold.current === previousPending;
    state[direction].pop();
    state[sourceBucket].pop();
    state[pendingBucket].pop();
    state[scaffoldBucket].pop();
    state[direction === 'past' ? 'future' : 'past'].push(previous);
    state[oppositeSourceBucket].push(previousSource);
    state[oppositePendingBucket].push(previousPending);
    state[oppositeScaffoldBucket].push(previousScaffold);
    state.expected = next;
    state.expectedSource = nextSource ?? next;
    state.lastBlock = -1;
    latest.current = next;
    latestSource.current = state.expectedSource;
    pendingScaffold.current = nextScaffold ? nextPending : null;
    savedSelection.current = null;
    setPending(nextPending);
    const nextModel = documentWithPendingParagraph(next, nextPending);
    syncMountedEditorsToSource(next, nextModel.blocks);
    setSelectionExists(false); setHistoryVersion(version => version + 1);
  };
  const format = (command: 'bold' | 'italic' | 'underline') => {
    if (!canFormatInline || active === null) return;
    const selection = window.getSelection();
    const liveRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const liveExamField = liveRange ? examFieldEditor(liveRange.commonAncestorContainer) : null;
    const savedExamField = savedSelection.current ? examFieldEditor(savedSelection.current.commonAncestorContainer) : null;
    const examHost = (liveExamField && editorRoot.current?.contains(liveExamField) ? liveExamField : null)
      ?? (savedExamField && editorRoot.current?.contains(savedExamField) ? savedExamField : null)
      ?? (activeExamField.current?.index === active && activeExamField.current.host.isConnected ? activeExamField.current.host : null);
    if (examHost && examFieldEditable) {
      const range = liveRange && !liveRange.collapsed && examHost.contains(liveRange.commonAncestorContainer)
        ? liveRange
        : savedSelection.current;
      if (!range || range.collapsed || !examHost.contains(range.commonAncestorContainer) || touchesFontGroup(examHost, range)) return;
      const from = Number(examHost.dataset.visualExamFrom);
      const to = Number(examHost.dataset.visualExamTo);
      const fieldId = examHost.dataset.visualExamField ?? 'field';
      examHost.focus();
      if (range !== liveRange) {selection?.removeAllRanges(); selection?.addRange(range);}
      formatting.current = true;
      try {
        if (typeof document.execCommand === 'function') document.execCommand(command);
        else {const mark = document.createElement(command === 'bold' ? 'strong' : command === 'italic' ? 'em' : 'u'); mark.append(range.extractContents()); range.insertNode(mark);}
      } finally {formatting.current = false;}
      editExamRange(active, from, to, serializeInline(examHost), `exam:${active}:${fieldId}`, true);
      savedSelection.current = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
      return;
    }
    if (!editable) return;
    const host = hosts.current.get(active);
    if (!host) return;
    const range = liveRange && !liveRange.collapsed && host.contains(liveRange.commonAncestorContainer)
      ? liveRange
      : savedSelection.current;
    if (!range || range.collapsed || !host.contains(range.commonAncestorContainer) || touchesFontGroup(host, range)) return;
    host.focus();
    if (range !== liveRange) {selection?.removeAllRanges(); selection?.addRange(range);}
    formatting.current = true;
    try {
      if (typeof document.execCommand === 'function') document.execCommand(command);
      else {const mark = document.createElement(command === 'bold' ? 'strong' : command === 'italic' ? 'em' : 'u'); mark.append(range.extractContents()); range.insertNode(mark);}
    } finally {formatting.current = false;}
    edit(active, serializeInline(host), -1);
    savedSelection.current = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  };
  const changeStyle = (style: string) => {
    if (!activeBlock || active === null || !editable) return;
    const previous = latest.current;
    const currentModel = currentDocumentModel();
    const block = currentModel.blocks[active];
    if (!block) return;
    const next = setVisualStyle(previous, block, style);
    if (update(next)) { pendingScaffold.current = null; if (pendingParagraphRef.current !== null) setPending(null); }
    focusBlock(active, true);
  };
  const makeList = (type: 'itemize' | 'enumerate') => {
    if (!activeBlock || active === null || !editable) return;
    const block = currentDocumentModel().blocks[active];
    if (!block) return;
    if (update(setVisualList(latest.current, block, type))) { pendingScaffold.current = null; if (pendingParagraphRef.current !== null) setPending(null); }
    focusBlock(active, true);
  };
  const addParagraph = (atEnd = false) => {
    if (pendingParagraphRef.current !== null) {focusBlock(currentDocumentModel().blocks.findIndex(block => block.from === pendingParagraphRef.current)); return;}
    const currentModel = currentDocumentModel();
    const activeCurrent = active === null ? undefined : currentModel.blocks[active];
    const target = canEditRange
      ? (!atEnd && activeCurrent && canChangeBlock(activeCurrent) ? activeCurrent : [...currentModel.blocks].reverse().find(canChangeBlock))
      : !atEnd ? activeCurrent : undefined;
    const fallbackAt = defaultInsertOffset !== null ? defaultInsertOffset : currentModel.bodyTo;
    const at = target ? target.listTo ?? target.to : fallbackAt;
    if (canEditRange && !canEditRange(at, at)) return;
    if (!target && defaultInsertOffset === at) {
      const before = latest.current.slice(0, at);
      const after = latest.current.slice(at);
      if (/(?:^|\r?\n[ \t]*\r?\n)$/.test(before) && /^(?:\r?\n[ \t]*\r?\n|$)/.test(after)) {
        pendingScaffold.current = null;
        setPending(at);
        focusBlock(currentModel.blocks.filter(block => block.from < at).length);
        return;
      }
    }
    const result = insertVisualParagraph(latest.current, at, currentModel.blocks);
    if (update(result.source)) {
      pendingScaffold.current = result.emptyAt ?? null;
      setPending(result.emptyAt ?? null);
      focusBlock(result.focusIndex);
    }
  };
  const splitBlock = (index: number, before: string, after: string) => {
    const currentModel = currentDocumentModel();
    const block = currentModel.blocks[index];
    const previous = latest.current;
    const result = splitVisualBlock(previous, currentModel.blocks, index, before, after);
    if (!result) return;
    const originalContent = block ? previous.slice(block.contentFrom, blockContentEnd(previous, block)) : '';
    const createsScaffold = Boolean(
      block && block.kind !== 'item' && result.emptyAt !== undefined
      && ((!after && before === originalContent) || (block.kind === 'paragraph' && !before && after === originalContent))
    );
    if (update(result.source)) {
      pendingScaffold.current = createsScaffold ? (result.emptyAt ?? null) : null;
      setPending(result.emptyAt ?? null);
      focusBlock(result.focusIndex);
    }
  };
  const joinBlocks = (index: number, backward: boolean) => {
    const currentModel = currentDocumentModel();
    const previousIndex = backward ? index - 1 : index;
    const previous = currentModel.blocks[previousIndex], current = currentModel.blocks[previousIndex + 1];
    if (!previous || !current) return;
    const pendingMatch = current.from === pendingParagraphRef.current
      ? 'current'
      : previous.from === pendingParagraphRef.current
        ? 'previous'
        : null;
    if (pendingMatch !== null) {
      const pendingBlock = pendingMatch === 'current' ? current : previous;
      const focusAtEnd = pendingMatch === 'current';
      const state = history.current;
      if (pendingScaffold.current === pendingBlock.from && state.sourcePath === sourcePath && state.expected === latest.current && state.past.length > 0) {
        const reverted = state.past.at(-1)!;
        const revertedSource = state.sourcePast.at(-1);
        const revertedPending = state.pastPending.at(-1) ?? null;
        const revertedScaffold = state.pastScaffold.at(-1) ?? false;
        if (onChange(reverted) === false) return;
        state.past.pop();
        state.sourcePast.pop();
        state.pastPending.pop();
        state.pastScaffold.pop();
        state.expected = reverted;
        state.expectedSource = revertedSource ?? reverted;
        state.lastBlock = -1;
        latest.current = reverted;
        latestSource.current = state.expectedSource;
        pendingScaffold.current = revertedScaffold ? revertedPending : null;
        savedSelection.current = null;
        setPending(revertedPending);
        const revertedModel = documentWithPendingParagraph(reverted, revertedPending);
        syncMountedEditorsToSource(reverted, revertedModel.blocks);
        setSelectionExists(false);
        setHistoryVersion(version => version + 1);
        focusBlock(previousIndex, focusAtEnd);
        return;
      }
      if (pendingMatch === 'current') {
        pendingScaffold.current = null; setPending(null); focusBlock(previousIndex, true); return;
      }
    }
    const result = mergeVisualBlocks(latest.current, previous, current);
    if (result !== null && update(result)) {pendingScaffold.current = null; setPending(null); focusBlock(previousIndex, true);}
  };

  const openNewFormula = () => {
    if (readOnly || !documentModel.complete) return;
    const selection = window.getSelection();
    const liveRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const liveExamField = liveRange ? examFieldEditor(liveRange.commonAncestorContainer) : null;
    const savedExamField = savedSelection.current ? examFieldEditor(savedSelection.current.commonAncestorContainer) : null;
    const activeExamEl = (liveExamField && editorRoot.current?.contains(liveExamField) ? liveExamField : null)
      ?? (savedExamField && editorRoot.current?.contains(savedExamField) ? savedExamField : null);
    const cursorBlock = liveRange && [...hosts.current].find(([index, host]) => !hiddenRows.has(index) && host.contains(liveRange.commonAncestorContainer));
    const index = cursorBlock ? cursorBlock[0] : active;
    const block = index === null ? undefined : documentModel.blocks[index];
    const host = index === null ? undefined : hosts.current.get(index);
    const range = cursorBlock ? liveRange : activeExamEl && liveRange && activeExamEl.contains(liveRange.commonAncestorContainer) ? liveRange : savedSelection.current;
    const effectiveHost = host ?? (activeExamEl && block?.exam ? activeExamEl : undefined);
    const returnTo = effectiveHost && range && effectiveHost.contains(range.commonAncestorContainer) ? range.cloneRange() : null;
    let inlineAt: number | null = null;
    if (activeExamEl && block?.exam && returnTo && activeExamEl.contains(returnTo.commonAncestorContainer) && !touchesFontGroup(activeExamEl, returnTo) && canChangeBlock(block)) {
      const fieldFrom = Number(activeExamEl.dataset.visualExamFrom);
      const fieldTo = Number(activeExamEl.dataset.visualExamTo);
      if (serializeInline(activeExamEl) === value.slice(fieldFrom, fieldTo)) {
        const offset = inlineSourceOffset(activeExamEl, returnTo.endContainer, returnTo.endOffset);
        if (offset !== null) {
          const at = fieldFrom + offset;
          if (canEditRange?.(at, at) ?? true) inlineAt = at;
        }
      }
    } else if (host && block && returnTo && !touchesFontGroup(host, returnTo) && canChangeBlock(block) && serializeInline(host) === value.slice(block.contentFrom, blockContentEnd(value, block))) {
      const offset = inlineSourceOffset(host, returnTo.endContainer, returnTo.endOffset);
      const inComment = offset !== null && [...host.querySelectorAll<HTMLElement>('[data-latex^="%"]')].some(token => {
        const comment = token.dataset.latex!;
        const start = inlineTokenOffset(host, token);
        return start !== null && !comment.endsWith('\n') && offset === start + comment.length;
      });
      if (offset !== null && !inComment) {
        const at = block.contentFrom + offset;
        if (canEditRange?.(at, at) ?? true) inlineAt = at;
      }
    }
    const following = index === null ? undefined : documentModel.blocks[index + 1];
    const afterBlock = following?.label === 'Label' ? following.to : block?.listTo ?? block?.to;
    const displayAt = [afterBlock, documentModel.bodyTo, ...documentModel.blocks.slice().reverse().map(row => row.listTo ?? row.to), defaultInsertOffset ?? undefined]
      .filter((offset): offset is number => offset !== undefined)
      .map(offset => value[offset - 1] === '\r' && value[offset] === '\n' ? offset - 1 : offset)
      .find(offset => canEditRange?.(offset, offset) ?? true) ?? null;
    setFormulaTarget({snapshot: value, path: sourcePath, inlineAt, displayAt, afterSelection: returnTo?.collapsed === false, returnTo});
  };
  const openExistingFormula = (from: number, to: number) => {
    if (readOnly || !documentModel.complete || (canEditRange && !canEditRange(from, to))) return;
    const formula = editableFormula(value.slice(from, to));
    if (formula) setFormulaTarget({snapshot: value, path: sourcePath, from, to, formula});
  };
  const examFieldFormulaRange = (host: HTMLElement, token: HTMLElement) => {
    const raw = token.dataset.latex;
    const fieldFrom = Number(host.dataset.visualExamFrom);
    const fieldTo = Number(host.dataset.visualExamTo);
    if (!raw || Number.isNaN(fieldFrom) || Number.isNaN(fieldTo) || serializeInline(host) !== value.slice(fieldFrom, fieldTo)) return null;
    const relative = inlineTokenOffset(host, token);
    if (relative === null) return null;
    const from = fieldFrom + relative;
    const to = from + raw.length;
    return value.slice(from, to) === raw ? {from, to} : null;
  };
  const inlineFormulaRange = (index: number, token: HTMLElement) => {
    const examHost = examFieldEditor(token);
    if (examHost) return examFieldFormulaRange(examHost, token);
    const block = documentModel.blocks[index], host = hosts.current.get(index);
    const raw = token.dataset.latex;
    if (!block || !host || !raw || serializeInline(host) !== value.slice(block.contentFrom, blockContentEnd(value, block))) return null;
    const relative = inlineTokenOffset(host, token);
    if (relative === null) return null;
    const from = block.contentFrom + relative;
    const to = from + raw.length;
    return value.slice(from, to) === raw ? {from, to} : null;
  };
  const openInlineFormula = (index: number, token: HTMLElement) => {
    const range = inlineFormulaRange(index, token);
    if (range) openExistingFormula(range.from, range.to);
  };
  const openExamInlineFormula = (host: HTMLElement, token: HTMLElement) => {
    const range = examFieldFormulaRange(host, token);
    if (range) openExistingFormula(range.from, range.to);
  };
  const closeFormula = () => {
    const range = !formulaDisabled && formulaTarget && 'returnTo' in formulaTarget ? formulaTarget.returnTo : null;
    setFormulaTarget(null);
    if (range) requestAnimationFrame(() => {
      if (!range.commonAncestorContainer.isConnected || latest.current !== value) return;
      const selection = window.getSelection();
      selection?.removeAllRanges(); selection?.addRange(range);
    });
  };
  const applyFormula = (expression: string, inline: boolean) => {
    if (!formulaTarget || formulaDisabled || formulaTarget.snapshot !== latest.current) return false;
    const newline = value.includes('\r\n') ? '\r\n' : '\n';
    const body = expression.replace(/\r?\n/g, newline);
    let from: number, to: number, replacement: string;
    const insertedInline = 'inlineAt' in formulaTarget && inline;
    if ('formula' in formulaTarget) {
      const {formula} = formulaTarget;
      if (expression === formula.expression.trim()) {closeFormula(); return true;}
      const leading = /^\s*/.exec(formula.expression)![0];
      const trailing = /\s*$/.exec(formula.expression)![0];
      ({from, to} = formulaTarget);
      replacement = `${formula.opening}${leading}${body}${trailing}${formula.closing}`;
    } else {
      const at = inline ? formulaTarget.inlineAt : formulaTarget.displayAt;
      if (at === null) return false;
      from = to = at;
      if (inline) {
        replacement = `\\(${body}\\)`;
      } else {
        const before = at === 0 || value[at - 1] === '\n' ? '' : newline;
        const after = at === value.length || /^\r?\n/.test(value.slice(at)) ? '' : newline;
        replacement = `${before}\\[${newline}${body}${newline}\\]${after}`;
      }
    }
    if (canEditRange && !canEditRange(from, to)) return false;
    const next = replaceVisualRange(value, from, to, replacement);
    if (!update(next)) return false;
    pendingScaffold.current = null;
    setPending(null);
    savedSelection.current = null;
    setFormulaTarget(null);
    if ('displayAt' in formulaTarget && !inline && collapsedKeys.size) {
      const index = parseVisualDocument(next).blocks.findIndex(block => block.label === 'Equation' && block.from >= from && block.from < from + replacement.length);
      revealBlock(index);
    }
    if (insertedInline) requestAnimationFrame(() => {
      if (latest.current !== next) return;
      const index = model.current.blocks.findIndex(block => block.from <= from && from < block.to);
      const block = model.current.blocks[index];
      const rowEl = rows.current.get(index);
      const examHost = block?.exam && rowEl ? examFieldAt(rowEl, from) : undefined;
      const host = examHost ?? hosts.current.get(index);
      if (!host || !block) return;
      const baseOffset = examHost ? Number(examHost.dataset.visualExamFrom) : block.contentFrom;
      const relative = from - baseOffset;
      const token = [...host.querySelectorAll<HTMLElement>('.visual-inline-math')].find(element => inlineTokenOffset(host, element) === relative);
      if (!token) return;
      host.focus({preventScroll: true});
      const range = document.createRange();
      range.setStartAfter(token); range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges(); selection?.addRange(range);
    });
    return true;
  };

  const sourceOffsetAt = (index: number, block: VisualBlock, event: React.MouseEvent): { offset: number; hasPointerOffset: boolean; hasExactColumn: boolean } => {
    const pointer = event.clientX !== 0 || event.clientY !== 0;
    const selection = window.getSelection();
    const caret = pointer ? document.caretRangeFromPoint?.(event.clientX, event.clientY)
      : selection?.rangeCount ? selection.getRangeAt(0) : null;
    const targetEl = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null;
    const caretEl = caret ? (caret.startContainer instanceof Element ? caret.startContainer : caret.startContainer.parentElement) : null;
    const opaqueToken = targetEl?.closest<HTMLElement>('[data-latex]') ?? caretEl?.closest<HTMLElement>('[data-latex]') ?? null;
    const examField = examFieldEditor(event.target as Node);
    if (examField) {
      if (opaqueToken && examField.contains(opaqueToken)) {
        const tokenOffset = inlineTokenOffset(examField, opaqueToken);
        if (tokenOffset !== null) {
          return { offset: Number(examField.dataset.visualExamFrom) + tokenOffset, hasPointerOffset: true, hasExactColumn: true };
        }
      }
      const hasCaret = Boolean(caret && examField.contains(caret.startContainer));
      return {
        offset: examFieldPosition(examField, hasCaret ? caret!.startContainer : undefined, hasCaret ? caret!.startOffset : 0),
        hasPointerOffset: hasCaret,
        hasExactColumn: true
      };
    }
    const cell = tableCellEditor(event.target as Node)
      ?? targetEl?.closest('td, th')?.querySelector<HTMLElement>('[data-visual-cell-from]')
      ?? null;
    if (cell) {
      if (opaqueToken && cell.contains(opaqueToken)) {
        const tokenOffset = inlineTokenOffset(cell, opaqueToken);
        if (tokenOffset !== null) {
          return { offset: Number(cell.dataset.visualCellFrom) + tokenOffset, hasPointerOffset: true, hasExactColumn: true };
        }
      }
      const hasCaret = Boolean(caret && cell.contains(caret.startContainer));
      return {
        offset: tableCellPosition(cell, hasCaret ? caret!.startContainer : undefined, hasCaret ? caret!.startOffset : 0),
        hasPointerOffset: hasCaret,
        hasExactColumn: true
      };
    }
    const host = hosts.current.get(index);
    if (!host) return { offset: protectedBlockPdfOffset(value, block, event.target), hasPointerOffset: false, hasExactColumn: false };
    const offset = opaqueToken && host.contains(opaqueToken) ? inlineTokenOffset(host, opaqueToken)
      : caret ? inlineSourceOffset(host, caret.startContainer, caret.startOffset) : null;
    if (offset !== null) return { offset: block.contentFrom + offset, hasPointerOffset: true, hasExactColumn: true };
    return { offset: firstContentOffset(value, block), hasPointerOffset: false, hasExactColumn: false };
  };

  const openBlockMenu = (index: number, block: VisualBlock, event: React.MouseEvent<HTMLDivElement>) => {
    setBlockMenu(null);
    if (formulaTarget || detailsOpen) return;
    const token = event.target instanceof Element ? event.target.closest<HTMLElement>('.visual-inline-math') : null;
    const range = !readOnly && documentModel.complete && !inlineFontTextEditor(event.target as Node)
      ? token ? inlineFormulaRange(index, token) : visualBlockDeletionRange(value, documentModel, index)
      : null;
    const deletion = range && (canEditRange?.(range.from, range.to) ?? true)
      ? {range, label: token ? 'Delete inline formula' : blockDeleteActions[block.label ?? block.kind] ?? 'Delete block'}
      : null;
    const pdfTarget = onSyncToPdf ? sourceOffsetAt(index, block, event) : null;
    const pdfOffset = pdfTarget ? pdfTarget.offset : null;
    const sectionRange = block.kind === 'heading' ? sections.get(index) : undefined;
    const aiEnd = sectionRange
      ? (documentModel.blocks[sectionRange.endIndex - 1]?.to ?? block.to)
      : block.to;
    const aiRange = !readOnly && onEditWithAi
      ? {
          from: block.from,
          to: aiEnd,
          label: sectionRange ? 'Sửa mục này với AI' : block.exam ? 'Sửa câu này với AI' : 'Sửa phần này với AI'
        }
      : null;
    if (!deletion && pdfOffset === null && !aiRange) return;
    event.preventDefault();
    const row = event.currentTarget;
    const bounds = row.getBoundingClientRect();
    const anchored = event.clientX !== 0 || event.clientY !== 0;
    const focused = document.activeElement;
    const itemCount = (pdfOffset !== null ? 1 : 0) + (aiRange ? 1 : 0) + (deletion ? 1 : 0);
    setBlockMenu({
      index, deletion, aiRange, pdfOffset, pdfExactColumn: pdfTarget?.hasExactColumn ?? false, snapshot: value, sourcePath,
      x: Math.max(0, Math.min(anchored ? event.clientX : bounds.left, window.innerWidth - 200)),
      y: Math.max(0, Math.min(anchored ? event.clientY : bounds.top, window.innerHeight - (itemCount * 36 + 12))),
      returnFocus: focused instanceof HTMLElement && row.contains(focused) ? focused : hosts.current.get(index) ?? row.querySelector('button')
    });
  };

  const editWithAiFromMenu = () => {
    if (!blockMenu?.aiRange) return;
    const target = blockMenu.aiRange;
    setBlockMenu(null);
    if (blockMenu.snapshot !== latest.current || blockMenu.sourcePath !== sourcePath) return;
    onEditWithAi?.(target);
  };

  const jumpToPdfFromMenu = () => {
    if (!blockMenu || blockMenu.pdfOffset === null) return;
    setBlockMenu(null);
    if (blockMenu.snapshot !== latest.current || blockMenu.sourcePath !== sourcePath) return;
    const {line, column} = visualLineColumn(value, blockMenu.pdfOffset);
    blockMenu.returnFocus?.focus({preventScroll: true});
    onSyncToPdf?.(line, blockMenu.pdfExactColumn ? column : 1);
  };

  const deleteBlockFromMenu = () => {
    if (!blockMenu?.deletion) return;
    setBlockMenu(null);
    const {from, to} = blockMenu.deletion.range;
    if (readOnly || blockMenu.snapshot !== latest.current || blockMenu.sourcePath !== sourcePath || !(canEditRange?.(from, to) ?? true)) return;
    const next = replaceVisualRange(blockMenu.snapshot, from, to, '');
    const blocks = parseVisualDocument(next).blocks;
    const following = blocks.findIndex(block => block.to > from);
    const index = following < 0 ? blocks.length - 1 : following;
    if (!update(next)) return;
    pendingScaffold.current = null;
    setPending(null);
    savedSelection.current = null;
    setSelectionExists(false);
    revealBlock(index);
    setActive(index < 0 ? null : index);
    requestAnimationFrame(() => {
      const row = rows.current.get(index);
      const target = row && !row.hidden ? hosts.current.get(index) ?? row.querySelector('button') : undefined;
      (target ?? undoButtonRef.current)?.focus({preventScroll: true});
    });
  };

  const stopDrag = () => {setDrag(null); setDropMarker(null);};
  const planBlockMove = (index: number): VisualMove | null => {
    const move = planVisualMove(value, documentModel, index, sections);
    if (!move || !canEditRange) return move;
    const drops = move.drops.filter(drop => canEditRange(Math.min(move.range.from, drop.offset), Math.max(move.range.to, drop.offset)));
    return drops.length ? {...move, drops} : null;
  };
  const commitMove = (snapshot: string, move: VisualMove, drop: VisualDrop) => {
    if (readOnly || snapshot !== latest.current) return;
    const result = moveVisualBlock(snapshot, move, drop);
    if (!result) return;
    if (!update(result.source)) return;
    pendingScaffold.current = null;
    setPending(null);
    savedSelection.current = null;
    const index = parseVisualDocument(result.source).blocks.findIndex(block => block.from === result.offset);
    setActive(index < 0 ? null : index);
    requestAnimationFrame(() => rows.current.get(index)?.querySelector<HTMLElement>('.visual-grip')?.focus());
  };
  const availableDrops = useMemo(() => {
    const targets = new Map<number, {before?: VisualDrop; after?: VisualDrop}>();
    if (!drag || drag.snapshot !== value || readOnly) return targets;
    for (const drop of drag.move.drops) {
      let index = drop.index;
      if (drop.sectionIndex !== undefined) {
        while (index > drop.sectionIndex && hiddenRows.has(index)) index--;
      }
      if (hiddenRows.has(index) || (drop.sectionIndex === undefined && drop.side === 'after' && collapsedSections.has(index))) continue;
      const edges = targets.get(index) ?? {};
      edges[drop.side] = drop;
      targets.set(index, edges);
    }
    return targets;
  }, [drag, value, readOnly, hiddenRows, collapsedSections]);
  const dragTarget = (index: number, event: DragEvent<HTMLDivElement>) => {
    const options = availableDrops.get(index);
    if (!options) return undefined;
    const rect = event.currentTarget.getBoundingClientRect();
    const lowerHalf = event.clientY > rect.top + rect.height / 2;
    return lowerHalf ? options.after ?? options.before : options.before ?? options.after;
  };

  const rememberVisibleBlock = (viewport: HTMLDivElement) => {
    if (!onSourcePosition || viewport.clientHeight === 0) return;
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = null;
      const frame = viewport.getBoundingClientRect();
      const activeHost = active === null ? undefined : hosts.current.get(active);
      if (activeHost && activeHost.contains(document.activeElement)) {
        const bounds = activeHost.getBoundingClientRect();
        if (bounds.top < frame.bottom && bounds.bottom > frame.top) return;
      }
      const offset = visibleBlockOffset();
      if (offset !== null) onSourcePosition(offset, false);
    });
  };

  const wordCount = useMemo(() => {
    const parts: string[] = [];
    for (const block of documentModel.blocks) {
      if (block.kind !== 'protected') {
        parts.push(value.slice(block.contentFrom, block.contentTo));
      } else if (block.exam) {
        const q = block.exam;
        parts.push(value.slice(q.stemFrom, q.stemTo));
        if (q.choices) {
          for (const item of q.choices.items) parts.push(value.slice(item.contentFrom, item.contentTo));
        }
        if (q.shortAnswer) parts.push(value.slice(q.shortAnswer.contentFrom, q.shortAnswer.contentTo));
        if (q.solution) parts.push(value.slice(q.solution.contentFrom, q.solution.contentTo));
      }
    }
    return parts.join(' ').trim().split(/\s+/).filter(Boolean).length;
  }, [documentModel, value]);

  const handleAltClick = (index: number, event: React.MouseEvent) => {
    if (!event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    const block = documentModel.blocks[index];
    if (!block) return;
    const target = sourceOffsetAt(index, block, event);
    if (target.hasPointerOffset) {
      const {line, column} = visualLineColumn(value, target.offset);
      onSyncToPdf?.(line, column);
    } else {
      onSyncToPdf?.(lineAt(target.offset));
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || detailsOpen || formulaTarget || blockMenu) return;
    if (event.altKey && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'j') {
      event.preventDefault();
      event.stopPropagation();
      const examField = examFieldEditor(document.activeElement);
      if (examField && editorRoot.current?.contains(examField)) {
        const selection = window.getSelection();
        const hasSelection = Boolean(selection?.focusNode && examField.contains(selection.focusNode));
        const offset = examFieldPosition(examField, hasSelection ? selection!.focusNode! : undefined, hasSelection ? selection!.focusOffset : 0);
        const {line, column} = visualLineColumn(value, offset);
        if (hasSelection) onSyncToPdf?.(line, column);
        else onSyncToPdf?.(line);
        return;
      }
      const cell = tableCellEditor(document.activeElement);
      if (cell && editorRoot.current?.contains(cell)) {
        const selection = window.getSelection();
        const hasSelection = Boolean(selection?.focusNode && cell.contains(selection.focusNode));
        const offset = tableCellPosition(cell, hasSelection ? selection!.focusNode! : undefined, hasSelection ? selection!.focusOffset : 0);
        const {line, column} = visualLineColumn(value, offset);
        if (hasSelection) onSyncToPdf?.(line, column);
        else onSyncToPdf?.(line);
        return;
      }
      if (active !== null && documentModel.blocks[active]) {
        const block = documentModel.blocks[active];
        const host = hosts.current.get(active);
        const selection = window.getSelection();
        if (host && selection?.rangeCount && host.contains(selection.getRangeAt(0).commonAncestorContainer)) {
          const range = selection.getRangeAt(0);
          const relOffset = inlineSourceOffset(host, range.startContainer, range.startOffset);
          if (relOffset !== null) {
            const {line, column} = visualLineColumn(value, block.contentFrom + relOffset);
            onSyncToPdf?.(line, column);
            return;
          }
        }
        const fallbackOffset = block.kind === 'protected'
          ? protectedBlockPdfOffset(value, block)
          : firstContentOffset(value, block);
        onSyncToPdf?.(lineAt(fallbackOffset));
        return;
      }
      const visibleOffset = visibleBlockOffset();
      onSyncToPdf?.(visibleOffset !== null ? lineAt(visibleOffset) : undefined);
      return;
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 's') {event.preventDefault(); onSave();}
    if (key === 'z') {event.preventDefault(); travel(event.shiftKey ? 'future' : 'past');}
    if (key === 'y' && !event.shiftKey) {event.preventDefault(); travel('future');}
    if (key === 'b' || key === 'i' || key === 'u') {event.preventDefault(); format(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline');}
  };

  const fallbackShortcut = useRef<(event: globalThis.KeyboardEvent) => void>(() => {});
  fallbackShortcut.current = (event) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)) return;
    if (detailsOpen || formulaTarget || blockMenu) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && !(key === 'y' && !event.shiftKey)) return;
    if (!editorRoot.current || editorRoot.current.closest('[hidden]')) return;
    if (document.querySelector('[role="dialog"]')) return;
    const target = event.target instanceof Element ? event.target : document.activeElement;
    if (target && (editorRoot.current.contains(target) || toolbarHost?.contains(target))) return;
    if (target && target !== document.body && target !== document.documentElement) {
      if (target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], math-field, .cm-editor, .ai-chat-panel')) return;
    }
    event.preventDefault();
    travel(key === 'y' || event.shiftKey ? 'future' : 'past');
  };
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => fallbackShortcut.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const beforeInputHandler = useRef<(event: InputEvent) => void>(() => {});
  beforeInputHandler.current = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if ((event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') && inlineFontTextEditor(target)) {
      event.preventDefault();
      return;
    }
    if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') return;
    if (detailsOpen || formulaTarget || blockMenu) return;
    if (!target || !editorRoot.current?.contains(target)) return;
    if (target.closest('[role="dialog"], input, textarea, select, math-field')) return;
    event.preventDefault();
    travel(event.inputType === 'historyUndo' ? 'past' : 'future');
  };
  useEffect(() => {
    const root = editorRoot.current;
    if (!root) return;
    const listener = (event: Event) => beforeInputHandler.current(event as InputEvent);
    root.addEventListener('beforeinput', listener);
    return () => root.removeEventListener('beforeinput', listener);
  }, []);

  const toolbar = <div className="visual-toolbar" role="toolbar" aria-label="Document formatting">
      <div className="visual-tool-group">
        <button ref={undoButtonRef} className="visual-tool" type="button" aria-label="Undo" title="Undo (⌘/Ctrl Z)" disabled={!canUndo}
          onMouseDown={event => event.preventDefault()} onClick={() => travel('past')}><Undo2 aria-hidden="true"/></button>
        <button className="visual-tool" type="button" aria-label="Redo" title="Redo (⌘/Ctrl Shift Z)" disabled={!canRedo}
          onMouseDown={event => event.preventDefault()} onClick={() => travel('future')}><Redo2 aria-hidden="true"/></button>
      </div>
      <div className="visual-tool-group">
        <label className="visual-style-select"><span className="visually-hidden">Text style</span><select value={activeBlock?.kind === 'heading' ? activeBlock.command?.replace(/\*$/, '') : 'paragraph'} disabled={!editable || activeBlock?.kind === 'item' || isCustomExamHeading} onChange={event => changeStyle(event.target.value)}>
          {styles.map(([command, label]) => <option key={command} value={command}>{label}</option>)}
          {activeBlock?.command && !styles.some(([command]) => command === activeBlock.command?.replace(/\*$/, '')) ? <option value={activeBlock.command.replace(/\*$/, '')}>Heading</option> : null}
        </select><ChevronDown aria-hidden="true"/></label>
        <button className="visual-tool" type="button" aria-label="Bold" title="Bold (⌘/Ctrl B)" disabled={!canFormatInline || !selectionExists}
          onMouseDown={event => event.preventDefault()} onClick={() => format('bold')}><Bold aria-hidden="true"/></button>
        <button className="visual-tool" type="button" aria-label="Italic" title="Italic (⌘/Ctrl I)" disabled={!canFormatInline || !selectionExists}
          onMouseDown={event => event.preventDefault()} onClick={() => format('italic')}><Italic aria-hidden="true"/></button>
        <button className="visual-tool" type="button" aria-label="Underline" title="Underline (⌘/Ctrl U)" disabled={!canFormatInline || !selectionExists}
          onMouseDown={event => event.preventDefault()} onClick={() => format('underline')}><Underline aria-hidden="true"/></button>
      </div>
      <div className="visual-tool-group">
        <button className="visual-tool" type="button" aria-label="Bulleted list" title="Bulleted list" aria-pressed={activeBlock?.list === 'itemize'} disabled={!editable}
          onMouseDown={event => event.preventDefault()} onClick={() => makeList('itemize')}><List aria-hidden="true"/></button>
        <button className="visual-tool" type="button" aria-label="Numbered list" title="Numbered list" aria-pressed={activeBlock?.list === 'enumerate'} disabled={!editable}
          onMouseDown={event => event.preventDefault()} onClick={() => makeList('enumerate')}><ListOrdered aria-hidden="true"/></button>
      </div>
      <button className="visual-tool visual-formula-trigger" type="button" aria-haspopup="dialog" aria-label="Formula" title="Formula" disabled={readOnly || !documentModel.complete}
        onMouseDown={event => event.preventDefault()} onClick={openNewFormula}><Sigma aria-hidden="true"/><span>Formula</span></button>
    </div>;

  const listNumbers = useMemo(() => {
    const counts = new Map<number, number>();
    return documentModel.blocks.map(block => {
      if (block.kind !== 'item' || block.listFrom === undefined) return 0;
      const next = (counts.get(block.listFrom) ?? 0) + 1;
      counts.set(block.listFrom, next);
      return next;
    });
  }, [documentModel]);

  const editableActionsRef = useRef<EditableHandlers>({
    register: () => {}, onEdit: () => {}, onFocus: () => {}, onEnter: () => {}, onBoundary: () => {}, onOpenFormula: () => {}, onAltClick: () => {}
  });
  editableActionsRef.current = {
    register: (key, host) => {if (host) hosts.current.set(key, host); else hosts.current.delete(key);},
    onEdit: edit,
    onFocus: key => {
      const target = model.current.blocks[key];
      activeExamField.current = null;
      setActive(key);
      savedSelection.current = null;
      if (target) {
        onCursorLineChange?.(lineAt(target.contentFrom));
        onSourcePosition?.(target.contentFrom, false);
      }
    },
    onEnter: splitBlock,
    onBoundary: joinBlocks,
    onOpenFormula: openInlineFormula,
    onAltClick: handleAltClick
  };
  const editableHandlers = useMemo<EditableHandlers>(() => ({
    register: (key, host) => editableActionsRef.current.register(key, host),
    onEdit: (idx, content, group) => editableActionsRef.current.onEdit(idx, content, group),
    onFocus: key => editableActionsRef.current.onFocus(key),
    onEnter: (idx, before, after) => editableActionsRef.current.onEnter(idx, before, after),
    onBoundary: (idx, backward) => editableActionsRef.current.onBoundary(idx, backward),
    onOpenFormula: (idx, token) => editableActionsRef.current.onOpenFormula(idx, token),
    onAltClick: (idx, event) => editableActionsRef.current.onAltClick(idx, event)
  }), []);

  const protectedActionsRef = useRef<ProtectedHandlers>({
    onEditCell: () => false, onCellPosition: () => {}, onCellSync: () => {}, onOpenCode: () => {}, onEditDetails: () => {}, onEditFormula: () => {}, onOpenIncluded: () => {}
  });
  protectedActionsRef.current = {
    onEditCell: editTableCell,
    onCellPosition: (idx, offset, activate) => {
      setActive(idx); savedSelection.current = null; setSelectionExists(false);
      onCursorLineChange?.(lineAt(offset)); onSourcePosition?.(offset, activate);
    },
    onCellSync: offset => {
      const {line, column} = visualLineColumn(latest.current, offset);
      onSyncToPdf?.(line, column);
    },
    onOpenCode: idx => {
      const target = model.current.blocks[idx];
      if (target) onOpenCode(lineAt(target.from));
    },
    onEditDetails: () => setDetailsOpen(true),
    onEditFormula: idx => {
      const target = model.current.blocks[idx];
      if (target) openExistingFormula(target.from, target.to);
    },
    onOpenIncluded: target => onOpenProjectFile?.(target)
  };
  const protectedHandlers = useMemo<ProtectedHandlers>(() => ({
    onEditCell: (idx, cell, replacement, row, discrete) => protectedActionsRef.current.onEditCell(idx, cell, replacement, row, discrete),
    onCellPosition: (idx, offset, activate) => protectedActionsRef.current.onCellPosition(idx, offset, activate),
    onCellSync: offset => protectedActionsRef.current.onCellSync(offset),
    onOpenCode: idx => protectedActionsRef.current.onOpenCode(idx),
    onEditDetails: () => protectedActionsRef.current.onEditDetails(),
    onEditFormula: idx => protectedActionsRef.current.onEditFormula(idx),
    onOpenIncluded: target => protectedActionsRef.current.onOpenIncluded(target)
  }), []);

  const examActionsRef = useRef<ExamQuestionHandlers>({
    onEditRange: () => false, onFieldFocus: () => {}, onFieldSync: () => {}, onCellPosition: () => {},
    onOpenFormula: () => {}, onEditFormula: () => {},
    onToggleCorrect: () => {}, onSwitchLayout: () => {}, onOpenCode: () => {}, onOpenIncluded: () => {}
  });
  examActionsRef.current = {
    onEditRange: editExamRange,
    onFieldFocus: (idx, host, offset, activate) => {
      activeExamField.current = {index: idx, host};
      setActive(idx);
      savedSelection.current = null;
      setSelectionExists(false);
      onCursorLineChange?.(lineAt(offset));
      onSourcePosition?.(offset, activate);
    },
    onFieldSync: offset => {
      const {line, column} = visualLineColumn(latest.current, offset);
      onSyncToPdf?.(line, column);
    },
    onCellPosition: (idx, offset, activate) => {
      setActive(idx);
      savedSelection.current = null;
      setSelectionExists(false);
      onCursorLineChange?.(lineAt(offset));
      onSourcePosition?.(offset, activate);
    },
    onOpenFormula: openExamInlineFormula,
    onEditFormula: openExistingFormula,
    onToggleCorrect: toggleExamCorrect,
    onSwitchLayout: switchExamLayout,
    onOpenCode: (idx, offset) => {
      const target = model.current.blocks[idx];
      if (target) onOpenCode(lineAt(offset ?? target.from));
    },
    onOpenIncluded: target => onOpenProjectFile?.(target)
  };
  const examHandlers = useMemo<ExamQuestionHandlers>(() => ({
    onEditRange: (idx, from, to, replacement, editGroup, discrete) => examActionsRef.current.onEditRange(idx, from, to, replacement, editGroup, discrete),
    onFieldFocus: (idx, host, offset, activate) => examActionsRef.current.onFieldFocus(idx, host, offset, activate),
    onFieldSync: offset => examActionsRef.current.onFieldSync(offset),
    onCellPosition: (idx, offset, activate) => examActionsRef.current.onCellPosition(idx, offset, activate),
    onOpenFormula: (host, token) => examActionsRef.current.onOpenFormula(host, token),
    onEditFormula: (from, to) => examActionsRef.current.onEditFormula(from, to),
    onToggleCorrect: (idx, choiceIndex) => examActionsRef.current.onToggleCorrect(idx, choiceIndex),
    onSwitchLayout: (idx, columns) => examActionsRef.current.onSwitchLayout(idx, columns),
    onOpenCode: (idx, offset) => examActionsRef.current.onOpenCode(idx, offset),
    onOpenIncluded: target => examActionsRef.current.onOpenIncluded(target)
  }), []);

  return <div ref={editorRoot} className="visual-editor" onKeyDown={handleKeyDown}
    onCompositionStart={event => {
      const host = compositionHost(event.target);
      if (host) composingNodes.current.add(host);
    }}
    onCompositionEnd={event => {
      const host = compositionHost(event.target);
      composingNodes.current.delete(event.target);
      if (host) {
        composingNodes.current.delete(host);
        if (host instanceof Node) {
          for (const node of composingNodes.current) {
            if (node instanceof Node && (host.contains(node) || node.contains(host))) {
              composingNodes.current.delete(node);
            }
          }
        }
      }
    }}>
    {toolbarHost ? createPortal(toolbar, toolbarHost) : toolbar}
    {readOnly ? <div className="visual-access-note"><LockKeyhole/><span>Reading only. Request Edit to make changes.</span></div> : null}
    {!documentModel.complete ? <div className="visual-access-note"><Braces/><span>Document setup is incomplete. Finish it in Code mode to add content.</span><button type="button" onClick={() => onOpenCode(1)}>Open Code<ArrowUpRight/></button></div> : null}
    <div className="visual-scroll" onScroll={event => {if (blockMenu) setBlockMenu(null); rememberVisibleBlock(event.currentTarget);}}>
      <VisualDocumentCanvas label={`Visual editor for ${path}`} layout={layout}
        trailing={documentModel.blocks.length && !readOnly && documentModel.complete ? (
          hasExamQuestions ? (
            <div className="visual-add-actions">
              <button className="visual-add-block visual-add-question" type="button" onClick={addExamQuestion}><Plus/>Thêm câu hỏi</button>
              <button className="visual-add-block" type="button" onClick={() => addParagraph(true)}><Plus/>Add a paragraph</button>
            </div>
          ) : (
            <button className="visual-add-block" type="button" onClick={() => addParagraph(true)}><Plus/>Add a paragraph</button>
          )
        ) : null}>
        {documentModel.blocks.length ? documentModel.blocks.map((block, index) => {
          const rowHidden = hiddenRows.has(index);
          const blockSource = block.kind === 'protected'
            ? value.slice(block.from, block.to)
            : value.slice(block.contentFrom, blockContentEnd(value, block));
          const headingNumber = block.kind === 'heading' ? headingNumbers.get(block.from) : undefined;
          const sectionKey = sectionKeys.get(index);
          const sectionCollapsed = collapsedSections.has(index);
          const blockMedia: MediaProps = {
            media, mediaEnabled: mediaEnabled && !rowHidden, mediaSourcePath: mediaSourceAt?.(block.from) ?? path
          };
          const listNumber = listNumbers[index] ?? 0;
          const blockReadOnly = !canChangeBlock(block);
          const draggable = !blockReadOnly && documentModel.complete && canMoveVisualBlock(block);
          const included = block.includedPath && projectFiles && onOpenProjectFile ? resolveVisualInclude(block.includedPath, path, file => projectFiles.includes(file)) : undefined;
          const marker = drag?.snapshot === value && dropMarker?.index === index ? ` visual-drop-${dropMarker.side}` : '';
          return <div key={index} ref={element => {if (element) rows.current.set(index, element); else rows.current.delete(index);}}
            hidden={rowHidden}
            className={`visual-block visual-block-${block.kind}${active === index || blockMenu?.index === index ? ' is-active' : ''}${highlightedIndex === index ? ' visual-synctex-highlight' : ''}${block.container ? ` visual-container-${block.container}` : ''}${drag?.snapshot === value && drag.index === index ? ' visual-dragging' : ''}${marker}`}
            onContextMenu={event => openBlockMenu(index, block, event)}
            onPointerDown={event => {
              if (event.button !== 0 || !onSourcePosition) return;
              const host = hosts.current.get(index);
              const caret = host && document.caretRangeFromPoint?.(event.clientX, event.clientY);
              const offset = caret && host ? inlineSourceOffset(host, caret.startContainer, caret.startOffset) : null;
              onSourcePosition(block.contentFrom + (offset ?? 0), blockReadOnly);
            }}
            onClick={event => {
              if (event.altKey) handleAltClick(index, event);
            }}
            onDragOver={event => {
              const target = dragTarget(index, event);
              if (!target) {if (drag) setDropMarker(null); return;}
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              if (dropMarker?.index !== index || dropMarker.side !== target.side) setDropMarker({index, side: target.side});
            }}
            onDrop={event => {
              if (!drag) return;
              event.preventDefault();
              const target = dragTarget(index, event);
              if (target) commitMove(drag.snapshot, drag.move, target);
              stopDrag();
            }}>
            {draggable && <button type="button" draggable className="visual-grip" aria-label={`Move ${block.kind === 'heading' ? 'section' : block.label?.toLowerCase() ?? 'paragraph'} ${index + 1}`} title="Drag to move, or use ↑ and ↓"
              onDragStart={event => {
                const move = planBlockMove(index);
                if (!move) {event.preventDefault(); return;}
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('application/x-easy-latex-block', String(index));
                event.dataTransfer.setDragImage?.(rows.current.get(index) ?? event.currentTarget, 10, 16);
                setDrag({snapshot: value, index, move});
              }} onDragEnd={stopDrag} onKeyDown={event => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                event.preventDefault();
                const move = planBlockMove(index);
                if (!move) return;
                const up = event.key === 'ArrowUp';
                const targets = move.drops.filter(drop => drop.sectionIndex !== undefined ||
                  (!hiddenRows.has(drop.index) && (drop.side !== 'after' || !collapsedSections.has(drop.index))));
                const target = up ? targets.filter(drop => drop.offset < move.range.from).at(-1) : targets.find(drop => drop.offset > move.range.to);
                if (target) commitMove(value, move, target);
              }}><GripVertical aria-hidden="true"/></button>}
            {block.container === 'abstract' && documentModel.blocks[index - 1]?.container !== 'abstract' ? <div className="visual-container-label">Abstract</div> : null}
            {block.exam ? <div className="visual-protected-wrap">
              <VisualExamQuestion {...blockMedia} index={index} question={block.exam} questionNumber={examNumbers.get(block.from)}
                source={value} preamble={examPreamble} readOnly={blockReadOnly} hidden={rowHidden}
                expandSolutionSignal={expandSolutionTarget?.index === index ? expandSolutionTarget.signal : undefined}
                projectFiles={projectFiles} hasSync={Boolean(onSyncToPdf)} handlers={examHandlers}/>
            </div> : block.kind === 'protected' ? <ProtectedBlock {...blockMedia} index={index} label={block.label} from={block.from} caption={block.caption} includedPath={block.includedPath}
              source={blockSource} title={title} mathMacros={examPreamble.mathMacros} preamble={examPreamble} readOnly={blockReadOnly} hidden={rowHidden}
              hasCellSync={Boolean(onSyncToPdf)} canEditDetails={canEditDetails} canEditFormula={!blockReadOnly && documentModel.complete}
              included={included} handlers={protectedHandlers}/> : <>
              {block.kind === 'item' ? <span className="visual-list-marker" aria-hidden="true">{block.list === 'enumerate' ? `${listNumber}.` : '•'}</span> : null}
              {headingNumber && <span className="visual-heading-number" data-heading-weight={headingFontWeight(blockSource)} aria-hidden="true">{headingNumber}</span>}
              {sectionKey !== undefined && <button className="visual-section-toggle" type="button" aria-expanded={!sectionCollapsed}
                aria-label={sectionCollapsed ? 'Expand section' : 'Collapse section'} title={sectionCollapsed ? 'Expand section' : 'Collapse section'}
                onPointerDown={event => event.stopPropagation()} onClick={event => {
                  event.stopPropagation();
                  setCollapsedKeys(current => {
                    const next = new Set(current);
                    if (sectionCollapsed) next.delete(sectionKey); else next.add(sectionKey);
                    return next;
                  });
                  if (!sectionCollapsed && active !== null && index < active && active < sections.get(index)!.endIndex) {
                    savedSelection.current = null;
                    setSelectionExists(false);
                    setActive(index);
                  }
                }}><ChevronRight aria-hidden="true"/></button>}
              <EditableBlock {...blockMedia} source={blockSource} index={index} kind={block.kind} command={block.command} headingNumber={headingNumber} mathMacros={examPreamble.mathMacros} preamble={examPreamble} readOnly={blockReadOnly} hidden={rowHidden} handlers={editableHandlers}/>
            </>}
          </div>;
        }) : <div className="visual-empty"><FilePenIllustration/><h2>A blank page, ready for your ideas</h2><p>Write naturally. Visual mode takes care of the LaTeX.</p><button className="button button-primary" type="button" disabled={readOnly || !documentModel.complete} onClick={() => addParagraph()}><Plus/>Start writing</button></div>}
      </VisualDocumentCanvas>
    </div>
    {detailsOpen ? <DocumentDetails source={value} onChange={update} onClose={() => setDetailsOpen(false)} onOpenCode={onOpenCode}/> : null}
    {formulaTarget && <FormulaDialog initial={'formula' in formulaTarget ? formulaTarget.formula.expression : undefined}
      placements={'inlineAt' in formulaTarget ? {inline: formulaTarget.inlineAt === null ? null : formulaTarget.afterSelection ? 'Inline after selection' : 'Inline at cursor', display: formulaTarget.displayAt !== null} : undefined}
      disabled={formulaDisabled} onApply={applyFormula} onClose={closeFormula}/>}
    {blockMenu && blockMenu.snapshot === value && blockMenu.sourcePath === sourcePath && createPortal(
      <div ref={menuRef} className="visual-context-menu" role="menu" aria-label="Block actions" style={{left: blockMenu.x, top: blockMenu.y}}
        onContextMenu={event => event.preventDefault()} onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const items = [...event.currentTarget.querySelectorAll('button')];
            const current = items.findIndex(item => item === document.activeElement);
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            items[(current + direction + items.length) % items.length]?.focus({preventScroll: true});
            return;
          }
          if (event.key !== 'Escape' && event.key !== 'Tab') return;
          event.preventDefault();
          event.stopPropagation();
          setBlockMenu(null);
          blockMenu.returnFocus?.focus({preventScroll: true});
        }}>
        {blockMenu.pdfOffset !== null && <button type="button" role="menuitem" onClick={jumpToPdfFromMenu}><ArrowUpRight aria-hidden="true"/>Go to PDF</button>}
        {blockMenu.aiRange && !readOnly && <button type="button" role="menuitem" onClick={editWithAiFromMenu}><Sparkles aria-hidden="true"/>{blockMenu.aiRange.label}</button>}
        {blockMenu.deletion && !readOnly && <button className="context-danger" type="button" role="menuitem" onClick={deleteBlockFromMenu}><Trash2 aria-hidden="true"/>{blockMenu.deletion.label}</button>}
      </div>, document.body)}
    <div className="visual-footer">
      <span>{hasExamQuestions ? `${examQuestions.length} câu hỏi · ` : ''}{wordCount} {wordCount === 1 ? 'word' : 'words'}</span>
      <span>Final layout in PDF</span>
    </div>
  </div>;
});

interface ProtectedHandlers {
  onEditCell(index: number, cell: TableCell, replacement: string, row: number, discrete?: boolean): boolean;
  onCellPosition(index: number, offset: number, activate: boolean): void;
  onCellSync(offset: number): void;
  onOpenCode(index: number): void;
  onEditDetails(): void;
  onEditFormula(index: number): void;
  onOpenIncluded(path: string): void;
}

interface ProtectedProps extends MediaProps {
  index: number;
  label?: string | undefined;
  from: number;
  caption?: string | undefined;
  includedPath?: string | undefined;
  source: string;
  title: string | null;
  mathMacros?: Readonly<Record<string, string>> | undefined;
  preamble?: ExamPreambleInfo | undefined;
  readOnly: boolean;
  hidden: boolean;
  hasCellSync: boolean;
  canEditDetails: boolean;
  canEditFormula: boolean;
  included?: string | undefined;
  handlers: ProtectedHandlers;
}

const fallbackBlocks = new Map<string, {icon: LucideIcon; label?: string; detail?: string}>([
  ['center', {icon: AlignCenter, label: 'Centered content'}],
  ['Table of contents', {icon: TableOfContents, detail: 'Generated in PDF'}],
  ['List of figures', {icon: Images, detail: 'Generated in PDF'}],
  ['List of tables', {icon: Table2, detail: 'Generated in PDF'}],
  ['Bibliography', {icon: FileText, detail: 'Generated in PDF'}],
  ['Included file', {icon: FolderOpen}],
  ['Equation', {icon: Sigma}], ['Equations', {icon: Sigma}],
  ['Table', {icon: Table2}], ['Figure', {icon: Image}], ['Image', {icon: Image}],
  ['Diagram', {icon: Waypoints, label: 'TikZ diagram'}]
]);

const ProtectedBlock = memo(function ProtectedBlock({index, label: blockLabel, from, caption, includedPath, source, title, mathMacros, preamble, readOnly, hidden, hasCellSync, canEditDetails, canEditFormula, included, handlers, media, mediaEnabled, mediaSourcePath}: ProtectedProps) {
  const math = !hidden && (blockLabel === 'Equation' || blockLabel === 'Equations');
  const editableMath = useMemo(() => math && editableFormula(source), [math, source]);
  const table = useMemo(() => !hidden && blockLabel === 'Table' ? parseVisualTable(source) : null, [hidden, blockLabel, source]);
  const images = useMemo(() => !hidden && media && ['Image', 'Figure', 'Diagram'].includes(blockLabel ?? '') ? parseVisualMedia(source) : [], [hidden, blockLabel, media, source]);
  const onOpenCode = () => handlers.onOpenCode(index);
  if (!hidden && blockLabel && examPartLabels.has(blockLabel)) return <div className="visual-protected-wrap">
    <div className="visual-exam-part-banner">
      <span>{blockLabel}</span>
      <VisualCodeAction onClick={onOpenCode}/>
    </div>
  </div>;
  if (media && images.length) return <div className="visual-protected-wrap">
    <figure className="visual-media" data-single-preview={images.length === 1 || undefined}>
      {images.map((item, itemIndex) => <VisualMediaPreview key={itemIndex} item={item}
        context={media} enabled={mediaEnabled} sourcePath={mediaSourcePath}
        onOpenCode={images.length === 1 ? onOpenCode : undefined}
        onActivate={onOpenCode}/>)}
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
    <div className="visual-table-actions"><VisualCodeAction onClick={onOpenCode}/></div>
  </div>;
  if (table) return <div className="visual-protected-wrap">
    <VisualTable model={table} source={source} sourceOffset={from} caption={caption} mathMacros={mathMacros} preamble={preamble} readOnly={readOnly}
      onEdit={(cell, replacement, row, discrete) => handlers.onEditCell(index, cell, replacement, row, discrete)}
      onSourcePosition={(offset, activate) => handlers.onCellPosition(index, offset, activate)}
      onSyncToPdf={hasCellSync ? handlers.onCellSync : undefined}/>
    <div className="visual-table-actions"><VisualCodeAction onClick={onOpenCode}/></div>
  </div>;
  if (!hidden && blockLabel === 'Document title') return <div className="visual-protected-wrap">
    {title && <div className="visual-document-title">{title.split('\n').map((line, lineIndex) => <span key={lineIndex}>{line}</span>)}</div>}
    <div className="visual-protected-block">
      <div className="visual-protected-copy"><strong>{blockLabel}</strong></div>
      {canEditDetails && <button type="button" className="visual-code-action" onClick={handlers.onEditDetails}>Edit details</button>}
      <VisualCodeAction onClick={onOpenCode}/>
    </div>
  </div>;
  const fallback = fallbackBlocks.get(blockLabel ?? '');
  const label = fallback?.label ?? blockLabel ?? 'LaTeX block';
  const detail = fallback?.detail ?? (label === 'LaTeX block' ? latexBlockPreviewDetail(source) : undefined);
  return <div className="visual-protected-wrap">
    {math && <MathPreview source={source} mathMacros={mathMacros} onEdit={editableMath && canEditFormula ? () => handlers.onEditFormula(index) : undefined}/>}
    <VisualFallback icon={fallback?.icon ?? FileCode2}
      label={includedPath ?? (caption ? label + ' · ' + caption : label)} detail={detail}
      onClick={onOpenCode}>
      {included && <button type="button" className="visual-code-action" onClick={() => handlers.onOpenIncluded(included)}>Open file<ArrowUpRight aria-hidden="true"/></button>}
      <VisualCodeAction onClick={onOpenCode}/>
    </VisualFallback>
  </div>;
});

function MathPreview({source, mathMacros, onEdit}: {source: string; mathMacros?: Readonly<Record<string, string>> | undefined; onEdit?: (() => void) | undefined}) {
  const host = useRef<HTMLSpanElement>(null);
  const [rendered, setRendered] = useState(false);
  const editable = Boolean(onEdit);
  useLayoutEffect(() => {if (host.current) setRendered(renderMath(host.current, source, true, mathMacros));}, [source, editable, mathMacros]);
  return <div className="visual-display-math" hidden={!rendered}>
    {editable ? <button type="button" className="visual-edit-formula" aria-label="Edit formula" title="Edit formula" onClick={onEdit}><span ref={host}/></button>
      : <span ref={host}/>}
  </div>;
}

function FilePenIllustration() {return <div className="visual-empty-icon"><FileText/><span><Plus/></span></div>;}
