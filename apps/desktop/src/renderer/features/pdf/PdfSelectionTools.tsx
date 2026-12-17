import { ArrowUp, LoaderCircle, Sparkles, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { AiPdfSelectionContext } from "@easy-latex/shared-types";
import { MAX_AI_SELECTION_CHARS } from "../../../shared/constants/files";
import { pdfSelectionContext, readPdfPassage, type PdfPassage } from "./pdfSelection";

export type PdfEditRequest = (selection: AiPdfSelectionContext, instruction: string, isCurrent: () => boolean) => Promise<string>;

interface Props {
  viewport: RefObject<HTMLDivElement | null>;
  url: string;
  loading: boolean;
  stale: boolean;
  scale: number;
  projectFiles?: string[] | undefined;
  onEditWithAi: PdfEditRequest;
  onOpenAi?: (() => void) | undefined;
}

function positionTools(element: HTMLElement, passage: PdfPassage) {
  const bounds = element.parentElement!.getBoundingClientRect();
  const rect = passage.range.getBoundingClientRect();
  const gap = 8;
  const maxLeft = bounds.width - element.offsetWidth - gap;
  const maxTop = bounds.height - element.offsetHeight - gap;
  const center = rect.left - bounds.left + rect.width / 2;
  const below = rect.bottom - bounds.top + gap;
  const above = rect.top - bounds.top - element.offsetHeight - gap;
  element.style.left = Math.max(gap, Math.min(center - element.offsetWidth / 2, maxLeft)) + "px";
  element.style.top = Math.max(gap, Math.min(below <= maxTop || above < gap ? below : above, maxTop)) + "px";
}

export function PdfSelectionTools({ viewport, url, loading, stale, scale, projectFiles, onEditWithAi, onOpenAi }: Props) {
  const popup = useRef<HTMLDivElement>(null);
  const [passage, setPassage] = useState<PdfPassage | null>(null);
  const [editing, setEditing] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [activity, setActivity] = useState("");
  const run = useRef<string | null>(null);
  const current = useRef<PdfPassage | null>(null);

  const dismiss = () => {
    current.current = null;
    setPassage(null);
    setEditing(false);
    setInstruction("");
    setError("");
    setSending(false);
  };

  useLayoutEffect(() => {
    // The previous canvas stays on screen while the next PDF loads. A selection
    // made during that interval must not become editable against the new PDF.
    dismiss();
    return () => { current.current = null; };
  }, [url, loading, stale]);

  useLayoutEffect(() => {
    current.current = loading || stale ? null : passage;
  }, [passage, loading, stale]);

  useEffect(() => {
    const view = viewport.current;
    if (!view) return;
    const select = (event: MouseEvent | KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || !(event.target instanceof Node) || !view.contains(event.target)) return;
      if (event instanceof MouseEvent ? event.button !== 0 || event.detail === 2 : !event.shiftKey) return;
      const next = readPdfPassage(view, scale);
      dismiss();
      setPassage(next);
    };
    view.addEventListener("mouseup", select);
    view.addEventListener("keyup", select);
    return () => {
      view.removeEventListener("mouseup", select);
      view.removeEventListener("keyup", select);
    };
  }, [scale, viewport]);

  useEffect(() => {
    if (!passage) return;
    const outside = (event: PointerEvent) => {
      if (viewport.current?.closest("[hidden]")) return;
      if (event.target instanceof Node && !popup.current?.contains(event.target)) dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !viewport.current || viewport.current.closest("[hidden]")) return;
      event.preventDefault();
      dismiss();
      window.getSelection()?.removeAllRanges();
      viewport.current.focus({ preventScroll: true });
    };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", escape);
    };
  }, [passage, viewport]);

  useLayoutEffect(() => {
    const element = popup.current, view = viewport.current;
    if (!element || !view || !passage) return;
    const position = () => positionTools(element, passage);
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    observer.observe(view);
    view.addEventListener("scroll", position);
    return () => {
      observer.disconnect();
      view.removeEventListener("scroll", position);
    };
  }, [passage, editing, scale, viewport]);

  useLayoutEffect(() => {
    if (!passage || !editing || typeof Highlight === "undefined") return;
    // Keep the selected passage visible while the instruction field has focus.
    CSS.highlights.set("pdf-edit", new Highlight(passage.range));
    return () => { CSS.highlights.delete("pdf-edit"); };
  }, [passage, editing]);

  useEffect(() => window.desktop?.ai?.onEvent?.(event => {
    if (!("runId" in event) || event.runId !== run.current) return;
    switch (event.type) {
      case "approval-requested":
      case "outline-proposed":
        setActivity("AI needs your review");
        break;
      case "approval-resolved":
      case "outline-resolved":
        setActivity("AI is working…");
        break;
      case "run-error":
      case "run-completed":
      case "run-cancelled":
        run.current = null;
        setActivity(event.type === "run-error" ? "AI edit failed" : event.type === "run-cancelled" ? "AI edit cancelled" : "AI finished");
    }
  }), []);

  const submit = async () => {
    if (!passage || sending || loading || stale || !instruction.trim()) return;
    setSending(true);
    setError("");
    const isCurrent = () => current.current === passage;
    try {
      const selection = await pdfSelectionContext(passage, url, projectFiles);
      if (!isCurrent()) return;
      run.current = await onEditWithAi(selection, instruction.trim(), isCurrent);
      setActivity("AI is working…");
      if (isCurrent()) {
        dismiss();
        window.getSelection()?.removeAllRanges();
      }
    } catch (caught) {
      if (isCurrent()) setError(caught instanceof Error ? caught.message : "Could not send this edit to AI.");
    } finally {
      if (isCurrent()) setSending(false);
    }
  };

  const warning = loading ? "Loading the updated PDF…" : stale ? "Recompile, then select the passage again." :
    passage && passage.text.length > MAX_AI_SELECTION_CHARS ? `Select up to ${MAX_AI_SELECTION_CHARS.toLocaleString("en-US")} characters.` : "";
  return <div className="pdf-selection-overlay">
    {passage ? <div ref={popup} className="pdf-selection-tools">
      {warning ? <span className="pdf-selection-warning" role="status">{warning}</span> : !editing ? (
        <button type="button" className="button button-primary pdf-edit-action" onMouseDown={event => event.preventDefault()}
          onClick={() => setEditing(true)}><Sparkles aria-hidden="true" />Edit with AI</button>
      ) : (
        <form className="pdf-edit-form" aria-label="Edit PDF selection" onSubmit={event => { event.preventDefault(); void submit(); }}>
          <div className="pdf-edit-quote">
            <Sparkles aria-hidden="true" />
            <span>{passage.text}</span>
            <button type="button" aria-label="Close PDF edit" onClick={dismiss}><X /></button>
          </div>
          <div className="pdf-edit-input">
            <textarea autoFocus rows={2} placeholder="How should AI change this passage?" aria-label="Edit instruction"
              maxLength={4000} value={instruction} disabled={sending}
              onChange={event => setInstruction(event.target.value)}
              onKeyDown={event => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void submit();
                }
              }} />
            <button type="submit" className="button button-primary" aria-label="Send edit to AI" title="Send · Enter"
              disabled={!instruction.trim() || sending}>{sending ? <LoaderCircle aria-hidden="true" /> : <ArrowUp aria-hidden="true" />}</button>
          </div>
          {error ? <div className="pdf-edit-error" role="alert">{error} {onOpenAi ? <button type="button" onClick={onOpenAi}>Open AI chat</button> : null}</div> : null}
        </form>
      )}
    </div> : null}
    {activity && !passage ? <div className="pdf-edit-activity" role="status">
      <Sparkles aria-hidden="true" /><span>{activity}</span>
      {onOpenAi ? <button type="button" onClick={onOpenAi}>Open AI chat</button> : null}
      <button type="button" aria-label="Dismiss AI status" onClick={() => setActivity("")}><X /></button>
    </div> : null}
  </div>;
}
