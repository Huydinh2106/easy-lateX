import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

/** Render page 1 of a workspace `.pdf` vector figure into a crisp PNG data URL. */
export async function renderPdfFigureImage(data: Uint8Array): Promise<string> {
  const task = getDocument({data});
  let canvas: HTMLCanvasElement | null = null;
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const original = page.getViewport({scale: 1});
    const maxEdge = Math.max(original.width, original.height, 1);
    const scale = Math.min(2, 1440 / maxEdge);
    const viewport = page.getViewport({scale});
    canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Cannot draw PDF figure preview.');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({canvas, canvasContext: context, viewport}).promise;
    return canvas.toDataURL('image/png');
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    await task.destroy().catch(() => undefined);
  }
}
