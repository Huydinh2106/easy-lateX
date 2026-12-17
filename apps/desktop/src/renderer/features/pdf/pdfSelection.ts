import type { AiPdfSelectionContext, SyncTeXInverseInput } from "@easy-latex/shared-types";

export interface PdfPassage {
  range: Range;
  text: string;
  start: SyncTeXInverseInput;
  end: SyncTeXInverseInput;
}

function pageFor(node: Node) {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest(".pdf-text-layer")?.closest<HTMLElement>("[data-page-number]");
}

function point(frame: HTMLElement, rect: DOMRect, scale: number): SyncTeXInverseInput {
  const bounds = frame.getBoundingClientRect();
  return {
    page: Number(frame.dataset.pageNumber),
    x: (rect.left + rect.width / 2 - bounds.left) / scale,
    y: (rect.top + rect.height / 2 - bounds.top) / scale
  };
}

export function readPdfPassage(viewport: HTMLElement, scale: number): PdfPassage | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  // Range endpoints follow document order even when dragging backwards.
  const first = pageFor(range.startContainer);
  const last = pageFor(range.endContainer);
  if (!first || !last || !viewport.contains(first) || !viewport.contains(last)) return null;
  const text = selection.toString().trim();
  if (!text) return null;
  const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
  const start = rects[0], end = rects.at(-1);
  if (!start || !end) return null;
  return {
    range: range.cloneRange(),
    text,
    start: point(first, start, scale),
    end: point(last, end, scale)
  };
}

export async function pdfSelectionContext(passage: PdfPassage, pdfUrl: string, projectFiles?: string[]): Promise<AiPdfSelectionContext> {
  const { start, end, text } = passage;
  const context: AiPdfSelectionContext = { page: start.page, endPage: end.page, text };
  const inverse = window.desktop?.synctex?.inverse;
  if (!inverse) return context;
  // A PDF may lack SyncTeX, or a passage can span several source files.
  // Never invent a source location or match a file by basename.
  const first = inverse({ ...start, pdfUrl });
  const last = start.page === end.page && start.x === end.x && start.y === end.y ? first : inverse({ ...end, pdfUrl });
  const [a, b] = await Promise.all([first, last]).catch(() => []);
  if (a?.available && b?.available && a.file && a.file === b.file && projectFiles?.includes(a.file) &&
      a.line && a.line > 0 && b.line && b.line > 0) {
    context.source = { path: a.file, startLine: Math.min(a.line, b.line), endLine: Math.max(a.line, b.line) };
  }
  return context;
}
