import { GlobalWorkerOptions, getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const TARGET_COVER_WIDTH = 520;
const MAX_COVER_HEIGHT = 780;

function canvasToBytes(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== "function") {
      resolve(null);
      return;
    }
    canvas.toBlob((blob) => {
      if (!blob || blob.size === 0) {
        resolve(null);
        return;
      }
      void blob.arrayBuffer().then(
        (buffer) => resolve(new Uint8Array(buffer)),
        () => resolve(null)
      );
    }, mimeType, quality);
  });
}

export async function renderPdfCover(pdfUrl: string): Promise<Uint8Array | null> {
  if (typeof window === "undefined" || typeof window.document === "undefined") return null;
  const task = getDocument({ url: pdfUrl });
  let canvas: HTMLCanvasElement | null = null;
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    if (baseViewport.width <= 0 || baseViewport.height <= 0) return null;

    const scale = TARGET_COVER_WIDTH / baseViewport.width;
    const viewport = page.getViewport({ scale });
    const width = Math.max(1, Math.round(viewport.width));
    const height = Math.max(1, Math.min(MAX_COVER_HEIGHT, Math.round(viewport.height)));

    canvas = window.document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;

    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);

    const renderTask = page.render({ canvas, canvasContext: context, viewport });
    await renderTask.promise;

    const webp = await canvasToBytes(canvas, "image/webp", 0.86);
    if (webp && webp.byteLength >= 12
      && webp[0] === 0x52 && webp[1] === 0x49 && webp[2] === 0x46 && webp[3] === 0x46
      && webp[8] === 0x57 && webp[9] === 0x45 && webp[10] === 0x42 && webp[11] === 0x50) {
      return webp;
    }
    return await canvasToBytes(canvas, "image/png");
  } catch {
    return null;
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    await task.destroy().catch(() => undefined);
  }
}
