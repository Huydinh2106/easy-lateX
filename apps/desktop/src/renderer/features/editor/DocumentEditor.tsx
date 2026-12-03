import { Sparkles } from 'lucide-react';
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { parseVisualDocument } from '@easy-latex/latex';
import type { AiSelectionContext, Diagnostic } from '@easy-latex/shared-types';
import { LatexEditor, type LatexEditorHandle } from './LatexEditor';
import { VisualEditor, type VisualEditorHandle } from './visual/VisualEditor';
import { latexPreamble, readArticleLayout, stripLatexComments } from './visual/articleLayout';
import { canEditVisualRange, composeVisualProject, editVisualProject, sourceAtVisualOffset, visualLineColumn, visualLineOffset, visualOffsetForSource, type VisualSourcePosition } from './visual/projectDocument';
import { createVisualMedia } from './visual/visualMedia';
import { parseProjectOutline, type OutlineEntry, type ProjectOutline } from './visual/projectOutline';
import { visualImageMime } from '../../../visualImages';
import './visual/visual.css';

interface Props {
  value: string;
  path: string;
  diagnostics: Diagnostic[];
  readOnly?: boolean;
  projectFiles?: readonly string[];
  onOpenProjectFile?(path: string): void | Promise<boolean>;
  selectedCodePath?: string | undefined;
  onVisualModeChange?(active: boolean): void;
  visualRoot?: string | undefined;
  visualSources?: ReadonlyMap<string, string> | undefined;
  visualLayoutLog?: string | undefined;
  visualMediaWorkspace?: string | undefined;
  onChange(value: string): void;
  onSave(): void;
  onCursorLineChange?(line: number): void;
  onProjectOutlineChange?(outline: ProjectOutline | null): void;
  onVisualOutlineOffsetChange?(offset: number | undefined): void;
  onSyncToPdf?(line?: number, column?: number, file?: string): void;
  onEditSelectionWithAi?(selection: AiSelectionContext): void;
}

export interface DocumentEditorHandle extends LatexEditorHandle {
  jumpToOutline(item: OutlineEntry): void;
}

interface SourceJumpOptions {
  projectTarget?: {text: string; offset: number};
  preserveScroll?: boolean;
}

/** Both presentations share the workspace buffer and all save/conflict/access rules. */
export const DocumentEditor = forwardRef<DocumentEditorHandle, Props>(function DocumentEditor(props, forwardedRef) {
  const [mode, setMode] = useState<'code' | 'visual'>('code');
  const [visualToolbarHost, setVisualToolbarHost] = useState<HTMLDivElement | null>(null);
  const [codeSelection, setCodeSelection] = useState<AiSelectionContext | null>(null);
  const currentLine = useRef(1);
  const visualLocation = useRef<VisualSourcePosition | null>(null);
  const [jump, setJump] = useState<(SourceJumpOptions & {mode: 'code' | 'visual'; position: VisualSourcePosition}) | null>(null);
  const navigation = useRef(0);
  const pendingFile = useRef<string | null>(null);
  const code = useRef<LatexEditorHandle>(null);
  const visual = useRef<VisualEditorHandle>(null);
  const isTex = props.path.toLowerCase().endsWith('.tex');
  const canShowVisual = isTex || Boolean(props.visualRoot && props.onOpenProjectFile);
  const visualActive = isTex && mode === 'visual';
  const {onVisualModeChange} = props;
  useEffect(() => {if (!isTex) setMode('code');}, [isTex]);
  useEffect(() => {onVisualModeChange?.(visualActive);}, [onVisualModeChange, visualActive]);
  const projectDocument = useMemo(() => {
    if (!props.visualRoot || !props.visualSources) return null;
    return composeVisualProject(props.visualRoot, new Map(props.visualSources).set(props.path, props.value));
  }, [props.path, props.value, props.visualSources, props.visualRoot]);
  const projection = projectDocument?.spans.some(span => span.path === props.path) ? projectDocument : null;
  const {onProjectOutlineChange, onVisualOutlineOffsetChange} = props;
  const projectOutline = useMemo<ProjectOutline | null>(() => {
    if (!onProjectOutlineChange || !visualActive || !projectDocument || !props.visualRoot) return null;
    return {root: props.visualRoot, activePath: props.path, items: parseProjectOutline(projectDocument, props.visualRoot)};
  }, [onProjectOutlineChange, visualActive, projectDocument, props.path, props.visualRoot]);
  useEffect(() => {onProjectOutlineChange?.(projectOutline);}, [onProjectOutlineChange, projectOutline]);
  useEffect(() => () => onProjectOutlineChange?.(null), [onProjectOutlineChange]);
  const hasVisualCursor = visualActive && projection !== null;
  useEffect(() => {
    if (!hasVisualCursor) onVisualOutlineOffsetChange?.(undefined);
  }, [hasVisualCursor, onVisualOutlineOffsetChange]);
  const visualValue = projection?.text ?? props.value;
  const visualValueRef = useRef(visualValue); visualValueRef.current = visualValue;
  const layoutSource = projection?.sources.get(props.visualRoot ?? '') ?? props.value;
  const preamble = useMemo(() => latexPreamble(layoutSource), [layoutSource]);
  const imagePaths = JSON.stringify(props.projectFiles?.filter(file => Boolean(visualImageMime(file)) || /\.pdf$/i.test(file)) ?? []);
  const visualSourcesRef = useRef(props.visualSources);
  visualSourcesRef.current = props.visualSources;
  const mediaPreamble = useMemo(() => {
    const body = parseVisualDocument(layoutSource).bodyFrom;
    const boundary = '\\begin{document}';
    const start = body - boundary.length;
    return start >= 0 && layoutSource.startsWith(boundary, start)
      ? layoutSource.slice(0, start) : '\\documentclass{article}';
  }, [layoutSource]);
  const media = useMemo(() => props.visualMediaWorkspace && createVisualMedia(JSON.parse(imagePaths) as string[], {
    workspacePath: props.visualMediaWorkspace,
    preamble: mediaPreamble,
    readTexSource: target => visualSourcesRef.current?.get(target)
  }) || undefined, [imagePaths, mediaPreamble, props.visualMediaWorkspace]);
  const lastGeometry = useRef<{log: string; preamble: string} | null>(null);
  if (props.visualLayoutLog && lastGeometry.current?.log !== props.visualLayoutLog && /\\documentclass\b/.test(preamble)) {
    lastGeometry.current = {log: props.visualLayoutLog, preamble};
  }
  const layoutLog = lastGeometry.current?.preamble === preamble ? lastGeometry.current.log : undefined;
  const dynamicLayout = /\\(?:twocolumn|onecolumn|newgeometry)\b/.test(stripLatexComments(visualValue));
  const layout = useMemo(() => dynamicLayout ? null : readArticleLayout(preamble, layoutLog), [dynamicLayout, preamble, layoutLog]);
  const defaultInsertOffset = useMemo(() => {
    if (!projection || projection.repeated.has(props.path)) return null;
    const {bodyFrom, bodyTo} = parseVisualDocument(projection.text);
    const span = [...projection.spans].reverse().find(item => item.path === props.path && item.start <= bodyTo && item.end >= bodyFrom);
    return span ? Math.max(bodyFrom, Math.min(span.end, bodyTo)) : null;
  }, [projection, props.path]);

  const positionForOffset = (offset: number) => projection ? sourceAtVisualOffset(projection, offset) : {path: props.path, ...visualLineColumn(props.value, offset)};
  const visualPoint = (position: VisualSourcePosition) => {
    const offset = projection ? visualOffsetForSource(projection, position) : visualLineOffset(props.value, position.line, position.column);
    return offset === null ? {line: 1, column: 1} : visualLineColumn(visualValue, offset);
  };
  const visualPointRef = useRef(visualPoint); visualPointRef.current = visualPoint;

  const jumpToSource = async (position: VisualSourcePosition, nextMode: 'code' | 'visual', options: SourceJumpOptions = {}) => {
    const request = ++navigation.current;
    if (position.path !== props.path) {
      if (!props.onOpenProjectFile) return;
      pendingFile.current = position.path;
      try {
        if (await props.onOpenProjectFile(position.path) === false || request !== navigation.current) return;
      } catch {
        return;
      } finally {
        if (request === navigation.current) pendingFile.current = null;
      }
    }
    currentLine.current = position.line;
    setMode(nextMode);
    setJump({mode: nextMode, position, ...options});
  };

  useEffect(() => {
    if (!jump || jump.mode !== mode || jump.position.path !== props.path) return;
    const request = requestAnimationFrame(() => {
      if (mode === 'code') code.current?.jumpTo(jump.position.line, jump.position.column);
      else {
        const point = jump.projectTarget?.text === visualValueRef.current
          ? visualLineColumn(jump.projectTarget.text, jump.projectTarget.offset)
          : visualPointRef.current(jump.position);
        visual.current?.jumpTo(point.line, point.column, jump);
      }
      setJump(null);
    });
    return () => cancelAnimationFrame(request);
  }, [jump, mode, props.path]);

  const handleCursorLineChange = (line: number) => {
    currentLine.current = line;
    props.onCursorLineChange?.(line);
  };

  useImperativeHandle(forwardedRef, () => {
    const jumpTo = (line: number, column?: number) => {
      currentLine.current = line;
      if (visualActive) {
        const offset = visualLineOffset(props.value, line, column);
        const source = parseVisualDocument(props.value);
        if (!source.complete || offset < source.bodyFrom || offset > source.bodyTo) {
          setMode('code');
          setJump({mode: 'code', position: {path: props.path, line, column: column ?? 1}});
          return;
        }
        const point = visualPointRef.current({path: props.path, line, column: column ?? 1});
        visual.current?.jumpTo(point.line, point.column);
        return;
      }
      code.current?.jumpTo(line, column);
    };
    return {
      jumpTo,
      jumpToOutline(item) {
        if (!visualActive || item.visualOffset === undefined || !projectDocument) {
          jumpTo(item.line, item.column);
          return;
        }
        if (projection) {
          navigation.current++;
          pendingFile.current = null;
          setJump(null);
          const point = visualLineColumn(projection.text, item.visualOffset);
          visual.current?.jumpTo(point.line, point.column);
        } else {
          void jumpToSource({path: item.file, line: item.line, column: item.column}, 'visual', {
            projectTarget: {text: projectDocument.text, offset: item.visualOffset}
          });
        }
      },
      focus() { (visualActive ? visual.current : code.current)?.focus(); },
      runCommand(command) { (visualActive ? visual.current : code.current)?.runCommand(command); }
    };
  });

  const openCode = (line: number) => {
    const position = positionForOffset(visualLineOffset(visualValue, line));
    if (position) void jumpToSource(position, 'code');
  };

  const toggleMode = () => {
    const position = {path: props.path, line: currentLine.current, column: 1};
    if (visualActive) {
      const offset = visual.current?.visibleSelectionOffset() ?? visual.current?.visibleBlockOffset();
      const selection = offset === undefined || offset === null ? null : positionForOffset(offset);
      const source = selection ?? visualLocation.current ?? position;
      const path = props.selectedCodePath;
      void jumpToSource(path && path !== source.path ? {path, line: 1, column: 1} : source, 'code');
    } else {
      const root = props.visualRoot;
      const source = !projection && root && props.onOpenProjectFile && root !== props.path
        ? {path: root, line: 1, column: 1}
        : position;
      visualLocation.current = source;
      void jumpToSource(source, 'visual');
    }
  };

  const recordVisualPosition = (offset: number, activate: boolean) => {
    const position = positionForOffset(offset);
    if (!position) return;
    visualLocation.current = position;
    if (projection) onVisualOutlineOffsetChange?.(offset);
    if (position.path === props.path) handleCursorLineChange(position.line);
    else if (activate && pendingFile.current !== position.path) {
      void jumpToSource(position, 'visual', {preserveScroll: true, projectTarget: {text: visualValue, offset}});
    }
  };

  const handleVisualEditWithAi = (range: { from: number; to: number }) => {
    if (!props.onEditSelectionWithAi) return;
    const text = visualValue.slice(range.from, range.to);
    if (!text.trim()) return;
    const startPos = positionForOffset(range.from);
    const endPos = positionForOffset(Math.max(range.from, range.to - 1));
    const targetPath = startPos?.path ?? props.path;
    const startLine = startPos?.line ?? 1;
    const endLine = endPos && endPos.path === targetPath ? Math.max(startLine, endPos.line) : startLine;
    props.onEditSelectionWithAi({
      path: targetPath,
      startLine,
      endLine,
      text,
      sourceMode: 'visual'
    });
  };

  return <div className="document-editor">
    <div className={`document-mode-bar${visualActive ? ' document-mode-bar-visual' : ''}`}>
      {!visualActive && <span className="document-file-name" title={props.path}>{props.path.split('/').at(-1)}</span>}
      {isTex && <div className="document-visual-toolbar" ref={setVisualToolbarHost} hidden={!visualActive}/>}
      <div className="document-bar-actions">
        {!visualActive && !props.readOnly && codeSelection && props.onEditSelectionWithAi ? (
          <button
            type="button"
            className="document-ai-edit-btn"
            aria-label="Sửa phần này với AI"
            title={`Gửi vùng chọn (${codeSelection.path}:${codeSelection.startLine}-${codeSelection.endLine}) sang AI`}
            onMouseDown={event => event.preventDefault()}
            onClick={() => props.onEditSelectionWithAi?.(codeSelection)}
          >
            <Sparkles aria-hidden="true" />
            <span>Sửa phần này với AI</span>
          </button>
        ) : null}
        {canShowVisual ? <button className="document-mode-switch" type="button" role="switch" aria-label="Visual mode" aria-checked={visualActive}
          title={visualActive ? 'Switch to Code mode' : 'Switch to Visual mode'} onMouseDown={event => {if (visualActive) event.preventDefault();}} onClick={toggleMode}>
          <span className="document-mode-thumb" aria-hidden="true"/>
          <span className="document-mode-label" aria-hidden="true">Code</span>
          <span className="document-mode-label" aria-hidden="true">Visual</span>
        </button> : <span className="document-mode-caption">Plain text</span>}
      </div>
    </div>
    <div className="document-code" hidden={visualActive}><LatexEditor {...props} hidden={visualActive} ref={code} onCursorLineChange={line => {if (!visualActive) handleCursorLineChange(line);}} onSelectionChange={selection => {if (!visualActive) setCodeSelection(selection);}}/></div>
    {isTex ? <div className="document-visual" hidden={!visualActive}><VisualEditor key={props.visualRoot ?? props.path} {...props} ref={visual}
      path={projection ? props.visualRoot! : props.path} sourcePath={props.path} value={visualValue} sourceValue={props.value} layout={layout} toolbarHost={visualToolbarHost}
      projectSource={projection ? source => composeVisualProject(props.visualRoot!, new Map(projection.sources).set(props.path, source))?.text ?? null : undefined}
      extractSource={projection ? next => editVisualProject(projection, next, props.path) : undefined}
      media={media} mediaEnabled={visualActive}
      mediaSourceAt={media && projection ? offset => projection.spans.find(span => span.start <= offset && offset < span.end)?.path ?? props.path : undefined}
      canEditRange={projection ? (from, to) => canEditVisualRange(projection, from, to, props.path) : undefined}
      defaultInsertOffset={defaultInsertOffset}
      onEditWithAi={props.onEditSelectionWithAi ? handleVisualEditWithAi : undefined}
      onChange={next => {
        if (!projection) {props.onChange(next); return;}
        if (projection.text !== visualValueRef.current) return false;
        const source = editVisualProject(projection, next, props.path);
        if (source === null) return false;
        // A visual edit must round-trip to the same rendered document and affect only the selected source file.
        const projected = composeVisualProject(props.visualRoot!, new Map(projection.sources).set(props.path, source));
        if (projected?.text !== next) return false;
        props.onChange(source);
      }}
      onOpenCode={openCode} onSourcePosition={(offset, activate) => {if (visualActive) recordVisualPosition(offset, activate);}}
      onSyncToPdf={props.onSyncToPdf && ((line, column) => {
        const position = positionForOffset(visualLineOffset(visualValue, line ?? 1, column));
        if (position) props.onSyncToPdf?.(position.line, column === undefined ? undefined : position.column, position.path);
      })}/></div> : null}
  </div>;
});
