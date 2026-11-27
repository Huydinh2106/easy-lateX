import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export async function renderTikzImage(data: Uint8Array): Promise<string> {
  const task = getDocument({data});
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const original = page.getViewport({scale: 1});
    const viewport = page.getViewport({scale: Math.min(2, 1440 / Math.max(original.width, original.height))});
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Cannot draw TikZ preview.');
    await page.render({canvas, canvasContext: context, viewport}).promise;
    return canvas.toDataURL('image/png');
  } finally {
    await task.destroy();
  }
}
