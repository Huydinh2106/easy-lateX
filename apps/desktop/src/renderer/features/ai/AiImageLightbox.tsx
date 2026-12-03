import {
  ChevronLeft,
  ChevronRight,
  ImageOff,
  Maximize2,
  Minus,
  Plus,
  X
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from "react";
import { createPortal } from "react-dom";
import { formatAttachmentSize } from "./aiAttachments";

export interface AiPreviewImage {
  id: string;
  name: string;
  mimeType: string;
  src: string;
  size?: number | undefined;
}

export interface AiImageLightboxProps {
  images: AiPreviewImage[];
  initialIndex?: number;
  onClose: () => void;
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;
const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
const VIEWPORT_PADDING = 48;

function formatMimeLabel(mimeType: string): string {
  switch (mimeType.toLowerCase()) {
    case "image/png":
      return "PNG";
    case "image/jpeg":
      return "JPEG";
    case "image/gif":
      return "GIF";
    case "image/webp":
      return "WEBP";
    case "image/svg+xml":
      return "SVG";
    case "image/bmp":
      return "BMP";
    default:
      return mimeType.replace(/^image\//i, "").toUpperCase();
  }
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(Math.max(0, index), length - 1);
}

export function AiImageLightbox({ images, initialIndex = 0, onClose }: AiImageLightboxProps) {
  const [activeIndex, setActiveIndex] = useState(() => clampIndex(initialIndex, images.length));
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [manualScale, setManualScale] = useState<number | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [panning, setPanning] = useState(false);

  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const panStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
    active: boolean;
  } | null>(null);
  const titleId = useId();

  useEffect(() => {
    setActiveIndex(clampIndex(initialIndex, images.length));
  }, [initialIndex, images]);

  const safeIndex = clampIndex(activeIndex, images.length);
  const activeImage = images[safeIndex];
  const hasMultiple = images.length > 1;

  // Reset zoom and image metrics when switching to a different image.
  useEffect(() => {
    setManualScale(null);
    setNaturalSize(null);
    setLoadError(false);
    setPanning(false);
    panStateRef.current = null;
    if (viewportRef.current) {
      viewportRef.current.scrollTop = 0;
      viewportRef.current.scrollLeft = 0;
    }
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
    }
  }, [activeImage?.id, activeImage?.src, safeIndex]);

  // Save and restore focus like Dialog.tsx.
  useEffect(() => {
    const previous = document.activeElement;
    closeButtonRef.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus();
      }
    };
  }, []);

  // Measure viewport for accurate Fit zoom calculation.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    if (viewport.clientWidth > 0 && viewport.clientHeight > 0) {
      setViewportSize({ width: viewport.clientWidth, height: viewport.clientHeight });
    }
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0) {
        setViewportSize({ width: entry.contentRect.width, height: entry.contentRect.height });
      }
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [activeImage?.id]);

  const hasNaturalSize = Boolean(naturalSize && naturalSize.width > 0 && naturalSize.height > 0);
  const fitScale =
    hasNaturalSize && viewportSize.width > VIEWPORT_PADDING && viewportSize.height > VIEWPORT_PADDING
      ? Math.max(
          MIN_ZOOM,
          Math.min(
            1,
            (viewportSize.width - VIEWPORT_PADDING) / naturalSize!.width,
            (viewportSize.height - VIEWPORT_PADDING) / naturalSize!.height
          )
        )
      : 1;
  const effectiveScale = manualScale ?? fitScale;
  const scaleRef = useRef(effectiveScale);
  useLayoutEffect(() => {
    scaleRef.current = effectiveScale;
  }, [effectiveScale]);

  const zoomOut = useCallback(() => {
    const previous = [...ZOOM_STEPS].reverse().find(step => step < scaleRef.current - 0.01);
    setManualScale(previous ?? MIN_ZOOM);
  }, []);

  const zoomIn = useCallback(() => {
    const next = ZOOM_STEPS.find(step => step > scaleRef.current + 0.01);
    setManualScale(next ?? MAX_ZOOM);
  }, []);

  const toggleDoubleClickZoom = useCallback(() => {
    setManualScale(prev => (prev === null ? (fitScale < 0.99 ? 1 : 2) : null));
  }, [fitScale]);

  const goPrevious = useCallback(() => {
    setActiveIndex(prev => Math.max(0, prev - 1));
  }, []);

  const goNext = useCallback(() => {
    setActiveIndex(prev => Math.min(images.length - 1, prev + 1));
  }, [images.length]);

  // Ctrl+wheel / trackpad pinch zoom.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || loadError) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      const next = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, scaleRef.current * Math.exp(-event.deltaY * unit * 0.01))
      );
      if (Number.isFinite(next) && next !== scaleRef.current) {
        setManualScale(next);
      }
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [loadError, activeImage?.id]);

  // Global keyboard shortcuts while lightbox is mounted.
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "ArrowLeft" && hasMultiple) {
        event.preventDefault();
        event.stopPropagation();
        goPrevious();
      } else if (event.key === "ArrowRight" && hasMultiple) {
        event.preventDefault();
        event.stopPropagation();
        goNext();
      } else if ((event.key === "+" || event.key === "=") && !loadError) {
        event.preventDefault();
        event.stopPropagation();
        zoomIn();
      } else if (event.key === "-" && !loadError) {
        event.preventDefault();
        event.stopPropagation();
        zoomOut();
      } else if (event.key === "0" && !loadError) {
        event.preventDefault();
        event.stopPropagation();
        setManualScale(null);
      } else if (event.key === "1" && !loadError) {
        event.preventDefault();
        event.stopPropagation();
        setManualScale(1);
      }
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => window.removeEventListener("keydown", onWindowKeyDown, true);
  }, [goNext, goPrevious, hasMultiple, loadError, onClose, zoomIn, zoomOut]);

  if (!activeImage) return null;

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab") return;
    const controls = [
      ...(dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [tabindex]:not([tabindex="-1"])'
      ) ?? [])
    ].filter(element => !element.closest("[hidden]"));
    const first = controls[0];
    const last = controls.at(-1);
    if (!first) {
      event.preventDefault();
      return;
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || manualScale === null) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const canScroll =
      viewport.scrollWidth > viewport.clientWidth + 1 ||
      viewport.scrollHeight > viewport.clientHeight + 1;
    if (!canScroll) return;

    panStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: viewport.scrollLeft,
      scrollTop: viewport.scrollTop,
      active: false
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    const viewport = viewportRef.current;
    if (!pan || !viewport || pan.pointerId !== event.pointerId) return;
    const dx = event.clientX - pan.startX;
    const dy = event.clientY - pan.startY;
    if (!pan.active) {
      if (Math.abs(dx) <= 3 && Math.abs(dy) <= 3) return;
      pan.active = true;
      setPanning(true);
      try {
        viewport.setPointerCapture(event.pointerId);
      } catch {
        // Ignore environments without pointer capture support (e.g. jsdom).
      }
    }
    viewport.scrollLeft = pan.scrollLeft - dx;
    viewport.scrollTop = pan.scrollTop - dy;
  };

  const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    const wasActive = pan.active;
    panStateRef.current = null;
    if (wasActive) {
      setPanning(false);
      try {
        viewportRef.current?.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore if capture was already released.
      }
    }
  };

  const zoomLabel = manualScale === null && !hasNaturalSize ? "Fit" : `${Math.round(effectiveScale * 100)}%`;

  const metaParts = [
    ...(hasNaturalSize ? [`${naturalSize!.width} × ${naturalSize!.height}`] : []),
    ...(typeof activeImage.size === "number" && activeImage.size > 0 ? [formatAttachmentSize(activeImage.size)] : []),
    ...(activeImage.mimeType ? [formatMimeLabel(activeImage.mimeType)] : [])
  ];

  const imageStyle =
    manualScale === null
      ? undefined
      : hasNaturalSize
        ? {
            width: `${Math.max(1, Math.round(naturalSize!.width * manualScale))}px`,
            height: `${Math.max(1, Math.round(naturalSize!.height * manualScale))}px`
          }
        : {
            transform: `scale(${manualScale})`,
            transformOrigin: "center"
          };

  const content = (
    <div
      className="ai-image-lightbox-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        className="ai-image-lightbox"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={handleDialogKeyDown}
      >
        <header className="ai-image-lightbox-bar">
          <div className="ai-image-lightbox-identity">
            <h2 id={titleId} className="ai-image-lightbox-title" title={activeImage.name}>
              {activeImage.name}
            </h2>
            {metaParts.length > 0 ? (
              <span className="ai-image-lightbox-meta" title={metaParts.join(" · ")}>
                {metaParts.join(" · ")}
              </span>
            ) : null}
          </div>

          <div className="ai-image-lightbox-controls">
            {hasMultiple ? (
              <>
                <button
                  type="button"
                  disabled={safeIndex === 0}
                  onClick={goPrevious}
                  aria-label="Previous image"
                  title="Previous image (←)"
                >
                  <ChevronLeft aria-hidden="true" />
                </button>
                <span className="ai-image-lightbox-counter" aria-live="polite">
                  {safeIndex + 1} / {images.length}
                </span>
                <button
                  type="button"
                  disabled={safeIndex === images.length - 1}
                  onClick={goNext}
                  aria-label="Next image"
                  title="Next image (→)"
                >
                  <ChevronRight aria-hidden="true" />
                </button>
                <span className="ai-image-lightbox-divider" aria-hidden="true" />
              </>
            ) : null}

            <button
              type="button"
              disabled={loadError || effectiveScale <= MIN_ZOOM + 0.001}
              onClick={zoomOut}
              aria-label="Zoom out"
              title="Zoom out (-)"
            >
              <Minus aria-hidden="true" />
            </button>
            <span
              className="ai-image-lightbox-zoom-value"
              title="Pinch on the trackpad or Ctrl+scroll to zoom"
            >
              {zoomLabel}
            </span>
            <button
              type="button"
              disabled={loadError || effectiveScale >= MAX_ZOOM - 0.001}
              onClick={zoomIn}
              aria-label="Zoom in"
              title="Zoom in (+)"
            >
              <Plus aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={loadError}
              onClick={() => setManualScale(null)}
              aria-label="Fit image to view"
              aria-pressed={manualScale === null}
              title="Fit to view (0)"
            >
              <Maximize2 aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ai-image-lightbox-actual-btn"
              disabled={loadError}
              onClick={() => setManualScale(1)}
              aria-label="Actual size"
              aria-pressed={manualScale === 1}
              title="Actual size (1)"
            >
              1:1
            </button>

            <span className="ai-image-lightbox-divider" aria-hidden="true" />

            <button
              ref={closeButtonRef}
              type="button"
              className="ai-image-lightbox-close"
              onClick={onClose}
              aria-label="Close image preview"
              title="Close (Esc)"
            >
              <X aria-hidden="true" />
            </button>
          </div>
        </header>

        <div
          ref={viewportRef}
          className={`ai-image-lightbox-viewport${panning ? " is-panning" : ""}`}
          tabIndex={0}
          role="region"
          aria-label={`Preview of ${activeImage.name}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endPan}
          onPointerCancel={endPan}
        >
          {loadError ? (
            <div className="ai-image-lightbox-error" role="alert">
              <ImageOff aria-hidden="true" />
              <strong>Could not display image</strong>
              <span>{activeImage.name} may be corrupted or unsupported.</span>
            </div>
          ) : (
            <div className={`ai-image-lightbox-canvas${manualScale === null ? " is-fit" : ""}`}>
              <img
                ref={imgRef}
                key={`${activeImage.id}:${safeIndex}`}
                className="ai-image-lightbox-img"
                src={activeImage.src}
                alt={activeImage.name}
                draggable={false}
                style={imageStyle}
                onDoubleClick={toggleDoubleClickZoom}
                onLoad={event => {
                  const target = event.currentTarget;
                  if (target.naturalWidth > 0 && target.naturalHeight > 0) {
                    setNaturalSize({ width: target.naturalWidth, height: target.naturalHeight });
                  }
                  setLoadError(false);
                }}
                onError={() => {
                  setNaturalSize(null);
                  setLoadError(true);
                }}
              />
            </div>
          )}
        </div>
      </section>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}
