import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { AlignCenter, ArrowUpRight, Bold, Braces, ChevronDown, ChevronRight, Ellipsis, FileCode2, FileText, FolderOpen, GripVertical, Image, Images, Italic, List, ListOrdered, LockKeyhole, Plus, Redo2, Sigma, Table2, TableOfContents, Trash2, Undo2, Underline, Settings2, Waypoints, type LucideIcon } from 'lucide-react';
import { canMoveVisualBlock, moveVisualBlock, planVisualMove, visualSections, visualHeadingNumbers, parseVisualDocument, parseDocumentDetails, parseVisualMedia, replaceVisualRange, setVisualStyle, setVisualList, insertVisualParagraph, splitVisualBlock, mergeVisualBlocks, type VisualBlock, type VisualDrop, type VisualMove } from '@easy-latex/latex';
import type { LatexEditorHandle } from '../LatexEditor';
import { DocumentDetails, documentTitle } from './DocumentDetails';
import { FormulaDialog } from './FormulaDialog';
import { visualBlockDeletionRange } from './blockDeletion';
import { editableFormula, renderMath } from './mathPreview';
import { inlineSourceOffset, inlineTokenOffset, insertPlainText, insertLineBreak, renderInline, serializeInline, showInlineGraphics } from './inlineDom';
import { VisualDocumentCanvas } from './VisualDocumentCanvas';
import { tableCellAt, tableCellEditor, tableCellPosition, VisualTable } from './VisualTable';
import { parseVisualTable, type TableCell } from './tableLayout';
import type { ArticleLayout } from './articleLayout';
import { resolveVisualInclude, visualLineOffset } from './projectDocument';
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
  readOnly?: boolean | undefined;
  onChange(value: string): void | false;
  onSave(): void;
  onOpenCode(line: number): void;
  projectFiles?: readonly string[];
  onOpenProjectFile?(path: string): void;
  onCursorLineChange?: ((line: number) => void) | undefined;
  onSyncToPdf?: ((line?: number) => void) | undefined;
  layout?: ArticleLayout | null;
  toolbarHost?: HTMLElement | null;
  canEditRange?: ((from: number, to: number) => boolean) | undefined;
  onSourcePosition?: ((offset: number, activate: boolean) => void) | undefined;
  media?: VisualMediaContext | undefined;
  mediaEnabled?: boolean;
  mediaSourceAt?: ((offset: number) => string) | undefined;
}
interface EditableProps extends MediaProps {
  source: string;
  index: number;
  block: VisualBlock;
  headingNumber?: string | undefined;
  readOnly: boolean;
  register(index: number, host: HTMLDivElement | null): void;
  onEdit(index: number, content: string, editGroup?: number | string): void;
  onFocus(index: number): void;
  onEnter(index: number, before: string, after: string): void;
  onBoundary(index: number, backward: boolean): void;
  onOpenFormula(index: number, token: HTMLElement): void;
  onAltClick?: ((index: number, event: React.MouseEvent) => void) | undefined;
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

function EditableBlock({source, index, block, headingNumber, readOnly, register, onEdit, onFocus, onEnter, onBoundary, onOpenFormula, onAltClick, media, mediaEnabled, mediaSourcePath}: EditableProps) {
  const host = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  useEffect(() => {
    if (!host.current || composing.current) return;
    if (serializeInline(host.current) !== source) renderInline(host.current, source);
    for (const token of host.current.querySelectorAll<HTMLElement>('.visual-inline-math')) {
      if (!readOnly && editableFormula(token.dataset.latex ?? '')) {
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
    if (media && mediaEnabled) return showInlineGraphics(host.current, media, mediaSourcePath);
  }, [source, readOnly, media, mediaEnabled, mediaSourcePath]);
  const commit = (discrete = false) => {if (host.current && !composing.current && !readOnly) onEdit(index, serializeInline(host.current), discrete ? -1 : index);};
  const headingLevel = block.command?.replace(/\*$/, '');
  return <div ref={element => {host.current = element; register(index, element);}}
    className={`visual-editable${block.kind === 'heading' ? ` visual-heading visual-${headingLevel}` : ''}`}
    contentEditable={!readOnly} suppressContentEditableWarning role="textbox" aria-multiline="true"
    aria-label={block.kind === 'heading' ? `Heading ${index + 1}` : block.kind === 'item' ? `List item ${index + 1}` : `Paragraph ${index + 1}`}
    aria-description={headingNumber ? `Heading number ${headingNumber}` : undefined}
    aria-readonly={readOnly} data-placeholder={block.kind === 'heading' ? 'Heading' : 'Write something…'}
    onFocus={() => onFocus(index)} onInput={() => commit()}
    onClick={event => {
      if (event.altKey && onAltClick) {
        event.preventDefault();
        event.stopPropagation();
        onAltClick(index, event);
        return;
      }
      const token = (event.target as Element).closest<HTMLElement>('.visual-inline-math[role="button"]');
      if (!readOnly && token) onOpenFormula(index, token);
    }}
    onCompositionStart={() => {composing.current = true;}}
    onCompositionEnd={() => {composing.current = false; commit();}}
    onPaste={event => {event.preventDefault(); if (readOnly) return; insertPlainText(event.clipboardData.getData('text/plain')); commit(true);}}
    onDrop={event => event.preventDefault()}
    onKeyDown={event => {
      if (readOnly || event.nativeEvent.isComposing) return;
      const token = (event.target as Element).closest<HTMLElement>('.visual-inline-math[role="button"]');
      if (token && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        onOpenFormula(index, token);
        return;
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (host.current && range?.collapsed && host.current.contains(range.commonAncestorContainer)) {
          const boundary = document.createRange(); boundary.selectNodeContents(host.current);
          if (event.key === 'Backspace') boundary.setEnd(range.startContainer, range.startOffset);
          else boundary.setStart(range.endContainer, range.endOffset);
          if (!boundary.toString()) {event.preventDefault(); onBoundary(index, event.key === 'Backspace');}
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
      onEnter(index, serializeInline(left), serializeInline(right));
    }}/>;
}

const styles = [
  ['paragraph', 'Text'], ['section', 'Heading 1'], ['subsection', 'Heading 2'], ['subsubsection', 'Heading 3']
] as const;

type FormulaTarget = {snapshot: string; path: string} & (
  {inlineAt: number | null; displayAt: number | null; afterSelection: boolean; returnTo: Range | null}
  | {from: number; to: number; formula: NonNullable<ReturnType<typeof editableFormula>>});

export interface VisualEditorHandle extends LatexEditorHandle {
  visibleSelectionOffset(): number | null;
  visibleBlockOffset(): number | null;
}

interface BlockMenu {
  index: number;
  x: number;
  y: number;
  snapshot: string;
  range: {from: number; to: number};
  action: string;
  returnFocus: HTMLElement | null;
}

const blockDeleteActions: Record<string, string> = {
  heading: 'Delete heading', paragraph: 'Delete paragraph', item: 'Delete list item',
  Table: 'Delete table', Figure: 'Delete figure', Diagram: 'Delete diagram',
  Equation: 'Delete formula', Equations: 'Delete formulas', 'Included file': 'Remove file link'
};

function documentWithPendingParagraph(source: string, emptyAt: number | null) {
  const document = parseVisualDocument(source);
  if (emptyAt !== null && emptyAt <= document.bodyTo) {
    const empty: VisualBlock = {kind: 'paragraph', from: emptyAt, to: emptyAt, contentFrom: emptyAt, contentTo: emptyAt};
    const index = document.blocks.findIndex(block => block.from >= emptyAt);
    document.blocks.splice(index < 0 ? document.blocks.length : index, 0, empty);
  }
  return document;
}

function sectionHeadingKeys(source: string, blocks: VisualBlock[], sections: ReturnType<typeof visualSections>) {
  const seen = new Map<string, number>();
  const keys = new Map<number, string>();
  for (const index of sections.keys()) {
    const {from, to} = blocks[index]!;
    const heading = source.slice(from, to);
    const count = seen.get(heading) ?? 0;
    seen.set(heading, count + 1);
    keys.set(index, `${count}:${heading}`);
  }
  return keys;
}

function isHiddenMetadata(block: VisualBlock) {
  return block.label === 'Page break' || block.label === 'Comment' || block.label === 'Label' || block.label === 'Document settings';
}

export const VisualEditor = forwardRef<VisualEditorHandle, Props>(function VisualEditor({value, path, sourcePath = path, readOnly = false, onChange, onSave, onOpenCode, onCursorLineChange, onSyncToPdf, projectFiles, onOpenProjectFile, layout = null, toolbarHost, canEditRange, onSourcePosition, media, mediaEnabled = true, mediaSourceAt}, forwardedRef) {
  const [pendingParagraph, setPendingParagraph] = useState<number | null>(null);
  const pendingParagraphRef = useRef<number | null>(null);
  const pendingScaffold = useRef<number | null>(null);
  const setPending = (next: number | null) => { pendingParagraphRef.current = next; setPendingParagraph(next); };
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null);
  const highlightTimer = useRef<number | null>(null);
  const scrollFrame = useRef<number | null>(null);
  const documentModel = useMemo(() => documentWithPendingParagraph(value, pendingParagraph), [value, pendingParagraph]);
  const [active, setActive] = useState<number | null>(null);
  const [selectionExists, setSelectionExists] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [formulaTarget, setFormulaTarget] = useState<FormulaTarget | null>(null);
  const [blockMenu, setBlockMenu] = useState<BlockMenu | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [drag, setDrag] = useState<{snapshot: string; index: number; move: VisualMove} | null>(null);
  const [dropMarker, setDropMarker] = useState<{index: number; side: VisualDrop['side']} | null>(null);
  const sections = useMemo(() => visualSections(documentModel.blocks), [documentModel]);
  const headingNumbers = useMemo(() => visualHeadingNumbers(value, documentModel), [value, documentModel]);
  const headingKeys = useMemo(() => sectionHeadingKeys(value, documentModel.blocks, sections), [documentModel, sections, value]);
  const collapsedSections = useMemo(() => {
    const collapsed = new Set<number>();
    for (const [index, section] of sections) {
      const key = headingKeys.get(index)!;
      if (!expanded.has(key) && section.endIndex > index + 1) collapsed.add(index);
    }
    return collapsed;
  }, [sections, headingKeys, expanded]);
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
  const lastInlineEdit = useRef<{source: string; from: number; content: string} | null>(null);
  const history = useRef<{past: string[]; future: string[]; expected: string; sourcePath: string; lastEdit: number; lastBlock: number | string}>({
    past: [], future: [], expected: value, sourcePath, lastEdit: 0, lastBlock: -1
  });
  const latest = useRef(value); latest.current = value;
  const model = useRef(documentModel); model.current = documentModel;
  const activeBlock = active === null ? undefined : documentModel.blocks[active];
  const formulaDisabled = formulaTarget !== null && (readOnly || formulaTarget.snapshot !== value || formulaTarget.path !== sourcePath);
  const canChangeBlock = (block: VisualBlock) => !readOnly && (canEditRange?.(block.from, block.to) ?? true);
  const editable = Boolean(activeBlock && activeBlock.kind !== 'protected' && canChangeBlock(activeBlock));
  const historyAligned = history.current.sourcePath === sourcePath && history.current.expected === value;
  const canUndo = !readOnly && historyAligned && history.current.past.length > 0;
  const canRedo = !readOnly && historyAligned && history.current.future.length > 0;
  const lineAt = (offset: number) => value.slice(0, offset).split('\n').length;
  const getLineFromOffset = (block: VisualBlock, charOffset: number) => {
    const blockText = value.slice(block.contentFrom, block.contentTo);
    const clamped = Math.max(0, Math.min(charOffset, blockText.length));
    const extraLines = blockText.slice(0, clamped).split('\n').length - 1;
    return lineAt(block.contentFrom) + extraLines;
  };
  const update = (next: string, editGroup: number | string = -1, replacePending = false) => {
    if (readOnly || next === latest.current || onChange(next) === false) return false;
    const state = history.current;
    if (state.sourcePath !== sourcePath || state.expected !== latest.current) {
      state.past = []; state.future = []; state.sourcePath = sourcePath; state.lastEdit = 0; state.lastBlock = -1;
    }
    if (!replacePending && (editGroup === -1 || state.lastBlock !== editGroup || Date.now() - state.lastEdit > 700)) state.past.push(latest.current);
    state.past = state.past.slice(-100);
    state.future = []; state.expected = next; state.lastEdit = Date.now(); state.lastBlock = editGroup;
    latest.current = next;
    pendingScaffold.current = null;
    setHistoryVersion(version => version + 1);
    return true;
  };
  useEffect(() => {
    // Disk reloads, AI updates, conflict resolutions and switching source files in a projection invalidate old history.
    if (history.current.expected !== value || history.current.sourcePath !== sourcePath) {
      history.current = {past: [], future: [], expected: value, sourcePath, lastEdit: 0, lastBlock: -1};
      pendingScaffold.current = null;
      savedSelection.current = null; setPending(null); setActive(null); setSelectionExists(false); setHistoryVersion(version => version + 1);
    }
  }, [value, sourcePath]);
  useEffect(() => {
    if (!blockMenu) return;
    if (readOnly || blockMenu.snapshot !== value) {setBlockMenu(null); return;}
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
  }, [blockMenu, readOnly, value]);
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
      const host = active === null ? null : hosts.current.get(active);
      const inside = Boolean(range && host?.contains(range.commonAncestorContainer));
      if (inside && range) {
        savedSelection.current = range.cloneRange();
        const block = active !== null ? documentModel.blocks[active] : undefined;
        if (host && block && block.kind !== 'protected') {
          const sourceOffset = inlineSourceOffset(host, range.startContainer, range.startOffset);
          onSourcePosition?.(block.contentFrom + (sourceOffset ?? 0), false);
          try {
            const preRange = document.createRange();
            preRange.selectNodeContents(host);
            preRange.setEnd(range.startContainer, range.startOffset);
            const currentLine = getLineFromOffset(block, preRange.toString().length);
            onCursorLineChange?.(currentLine);
          } catch {
            onCursorLineChange?.(lineAt(block.contentFrom));
          }
        }
      }
      setSelectionExists(Boolean(inside && !range?.collapsed));
    };
    document.addEventListener('selectionchange', remember);
    return () => document.removeEventListener('selectionchange', remember);
  }, [active, documentModel, value, onCursorLineChange, onSourcePosition]);
  const expandToBlock = (index: number, source = value, emptyAt = pendingParagraph) => {
    const currentModel = source === value && emptyAt === pendingParagraph;
    if (currentModel && !hiddenRows.has(index)) return;
    const blocks = currentModel ? documentModel.blocks : documentWithPendingParagraph(source, emptyAt).blocks;
    const containing = currentModel ? sections : visualSections(blocks);
    const keys = currentModel ? headingKeys : sectionHeadingKeys(source, blocks, containing);
    const ancestors = [...containing.values()].filter(section => section.index < index && index < section.endIndex);
    if (ancestors.length) setExpanded(current => new Set([...current, ...ancestors.map(section => keys.get(section.index)!)]));
  };
  const syncExpandedHeadings = (prevSource: string, nextSource: string) => {
    const prevBlocks = parseVisualDocument(prevSource).blocks;
    const nextBlocks = parseVisualDocument(nextSource).blocks;
    const prevKeys = sectionHeadingKeys(prevSource, prevBlocks, visualSections(prevBlocks));
    const nextKeys = sectionHeadingKeys(nextSource, nextBlocks, visualSections(nextBlocks));
    const nextKeySet = new Set(nextKeys.values());
    const remaps: Array<[string, string]> = [];
    for (const [index, oldKey] of prevKeys) {
      const nextKey = nextKeys.get(index);
      if (nextKey && nextKey !== oldKey && !nextKeySet.has(oldKey)) remaps.push([oldKey, nextKey]);
    }
    if (!remaps.length) return;
    setExpanded(current => {
      let changed = false;
      const updated = new Set(current);
      for (const [oldKey, nextKey] of remaps) {
        if (updated.has(oldKey)) {
          updated.delete(oldKey);
          updated.add(nextKey);
          changed = true;
        }
      }
      return changed ? updated : current;
    });
  };
  const focusBlock = (index: number, end = false, emptyAt = pendingParagraph) => {
    if (index < 0) return;
    expandToBlock(index, latest.current, emptyAt);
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
    jumpTo(line, column) {
      const offset = visualLineOffset(value, line, column);
      const index = documentModel.blocks.findIndex(block => block.to >= offset && !isHiddenMetadata(block));
      let target = index;
      if (target < 0) {
        target = documentModel.blocks.length - 1;
        while (target >= 0 && isHiddenMetadata(documentModel.blocks[target]!)) target--;
      }
      const block = documentModel.blocks[target];
      if (!block) return;

      const scrollIntoTarget = () => {
        const row = rows.current.get(target);
        if (typeof row?.scrollIntoView === 'function') {
          row.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
      };
      if (rows.current.has(target) && !hiddenRows.has(target)) {
        scrollIntoTarget();
      } else {
        requestAnimationFrame(scrollIntoTarget);
      }

      setHighlightedIndex(target);
      if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
      highlightTimer.current = window.setTimeout(() => setHighlightedIndex(null), 2200);

      onSourcePosition?.(Math.max(block.contentFrom, Math.min(offset, block.contentTo)), false);
      if (block.kind !== 'protected') {
        focusBlock(target);
        const targetCharOffset = Math.max(0, offset - block.contentFrom);
        requestAnimationFrame(() => {
          const host = hosts.current.get(target);
          if (host) setCaretAtOffset(host, targetCharOffset);
        });
      } else {
        expandToBlock(target);
        requestAnimationFrame(() => {
          const row = rows.current.get(target);
          const cell = row && tableCellAt(row, offset);
          if (cell) {
            cell.focus({preventScroll: true});
            setCaretAtOffset(cell, offset - tableCellPosition(cell));
          } else row?.querySelector<HTMLElement>('button')?.focus();
        });
      }
      onCursorLineChange?.(line);
    },
    focus() {focusBlock(active ?? documentModel.blocks.findIndex(block => block.kind !== 'protected'));}
  }));
  const currentDocumentModel = () => latest.current === value && pendingParagraphRef.current === pendingParagraph
    ? model.current
    : documentWithPendingParagraph(latest.current, pendingParagraphRef.current);
  const edit = (index: number, content: string, editGroup: number | string = index) => {
    if (formatting.current) return;
    const previous = latest.current;
    const block = currentDocumentModel().blocks[index];
    if (!block || block.kind === 'protected' || !canChangeBlock(block)) return;
    const last = lastInlineEdit.current;
    if (last?.source === previous && last.from === block.contentFrom && last.content === content) return;
    const next = replaceVisualRange(previous, block.contentFrom, block.contentTo, content);
    const replacesScaffold = pendingScaffold.current !== null && block.from === pendingScaffold.current
      && history.current.sourcePath === sourcePath && history.current.expected === previous && history.current.past.length > 0;
    if (!update(next, editGroup, replacesScaffold)) {
      const host = hosts.current.get(index);
      if (host && next !== latest.current) {
        renderInline(host, latest.current.slice(block.contentFrom, block.contentTo));
        if (media && mediaEnabled) showInlineGraphics(host, media, mediaSourceAt?.(block.contentFrom) ?? path);
      }
      return;
    }
    pendingScaffold.current = null;
    if (block.kind === 'heading') syncExpandedHeadings(previous, next);
    if (block.kind === 'paragraph' && !content.trim()) setPending(block.from);
    else if (block.from === pendingParagraphRef.current) setPending(null);
    lastInlineEdit.current = {source: next, from: block.contentFrom, content};
  };
  const editTableCell = (block: VisualBlock, index: number, cell: TableCell, replacement: string, row: number) => {
    if (!canChangeBlock(block) || latest.current !== value) return false;
    const from = block.from + cell.from, to = block.from + cell.to;
    pendingScaffold.current = null;
    return update(replaceVisualRange(value, from, to, replacement), `table:${index}:${row}:${cell.column}`);
  };
  const travel = (direction: 'past' | 'future') => {
    if (readOnly) return;
    const state = history.current;
    if (state.sourcePath !== sourcePath || state.expected !== latest.current) return;
    const next = state[direction].at(-1);
    if (next === undefined || onChange(next) === false) return;
    const previous = latest.current;
    state[direction].pop();
    state[direction === 'past' ? 'future' : 'past'].push(previous);
    state.expected = next; state.lastBlock = -1;
    latest.current = next; pendingScaffold.current = null; savedSelection.current = null; setPending(null);
    syncExpandedHeadings(previous, next);
    setSelectionExists(false); setHistoryVersion(version => version + 1);
  };
  const format = (command: 'bold' | 'italic' | 'underline') => {
    if (!editable || active === null) return;
    const host = hosts.current.get(active), range = savedSelection.current;
    if (!host || !range || range.collapsed || !host.contains(range.commonAncestorContainer)) return;
    host.focus();
    const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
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
    const block = currentDocumentModel().blocks[active];
    if (!block) return;
    const next = setVisualStyle(previous, block, style);
    if (update(next)) { pendingScaffold.current = null; syncExpandedHeadings(previous, next); }
    focusBlock(active, true);
  };
  const makeList = (type: 'itemize' | 'enumerate') => {
    if (!activeBlock || active === null || !editable) return;
    const block = currentDocumentModel().blocks[active];
    if (!block) return;
    if (update(setVisualList(latest.current, block, type))) pendingScaffold.current = null;
    focusBlock(active, true);
  };
  const addParagraph = (atEnd = false) => {
    if (pendingParagraphRef.current !== null) {focusBlock(currentDocumentModel().blocks.findIndex(block => block.from === pendingParagraphRef.current)); return;}
    const currentModel = currentDocumentModel();
    const activeCurrent = active === null ? undefined : currentModel.blocks[active];
    const target = canEditRange
      ? (!atEnd && activeCurrent && canChangeBlock(activeCurrent) ? activeCurrent : [...currentModel.blocks].reverse().find(canChangeBlock))
      : !atEnd ? activeCurrent : undefined;
    const at = target ? target.listTo ?? target.to : currentModel.bodyTo;
    const result = insertVisualParagraph(latest.current, at, currentModel.blocks);
    if (update(result.source)) {
      pendingScaffold.current = result.emptyAt ?? null;
      setPending(result.emptyAt ?? null);
      focusBlock(result.focusIndex, false, result.emptyAt ?? null);
    }
  };
  const splitBlock = (index: number, before: string, after: string) => {
    const currentModel = currentDocumentModel();
    const result = splitVisualBlock(latest.current, currentModel.blocks, index, before, after);
    if (!result) return;
    if (update(result.source)) {
      pendingScaffold.current = null;
      setPending(result.emptyAt ?? null);
      focusBlock(result.focusIndex, false, result.emptyAt ?? null);
    }
  };
  const joinBlocks = (index: number, backward: boolean) => {
    const currentModel = currentDocumentModel();
    const previousIndex = backward ? index - 1 : index;
    const previous = currentModel.blocks[previousIndex], current = currentModel.blocks[previousIndex + 1];
    if (!previous || !current) return;
    if (current.from === pendingParagraphRef.current) {pendingScaffold.current = null; setPending(null); focusBlock(previousIndex, true, null); return;}
    const result = mergeVisualBlocks(latest.current, previous, current);
    if (result !== null && update(result)) {pendingScaffold.current = null; setPending(null); focusBlock(previousIndex, true, null);}
  };

  const openNewFormula = () => {
    if (readOnly || !documentModel.complete) return;
    const selection = window.getSelection();
    const liveRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const cursorBlock = liveRange && [...hosts.current].find(([index, host]) => !hiddenRows.has(index) && host.contains(liveRange.commonAncestorContainer));
    const index = cursorBlock ? cursorBlock[0] : active;
    const block = index === null ? undefined : documentModel.blocks[index];
    const host = index === null ? undefined : hosts.current.get(index);
    const range = cursorBlock ? liveRange : savedSelection.current;
    const returnTo = host && range && host.contains(range.commonAncestorContainer) ? range.cloneRange() : null;
    let inlineAt: number | null = null;
    if (host && block && returnTo && canChangeBlock(block) && serializeInline(host) === value.slice(block.contentFrom, block.contentTo)) {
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
    const displayAt = [afterBlock, documentModel.bodyTo, ...documentModel.blocks.slice().reverse().map(row => row.listTo ?? row.to)]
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
  const inlineFormulaRange = (index: number, token: HTMLElement) => {
    const block = documentModel.blocks[index], host = hosts.current.get(index);
    const raw = token.dataset.latex;
    if (!block || !host || !raw || serializeInline(host) !== value.slice(block.contentFrom, block.contentTo)) return null;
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
    if ('displayAt' in formulaTarget && !inline) {
      const index = parseVisualDocument(next).blocks.findIndex(block => block.label === 'Equation' && block.from >= from && block.from < from + replacement.length);
      if (index >= 0) expandToBlock(index, next, null);
    }
    if (insertedInline) requestAnimationFrame(() => {
      if (latest.current !== next) return;
      const index = model.current.blocks.findIndex(block => block.contentFrom <= from && from < block.contentTo);
      const host = hosts.current.get(index);
      if (!host) return;
      const relative = from - model.current.blocks[index]!.contentFrom;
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

  const openBlockMenu = (index: number, block: VisualBlock, event: React.MouseEvent<HTMLDivElement>) => {
    setBlockMenu(null);
    if (readOnly || !documentModel.complete || formulaTarget || detailsOpen) return;
    const token = event.target instanceof Element ? event.target.closest<HTMLElement>('.visual-inline-math') : null;
    const range = token ? inlineFormulaRange(index, token) : visualBlockDeletionRange(value, documentModel, index);
    if (!range || (canEditRange && !canEditRange(range.from, range.to))) return;
    event.preventDefault();
    const row = event.currentTarget;
    const bounds = row.getBoundingClientRect();
    const anchored = event.clientX !== 0 || event.clientY !== 0;
    const focused = document.activeElement;
    setBlockMenu({
      index, range, snapshot: value,
      x: Math.max(0, Math.min(anchored ? event.clientX : bounds.left, window.innerWidth - 180)),
      y: Math.max(0, Math.min(anchored ? event.clientY : bounds.top, window.innerHeight - 48)),
      action: token ? 'Delete inline formula' : blockDeleteActions[block.label ?? block.kind] ?? 'Delete block',
      returnFocus: focused instanceof HTMLElement && row.contains(focused) ? focused : hosts.current.get(index) ?? row.querySelector('button')
    });
  };

  const deleteBlockFromMenu = () => {
    if (!blockMenu) return;
    setBlockMenu(null);
    if (readOnly || blockMenu.snapshot !== latest.current) return;
    const {from, to} = blockMenu.range;
    const next = replaceVisualRange(blockMenu.snapshot, from, to, '');
    const blocks = parseVisualDocument(next).blocks;
    const following = blocks.findIndex(block => block.to > from);
    const index = following < 0 ? blocks.length - 1 : following;
    if (!update(next)) return;
    pendingScaffold.current = null;
    setPending(null);
    savedSelection.current = null;
    setSelectionExists(false);
    if (index >= 0) expandToBlock(index, next, null);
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
      if (hiddenRows.has(index)) continue;
      if (drop.sectionIndex === undefined && drop.side === 'after' && collapsedSections.has(index)) continue;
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

  const wordCount = useMemo(() => documentModel.blocks.filter(block => block.kind !== 'protected').map(block => value.slice(block.contentFrom, block.contentTo)).join(' ').trim().split(/\s+/).filter(Boolean).length, [documentModel, value]);

  const handleAltClick = (index: number, event: React.MouseEvent) => {
    if (!event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    const block = documentModel.blocks[index];
    if (!block) return;
    let line = lineAt(block.contentFrom ?? block.from);
    const host = hosts.current.get(index);
    if (host && block.kind !== 'protected') {
      let charOffset = 0;
      if (typeof document.caretRangeFromPoint === 'function') {
        const range = document.caretRangeFromPoint(event.clientX, event.clientY);
        if (range && host.contains(range.startContainer)) {
          try {
            const preRange = document.createRange();
            preRange.selectNodeContents(host);
            preRange.setEnd(range.startContainer, range.startOffset);
            charOffset = preRange.toString().length;
          } catch {
            // ignore
          }
        }
      }
      line = getLineFromOffset(block, charOffset);
    }
    onSyncToPdf?.(line);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || detailsOpen || formulaTarget || blockMenu) return;
    if (event.altKey && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'j') {
      event.preventDefault();
      event.stopPropagation();
      const cell = tableCellEditor(document.activeElement);
      if (cell && editorRoot.current?.contains(cell)) {
        const selection = window.getSelection();
        onSyncToPdf?.(lineAt(tableCellPosition(cell, selection?.focusNode ?? undefined, selection?.focusOffset)));
        return;
      }
      let targetLine: number | undefined;
      if (active !== null && documentModel.blocks[active]) {
        const block = documentModel.blocks[active];
        targetLine = lineAt(block.contentFrom ?? block.from);
        const host = hosts.current.get(active);
        const selection = window.getSelection();
        if (selection?.rangeCount && host && host.contains(selection.getRangeAt(0).commonAncestorContainer)) {
          try {
            const range = selection.getRangeAt(0);
            const preRange = document.createRange();
            preRange.selectNodeContents(host);
            preRange.setEnd(range.startContainer, range.startOffset);
            targetLine = getLineFromOffset(block, preRange.toString().length);
          } catch {
            // fallback
          }
        }
      }
      onSyncToPdf?.(targetLine);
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
      if (target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], math-field, .cm-editor')) return;
      const documentEditor = editorRoot.current.closest('.document-editor');
      if (!documentEditor || !documentEditor.contains(target)) return;
    }
    event.preventDefault();
    travel(key === 'y' || event.shiftKey ? 'future' : 'past');
  };
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => fallbackShortcut.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const toolbar = <div className="visual-toolbar" role="toolbar" aria-label="Document formatting">
      <div className="visual-tool-group">
        <button ref={undoButtonRef} className="visual-tool" type="button" aria-label="Undo" title="Undo (⌘/Ctrl Z)" disabled={!canUndo}
          onMouseDown={event => event.preventDefault()} onClick={() => travel('past')}><Undo2 aria-hidden="true"/></button>
        <button className="visual-tool" type="button" aria-label="Redo" title="Redo (⌘/Ctrl Shift Z)" disabled={!canRedo}
          onMouseDown={event => event.preventDefault()} onClick={() => travel('future')}><Redo2 aria-hidden="true"/></button>
        <button className="visual-tool" type="button" aria-label="Bold" title="Bold (⌘/Ctrl B)" disabled={!editable || !selectionExists}
          onMouseDown={event => event.preventDefault()} onClick={() => format('bold')}><Bold aria-hidden="true"/></button>
        <button className="visual-tool" type="button" aria-label="Italic" title="Italic (⌘/Ctrl I)" disabled={!editable || !selectionExists}
          onMouseDown={event => event.preventDefault()} onClick={() => format('italic')}><Italic aria-hidden="true"/></button>
      </div>
      <button className="visual-insert visual-formula-trigger" type="button" aria-haspopup="dialog" aria-label="Formula" title="Formula" disabled={readOnly || !documentModel.complete}
        onMouseDown={event => event.preventDefault()} onClick={openNewFormula}><Sigma aria-hidden="true"/><span>Formula</span></button>
      <details className="visual-more">
        <summary className="visual-tool" aria-label="More formatting" title="More formatting"><Ellipsis aria-hidden="true"/></summary>
        <div className="visual-more-controls">
        <label className="visual-style-select"><span className="visually-hidden">Text style</span><select value={activeBlock?.kind === 'heading' ? activeBlock.command?.replace(/\*$/, '') : 'paragraph'} disabled={!editable || activeBlock?.kind === 'item'} onChange={event => changeStyle(event.target.value)}>
          {styles.map(([command, label]) => <option key={command} value={command}>{label}</option>)}
          {activeBlock?.command && !styles.some(([command]) => command === activeBlock.command?.replace(/\*$/, '')) ? <option value={activeBlock.command.replace(/\*$/, '')}>Heading</option> : null}
        </select><ChevronDown aria-hidden="true"/></label>
        <button className="visual-tool" aria-label="Underline" title="Underline" disabled={!editable || !selectionExists} onMouseDown={event => event.preventDefault()} onClick={() => format('underline')}><Underline/></button>
        <button className="visual-tool" aria-label="Bulleted list" title="Bulleted list" aria-pressed={activeBlock?.list === 'itemize'} disabled={!editable} onMouseDown={event => event.preventDefault()} onClick={() => makeList('itemize')}><List/></button>
        <button className="visual-tool" aria-label="Numbered list" title="Numbered list" aria-pressed={activeBlock?.list === 'enumerate'} disabled={!editable} onMouseDown={event => event.preventDefault()} onClick={() => makeList('enumerate')}><ListOrdered/></button>
          <button className="visual-insert" type="button" disabled={readOnly || !documentModel.complete} onClick={() => addParagraph()}><Plus/>Text</button>
          {details.length ? <button className="visual-tool" type="button" aria-label="Document details" title="Document title and author" disabled={!canEditDetails} onClick={() => setDetailsOpen(true)}><Settings2/></button> : null}
        </div>
      </details>
    </div>;

  return <div ref={editorRoot} className="visual-editor" onKeyDown={handleKeyDown}>
    {toolbarHost ? createPortal(toolbar, toolbarHost) : toolbar}
    {readOnly ? <div className="visual-access-note"><LockKeyhole/><span>Reading only. Request Edit to make changes.</span></div> : null}
    {!documentModel.complete ? <div className="visual-access-note"><Braces/><span>Document setup is incomplete. Finish it in Code mode to add content.</span><button type="button" onClick={() => onOpenCode(1)}>Open Code<ArrowUpRight/></button></div> : null}
    <div className="visual-scroll" onScroll={event => {if (blockMenu) setBlockMenu(null); rememberVisibleBlock(event.currentTarget);}}>
      <VisualDocumentCanvas label={`Visual editor for ${path}`} layout={layout}
        trailing={documentModel.blocks.length && !readOnly && documentModel.complete ? <button className="visual-add-block" type="button" onClick={() => addParagraph(true)}><Plus/>Add a paragraph</button> : null}>
        {documentModel.blocks.length ? documentModel.blocks.map((block, index) => {
          const blockMedia: MediaProps = {
            media, mediaEnabled: mediaEnabled && !hiddenRows.has(index), mediaSourcePath: mediaSourceAt?.(block.from) ?? path
          };
          const listNumber = block.kind === 'item' ? documentModel.blocks.slice(0, index + 1).filter(item => item.listFrom === block.listFrom && item.kind === 'item').length : 0;
          const blockReadOnly = !canChangeBlock(block);
          const draggable = !blockReadOnly && documentModel.complete && canMoveVisualBlock(block);
          const headingKey = headingKeys.get(index);
          const headingNumber = block.kind === 'heading' ? headingNumbers.get(block.from) : undefined;
          const section = sections.get(index);
          const canFold = headingKey !== undefined && section !== undefined && documentModel.blocks.slice(index + 1, section.endIndex)
            .some(child => !isHiddenMetadata(child));
          const collapsed = collapsedSections.has(index);
          const included = block.includedPath && projectFiles && onOpenProjectFile ? resolveVisualInclude(block.includedPath, path, file => projectFiles.includes(file)) : undefined;
          const marker = drag?.snapshot === value && dropMarker?.index === index ? ` visual-drop-${dropMarker.side}` : '';
          return <div key={index} ref={element => {if (element) rows.current.set(index, element); else rows.current.delete(index);}}
            hidden={hiddenRows.has(index)}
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
                const targets = move.drops.filter(drop => !hiddenRows.has(drop.index) || drop.sectionIndex !== undefined)
                  .filter(drop => drop.sectionIndex !== undefined || drop.side !== 'after' || !collapsedSections.has(drop.index));
                const target = up ? targets.filter(drop => drop.offset < move.range.from).at(-1) : targets.find(drop => drop.offset > move.range.to);
                if (target) commitMove(value, move, target);
              }}><GripVertical aria-hidden="true"/></button>}
            {block.container === 'abstract' && documentModel.blocks[index - 1]?.container !== 'abstract' ? <div className="visual-container-label">Abstract</div> : null}
            {block.kind === 'protected' ? <ProtectedBlock {...blockMedia} block={block} source={value.slice(block.from, block.to)} title={title}
              readOnly={blockReadOnly} onEditCell={(cell, replacement, row) => editTableCell(block, index, cell, replacement, row)}
              onCellPosition={(offset, activate) => {
                setActive(index); savedSelection.current = null; setSelectionExists(false);
                onCursorLineChange?.(lineAt(offset)); onSourcePosition?.(offset, activate);
              }} onCellSync={onSyncToPdf && (offset => onSyncToPdf(lineAt(offset)))}
              onOpenCode={() => onOpenCode(lineAt(block.from))}
              onEditDetails={blockReadOnly ? undefined : () => setDetailsOpen(true)}
              onEditFormula={!blockReadOnly && documentModel.complete ? () => openExistingFormula(block.from, block.to) : undefined}
              onOpenIncluded={included ? () => onOpenProjectFile?.(included) : undefined}/> : <>
              {canFold && <button className="visual-section-toggle" type="button" aria-expanded={!collapsed}
                aria-label={collapsed ? 'Expand section' : 'Collapse section'} title={collapsed ? 'Expand section' : 'Collapse section'}
                onClick={() => {
                  setExpanded(current => {
                    const next = new Set(current);
                    if (next.has(headingKey)) next.delete(headingKey); else next.add(headingKey);
                    return next;
                  });
                  if (!collapsed && active !== null && index < active && active < section.endIndex) {
                    savedSelection.current = null;
                    setSelectionExists(false);
                    setActive(index);
                  }
                }}><ChevronRight aria-hidden="true"/></button>}
              {block.kind === 'item' ? <span className="visual-list-marker" aria-hidden="true">{block.list === 'enumerate' ? `${listNumber}.` : '•'}</span> : null}
              {headingNumber && <span className="visual-heading-number" aria-hidden="true">{headingNumber}</span>}
              <EditableBlock {...blockMedia} source={value.slice(block.contentFrom, block.contentTo)} index={index} block={block} headingNumber={headingNumber} readOnly={blockReadOnly}
                register={(key, host) => {if (host) hosts.current.set(key, host); else hosts.current.delete(key);}}
                onEdit={edit} onFocus={key => {setActive(key); savedSelection.current = null; onCursorLineChange?.(lineAt(block.contentFrom)); onSourcePosition?.(block.contentFrom, false);}} onEnter={splitBlock} onBoundary={joinBlocks}
                onOpenFormula={openInlineFormula} onAltClick={handleAltClick}/>
            </>}
          </div>;
        }) : <div className="visual-empty"><FilePenIllustration/><h2>A blank page, ready for your ideas</h2><p>Write naturally. Visual mode takes care of the LaTeX.</p><button className="button button-primary" type="button" disabled={readOnly || !documentModel.complete} onClick={() => addParagraph()}><Plus/>Start writing</button></div>}
      </VisualDocumentCanvas>
    </div>
    {detailsOpen ? <DocumentDetails source={value} onChange={update} onClose={() => setDetailsOpen(false)} onOpenCode={onOpenCode}/> : null}
    {formulaTarget && <FormulaDialog initial={'formula' in formulaTarget ? formulaTarget.formula.expression : undefined}
      placements={'inlineAt' in formulaTarget ? {inline: formulaTarget.inlineAt === null ? null : formulaTarget.afterSelection ? 'Inline after selection' : 'Inline at cursor', display: formulaTarget.displayAt !== null} : undefined}
      disabled={formulaDisabled} onApply={applyFormula} onClose={closeFormula}/>}
    {blockMenu && !readOnly && blockMenu.snapshot === value && createPortal(
      <div ref={menuRef} className="visual-context-menu" role="menu" aria-label="Block actions" style={{left: blockMenu.x, top: blockMenu.y}}
        onContextMenu={event => event.preventDefault()} onKeyDown={event => {
          if (event.key !== 'Escape' && event.key !== 'Tab') return;
          event.preventDefault();
          event.stopPropagation();
          setBlockMenu(null);
          blockMenu.returnFocus?.focus({preventScroll: true});
        }}>
        <button className="context-danger" type="button" role="menuitem" onClick={deleteBlockFromMenu}><Trash2 aria-hidden="true"/>{blockMenu.action}</button>
      </div>, document.body)}
    <div className="visual-footer"><span>{wordCount} {wordCount === 1 ? 'word' : 'words'}</span><span>Final layout in PDF</span></div>
  </div>;
});

interface ProtectedProps extends MediaProps {
  block: VisualBlock;
  source: string;
  title: string | null;
  readOnly: boolean;
  onEditCell(cell: TableCell, replacement: string, row: number): boolean;
  onCellPosition(offset: number, activate: boolean): void;
  onCellSync?: ((offset: number) => void) | undefined;
  onOpenCode(): void;
  onEditDetails?: (() => void) | undefined;
  onEditFormula?: (() => void) | undefined;
  onOpenIncluded?: (() => void) | undefined;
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

function ProtectedBlock({block, source, title, readOnly, onEditCell, onCellPosition, onCellSync, onOpenCode, onEditDetails, onEditFormula, onOpenIncluded, media, mediaEnabled, mediaSourcePath}: ProtectedProps) {
  const math = block.label === 'Equation' || block.label === 'Equations';
  const editableMath = useMemo(() => math && editableFormula(source), [math, source]);
  const table = useMemo(() => block.label === 'Table' ? parseVisualTable(source) : null, [block.label, source]);
  const images = useMemo(() => media && ['Image', 'Figure', 'Diagram'].includes(block.label ?? '') ? parseVisualMedia(source) : [], [block.label, media, source]);
  if (media && images.length) return <div className="visual-protected-wrap">
    <figure className="visual-media" data-single-preview={images.length === 1 || undefined}>
      {images.map((item, index) => <VisualMediaPreview key={index} item={item}
        context={media} enabled={mediaEnabled} sourcePath={mediaSourcePath} onOpenCode={images.length === 1 ? onOpenCode : undefined}/>)}
      {block.caption && <figcaption>{block.caption}</figcaption>}
    </figure>
    <div className="visual-table-actions"><VisualCodeAction onClick={onOpenCode}/></div>
  </div>;
  if (table) return <div className="visual-protected-wrap">
    <VisualTable model={table} source={source} sourceOffset={block.from} caption={block.caption} readOnly={readOnly}
      onEdit={onEditCell} onSourcePosition={onCellPosition} onSyncToPdf={onCellSync}/>
    <div className="visual-table-actions"><VisualCodeAction onClick={onOpenCode}/></div>
  </div>;
  const documentHeading = block.label === 'Document title' && title;
  if (documentHeading) return <div className="visual-protected-wrap">
    <div className="visual-document-title">{documentHeading.split('\n').map((line, index) => <span key={index}>{line}</span>)}</div>
    <div className="visual-protected-block">
      <div className="visual-protected-copy"><strong>{block.label}</strong></div>
      {onEditDetails && <button type="button" className="visual-code-action" onClick={onEditDetails}>Edit details</button>}
      <VisualCodeAction onClick={onOpenCode}/>
    </div>
  </div>;
  const fallback = fallbackBlocks.get(block.label ?? '');
  const label = fallback?.label ?? block.label ?? 'LaTeX block';
  return <div className="visual-protected-wrap">
    {math && <MathPreview source={source} onEdit={editableMath ? onEditFormula : undefined}/>}
    <VisualFallback icon={fallback?.icon ?? FileCode2}
      label={block.includedPath ?? (block.caption ? label + ' · ' + block.caption : label)} detail={fallback?.detail}>
      {onOpenIncluded && <button type="button" className="visual-code-action" onClick={onOpenIncluded}>Open file<ArrowUpRight aria-hidden="true"/></button>}
      <VisualCodeAction onClick={onOpenCode}/>
    </VisualFallback>
  </div>;
}

function MathPreview({source, onEdit}: {source: string; onEdit?: (() => void) | undefined}) {
  const host = useRef<HTMLSpanElement>(null);
  const [rendered, setRendered] = useState(false);
  const editable = Boolean(onEdit);
  useEffect(() => {if (host.current) setRendered(renderMath(host.current, source, true));}, [source, editable]);
  return <div className="visual-display-math" hidden={!rendered}>
    {editable ? <button type="button" className="visual-edit-formula" aria-label="Edit formula" title="Edit formula" onClick={onEdit}><span ref={host}/></button>
      : <span ref={host}/>}
  </div>;
}

function FilePenIllustration() {return <div className="visual-empty-icon"><FileText/><span><Plus/></span></div>;}
