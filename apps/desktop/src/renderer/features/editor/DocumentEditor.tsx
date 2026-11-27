import { Code2, FilePenLine } from 'lucide-react';
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { parseVisualDocument } from '@easy-latex/latex';
import type { Diagnostic, LatexEngine } from '@easy-latex/shared-types';
import { LatexEditor, type LatexEditorHandle } from './LatexEditor';
import { VisualEditor, type VisualEditorHandle } from './visual/VisualEditor';
import { latexPreamble, readArticleLayout } from './visual/articleLayout';
import { canEditVisualRange, composeVisualProject, editVisualProject, sourceAtVisualOffset, visualLineColumn, visualLineOffset, visualOffsetForSource, type VisualSourcePosition } from './visual/projectDocument';
import { createVisualMedia } from './visual/visualMedia';
import { visualImageMime } from '../../../visualImages';
import './visual/visual.css';

interface Props {
  value: string;
  path: string;
  diagnostics: Diagnostic[];
  readOnly?: boolean;
  projectFiles?: readonly string[];
  onOpenProjectFile?(path: string): void | Promise<boolean>;
  visualRoot?: string | undefined;
  visualSources?: ReadonlyMap<string, string> | undefined;
  visualLayoutLog?: string | undefined;
  visualMediaWorkspace?: string | undefined;
  visualMediaEngine?: LatexEngine | undefined;
  onChange(value: string): void;
  onSave(): void;
  onCursorLineChange?(line: number): void;
  onSyncToPdf?(line?: number): void;
}

/** Both presentations share the workspace buffer and all save/conflict/access rules. */
export const DocumentEditor = forwardRef<LatexEditorHandle, Props>(function DocumentEditor(props, forwardedRef) {
  const [mode, setMode] = useState<'code' | 'visual'>('code');
  const [visualToolbarHost, setVisualToolbarHost] = useState<HTMLDivElement | null>(null);
  const currentLine = useRef(1);
  const visualLocation = useRef<VisualSourcePosition | null>(null);
  const [jump, setJump] = useState<{mode: 'code' | 'visual'; position: VisualSourcePosition} | null>(null);
  const navigation = useRef(0);
  const pendingFile = useRef<string | null>(null);
  const code = useRef<LatexEditorHandle>(null);
  const visual = useRef<VisualEditorHandle>(null);
  const isTex = props.path.toLowerCase().endsWith('.tex');
  const visualActive = isTex && mode === 'visual';
  const projection = useMemo(() => {
    if (!props.visualRoot || !props.visualSources) return null;
    const sources = new Map(props.visualSources).set(props.path, props.value);
    const document = composeVisualProject(props.visualRoot, sources);
    return document?.spans.some(span => span.path === props.path) ? document : null;
  }, [props.path, props.value, props.visualSources, props.visualRoot]);
  const visualValue = projection?.text ?? props.value;
  const visualValueRef = useRef(visualValue); visualValueRef.current = visualValue;
  const layoutSource = projection?.sources.get(props.visualRoot ?? '') ?? props.value;
  const preamble = useMemo(() => latexPreamble(layoutSource), [layoutSource]);
  const imagePaths = JSON.stringify(props.projectFiles?.filter(visualImageMime) ?? []);
  const mediaPreamble = useMemo(() => {
    const body = parseVisualDocument(layoutSource).bodyFrom;
    const boundary = '\\begin{document}';
    const start = body - boundary.length;
    return start >= 0 && layoutSource.startsWith(boundary, start)
      ? layoutSource.slice(0, start) : '\\documentclass{article}';
  }, [layoutSource]);
  const media = useMemo(() => props.visualMediaWorkspace && createVisualMedia(JSON.parse(imagePaths) as string[], {
    workspacePath: props.visualMediaWorkspace,
    engine: props.visualMediaEngine ?? 'pdflatex',
    preamble: mediaPreamble
  }) || undefined, [imagePaths, mediaPreamble, props.visualMediaWorkspace, props.visualMediaEngine]);
  const lastGeometry = useRef<{log: string; preamble: string} | null>(null);
  if (props.visualLayoutLog && lastGeometry.current?.log !== props.visualLayoutLog && /\\documentclass\b/.test(preamble)) {
    lastGeometry.current = {log: props.visualLayoutLog, preamble};
  }
  const layoutLog = lastGeometry.current?.preamble === preamble ? lastGeometry.current.log : undefined;
  const dynamicLayout = /\\(?:twocolumn|onecolumn|newgeometry)\b/.test(visualValue);
  const layout = useMemo(() => dynamicLayout ? null : readArticleLayout(preamble, layoutLog), [dynamicLayout, preamble, layoutLog]);

  const positionForOffset = (offset: number) => projection ? sourceAtVisualOffset(projection, offset) : {path: props.path, ...visualLineColumn(props.value, offset)};
  const visualPoint = (position: VisualSourcePosition) => {
    const offset = projection ? visualOffsetForSource(projection, position) : visualLineOffset(props.value, position.line, position.column);
    return offset === null ? {line: 1, column: 1} : visualLineColumn(visualValue, offset);
  };
  const visualPointRef = useRef(visualPoint); visualPointRef.current = visualPoint;

  const jumpToSource = async (position: VisualSourcePosition, nextMode: 'code' | 'visual') => {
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
    setJump({mode: nextMode, position});
  };

  useEffect(() => {
    if (!jump || jump.mode !== mode || jump.position.path !== props.path) return;
    const request = requestAnimationFrame(() => {
      if (mode === 'code') code.current?.jumpTo(jump.position.line, jump.position.column);
      else {
        const point = visualPointRef.current(jump.position);
        visual.current?.jumpTo(point.line, point.column);
      }
      setJump(null);
    });
    return () => cancelAnimationFrame(request);
  }, [jump, mode, props.path]);

  const handleCursorLineChange = (line: number) => {
    currentLine.current = line;
    props.onCursorLineChange?.(line);
  };

  useImperativeHandle(forwardedRef, () => ({
    jumpTo(line, column) {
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
    },
    focus() { (visualActive ? visual.current : code.current)?.focus(); }
  }), [visualActive, props.path, props.value]);

  const openCode = (line: number) => {
    const position = positionForOffset(visualLineOffset(visualValue, line));
    if (position) void jumpToSource(position, 'code');
  };

  const toggleMode = () => {
    const position = {path: props.path, line: currentLine.current, column: 1};
    if (visualActive) {
      const offset = visual.current?.visibleSelectionOffset() ?? visual.current?.visibleBlockOffset();
      const selection = offset === undefined || offset === null ? null : positionForOffset(offset);
      void jumpToSource(selection ?? visualLocation.current ?? position, 'code');
    } else {visualLocation.current = position; void jumpToSource(position, 'visual');}
  };

  const recordVisualPosition = (offset: number, activate: boolean) => {
    const position = positionForOffset(offset);
    if (!position) return;
    visualLocation.current = position;
    if (position.path === props.path) handleCursorLineChange(position.line);
    else if (activate && pendingFile.current !== position.path) void jumpToSource(position, 'visual');
  };

  return <div className="document-editor">
    <div className={`document-mode-bar${visualActive ? ' document-mode-bar-visual' : ''}`}>
      {!visualActive && <span className="document-file-name" title={props.path}>{props.path.split('/').at(-1)}</span>}
      {isTex && <div className="document-visual-toolbar" ref={setVisualToolbarHost} hidden={!visualActive}/>}
      <div className="document-bar-actions">
        {isTex ? <button className="document-mode-switch" type="button" role="switch" aria-label="Visual mode" aria-checked={visualActive}
          title={visualActive ? 'Switch to Code mode' : 'Switch to Visual mode'} onMouseDown={event => {if (visualActive) event.preventDefault();}} onClick={toggleMode}>
          <span className="document-mode-thumb" aria-hidden="true"/>
          <span className="document-mode-label" aria-hidden="true"><Code2/><span>Code</span></span>
          <span className="document-mode-label" aria-hidden="true"><FilePenLine/><span>Visual</span></span>
        </button> : <span className="document-mode-caption">Plain text</span>}
      </div>
    </div>
    <div className="document-code" hidden={visualActive}><LatexEditor {...props} ref={code} onCursorLineChange={line => {if (!visualActive) handleCursorLineChange(line);}}/></div>
    {isTex ? <div className="document-visual" hidden={!visualActive}><VisualEditor key={projection ? props.visualRoot : props.path} {...props} ref={visual}
      path={projection ? props.visualRoot! : props.path} sourcePath={props.path} value={visualValue} layout={layout} toolbarHost={visualToolbarHost}
      media={media} mediaEnabled={visualActive}
      mediaSourceAt={media && projection ? offset => projection.spans.find(span => span.start <= offset && offset < span.end)?.path ?? props.path : undefined}
      canEditRange={projection ? (from, to) => canEditVisualRange(projection, from, to, props.path) : undefined}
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
      onSyncToPdf={props.onSyncToPdf && (line => {
        const position = positionForOffset(visualLineOffset(visualValue, line ?? 1));
        if (position?.path === props.path) props.onSyncToPdf?.(position.line);
      })}/></div> : null}
  </div>;
});
