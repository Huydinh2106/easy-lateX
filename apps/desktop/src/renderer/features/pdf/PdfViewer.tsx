import { FileText, Maximize2, Minus, Plus, X } from "lucide-react";
import { GlobalWorkerOptions, TextLayer, getDocument, type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { PdfSelectionTools, type PdfEditRequest } from "./PdfSelectionTools";
import "./pdf-selection.css";

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfViewerJumpTarget {
  page: number;
  x: number;
  y: number;
  nonce: number;
}

interface PdfViewerProps {
  url?: string | undefined;
  stale: boolean;
  hasCompileErrors?: boolean;
  toolbarAction?: ReactNode;
  onClose(): void;
  onEditWithAi?: PdfEditRequest | undefined;
  onOpenAi?: (() => void) | undefined;
  projectFiles?: string[] | undefined;
  onInverseSync?: ((input: { page: number; x: number; y: number }) => void) | undefined;
  jumpTarget?: PdfViewerJumpTarget | null | undefined;
  onPageInfoChange?: ((info: { currentPage: number; pageCount: number }) => void) | undefined;
}

// Render offscreen, then swap canvases only once the new image is ready. The
// previous image stays visible (and scales with the page) while zooming.
function PageCanvas({ page, scale, onError }: { page: PDFPageProxy; scale: number; onError(message: string): void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const canvas = window.document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return;
    const viewport = page.getViewport({ scale });
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.ceil(viewport.width * ratio);
    canvas.height = Math.ceil(viewport.height * ratio);
    let disposed = false;
    let task: RenderTask | undefined;
    try {
      task = page.render({ canvas, canvasContext: context, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });
      void task.promise.then(() => {
        if (disposed) return;
        const previous = container.querySelector("canvas");
        container.replaceChildren(canvas);
        if (previous) { previous.width = 0; previous.height = 0; }
      }).catch((caught: unknown) => {
        if (!disposed && !(caught instanceof Error && caught.name === "RenderingCancelledException")) {
          onError(caught instanceof Error ? caught.message : "Could not render this page");
        }
      });
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : "Could not render this page");
    }
    return () => {
      disposed = true;
      task?.cancel();
      if (!container.contains(canvas)) { canvas.width = 0; canvas.height = 0; }
    };
  }, [page, scale, onError]);
  useEffect(() => {
    const container = containerRef.current;
    return () => {
      const canvas = container?.querySelector("canvas");
      if (canvas) { canvas.width = 0; canvas.height = 0; }
    };
  }, []);
  return <div ref={containerRef} className="pdf-page-canvas" aria-hidden="true" />;
}

interface RegionBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

function extractLineBoxes(page: PDFPageProxy, textContent: { items?: unknown[] }): RegionBox[] {
  if (!textContent?.items || !Array.isArray(textContent.items)) return [];
  const viewport = page.getViewport({ scale: 1 });
  const rawBoxes: RegionBox[] = [];

  for (const rawItem of textContent.items) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const item = rawItem as { str?: string; transform?: number[]; width?: number; height?: number };
    if (!item.str || !item.str.trim() || !item.transform || !Array.isArray(item.transform)) continue;
    const b = item.transform[1] ?? 0;
    const d = item.transform[3] ?? 10;
    const tx = item.transform[4] ?? 0;
    const ty = item.transform[5] ?? 0;
    const fontHeight = item.height || Math.hypot(b, d) || 12;
    const itemWidth = item.width || 50;

    let left = tx;
    let top = ty;
    let width = itemWidth;
    let height = fontHeight;

    if (typeof viewport.convertToViewportRectangle === "function") {
      const rect = viewport.convertToViewportRectangle([tx, ty, tx + itemWidth, ty + fontHeight]) as unknown[];
      const r0 = typeof rect[0] === "number" ? rect[0] : tx;
      const r1 = typeof rect[1] === "number" ? rect[1] : ty;
      const r2 = typeof rect[2] === "number" ? rect[2] : tx + itemWidth;
      const r3 = typeof rect[3] === "number" ? rect[3] : ty + fontHeight;
      left = Math.min(r0, r2);
      top = Math.min(r1, r3);
      width = Math.abs(r2 - r0);
      height = Math.abs(r3 - r1);
    }

    if (width > 0 && height > 0) {
      rawBoxes.push({ left, top, width, height });
    }
  }

  // Merge items on the same line (similar top, close horizontal distance)
  const lines: RegionBox[] = [];
  const sorted = rawBoxes.sort((a, b) => a.top - b.top || a.left - b.left);
  for (const box of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.top - box.top) < 6 && box.left - (last.left + last.width) < 25) {
      const right = Math.max(last.left + last.width, box.left + box.width);
      const bottom = Math.max(last.top + last.height, box.top + box.height);
      last.left = Math.min(last.left, box.left);
      last.top = Math.min(last.top, box.top);
      last.width = right - last.left;
      last.height = bottom - last.top;
    } else {
      lines.push({ ...box });
    }
  }
  return lines;
}

function PdfPage({
  document,
  number,
  scale,
  renderScale,
  estimatedSize,
  viewportRef,
  onPageClick,
  highlight
}: {
  document: PDFDocumentProxy;
  number: number;
  scale: number;
  renderScale: number;
  estimatedSize: { width: number; height: number };
  viewportRef: RefObject<HTMLDivElement | null>;
  onPageClick?(event: React.MouseEvent<HTMLDivElement>, pageNumber: number): void;
  highlight?: { x: number; y: number; nonce: number } | null;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [nearby, setNearby] = useState(false);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [textRegions, setTextRegions] = useState<RegionBox[]>([]);
  const [hoverRegion, setHoverRegion] = useState<RegionBox | null>(null);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setNearby(entry.isIntersecting);
    }, { root: viewportRef.current, rootMargin: "600px 0px" });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [viewportRef]);

  useEffect(() => {
    if (!nearby || page) return;
    let disposed = false;
    void document.getPage(number).then((loaded) => {
      if (!disposed) setPage(loaded);
    }).catch((caught: unknown) => {
      if (!disposed) setError(caught instanceof Error ? caught.message : "Could not load this page");
    });
    return () => { disposed = true; };
  }, [document, number, nearby, page]);

  useEffect(() => {
    const container = textRef.current;
    if (!page || !container || typeof page.getTextContent !== "function") return;
    let disposed = false;
    let layer: TextLayer | undefined;
    void page.getTextContent().then((content) => {
      if (disposed) return;
      setTextRegions(extractLineBoxes(page, content));
      // PDF.js positions glyphs in percentages. CSS scales the same layer with the canvas.
      layer = new TextLayer({ container, textContentSource: content, viewport: page.getViewport({ scale: 1 }) });
      return layer.render();
    }).catch(() => {
      // A page without a usable text layer still supports preview and inverse SyncTeX.
      if (!disposed) container.replaceChildren();
    });
    return () => {
      disposed = true;
      layer?.cancel();
      container.replaceChildren();
    };
  }, [page, nearby, error]);

  const size = page?.getViewport({ scale: 1 }) ?? estimatedSize;
  return (
    <div
      ref={frameRef}
      className={`pdf-page${hoverRegion ? " is-hovering-jumpable" : ""}`}
      role="img"
      aria-label={`Page ${number}`}
      data-page-number={number}
      style={{ width: size.width * scale, aspectRatio: `${size.width} / ${size.height}` }}
      onMouseMove={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const mouseX = (event.clientX - rect.left) / scale;
        const mouseY = (event.clientY - rect.top) / scale;
        const hit = textRegions.find((box) => (
          mouseX >= box.left - 4 &&
          mouseX <= box.left + box.width + 4 &&
          mouseY >= box.top - 2 &&
          mouseY <= box.top + box.height + 2
        ));
        setHoverRegion(hit ?? null);
      }}
      onMouseLeave={() => {
        setHoverRegion(null);
      }}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault();
          onPageClick?.(event, number);
        }
      }}
      onDoubleClick={(event) => {
        event.preventDefault();
        onPageClick?.(event, number);
      }}
    >
      {nearby && page && !error ? <PageCanvas page={page} scale={renderScale} onError={setError} /> : null}
      {nearby && page && !error ? (
        <div ref={textRef} className="pdf-text-layer" style={{ "--total-scale-factor": scale * (page.userUnit || 1) } as React.CSSProperties} />
      ) : null}
      {hoverRegion ? (
        <div
          className="pdf-hover-highlight"
          style={{
            left: `${(hoverRegion.left - 2) * scale}px`,
            top: `${(hoverRegion.top - 1) * scale}px`,
            width: `${(hoverRegion.width + 4) * scale}px`,
            height: `${(hoverRegion.height + 2) * scale}px`
          }}
          aria-hidden="true"
        />
      ) : null}
      {highlight ? (() => {
        const lineHeight = Math.max(14, Math.round(14 * scale));
        const centerY = (highlight.y + 5) * scale;
        return (
          <>
            <div
              key={`line-${highlight.nonce}`}
              className="pdf-synctex-line-highlight"
              style={{ top: `${centerY - lineHeight / 2}px`, height: `${lineHeight}px` }}
              aria-hidden="true"
            />
            <div
              key={`dot-${highlight.nonce}`}
              className="pdf-synctex-highlight"
              style={{
                left: `${highlight.x * scale}px`,
                top: `${centerY}px`
              }}
              aria-hidden="true"
            />
          </>
        );
      })() : null}
      {error ? <div className="pdf-page-message pdf-error">Page {number}: {error}</div> : null}
      {!page && !error ? <div className="pdf-page-message">Page {number}</div> : null}
    </div>
  );
}

export function PdfViewer({ url, stale, hasCompileErrors, toolbarAction, onClose, onEditWithAi, onOpenAi, projectFiles, onInverseSync, jumpTarget, onPageInfoChange }: PdfViewerProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const cancelPageEdit = useRef(false);
  const scrollAnchor = useRef<{ number: number; fraction: number } | null>(null);
  const restoreWhenVisible = useRef(false);
  const zoomAnchor = useRef<{ number: number; x: number; y: number; clientX: number; clientY: number } | null>(null);
  const activeJumpRef = useRef<{ target: PdfViewerJumpTarget; until: number } | null>(null);
  const appliedJump = useRef<number | null>(null);
  const cancelPinch = useRef<() => void>(() => {});
  const [loaded, setLoaded] = useState<{
    url: string;
    task: ReturnType<typeof getDocument>;
    document: PDFDocumentProxy;
    size: { width: number; height: number };
  } | null>(null);
  const displayed = useRef<typeof loaded>(null);
  const [page, setPage] = useState(1);
  const [pageDraft, setPageDraft] = useState("");
  const [editingPage, setEditingPage] = useState(false);
  const [width, setWidth] = useState(480);
  const [manualScale, setManualScale] = useState<number | null>(null);
  const [pinchRenderScale, setPinchRenderScale] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<{ page: number; x: number; y: number; nonce: number } | null>(null);
  const document = url && !error ? loaded?.document ?? null : null;
  const currentDocument = loaded?.url === url ? document : null;
  const outOfDate = stale || Boolean(document && !currentDocument);
  const size = loaded?.size ?? { width: 595, height: 842 };
  const fitScale = Math.max(0.1, (width - 32) / size.width);
  const scale = manualScale ?? fitScale;
  const scaleRef = useRef(scale);

  useLayoutEffect(() => { scaleRef.current = scale; }, [scale]);

  useEffect(() => {
    onPageInfoChange?.({ currentPage: page, pageCount: document?.numPages ?? 0 });
  }, [page, document?.numPages, onPageInfoChange]);

  const scrollToTarget = (viewport: HTMLDivElement, target: PdfViewerJumpTarget, currentScale: number, smooth: boolean): boolean => {
    const frame = viewport.querySelector<HTMLElement>(`[data-page-number="${target.page}"]`);
    if (!frame) return false;
    const bounds = frame.getBoundingClientRect();
    const viewportBounds = viewport.getBoundingClientRect();
    const top = Math.max(0, viewport.scrollTop + bounds.top - viewportBounds.top + target.y * currentScale - viewport.clientHeight / 2);
    const left = Math.max(0, viewport.scrollLeft + bounds.left - viewportBounds.left + target.x * currentScale - viewport.clientWidth / 2);
    if (smooth && typeof viewport.scrollTo === "function") {
      viewport.scrollTo({ top, left, behavior: "smooth" });
    } else {
      viewport.scrollTop = top;
      viewport.scrollLeft = left;
    }
    return true;
  };

  const rememberPosition = () => {
    const viewport = viewportRef.current;
    if (!viewport || restoreWhenVisible.current) return;
    const top = viewport.getBoundingClientRect().top;
    for (const frame of viewport.querySelectorAll<HTMLElement>("[data-page-number]")) {
      const bounds = frame.getBoundingClientRect();
      if (bounds.bottom > top && bounds.height > 0) {
        scrollAnchor.current = { number: Number(frame.dataset.pageNumber), fraction: (top - bounds.top) / bounds.height };
        break;
      }
    }
  };

  const updateCurrentPage = () => {
    if (activeJumpRef.current && Date.now() < activeJumpRef.current.until) return;
    rememberPosition();
    const viewport = viewportRef.current;
    if (!viewport) return;
    const bounds = viewport.getBoundingClientRect();
    if (bounds.height <= 0) return;
    const readingLine = bounds.top + bounds.height * 0.5;
    for (const frame of viewport.querySelectorAll<HTMLElement>("[data-page-number]")) {
      if (frame.getBoundingClientRect().bottom >= readingLine) {
        setPage(Number(frame.dataset.pageNumber));
        break;
      }
    }
  };

  const restorePosition = () => {
    const viewport = viewportRef.current;
    const anchor = scrollAnchor.current;
    if (!viewport || !anchor) return;
    const frame = viewport.querySelector(`[data-page-number="${anchor.number}"]`) ?? viewport.querySelector(".pdf-page:last-child");
    if (!frame) return;
    const bounds = frame.getBoundingClientRect();
    restoreWhenVisible.current = bounds.height <= 0;
    if (restoreWhenVisible.current) return;
    viewport.scrollTop += bounds.top - viewport.getBoundingClientRect().top + bounds.height * anchor.fraction;
    updateCurrentPage();
  };

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const pointer = zoomAnchor.current;
    zoomAnchor.current = null;
    const pointedPage = pointer && viewport?.querySelector(`[data-page-number="${pointer.number}"]`);
    if (viewport && pointer && pointedPage) {
      activeJumpRef.current = null;
      const bounds = pointedPage.getBoundingClientRect();
      const viewportBounds = viewport.getBoundingClientRect();
      viewport.scrollLeft += bounds.left + bounds.width * pointer.x - viewportBounds.left - pointer.clientX;
      viewport.scrollTop += bounds.top + bounds.height * pointer.y - viewportBounds.top - pointer.clientY;
      scrollAnchor.current = null;
      return;
    }
    const activeJump = activeJumpRef.current;
    if (viewport && document && activeJump && Date.now() < activeJump.until) {
      scrollAnchor.current = null;
      scrollToTarget(viewport, activeJump.target, scale, false);
      return;
    }
    if (document) restorePosition();
  }, [scale, document]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !document) return;
    let frame: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pendingScale: number | null = null;
    let clientX = 0;
    let clientY = 0;
    const cancel = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      clearTimeout(timer);
      frame = undefined;
      pendingScale = null;
      zoomAnchor.current = null;
      setPinchRenderScale(null);
    };
    cancelPinch.current = cancel;
    const onWheel = (event: WheelEvent) => {
      activeJumpRef.current = null;
      // Chromium exposes trackpad pinch gestures as Ctrl+wheel. Leave ordinary
      // two-finger scrolling, including horizontal scrolling, to the viewport.
      if (!event.ctrlKey) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      const next = Math.min(3, Math.max(0.25, (pendingScale ?? scaleRef.current) * Math.exp(-event.deltaY * unit * 0.01)));
      if (!Number.isFinite(next) || next === (pendingScale ?? scaleRef.current)) return;
      pendingScale = next;
      clientX = event.clientX;
      clientY = event.clientY;
      if (frame === undefined) {
        frame = requestAnimationFrame(() => {
          frame = undefined;
          const nextScale = pendingScale;
          pendingScale = null;
          if (nextScale === null || nextScale === scaleRef.current) return;
          const viewportBounds = viewport.getBoundingClientRect();
          const pages = Array.from(viewport.querySelectorAll<HTMLElement>("[data-page-number]"));
          const pointedPage = pages.find((page) => page.getBoundingClientRect().bottom >= clientY) ?? pages.at(-1);
          if (pointedPage) {
            const bounds = pointedPage.getBoundingClientRect();
            if (bounds.width > 0 && bounds.height > 0) {
              zoomAnchor.current = {
                number: Number(pointedPage.dataset.pageNumber),
                x: (clientX - bounds.left) / bounds.width,
                y: (clientY - bounds.top) / bounds.height,
                clientX: clientX - viewportBounds.left,
                clientY: clientY - viewportBounds.top
              };
            }
          }
          setPinchRenderScale((previous) => previous ?? scaleRef.current);
          setManualScale(nextScale);
        });
      }
      clearTimeout(timer);
      timer = setTimeout(() => setPinchRenderScale(null), 150);
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      viewport.removeEventListener("wheel", onWheel);
      cancel();
      cancelPinch.current = () => {};
    };
  }, [document, url]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) {
        if (activeJumpRef.current && Date.now() < activeJumpRef.current.until) {
          scrollAnchor.current = null;
        } else if (restoreWhenVisible.current && scrollAnchor.current) {
          restorePosition();
        } else {
          rememberPosition();
        }
        setWidth(entry.contentRect.width);
      }
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setError(null);
    setEditingPage(false);
    activeJumpRef.current = null;
    if (!url) {
      setLoaded(null);
      setPage(1);
      scrollAnchor.current = null;
      restoreWhenVisible.current = false;
      appliedJump.current = null;
      if (viewportRef.current) {
        viewportRef.current.scrollTop = 0;
        viewportRef.current.scrollLeft = 0;
      }
      return;
    }
    if (displayed.current?.url === url) return;
    let disposed = false;
    const task = getDocument({ url });
    void task.promise.then(async (pdf) => {
      if (disposed) return;
      const first = await pdf.getPage(1);
      if (disposed) return;
      const viewport = first.getViewport({ scale: 1 });
      rememberPosition();
      setPage((previous) => Math.min(previous, pdf.numPages));
      setLoaded({ url, task, document: pdf, size: { width: viewport.width, height: viewport.height } });
    }).catch((caught: unknown) => {
      if (disposed) return;
      rememberPosition();
      setError(caught instanceof Error ? caught.message : "Could not load the compiled PDF");
    });
    return () => {
      disposed = true;
      if (displayed.current?.task !== task) void task.destroy();
    };
  }, [url]);

  // The displayed PDF owns its loading task until its pages are replaced.
  useLayoutEffect(() => { displayed.current = loaded; }, [loaded]);
  useEffect(() => {
    if (loaded) return () => { void loaded.task.destroy(); };
  }, [loaded]);

  useEffect(() => {
    if (!jumpTarget || !currentDocument || !viewportRef.current) {
      activeJumpRef.current = null;
      setHighlight(null);
      return;
    }
    if (appliedJump.current === jumpTarget.nonce) return;
    const viewport = viewportRef.current;
    if (!scrollToTarget(viewport, jumpTarget, scaleRef.current, true)) {
      activeJumpRef.current = null;
      setHighlight(null);
      return;
    }
    appliedJump.current = jumpTarget.nonce;
    scrollAnchor.current = null;
    activeJumpRef.current = { target: jumpTarget, until: Date.now() + 800 };
    setPage(jumpTarget.page);
    setHighlight({ page: jumpTarget.page, x: jumpTarget.x, y: jumpTarget.y, nonce: jumpTarget.nonce });
    const timer = setTimeout(() => setHighlight(null), 2500);
    return () => clearTimeout(timer);
  }, [jumpTarget, currentDocument]);

  const jumpToPage = () => {
    if (cancelPageEdit.current) { setEditingPage(false); return; }
    const number = Number(pageDraft);
    if (document && Number.isInteger(number) && number >= 1 && number <= document.numPages) {
      viewportRef.current?.querySelector(`[data-page-number="${number}"]`)?.scrollIntoView({ block: "start" });
      setPage(number);
    }
    setEditingPage(false);
  };

  const handlePageClick = (event: React.MouseEvent<HTMLDivElement>, pageNumber: number) => {
    if (!currentDocument) return;
    const frame = event.currentTarget;
    const bounds = frame.getBoundingClientRect();
    const clickX = (event.clientX - bounds.left) / scale;
    const clickY = (event.clientY - bounds.top) / scale;
    onInverseSync?.({ page: pageNumber, x: clickX, y: clickY });
  };

  return (
    <aside className="pdf-panel" aria-label="PDF preview">
      <header className="pdf-toolbar">
        <div className="pdf-toolbar-start">
          {toolbarAction}
          {outOfDate ? <small className="pdf-result-badge" title="Out of date">Out of date</small> : null}
          {url && !outOfDate && hasCompileErrors ? <small className="pdf-result-badge" title="See Problems for compile errors">With errors</small> : null}
        </div>
        <div className="pdf-controls">
          {document ? <div className="pdf-page-control">
            <input aria-label="Go to page" title="Go to page · Scroll to browse all pages" inputMode="numeric" value={editingPage ? pageDraft : page}
              onFocus={() => { cancelPageEdit.current = false; setPageDraft(String(page)); setEditingPage(true); }} onChange={(event) => setPageDraft(event.target.value)}
              onBlur={jumpToPage} onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") { cancelPageEdit.current = true; event.currentTarget.blur(); }
              }} />
            <span>/ {document.numPages}</span>
          </div> : <span>—</span>}
          <button type="button" disabled={!document} onClick={() => { activeJumpRef.current = null; cancelPinch.current(); rememberPosition(); setManualScale(Math.max(0.25, scale - 0.1)); }} aria-label="Zoom out" title="Zoom out"><Minus /></button>
          <span className="pdf-zoom-value" title="Pinch on the trackpad or Ctrl+scroll to zoom">{Math.round(scale * 100)}%</span>
          <button type="button" disabled={!document} onClick={() => { activeJumpRef.current = null; cancelPinch.current(); rememberPosition(); setManualScale(Math.min(3, scale + 0.1)); }} aria-label="Zoom in" title="Zoom in"><Plus /></button>
          <button type="button" disabled={!document} onClick={() => { activeJumpRef.current = null; cancelPinch.current(); rememberPosition(); setManualScale(null); }} aria-label="Fit PDF to width" aria-pressed={manualScale === null} title="Fit to width"><Maximize2 /></button>
          <button type="button" onClick={onClose} aria-label="Close PDF preview" title="Close PDF preview"><X /></button>
        </div>
      </header>
      <div ref={viewportRef} className="pdf-viewport" tabIndex={0} role="region" aria-label="PDF pages · Scroll to browse" aria-description={onEditWithAi ? "Drag to select text and edit with AI. Double-click to jump to source." : undefined} onScroll={updateCurrentPage} onPointerDown={() => { activeJumpRef.current = null; }} onKeyDown={() => { activeJumpRef.current = null; }}>
        {!url ? <div className="pdf-empty"><FileText /><strong>No PDF yet</strong><span>Compile the root document to create a preview.</span></div> : null}
        {url && !document && !error ? <div className="pdf-empty"><span className="loader" /><strong>Loading PDF…</strong></div> : null}
        {error ? <div className="pdf-empty pdf-error"><strong>PDF preview failed</strong><span>{error}</span></div> : null}
        {document ? <div className="pdf-pages" key={loaded?.url}>
          {Array.from({ length: document.numPages }, (_, index) => (
            <PdfPage
              key={index + 1}
              document={document}
              number={index + 1}
              scale={scale}
              renderScale={pinchRenderScale ?? scale}
              estimatedSize={size}
              viewportRef={viewportRef}
              onPageClick={handlePageClick}
              highlight={highlight?.page === index + 1 ? highlight : null}
            />
          ))}
        </div> : null}
      </div>
      {onEditWithAi && url ? <PdfSelectionTools viewport={viewportRef} url={url} scale={scale}
        loading={!currentDocument} stale={stale} projectFiles={projectFiles} onEditWithAi={onEditWithAi} onOpenAi={onOpenAi} /> : null}
    </aside>
  );
}
