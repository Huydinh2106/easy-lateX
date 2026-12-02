import { Compartment, EditorState } from "@codemirror/state";
import { autocompletion } from "@codemirror/autocomplete";
import { redo, selectAll, undo } from "@codemirror/commands";
import { setDiagnostics, type Diagnostic as CodeMirrorDiagnostic } from "@codemirror/lint";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from "react";
import type { AiSelectionContext, Diagnostic } from "@easy-latex/shared-types";
import { completeLatex } from "./autocomplete/latexCompletions";
import { latexLanguage } from "./language/latexLanguage";
import { easyLatexEditorTheme } from "./theme/editorTheme";

const editorCommands = { redo, selectAll, undo };

export interface LatexEditorHandle {
  jumpTo(line: number, column?: number): void;
  focus(): void;
  runCommand(command: keyof typeof editorCommands): void;
}

interface LatexEditorProps {
  value: string;
  path: string;
  diagnostics: Diagnostic[];
  onChange(value: string): void;
  onSave(): void;
  onCursorLineChange?(line: number): void;
  onSelectionChange?(selection: AiSelectionContext | null): void;
  onSyncToPdf?(line?: number): void;
  readOnly?: boolean;
  hidden?: boolean;
}

export const LatexEditor = forwardRef<LatexEditorHandle, LatexEditorProps>(function LatexEditor(
  { value, path, diagnostics, onChange, onSave, onCursorLineChange, onSelectionChange, onSyncToPdf, readOnly = false, hidden = false },
  forwardedRef
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const access = useRef(new Compartment());
  const dirtyWhileHidden = useRef(false);
  const pathRef = useRef(path);
  const readOnlyRef = useRef(readOnly);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCursorLineChangeRef = useRef(onCursorLineChange);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onSyncToPdfRef = useRef(onSyncToPdf);
  pathRef.current = path;
  readOnlyRef.current = readOnly;
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onCursorLineChangeRef.current = onCursorLineChange;
  onSelectionChangeRef.current = onSelectionChange;
  onSyncToPdfRef.current = onSyncToPdf;

  const createState = (doc: string) => EditorState.create({
    doc,
    extensions: [
      basicSetup,
      access.current.of([EditorState.readOnly.of(readOnlyRef.current), EditorView.editable.of(!readOnlyRef.current)]),
      latexLanguage,
      autocompletion({ override: [completeLatex] }),
      easyLatexEditorTheme,
      keymap.of([
        {
          key: "Mod-Shift-z",
          preventDefault: true,
          run: redo
        },
        {
          key: "Mod-s",
          preventDefault: true,
          run: () => { onSaveRef.current(); return true; }
        },
        {
          key: "Mod-Alt-j",
          preventDefault: true,
          run: (view) => {
            const line = view.state.doc.lineAt(view.state.selection.main.head).number;
            onSyncToPdfRef.current?.(line);
            return true;
          }
        }
      ]),
      EditorView.domEventObservers({
        mousedown: (event, view) => {
          if (event.button !== 0 || event.detail !== 2) return;
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (pos !== null) {
            onSyncToPdfRef.current?.(view.state.doc.lineAt(pos).number);
          }
        }
      }),
      EditorView.domEventHandlers({
        click: (event, view) => {
          if (event.altKey) {
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (pos !== null) {
              const line = view.state.doc.lineAt(pos).number;
              onSyncToPdfRef.current?.(line);
              return true;
            }
          }
          return false;
        }
      }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          onChangeRef.current(update.state.doc.toString());
        }
        if (update.selectionSet || update.docChanged) {
          const main = update.state.selection.main;
          onCursorLineChangeRef.current?.(update.state.doc.lineAt(main.head).number);
          if (!main.empty) {
            const text = update.state.doc.sliceString(main.from, main.to);
            if (text.trim().length > 0) {
              const startLine = update.state.doc.lineAt(main.from).number;
              const endLine = update.state.doc.lineAt(Math.max(main.from, main.to - 1)).number;
              onSelectionChangeRef.current?.({
                path: pathRef.current,
                startLine,
                endLine,
                text,
                sourceMode: "code"
              });
            } else {
              onSelectionChangeRef.current?.(null);
            }
          } else {
            onSelectionChangeRef.current?.(null);
          }
        }
      })
    ]
  });
  const createStateRef = useRef(createState);
  createStateRef.current = createState;

  useImperativeHandle(forwardedRef, () => ({
    jumpTo(line, column = 1) {
      const view = viewRef.current;
      if (!view) return;
      const safeLine = Math.max(1, Math.min(line, view.state.doc.lines));
      const lineInfo = view.state.doc.line(safeLine);
      const position = Math.min(lineInfo.to, lineInfo.from + Math.max(0, column - 1));
      view.dispatch({ selection: { anchor: position }, scrollIntoView: true });
      view.focus();
    },
    focus() { viewRef.current?.focus(); },
    runCommand(command) {
      const view = viewRef.current;
      if (!view || (command !== "selectAll" && readOnlyRef.current)) return;
      view.focus();
      editorCommands[command](view);
    }
  }), []);

  useEffect(() => {
    if (!hostRef.current) return;
    dirtyWhileHidden.current = false;
    const view = new EditorView({ state: createStateRef.current(value), parent: hostRef.current });
    viewRef.current = view;
    onCursorLineChangeRef.current?.(view.state.doc.lineAt(view.state.selection.main.head).number);
    onSelectionChangeRef.current?.(null);
    return () => {
      onSelectionChangeRef.current?.(null);
      view.destroy();
      viewRef.current = null;
    };
  }, [path]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: access.current.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]) });
  }, [readOnly, path]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (hidden) {
      if (view.state.doc.toString() !== value) dirtyWhileHidden.current = true;
      return;
    }
    if (!dirtyWhileHidden.current && view.state.doc.toString() === value) return;
    dirtyWhileHidden.current = false;
    // External updates (Visual mode edits, disk reloads, conflict resets) start a clean undo history.
    view.setState(createStateRef.current(value));
  }, [value, hidden]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || hidden) return;
    const editorDiagnostics: CodeMirrorDiagnostic[] = diagnostics
      .filter((diagnostic) => !diagnostic.file || diagnostic.file === path || diagnostic.file.endsWith(`/${path}`))
      .map((diagnostic) => {
        const lineNumber = Math.max(1, Math.min(diagnostic.line ?? 1, view.state.doc.lines));
        const line = view.state.doc.line(lineNumber);
        const from = Math.min(line.to, line.from + Math.max(0, (diagnostic.column ?? 1) - 1));
        return {
          from,
          to: Math.min(line.to, Math.max(from + 1, line.to)),
          severity: diagnostic.severity,
          message: diagnostic.message,
          source: "LaTeX"
        };
      });
    view.dispatch(setDiagnostics(view.state, editorDiagnostics));
  }, [diagnostics, path, value, hidden]);

  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)) return;
      if (readOnlyRef.current) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && !(key === "y" && !event.shiftKey)) return;
      const host = hostRef.current;
      const view = viewRef.current;
      if (!host || !view || host.closest("[hidden]")) return;
      if (document.querySelector('[role="dialog"]')) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (target && host.contains(target)) return;
      if (target && target !== document.body && target !== document.documentElement) {
        if (target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], math-field, .cm-editor, .ai-chat-panel')) return;
      }
      event.preventDefault();
      if (key === "y" || event.shiftKey) redo(view);
      else undo(view);
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, []);

  return <div ref={hostRef} className="latex-editor" aria-label={`Editing ${path}`} />;
});
