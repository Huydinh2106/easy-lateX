import { ImageOff, Maximize2, Minus, Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ImageFileContent } from "@easy-latex/shared-types";

interface ImageViewerProps {
  image: ImageFileContent;
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;
const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
const VIEWPORT_PADDING = 48;

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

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
    case "image/x-icon":
      return "ICO";
    case "image/avif":
      return "AVIF";
    default:
      return mimeType.replace(/^image\//i, "").toUpperCase();
  }
}

export function ImageViewer({ image }: ImageViewerProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [manualScale, setManualScale] = useState<number | null>(null);
  const [loadError, setLoadError] = useState(false);

  const fileName = image.path.split("/").at(-1) ?? image.path;

  useEffect(() => {
    setManualScale(null);
    setNaturalSize(null);
    setLoadError(false);
    if (viewportRef.current) {
      viewportRef.current.scrollTop = 0;
      viewportRef.current.scrollLeft = 0;
    }
  }, [image.path]);

  useEffect(() => {
    setLoadError(false);
  }, [image.dataUrl]);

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
  }, []);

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
  }, [loadError]);

  const zoomOut = () => {
    const previous = [...ZOOM_STEPS].reverse().find((step) => step < effectiveScale - 0.01);
    setManualScale(previous ?? MIN_ZOOM);
  };

  const zoomIn = () => {
    const next = ZOOM_STEPS.find((step) => step > effectiveScale + 0.01);
    setManualScale(next ?? MAX_ZOOM);
  };

  const toggleDoubleClickZoom = () => {
    if (manualScale === null) {
      setManualScale(fitScale < 0.99 ? 1 : 2);
    } else {
      setManualScale(null);
    }
  };

  const zoomLabel = manualScale === null && !hasNaturalSize ? "Fit" : `${Math.round(effectiveScale * 100)}%`;

  const metaParts = [
    ...(hasNaturalSize ? [`${naturalSize!.width} × ${naturalSize!.height}`] : []),
    formatFileSize(image.size),
    formatMimeLabel(image.mimeType)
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

  return (
    <div className="image-viewer" aria-label={`Image viewer for ${image.path}`}>
      <div className="document-mode-bar image-viewer-bar">
        <div className="image-viewer-identity">
          <span className="document-file-name" title={image.path}>
            {fileName}
          </span>
          <span className="image-viewer-meta" title={metaParts.join(" · ")}>
            {metaParts.join(" · ")}
          </span>
        </div>
        <div className="document-bar-actions image-viewer-controls">
          <button
            type="button"
            disabled={loadError || effectiveScale <= MIN_ZOOM + 0.001}
            onClick={zoomOut}
            aria-label="Zoom out"
            title="Zoom out"
          >
            <Minus aria-hidden="true" />
          </button>
          <span className="image-viewer-zoom-value" title="Pinch on the trackpad or Ctrl+scroll to zoom">
            {zoomLabel}
          </span>
          <button
            type="button"
            disabled={loadError || effectiveScale >= MAX_ZOOM - 0.001}
            onClick={zoomIn}
            aria-label="Zoom in"
            title="Zoom in"
          >
            <Plus aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={loadError}
            onClick={() => setManualScale(null)}
            aria-label="Fit image to view"
            aria-pressed={manualScale === null}
            title="Fit to view"
          >
            <Maximize2 aria-hidden="true" />
          </button>
          <button
            type="button"
            className="image-viewer-actual-btn"
            disabled={loadError}
            onClick={() => setManualScale(1)}
            aria-label="Actual size"
            aria-pressed={manualScale === 1}
            title="Actual size (100%)"
          >
            1:1
          </button>
        </div>
      </div>

      <div
        ref={viewportRef}
        className="image-viewer-viewport"
        tabIndex={0}
        role="region"
        aria-label={`Preview of ${fileName}`}
      >
        {loadError ? (
          <div className="editor-empty image-viewer-error" role="alert">
            <ImageOff aria-hidden="true" />
            <strong>Could not display image</strong>
            <span>{fileName} may be corrupted or unsupported.</span>
          </div>
        ) : (
          <div className={`image-viewer-canvas${manualScale === null ? " image-viewer-canvas-fit" : ""}`}>
            <img
              className="image-viewer-img"
              src={image.dataUrl}
              alt={fileName}
              draggable={false}
              style={imageStyle}
              onDoubleClick={toggleDoubleClickZoom}
              onLoad={(event) => {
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
    </div>
  );
}
