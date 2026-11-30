import { Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import { formulaPixels } from './formulaImage';
import { isVisualFormula, mathExpression } from './mathPreview';

interface Point {x: number; y: number}
const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
const recognitionErrors = {
  model: 'The recognition model could not load. Check your internet connection and try again.',
  recognition: 'The formula could not be read. Try a clearer drawing or a tightly cropped image.',
  busy: 'Formula recognition is already running. Try again in a moment.'
};

function drawSegment(canvas: HTMLCanvasElement, from: Point, to: Point) {
  const context = canvas.getContext('2d');
  if (!context) return;
  context.lineWidth = 6;
  context.lineCap = 'round';
  context.strokeStyle = '#18181b';
  context.beginPath();
  context.moveTo(from.x, from.y);
  context.lineTo(to.x === from.x && to.y === from.y ? to.x + 0.01 : to.x, to.y);
  context.stroke();
}

export function FormulaRecognition({mode, onResult}: {mode: 'draw' | 'image'; onResult(latex: string): void}) {
  const drawing = mode === 'draw';
  const canvas = useRef<HTMLCanvasElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const strokes = useRef<Point[][]>([]);
  const pointer = useRef<number | null>(null);
  const mounted = useRef(false);
  const [strokeCount, setStrokeCount] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    mounted.current = true;
    return () => {mounted.current = false;};
  }, []);

  useEffect(() => {
    if (!file) {setPreview(''); return;}
    const artwork = URL.createObjectURL(file);
    setPreview(artwork);
    return () => URL.revokeObjectURL(artwork);
  }, [file]);

  const select = useCallback((next: File) => {
    if (busy) return;
    if (!imageTypes.includes(next.type)) {setError('Choose a PNG, JPEG, or WebP image.'); return;}
    if (!next.size || next.size > 20 * 1024 * 1024) {setError('Choose an image smaller than 20 MB.'); return;}
    setFile(next);
    setError('');
  }, [busy]);

  useEffect(() => {
    if (drawing) return;
    const handlePaste = (event: ClipboardEvent) => {
      const image = Array.from(event.clipboardData?.files ?? []).find(entry => entry.type.startsWith('image/'));
      if (!image) return;
      event.preventDefault();
      event.stopPropagation();
      select(image);
    };
    window.addEventListener('paste', handlePaste, true);
    return () => window.removeEventListener('paste', handlePaste, true);
  }, [drawing, select]);

  const addPoint = (event: PointerEvent<HTMLCanvasElement>, stroke: Point[]) => {
    const surface = event.currentTarget;
    const bounds = surface.getBoundingClientRect();
    const point = {
      x: (event.clientX - bounds.left) * surface.width / bounds.width,
      y: (event.clientY - bounds.top) * surface.height / bounds.height
    };
    drawSegment(surface, stroke.at(-1) ?? point, point);
    stroke.push(point);
  };

  const finishStroke = (event: PointerEvent<HTMLCanvasElement>) => {
    if (pointer.current === event.pointerId) pointer.current = null;
  };

  const trimStrokes = useCallback((count: number) => {
    const surface = canvas.current;
    if (!surface) return;
    pointer.current = null;
    strokes.current.length = count;
    surface.getContext('2d')?.clearRect(0, 0, surface.width, surface.height);
    for (const stroke of strokes.current) {
      stroke.forEach((point, index) => drawSegment(surface, stroke[index - 1] ?? point, point));
    }
    setStrokeCount(count);
    setError('');
  }, []);

  useEffect(() => {
    if (!drawing) return;
    const handleUndo = (event: KeyboardEvent) => {
      if (event.isComposing || event.shiftKey || event.altKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
      event.preventDefault();
      event.stopPropagation();
      if (!busy && strokes.current.length) trimStrokes(strokes.current.length - 1);
    };
    window.addEventListener('keydown', handleUndo, true);
    return () => window.removeEventListener('keydown', handleUndo, true);
  }, [busy, drawing, trimStrokes]);

  const convert = async () => {
    if (busy) return;
    const surface = canvas.current;
    if (drawing ? !surface || !strokeCount : !file) return;
    setBusy(true);
    setError('');
    let bitmap: ImageBitmap | undefined;
    try {
      if (!surface && file) {
        try {bitmap = await createImageBitmap(file);} catch {throw new Error('The image could not be opened. Choose another image.');}
      }
      const image = surface ?? bitmap!;
      const pixels = formulaPixels(image, image.width, image.height);
      if (!mounted.current) return;
      const result = await window.desktop.formula.recognize(pixels).catch(() => ({error: 'recognition'} as const));
      if (!mounted.current) return;
      if ('error' in result) {setError(recognitionErrors[result.error]); return;}
      const raw = result.latex.trim();
      const latex = (mathExpression(raw) ?? raw).trim();
      if (!isVisualFormula(latex)) {setError(recognitionErrors.recognition); return;}
      onResult(latex);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : recognitionErrors.recognition);
    } finally {
      bitmap?.close();
      if (mounted.current) setBusy(false);
    }
  };

  return <section className="visual-formula-recognition" aria-label={drawing ? 'Draw a formula' : 'Import a formula image'}>
    {drawing ? <>
      <div className="visual-formula-canvas">
        {!strokeCount && <span aria-hidden="true">Draw one formula here</span>}
        <canvas ref={canvas} width={960} height={360} aria-label="Drawing area" onPointerDown={event => {
          if (busy || event.button !== 0 || (pointer.current !== null && pointer.current !== event.pointerId)) return;
          event.preventDefault();
          const stroke: Point[] = [];
          event.currentTarget.setPointerCapture(event.pointerId);
          pointer.current = event.pointerId;
          strokes.current.push(stroke);
          addPoint(event, stroke);
          setStrokeCount(strokes.current.length);
          setError('');
        }} onPointerMove={event => {
          if (busy || pointer.current !== event.pointerId) return;
          if (!event.buttons) {finishStroke(event); return;}
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
          addPoint(event, strokes.current.at(-1)!);
        }} onPointerUp={event => {
          if (!busy && pointer.current === event.pointerId) addPoint(event, strokes.current.at(-1)!);
          finishStroke(event);
        }} onPointerCancel={finishStroke} onLostPointerCapture={event => {if (!event.buttons) finishStroke(event);}}/>
      </div>
      <div className="visual-formula-recognition-actions">
        <button className="button button-secondary" type="button" aria-keyshortcuts="Control+Z Meta+Z" title="Undo stroke (Ctrl / ⌘ + Z)"
          disabled={busy || !strokeCount} onClick={() => trimStrokes(strokes.current.length - 1)}>Undo stroke</button>
        <button className="button button-secondary" type="button" disabled={busy || !strokeCount} onClick={() => trimStrokes(0)}>Clear</button>
      </div>
    </> : <>
      <input ref={picker} type="file" hidden accept={imageTypes.join(',')} disabled={busy} onChange={event => {
        const next = event.currentTarget.files?.[0];
        if (next) select(next);
        event.currentTarget.value = '';
      }}/>
      <button type="button" className="visual-formula-file" aria-keyshortcuts="Control+V Meta+V" disabled={busy}
        onClick={() => picker.current?.click()} onDragOver={event => {
        event.preventDefault(); event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
      }} onDrop={event => {
        event.preventDefault(); event.stopPropagation();
        const next = event.dataTransfer.files[0];
        if (next) select(next);
      }}>
        {preview ? <img src={preview} alt="Formula image preview"/> : <Upload aria-hidden="true"/>}
        <strong>{file ? 'Choose another image' : 'Choose, drop, or paste an image'}</strong>
        <span>{file?.name ?? 'Ctrl / ⌘ + V · PNG, JPEG or WebP · Up to 20 MB'}</span>
      </button>
    </>}
    {error && <p className="visual-formula-error" role="alert">{error}</p>}
    <p className="visual-formula-recognition-hint" role={busy ? 'status' : undefined}>
      {busy ? 'Recognizing formula… The first run may take a moment.' : 'Runs on this device. First use downloads a 118 MB recognition model.'}
    </p>
    <div className="visual-formula-recognition-actions">
      <button className="button button-primary" type="button" disabled={busy || (drawing ? !strokeCount : !file)} onClick={() => void convert()}>{busy ? 'Recognizing…' : 'Convert to formula'}</button>
    </div>
  </section>;
}
