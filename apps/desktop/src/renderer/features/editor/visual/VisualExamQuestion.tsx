import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Check, ChevronRight, Image as ImageIcon, Sigma, Table2, Waypoints } from 'lucide-react';
import {
  availableChoiceLayouts,
  type ExamBodySegment,
  type ExamChoiceColumns,
  type ExamFigureRef,
  type ExamPreambleInfo,
  type VisualExamQuestion as ExamQuestionModel
} from '@easy-latex/latex';
import {
  inlineFontTextEditor,
  inlineFontTextSelector,
  inlineSourceOffset,
  inlineTokenOffset,
  insertLineBreak,
  insertPlainText,
  renderInline,
  serializeInline,
  showInlineGraphics
} from './inlineDom';
import { editableFormula, renderMath } from './mathPreview';
import { VisualCodeAction, VisualFallback } from './VisualFallback';
import { VisualMediaPreview, VisualTexFigurePreview } from './VisualMediaPreview';
import { VisualTable } from './VisualTable';
import { parseVisualTable } from './tableLayout';
import { resolveVisualInclude } from './projectDocument';
import type { VisualMediaContext } from './visualMedia';

export const examFieldSelector = '[data-visual-exam-from]';

export function examFieldEditor(node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : node?.parentElement;
  return element?.closest<HTMLElement>(examFieldSelector) ?? null;
}

export function examFieldPosition(host: HTMLElement, node?: Node, offset = 0): number {
  return Number(host.dataset.visualExamFrom) + (node ? inlineSourceOffset(host, node, offset) ?? 0 : 0);
}

export function examFieldAt(row: HTMLElement, offset: number): HTMLElement | undefined {
  return [...row.querySelectorAll<HTMLElement>(examFieldSelector)].find(
    field => Number(field.dataset.visualExamFrom) <= offset && offset <= Number(field.dataset.visualExamTo)
  );
}

export interface ExamQuestionHandlers {
  onEditRange(index: number, from: number, to: number, replacement: string, editGroup: string, discrete?: boolean): boolean;
  onFieldFocus(index: number, host: HTMLElement, from: number, activate: boolean): void;
  onFieldSync(offset: number): void;
  onCellPosition(index: number, offset: number, activate: boolean): void;
  onOpenFormula(host: HTMLElement, token: HTMLElement): void;
  onEditFormula(from: number, to: number): void;
  onToggleCorrect(index: number, choiceIndex: number): void;
  onSwitchLayout(index: number, columns: ExamChoiceColumns): void;
  onOpenCode(index: number, offset?: number): void;
  onOpenIncluded(path: string): void;
}

interface Props {
  index: number;
  question: ExamQuestionModel;
  questionNumber?: string | undefined;
  source: string;
  preamble: ExamPreambleInfo;
  readOnly: boolean;
  hidden: boolean;
  expandSolutionSignal?: number | undefined;
  media?: VisualMediaContext | undefined;
  mediaEnabled: boolean;
  mediaSourcePath: string;
  projectFiles?: readonly string[] | undefined;
  hasSync: boolean;
  handlers: ExamQuestionHandlers;
}

function syncExamFieldControls(host: HTMLElement, readOnly: boolean) {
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

interface ExamInlineFieldProps {
  index: number;
  fieldId: string;
  from: number;
  to: number;
  source: string;
  placeholder: string;
  ariaLabel: string;
  className?: string;
  readOnly: boolean;
  hidden: boolean;
  singleLineEnterNav?: boolean;
  preamble: ExamPreambleInfo;
  media?: VisualMediaContext | undefined;
  mediaEnabled: boolean;
  mediaSourcePath: string;
  hasSync: boolean;
  handlers: ExamQuestionHandlers;
}

function ExamInlineField({
  index,
  fieldId,
  from,
  to,
  source,
  placeholder,
  ariaLabel,
  className,
  readOnly,
  hidden,
  singleLineEnterNav = false,
  preamble,
  media,
  mediaEnabled,
  mediaSourcePath,
  hasSync,
  handlers
}: ExamInlineFieldProps) {
  const host = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const composingSource = useRef<string | null>(null);
  const localInput = useRef<string | null>(null);
  const editGroup = `exam:${index}:${fieldId}`;
  const mathMacros = preamble.mathMacros;

  useLayoutEffect(() => {
    if (!host.current || composing.current || hidden) return;
    const current = serializeInline(host.current);
    const focused = document.activeElement === host.current || host.current.contains(document.activeElement);
    const keepTrailing = focused && localInput.current === current && current.trim() === source.trim();
    if (current !== source && !keepTrailing) {
      localInput.current = null;
      renderInline(host.current, source, {fontText: true, mathMacros, preamble});
    }
    syncExamFieldControls(host.current, readOnly);
  }, [source, readOnly, hidden, mathMacros, preamble]);

  useEffect(() => {
    if (!host.current || composing.current || hidden || !media || !mediaEnabled) return;
    return showInlineGraphics(host.current, media, mediaSourcePath);
  }, [source, readOnly, hidden, media, mediaEnabled, mediaSourcePath]);

  const commit = (discrete = false) => {
    const el = host.current;
    if (!el || readOnly || composing.current) return;
    const next = serializeInline(el);
    localInput.current = next;
    if (!handlers.onEditRange(index, from, to, next, editGroup, discrete)) {
      localInput.current = null;
      renderInline(el, source, {fontText: true, mathMacros, preamble});
      syncExamFieldControls(el, readOnly);
    }
  };

  const positionAt = (el: HTMLElement, x: number, y: number, target?: EventTarget | null) => {
    const targetEl = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
    const caret = document.caretRangeFromPoint?.(x, y);
    const caretEl = caret ? (caret.startContainer instanceof Element ? caret.startContainer : caret.startContainer.parentElement) : null;
    const token = targetEl?.closest<HTMLElement>('[data-latex]') ?? caretEl?.closest<HTMLElement>('[data-latex]') ?? null;
    if (token && el.contains(token)) {
      const tokenOffset = inlineTokenOffset(el, token);
      if (tokenOffset !== null) return from + tokenOffset;
    }
    return caret ? examFieldPosition(el, caret.startContainer, caret.startOffset) : from;
  };

  return (
    <div
      ref={host}
      className={`visual-exam-field${className ? ` ${className}` : ''}`}
      contentEditable={!readOnly}
      suppressContentEditableWarning
      role="textbox"
      aria-multiline={!singleLineEnterNav}
      aria-label={ariaLabel}
      aria-readonly={readOnly}
      data-placeholder={placeholder}
      data-visual-exam-from={from}
      data-visual-exam-to={to}
      data-visual-exam-field={fieldId}
      onFocus={() => {
        if (host.current) handlers.onFieldFocus(index, host.current, from, false);
      }}
      onBlur={() => {
        localInput.current = null;
        if (host.current && !composing.current && serializeInline(host.current) !== source) {
          renderInline(host.current, source, {fontText: true, mathMacros, preamble});
          syncExamFieldControls(host.current, readOnly);
        }
      }}
      onPointerDown={event => {
        if (event.button !== 0 || !host.current) return;
        event.stopPropagation();
        handlers.onFieldFocus(index, host.current, positionAt(host.current, event.clientX, event.clientY), readOnly);
      }}
      onClick={event => {
        if (event.altKey && hasSync && host.current) {
          event.preventDefault();
          event.stopPropagation();
          handlers.onFieldSync(positionAt(host.current, event.clientX, event.clientY, event.target));
          return;
        }
        const token = (event.target as Element).closest<HTMLElement>('.visual-inline-math[role="button"]');
        if (!readOnly && token && host.current) {
          event.stopPropagation();
          handlers.onOpenFormula(host.current, token);
        }
      }}
      onInput={() => commit()}
      onCompositionStart={() => {
        composing.current = true;
        composingSource.current = source;
      }}
      onCompositionEnd={() => {
        composing.current = false;
        if (host.current && composingSource.current !== source) {
          renderInline(host.current, source, {fontText: true, mathMacros, preamble});
          syncExamFieldControls(host.current, readOnly);
        } else {
          commit();
        }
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
        const text = field || singleLineEnterNav ? raw.replace(/[\r\n\t]+/g, ' ') : raw.replace(/\r\n?/g, '\n');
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
        if (token && host.current && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          handlers.onOpenFormula(host.current, token);
          return;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          if (event.shiftKey) {
            insertLineBreak();
            commit(true);
            return;
          }
          if (singleLineEnterNav && host.current) {
            const card = host.current.closest('.visual-exam-card');
            const editors = [...(card?.querySelectorAll<HTMLElement>(`${examFieldSelector}[contenteditable="true"]`) ?? [])];
            const pos = editors.indexOf(host.current);
            editors[pos + 1]?.focus();
            return;
          }
          insertLineBreak();
          commit(true);
        }
      }}
    />
  );
}

function resolveMacroFigureTarget(
  figure: ExamFigureRef,
  preamble: ExamPreambleInfo,
  sourcePath: string,
  projectFiles?: readonly string[]
): {imagePath?: string; includedTex?: string; label: string} {
  const rawTrimmed = figure.rawArg?.trim() ?? '';
  const inputWrapper = /^(?:\\centering\s*)?\\input\s*\{\s*([^}]+)\s*\}$/.exec(rawTrimmed);
  const rawArg = (inputWrapper ? inputWrapper[1]!.trim() : rawTrimmed).replace(/^\.\//, '');
  const hint = figure.command ? preamble.figureMacroHints.get(figure.command) : undefined;
  const candidates = new Set<string>();
  const sourceDir = sourcePath.slice(0, sourcePath.lastIndexOf('/') + 1);
  if (rawArg && !/[\\{}%#$~:\r\n]/.test(rawArg) && !rawArg.startsWith('/')) {
    if (hint?.prefix && !rawArg.startsWith(hint.prefix)) candidates.add(`${hint.prefix}${rawArg}`);
    candidates.add(rawArg);
    if (sourceDir && !rawArg.startsWith(sourceDir)) candidates.add(`${sourceDir}${rawArg}`);
    if (!rawArg.includes('/')) candidates.add(`hinh/${rawArg}`);
  }

  if (projectFiles?.length) {
    const fileSet = new Set(projectFiles);
    const normalizedMap = new Map<string, string>();
    for (const file of projectFiles) {
      const nfc = file.normalize('NFC');
      normalizedMap.set(nfc, file);
      const dot = nfc.lastIndexOf('.');
      if (dot > nfc.lastIndexOf('/')) {
        const lowerExt = nfc.slice(0, dot) + nfc.slice(dot).toLowerCase();
        if (!normalizedMap.has(lowerExt)) normalizedMap.set(lowerExt, file);
      }
    }
    const imageExts = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf'];
    for (const rawCandidate of candidates) {
      const candidate = rawCandidate.normalize('NFC');
      const dot = candidate.lastIndexOf('.');
      const lowerCand = dot > candidate.lastIndexOf('/') ? candidate.slice(0, dot) + candidate.slice(dot).toLowerCase() : candidate;
      const direct = normalizedMap.get(candidate) ?? normalizedMap.get(lowerCand);
      if (direct && imageExts.some(ext => direct.toLowerCase().endsWith(ext))) {
        return {imagePath: direct, label: direct};
      }
      for (const ext of imageExts) {
        const matched = normalizedMap.get(`${candidate}${ext}`);
        if (matched) return {imagePath: matched, label: matched};
      }
    }
    for (const candidate of candidates) {
      const resolvedTex = resolveVisualInclude(candidate, sourcePath, path => fileSet.has(path) || normalizedMap.has(path.normalize('NFC')));
      if (resolvedTex) {
        const actual = normalizedMap.get(resolvedTex.normalize('NFC')) ?? resolvedTex;
        return {includedTex: actual, label: actual};
      }
    }
  }

  if (hint?.kind === 'image' && rawArg) {
    return {imagePath: `${hint.prefix}${rawArg}`, label: `${hint.prefix}${rawArg}`};
  }
  const label = rawArg ? `Hình vẽ · ${rawArg}` : (figure.command ? `Hình vẽ (${figure.command})` : 'Hình vẽ');
  return {label};
}

function ExamFigureView({
  figure,
  preamble,
  media,
  mediaEnabled,
  mediaSourcePath,
  projectFiles,
  onOpenCode,
  onOpenIncluded
}: {
  figure: ExamFigureRef;
  preamble: ExamPreambleInfo;
  media?: VisualMediaContext | undefined;
  mediaEnabled: boolean;
  mediaSourcePath: string;
  projectFiles?: readonly string[] | undefined;
  onOpenCode(): void;
  onOpenIncluded(path: string): void;
}) {
  if (figure.kind === 'image' && figure.imagePath && media) {
    return (
      <figure className="visual-exam-figure">
        <VisualMediaPreview
          item={{kind: 'image', graphic: {path: figure.imagePath, ...(figure.imageWidth ? {width: figure.imageWidth} : {})}}}
          context={media}
          sourcePath={mediaSourcePath}
          enabled={mediaEnabled}
          onOpenCode={onOpenCode}
          onActivate={onOpenCode}
        />
        {figure.caption ? <figcaption>{figure.caption}</figcaption> : null}
      </figure>
    );
  }
  if (figure.kind === 'tikz') {
    return (
      <div className="visual-exam-figure">
        <VisualFallback icon={Waypoints} label="TikZ diagram" detail={figure.caption} onClick={onOpenCode}>
          <VisualCodeAction onClick={onOpenCode} />
        </VisualFallback>
      </div>
    );
  }
  const resolved = resolveMacroFigureTarget(figure, preamble, mediaSourcePath, projectFiles);
  if (resolved.imagePath && media) {
    return (
      <figure className="visual-exam-figure">
        <VisualMediaPreview
          item={{kind: 'image', graphic: {path: resolved.imagePath, ...(figure.imageWidth ? {width: figure.imageWidth} : {})}}}
          context={media}
          sourcePath={mediaSourcePath}
          enabled={mediaEnabled}
          onOpenCode={onOpenCode}
          onActivate={onOpenCode}
        />
        {figure.caption ? <figcaption>{figure.caption}</figcaption> : null}
      </figure>
    );
  }
  if (resolved.includedTex && media) {
    return (
      <VisualTexFigurePreview
        texPath={resolved.includedTex}
        width={figure.imageWidth}
        caption={figure.caption}
        context={media}
        sourcePath={mediaSourcePath}
        enabled={mediaEnabled}
        onOpenCode={onOpenCode}
        onOpenFile={onOpenIncluded}
      />
    );
  }
  return (
    <div className="visual-exam-figure">
      <VisualFallback
        icon={resolved.imagePath ? ImageIcon : Waypoints}
        label={resolved.label}
        detail={figure.caption}
        onClick={onOpenCode}
      >
        {resolved.includedTex ? (
          <button
            type="button"
            className="visual-code-action"
            onClick={() => onOpenIncluded(resolved.includedTex!)}
          >
            Open file<ArrowUpRight aria-hidden="true" />
          </button>
        ) : null}
        <VisualCodeAction onClick={onOpenCode} />
      </VisualFallback>
    </div>
  );
}

function ExamDisplayMath({
  source,
  mathMacros,
  editable,
  onEdit,
  onOpenCode
}: {
  source: string;
  mathMacros: Readonly<Record<string, string>>;
  editable: boolean;
  onEdit?: (() => void) | undefined;
  onOpenCode(): void;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const [rendered, setRendered] = useState(false);

  useLayoutEffect(() => {
    if (host.current) setRendered(renderMath(host.current, source, true, mathMacros));
  }, [source, mathMacros]);

  return (
    <div className="visual-exam-display-math">
      <div className="visual-display-math" hidden={!rendered}>
        {editable && onEdit ? (
          <button
            type="button"
            className="visual-edit-formula"
            aria-label="Edit formula"
            title="Edit formula"
            onClick={onEdit}
          >
            <span ref={host} />
          </button>
        ) : (
          <span ref={host} />
        )}
      </div>
      {!rendered ? (
        <VisualFallback icon={Sigma} label="Equation" onClick={onOpenCode}>
          <VisualCodeAction onClick={onOpenCode} />
        </VisualFallback>
      ) : null}
    </div>
  );
}

function ExamTableSegment({
  index,
  segKey,
  from,
  source,
  caption,
  preamble,
  readOnly,
  hasSync,
  handlers
}: {
  index: number;
  segKey: string;
  from: number;
  source: string;
  caption?: string | undefined;
  preamble: ExamPreambleInfo;
  readOnly: boolean;
  hasSync: boolean;
  handlers: ExamQuestionHandlers;
}) {
  const model = useMemo(() => parseVisualTable(source), [source]);
  if (!model) {
    return (
      <VisualFallback
        icon={Table2}
        label={caption ? `Table · ${caption}` : 'Table'}
        onClick={() => handlers.onOpenCode(index, from)}
      >
        <VisualCodeAction onClick={() => handlers.onOpenCode(index, from)} />
      </VisualFallback>
    );
  }
  return (
    <div className="visual-exam-table">
      <VisualTable
        model={model}
        source={source}
        sourceOffset={from}
        caption={caption}
        mathMacros={preamble.mathMacros}
        preamble={preamble}
        readOnly={readOnly}
        onEdit={(cell, replacement, row, discrete) => {
          const normalized = replacement.replace(/^[ \t]+|[ \t]+$/g, '');
          return handlers.onEditRange(
            index,
            from + cell.from,
            from + cell.to,
            normalized,
            `exam:${index}:${segKey}:${row}:${cell.column}`,
            discrete
          );
        }}
        onSourcePosition={(offset, activate) => handlers.onCellPosition(index, offset, activate)}
        onSyncToPdf={hasSync ? handlers.onFieldSync : undefined}
      />
    </div>
  );
}

export const VisualExamQuestion = memo(function VisualExamQuestion({
  index,
  question,
  questionNumber,
  source,
  preamble,
  readOnly,
  hidden,
  expandSolutionSignal,
  media,
  mediaEnabled,
  mediaSourcePath,
  projectFiles,
  hasSync,
  handlers
}: Props) {
  const [solutionOpen, setSolutionOpen] = useState(false);

  useEffect(() => {
    if (expandSolutionSignal) setSolutionOpen(true);
  }, [expandSolutionSignal]);

  const layouts = useMemo(
    () => (question.choices ? availableChoiceLayouts(question.choices, preamble) : []),
    [question.choices, preamble]
  );

  const canToggleCorrect = !readOnly && Boolean(
    question.choices && (
      (question.choices.isEnvironment && !['tasks', 'enumerate', 'tabular', 'tabular*', 'tabularx'].includes(question.choices.command))
      || (!question.choices.isEnvironment && preamble.supportsTrueMarker)
    )
  );

  const sideFigures = question.figures.filter(fig => fig.sideBySide);
  const stackedFigures = question.figures.filter(fig => !fig.sideBySide);
  const stemText = source.slice(question.stemFrom, question.stemTo);
  const accessiblePrefix = questionNumber ?? `Câu hỏi ${index + 1}`;
  const isChoicesInsideSideBySide = Boolean(
    sideFigures.length && question.choices && question.choices.to < sideFigures[0]!.from
  );

  const renderSegments = (segments: ExamBodySegment[], keyPrefix: 'stem' | 'sol', fieldClassName: string) => (
    <div className="visual-exam-segments">
      {segments.map((segment, segIdx) => {
        if (segment.kind === 'text') {
          return (
            <ExamInlineField
              key={`${keyPrefix}:${segIdx}`}
              index={index}
              fieldId={`${keyPrefix}:${segIdx}`}
              from={segment.from}
              to={segment.to}
              source={source.slice(segment.from, segment.to)}
              placeholder={keyPrefix === 'stem' ? 'Nhập nội dung câu hỏi…' : 'Nhập lời giải…'}
              ariaLabel={`${accessiblePrefix} · ${keyPrefix === 'stem' ? 'Stem' : 'Solution'} ${segIdx + 1}`}
              className={fieldClassName}
              readOnly={readOnly}
              hidden={hidden}
              preamble={preamble}
              media={media}
              mediaEnabled={mediaEnabled}
              mediaSourcePath={mediaSourcePath}
              hasSync={hasSync}
              handlers={handlers}
            />
          );
        }
        if (segment.kind === 'math') {
          const mathSource = source.slice(segment.from, segment.to);
          const canEditMath = !readOnly && Boolean(editableFormula(mathSource));
          return (
            <ExamDisplayMath
              key={`${keyPrefix}:math:${segIdx}`}
              source={mathSource}
              mathMacros={preamble.mathMacros}
              editable={canEditMath}
              onEdit={canEditMath ? () => handlers.onEditFormula(segment.from, segment.to) : undefined}
              onOpenCode={() => handlers.onOpenCode(index, segment.from)}
            />
          );
        }
        if (segment.kind === 'table') {
          return (
            <ExamTableSegment
              key={`${keyPrefix}:table:${segIdx}`}
              index={index}
              segKey={`${keyPrefix}:table:${segIdx}`}
              from={segment.from}
              source={source.slice(segment.from, segment.to)}
              caption={segment.caption}
              preamble={preamble}
              readOnly={readOnly}
              hasSync={hasSync}
              handlers={handlers}
            />
          );
        }
        if (segment.kind === 'figure') {
          return (
            <ExamFigureView
              key={`${keyPrefix}:fig:${segIdx}`}
              figure={segment.figure}
              preamble={preamble}
              media={media}
              mediaEnabled={mediaEnabled}
              mediaSourcePath={mediaSourcePath}
              projectFiles={projectFiles}
              onOpenCode={() => handlers.onOpenCode(index, segment.figure.from)}
              onOpenIncluded={handlers.onOpenIncluded}
            />
          );
        }
        if (segment.kind === 'list') {
          const ListTag = segment.listType === 'enumerate' ? 'ol' : 'ul';
          return (
            <ListTag key={`${keyPrefix}:list:${segIdx}`} className="visual-exam-list">
              {segment.items.map((item, itemIdx) => (
                <li key={itemIdx}>
                  <ExamInlineField
                    index={index}
                    fieldId={`${keyPrefix}:list:${segIdx}:${itemIdx}`}
                    from={item.contentFrom}
                    to={item.contentTo}
                    source={source.slice(item.contentFrom, item.contentTo)}
                    placeholder="Nhập mục…"
                    ariaLabel={`${accessiblePrefix} · Item ${itemIdx + 1}`}
                    className={fieldClassName}
                    readOnly={readOnly}
                    hidden={hidden}
                    preamble={preamble}
                    media={media}
                    mediaEnabled={mediaEnabled}
                    mediaSourcePath={mediaSourcePath}
                    hasSync={hasSync}
                    handlers={handlers}
                  />
                </li>
              ))}
            </ListTag>
          );
        }
        return (
          <VisualFallback
            key={`${keyPrefix}:raw:${segIdx}`}
            icon={Waypoints}
            label={segment.label}
            onClick={() => handlers.onOpenCode(index, segment.from)}
          >
            <VisualCodeAction onClick={() => handlers.onOpenCode(index, segment.from)} />
          </VisualFallback>
        );
      })}
    </div>
  );

  const renderChoices = () => {
    if (!question.choices) return null;
    const {choices} = question;
    return (
      <div
        className={`visual-exam-choices visual-exam-choices-${choices.style}`}
        data-columns={choices.columns}
        role="group"
        aria-label={`${accessiblePrefix} · Phương án`}
      >
        {choices.items.map(item => {
          const itemText = source.slice(item.contentFrom, item.contentTo);
          const badgeText = choices.style === 'tf' ? `${item.label})` : `${item.label}.`;
          return (
            <div
              key={item.index}
              className={`visual-exam-choice${item.isCorrect ? ' is-correct' : ''}`}
            >
              {canToggleCorrect ? (
                <button
                  type="button"
                  className="visual-exam-choice-badge"
                  aria-pressed={item.isCorrect}
                  aria-label={`${accessiblePrefix} · Đáp án ${item.label}${item.isCorrect ? ' (đúng)' : ''}`}
                  title={
                    choices.style === 'tf'
                      ? (item.isCorrect ? 'Đang là mệnh đề Đúng · Nhấn để chuyển Sai' : 'Đang là mệnh đề Sai · Nhấn để đánh dấu Đúng (\\True)')
                      : (item.isCorrect ? 'Đáp án đúng · Nhấn để bỏ đánh dấu' : 'Nhấn để đánh dấu đáp án đúng (\\True)')
                  }
                  onMouseDown={event => event.preventDefault()}
                  onClick={event => {
                    event.stopPropagation();
                    handlers.onToggleCorrect(index, item.index);
                  }}
                >
                  <span>{badgeText}</span>
                  {item.isCorrect ? <Check className="visual-exam-check" aria-hidden="true" /> : null}
                </button>
              ) : (
                <span className="visual-exam-choice-badge visual-exam-choice-badge-static" aria-hidden="true">
                  <span>{badgeText}</span>
                  {item.isCorrect ? <Check className="visual-exam-check" aria-hidden="true" /> : null}
                </span>
              )}
              <ExamInlineField
                index={index}
                fieldId={`choice:${item.index}`}
                from={item.contentFrom}
                to={item.contentTo}
                source={itemText}
                placeholder={`Phương án ${item.label}…`}
                ariaLabel={`${accessiblePrefix} · Choice ${item.label}`}
                className="visual-exam-choice-editor"
                readOnly={readOnly}
                hidden={hidden}
                singleLineEnterNav
                preamble={preamble}
                media={media}
                mediaEnabled={mediaEnabled}
                mediaSourcePath={mediaSourcePath}
                hasSync={hasSync}
                handlers={handlers}
              />
            </div>
          );
        })}
      </div>
    );
  };

  const renderStem = () => {
    if (question.stemSegments?.length) {
      return renderSegments(question.stemSegments, 'stem', 'visual-exam-stem');
    }
    if (question.stemEditable) {
      return (
        <ExamInlineField
          index={index}
          fieldId="stem"
          from={question.stemFrom}
          to={question.stemTo}
          source={stemText}
          placeholder="Nhập nội dung câu hỏi…"
          ariaLabel={`${accessiblePrefix} · Stem`}
          className="visual-exam-stem"
          readOnly={readOnly}
          hidden={hidden}
          preamble={preamble}
          media={media}
          mediaEnabled={mediaEnabled}
          mediaSourcePath={mediaSourcePath}
          hasSync={hasSync}
          handlers={handlers}
        />
      );
    }
    return (
      <VisualFallback
        icon={Waypoints}
        label="Nội dung câu hỏi (LaTeX nâng cao)"
        onClick={() => handlers.onOpenCode(index, question.stemFrom)}
      >
        <VisualCodeAction onClick={() => handlers.onOpenCode(index, question.stemFrom)} />
      </VisualFallback>
    );
  };

  return (
    <section
      className={`visual-exam-card visual-exam-kind-${question.kind}`}
      aria-label={accessiblePrefix}
    >
      <header className="visual-exam-header">
        <div className="visual-exam-title">
          {questionNumber ? <span className="visual-exam-number">{questionNumber}.</span> : null}
          {question.tag ? <span className="visual-exam-tag">{question.tag}</span> : null}
          {question.choices?.style === 'tf' ? (
            <span className="visual-exam-type-pill">Đúng / Sai</span>
          ) : question.shortAnswer ? (
            <span className="visual-exam-type-pill">Trả lời ngắn</span>
          ) : null}
        </div>
        <div className="visual-exam-controls">
          {!readOnly && question.choices && layouts.length > 1 ? (
            <div className="visual-exam-layout-switch" role="group" aria-label="Bố cục phương án">
              {layouts.map(option => (
                <button
                  key={option.columns}
                  type="button"
                  className="visual-exam-layout-btn"
                  aria-pressed={question.choices!.columns === option.columns}
                  title={`Chuyển sang ${option.label} (${option.replacement})`}
                  onMouseDown={event => event.preventDefault()}
                  onClick={event => {
                    event.stopPropagation();
                    handlers.onSwitchLayout(index, option.columns);
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ) : null}
          <VisualCodeAction onClick={() => handlers.onOpenCode(index, question.from)} />
        </div>
      </header>

      {sideFigures.length > 0 ? (
        <div className="visual-exam-split">
          <div className="visual-exam-split-main">
            {renderStem()}
            {isChoicesInsideSideBySide ? renderChoices() : null}
          </div>
          <div className="visual-exam-split-media">
            {sideFigures.map((fig, figIdx) => (
              <ExamFigureView
                key={figIdx}
                figure={fig}
                preamble={preamble}
                media={media}
                mediaEnabled={mediaEnabled}
                mediaSourcePath={mediaSourcePath}
                projectFiles={projectFiles}
                onOpenCode={() => handlers.onOpenCode(index, fig.from)}
                onOpenIncluded={handlers.onOpenIncluded}
              />
            ))}
          </div>
        </div>
      ) : (
        renderStem()
      )}

      {stackedFigures.length > 0 ? (
        <div className="visual-exam-figures">
          {stackedFigures.map((fig, figIdx) => (
            <ExamFigureView
              key={figIdx}
              figure={fig}
              preamble={preamble}
              media={media}
              mediaEnabled={mediaEnabled}
              mediaSourcePath={mediaSourcePath}
              projectFiles={projectFiles}
              onOpenCode={() => handlers.onOpenCode(index, fig.from)}
              onOpenIncluded={handlers.onOpenIncluded}
            />
          ))}
        </div>
      ) : null}

      {!isChoicesInsideSideBySide ? renderChoices() : null}

      {question.shortAnswer ? (
        <div className="visual-exam-shortans">
          <span className="visual-exam-shortans-label">Đáp số:</span>
          <ExamInlineField
            index={index}
            fieldId="shortans"
            from={question.shortAnswer.contentFrom}
            to={question.shortAnswer.contentTo}
            source={source.slice(question.shortAnswer.contentFrom, question.shortAnswer.contentTo)}
            placeholder="Nhập đáp số…"
            ariaLabel={`${accessiblePrefix} · Short answer`}
            className="visual-exam-shortans-editor"
            readOnly={readOnly}
            hidden={hidden}
            singleLineEnterNav
            preamble={preamble}
            media={media}
            mediaEnabled={mediaEnabled}
            mediaSourcePath={mediaSourcePath}
            hasSync={hasSync}
            handlers={handlers}
          />
        </div>
      ) : null}

      {question.solution ? (
        <div className="visual-exam-solution">
          <button
            type="button"
            className="visual-exam-solution-toggle"
            aria-expanded={solutionOpen}
            onClick={() => setSolutionOpen(open => !open)}
          >
            <ChevronRight aria-hidden="true" />
            <span>Lời giải</span>
          </button>
          {solutionOpen ? (
            <div className="visual-exam-solution-body">
              {question.solution.segments?.length ? (
                renderSegments(question.solution.segments, 'sol', 'visual-exam-solution-editor')
              ) : question.solution.editable ? (
                <ExamInlineField
                  index={index}
                  fieldId="solution"
                  from={question.solution.contentFrom}
                  to={question.solution.contentTo}
                  source={source.slice(question.solution.contentFrom, question.solution.contentTo)}
                  placeholder="Nhập lời giải…"
                  ariaLabel={`${accessiblePrefix} · Solution`}
                  className="visual-exam-solution-editor"
                  readOnly={readOnly}
                  hidden={hidden}
                  preamble={preamble}
                  media={media}
                  mediaEnabled={mediaEnabled}
                  mediaSourcePath={mediaSourcePath}
                  hasSync={hasSync}
                  handlers={handlers}
                />
              ) : (
                <VisualFallback
                  icon={Waypoints}
                  label="Lời giải chi tiết (LaTeX nâng cao)"
                  onClick={() => handlers.onOpenCode(index, question.solution!.from)}
                >
                  <VisualCodeAction onClick={() => handlers.onOpenCode(index, question.solution!.from)} />
                </VisualFallback>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
});
