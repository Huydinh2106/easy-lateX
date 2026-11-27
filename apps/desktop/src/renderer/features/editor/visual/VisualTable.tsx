import { useLayoutEffect, useRef } from 'react';
import { inlineSourceOffset, insertPlainText, renderInline, serializeInline } from './inlineDom';
import type { TableCell, VisualTableLayout } from './tableLayout';

const cellSelector = '[data-visual-cell-from]';

export function tableCellEditor(node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : node?.parentElement;
  return element?.closest<HTMLElement>(cellSelector) ?? null;
}

export function tableCellPosition(host: HTMLElement, node?: Node, offset = 0): number {
  return Number(host.dataset.visualCellFrom) + (node ? inlineSourceOffset(host, node, offset) ?? 0 : 0);
}

export function tableCellAt(row: HTMLElement, offset: number): HTMLElement | undefined {
  return [...row.querySelectorAll<HTMLElement>(cellSelector)].find(cell => Number(cell.dataset.visualCellFrom) <= offset && offset <= Number(cell.dataset.visualCellTo));
}

interface Props {
  model: VisualTableLayout;
  source: string;
  sourceOffset: number;
  caption?: string | undefined;
  readOnly: boolean;
  onEdit(cell: TableCell, replacement: string, row: number): boolean;
  onSourcePosition(offset: number, activate: boolean): void;
  onSyncToPdf?: ((offset: number) => void) | undefined;
}

interface CellProps {
  cell: TableCell;
  row: number;
  source: string;
  from: number;
  readOnly: boolean;
  onEdit(next: string): boolean;
  onSourcePosition: Props['onSourcePosition'];
  onSyncToPdf: Props['onSyncToPdf'];
}

function CellEditor({cell, row, source, from, readOnly, onEdit, onSourcePosition, onSyncToPdf}: CellProps) {
  const field = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const composingSource = useRef<string | null>(null);
  const lastCommit = useRef<string | null>(null);
  const editable = !readOnly && cell.editable;
  useLayoutEffect(() => {
    lastCommit.current = null;
    if (field.current && !composing.current && serializeInline(field.current) !== source) renderInline(field.current, source);
  }, [source]);

  const commit = () => {
    const host = field.current;
    if (!host || !editable || composing.current) return;
    const next = serializeInline(host);
    if (next === source || next === lastCommit.current) return;
    if (onEdit(next)) lastCommit.current = next;
    else renderInline(host, source);
  };
  const positionAt = (host: HTMLElement, x: number, y: number) => {
    const caret = document.caretRangeFromPoint?.(x, y);
    return caret ? tableCellPosition(host, caret.startContainer, caret.startOffset) : from;
  };

  return <div ref={field} className="visual-table-cell-editor" contentEditable={editable} suppressContentEditableWarning
    role="textbox" aria-label={`Row ${row + 1}, column ${cell.column + 1}`} aria-readonly={!editable} tabIndex={editable ? 0 : -1}
    data-visual-cell-from={from} data-visual-cell-to={from + cell.to - cell.from}
    onFocus={() => onSourcePosition(from, false)}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.stopPropagation();
      onSourcePosition(positionAt(event.currentTarget, event.clientX, event.clientY), true);
    }}
    onClick={event => {
      if (!event.altKey || !onSyncToPdf) return;
      event.preventDefault(); event.stopPropagation();
      onSyncToPdf(positionAt(event.currentTarget, event.clientX, event.clientY));
    }}
    onInput={commit}
    onCompositionStart={() => {composing.current = true; composingSource.current = source;}}
    onCompositionEnd={() => {
      composing.current = false;
      if (field.current && composingSource.current !== source) renderInline(field.current, source);
      else commit();
      composingSource.current = null;
    }}
    onPaste={event => {
      event.preventDefault();
      if (!editable) return;
      const selection = window.getSelection();
      if (!selection?.focusNode || !event.currentTarget.contains(selection.focusNode) || !selection.anchorNode || !event.currentTarget.contains(selection.anchorNode)) return;
      insertPlainText(event.clipboardData.getData('text/plain').replace(/[\r\n\t]+/g, ' '));
      commit();
    }}
    onDrop={event => event.preventDefault()}
    onKeyDown={event => {
      if (!editable || event.nativeEvent.isComposing) return;
      if ((event.ctrlKey || event.metaKey) && ['b', 'i', 'u'].includes(event.key.toLowerCase())) {
        event.preventDefault(); event.stopPropagation(); return;
      }
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const editors = [...(event.currentTarget.closest('table')?.querySelectorAll<HTMLElement>(`${cellSelector}[contenteditable="true"]`) ?? [])];
      const index = editors.indexOf(event.currentTarget);
      editors[index + (event.shiftKey ? -1 : 1)]?.focus();
    }}/>;
}

export function VisualTable({model, source, sourceOffset, caption, readOnly, onEdit, onSourcePosition, onSyncToPdf}: Props) {
  return <div className={`visual-table-wrap${model.centered ? ' visual-table-centered' : ''}`}>
    <table className="visual-latex-table" aria-label={caption ?? 'LaTeX table'}>
      {caption && <caption style={{captionSide: model.captionAfter ? 'bottom' : 'top'}}>{caption}</caption>}
      <colgroup>{model.columns.map((column, index) => <col key={index} style={column.width ? {width: column.width} : undefined}/>)}</colgroup>
      <tbody>
        {model.rows.map((row, index) => <tr key={index} data-rule-before={row.ruleBefore} data-rule-after={index === model.rows.length - 1 ? model.ruleAfter : undefined}>
          {row.cells.map(cell => {
            const Cell = index < model.headerRows ? 'th' : 'td';
            return <Cell key={cell.column} colSpan={cell.span} scope={Cell === 'th' ? 'col' : undefined} style={{textAlign: cell.align}}
              data-line-before={cell.lineBefore || undefined} data-line-after={cell.lineAfter || undefined}>
              <CellEditor cell={cell} row={index} source={source.slice(cell.from, cell.to)} from={sourceOffset + cell.from} readOnly={readOnly}
                onEdit={replacement => onEdit(cell, replacement, index)} onSourcePosition={onSourcePosition} onSyncToPdf={onSyncToPdf}/>
            </Cell>;
          })}
        </tr>)}
      </tbody>
    </table>
  </div>;
}
