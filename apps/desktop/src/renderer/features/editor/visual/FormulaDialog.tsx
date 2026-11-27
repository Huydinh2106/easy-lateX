import { useEffect, useId, useRef, useState } from 'react';
import { ImageUp, Keyboard, Pencil } from 'lucide-react';
import type { MathfieldElement } from 'mathlive';
import { Dialog } from '../../../components/Dialog';
import { FormulaRecognition } from './FormulaRecognition';
import { isVisualFormula } from './mathPreview';
import 'mathlive/fonts.css';

const structures = [
  ['½', 'Fraction', '\\frac{#@}{#?}'], ['√', 'Square root', '\\sqrt{#0}'],
  ['xⁿ', 'Superscript', '^{#?}'], ['xₙ', 'Subscript', '_{#?}'],
  ['∑', 'Sum', '\\sum_{#?}^{#?}'], ['∫', 'Integral', '\\int_{#?}^{#?}'],
  ['∏', 'Product', '\\prod_{#?}^{#?}'], ['lim', 'Limit', '\\lim_{#? \\to #?}']
] as const;

const symbols = [
  ['α', 'Alpha', '\\alpha'], ['β', 'Beta', '\\beta'], ['γ', 'Gamma', '\\gamma'], ['Δ', 'Capital delta', '\\Delta'],
  ['θ', 'Theta', '\\theta'], ['λ', 'Lambda', '\\lambda'], ['π', 'Pi', '\\pi'], ['∞', 'Infinity', '\\infty'],
  ['±', 'Plus or minus', '\\pm'], ['×', 'Times', '\\times'], ['·', 'Multiplication dot', '\\cdot'], ['÷', 'Division', '\\div'],
  ['≤', 'Less than or equal to', '\\leq'], ['≥', 'Greater than or equal to', '\\geq'], ['≠', 'Not equal to', '\\ne'], ['→', 'Right arrow', '\\to']
] as const;

interface Props {
  initial?: string | undefined;
  placements?: {inline: string | null; display: boolean} | undefined;
  disabled: boolean;
  onApply(latex: string, inline: boolean): boolean;
  onClose(): void;
}

export function FormulaDialog({initial, placements, disabled, onApply, onClose}: Props) {
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const field = useRef<MathfieldElement>(null);
  const loadedValue = useRef('');
  const focusOnType = useRef(false);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [mode, setMode] = useState<'type' | 'draw' | 'image'>('type');
  const [recognized, setRecognized] = useState(false);
  const [latex, setLatex] = useState(initial ?? '');
  const [inline, setInline] = useState(Boolean(placements?.inline));
  const [error, setError] = useState('');
  const ready = status === 'ready';
  const typing = mode === 'type';
  const canApply = typing && ready && !disabled && Boolean(latex.trim()) && (!placements || (inline ? Boolean(placements.inline) : placements.display));

  useEffect(() => {
    let disposed = false;
    void import('mathlive').then(({MathfieldElement}) => {
      if (disposed || !container.current) return;
      // Fonts are bundled by Vite through the stylesheet above.
      MathfieldElement.fontsDirectory = null;
      MathfieldElement.soundsDirectory = null;
      const input = new MathfieldElement();
      input.setAttribute('aria-label', 'Formula');
      input.setAttribute('aria-describedby', `${id}-hint`);
      input.mathVirtualKeyboardPolicy = 'manual';
      input.smartMode = false;
      input.smartFence = true;
      input.addEventListener('input', () => {setLatex(input.value); setError('');});
      container.current.append(input);
      field.current = input;
      input.setValue(initial ?? '', {silenceNotifications: true});
      input.menuItems = [];
      loadedValue.current = input.value;
      setLatex(input.value);
      setStatus('ready');
      if (document.activeElement === container.current) input.focus();
    }).catch(() => {
      if (disposed) return;
      field.current?.remove(); field.current = null;
      setStatus('failed');
    });
    return () => {disposed = true; field.current?.remove(); field.current = null;};
  }, [id, initial]);

  useEffect(() => {
    const input = field.current;
    if (!input) return;
    input.readOnly = disabled;
    input.setAttribute('aria-invalid', String(Boolean(error)));
    input.setAttribute('aria-describedby', error ? `${id}-hint ${id}-error` : `${id}-hint`);
  }, [ready, disabled, error, id]);

  useEffect(() => {
    if (typing && focusOnType.current) {
      focusOnType.current = false;
      field.current?.focus();
    }
  }, [typing]);

  const apply = () => {
    const input = field.current;
    if (!input || !canApply) return;
    const unchanged = initial !== undefined && input.value === loadedValue.current;
    const expression = unchanged ? initial.trim() : input.value.trim();
    if (!unchanged && (input.errors.length || !isVisualFormula(expression))) {
      setError('Complete the highlighted fields and check the formula syntax.');
      input.focus();
      return;
    }
    if (!onApply(expression, inline)) setError('The formula could not be applied at this location.');
  };

  const insertSymbol = (template: string) => {
    const input = field.current;
    if (!input || disabled) return;
    input.focus();
    input.insert(template, {format: 'latex', selectionMode: 'placeholder'});
    setLatex(input.value);
    setError('');
  };

  const useRecognizedFormula = (expression: string) => {
    const input = field.current;
    if (!input || disabled) return;
    input.setValue(expression, {silenceNotifications: true});
    setLatex(input.value);
    setError('');
    setRecognized(true);
    focusOnType.current = true;
    setMode('type');
  };

  return <Dialog title={initial === undefined ? 'Insert formula' : 'Edit formula'} closeLabel="Close formula editor" onClose={onClose}>
    <form className="visual-formula" onSubmit={event => {event.preventDefault(); apply();}} onKeyDownCapture={event => {
      if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
      event.preventDefault(); event.stopPropagation(); apply();
    }}>
      <div className="visual-formula-modes" role="group" aria-label="Formula input method">
        {([['type', 'Type', Keyboard], ['draw', 'Draw', Pencil], ['image', 'Upload image', ImageUp]] as const).map(([value, label, Icon]) =>
          <button key={value} className="button button-secondary" type="button" aria-pressed={mode === value} disabled={!ready || disabled} onClick={() => {
            if (mode === value) return;
            setRecognized(false);
            setError('');
            focusOnType.current = value === 'type';
            setMode(value);
          }}><Icon aria-hidden="true"/>{label}</button>)}
      </div>
      {!typing && !disabled && <FormulaRecognition key={mode} mode={mode} onResult={useRecognizedFormula}/>}
      <div className="visual-formula-type" hidden={!typing}>
        <div className="visual-formula-entry">
          <div ref={container} className="visual-formula-input" tabIndex={-1} data-autofocus aria-busy={status === 'loading'}>
            {!ready && <p role={status === 'failed' ? 'alert' : 'status'}>{status === 'failed' ? 'The formula editor could not open. Reopen it to retry.' : 'Opening formula editor…'}</p>}
          </div>
          <p id={`${id}-hint`}>Type in the field or choose a template. Use Tab to move between blanks.</p>
          {recognized && <p role="status">Formula recognized. Review it before {initial === undefined ? 'inserting' : 'applying'}.</p>}
        </div>
        {([['Structures', structures], ['Symbols', symbols]] as const).map(([label, entries]) =>
          <fieldset className="visual-formula-palette" key={label} disabled={!ready || disabled}>
            <legend>{label}</legend>
            <div className="visual-formula-symbols">
              {entries.map(([symbol, name, template]) => <button key={name} type="button" aria-label={name} title={name}
                onMouseDown={event => event.preventDefault()} onClick={() => insertSymbol(template)}>{symbol}</button>)}
            </div>
          </fieldset>)}
        {placements && <fieldset disabled={disabled} className="visual-formula-placement">
          <legend>Placement</legend>
          <label><input type="radio" name={`${id}-placement`} checked={inline} disabled={!placements.inline} onChange={() => {setInline(true); setError('');}}/> {placements.inline ?? 'Inline at cursor'}</label>
          <label><input type="radio" name={`${id}-placement`} checked={!inline} disabled={!placements.display} onChange={() => {setInline(false); setError('');}}/> Separate line</label>
        </fieldset>}
      </div>
      {disabled ? <p className="visual-formula-error" role="alert">The document changed or became read-only. Reopen the formula editor to continue.</p>
        : placements && !placements.inline && !placements.display ? <p className="visual-formula-error" role="alert">Open an editable source file to insert a formula.</p>
          : error && <p id={`${id}-error`} className="visual-formula-error" role="alert">{error}</p>}
      <div className="visual-formula-actions">
        {typing && <kbd aria-hidden="true">Ctrl / ⌘ + Enter</kbd>}
        <button className="button button-secondary" type="button" onClick={onClose}>Cancel</button>
        {typing && <button className="button button-primary" type="submit" aria-keyshortcuts="Control+Enter Meta+Enter" disabled={!canApply}>{initial === undefined ? 'Insert' : 'Apply'}</button>}
      </div>
    </form>
  </Dialog>;
}
