import type { EditorRuntimeSnapshot } from "../../../shared/types/editor-state";

type PdfNavigateListener = (page: number) => void;

const EMPTY_SNAPSHOT: EditorRuntimeSnapshot = {
  openDocuments: [],
  pdf: { currentPage: 1, pageCount: 0 }
};

/**
 * Holds the latest editor/PDF runtime state synced from the Renderer process
 * so Easy LaTeX MCP tools and workspace services can inspect open buffers,
 * cursor position, selection, and PDF page without coupling to BrowserWindow.
 */
export class EditorStateService {
  private snapshot: EditorRuntimeSnapshot = structuredClone(EMPTY_SNAPSHOT);
  private readonly pdfNavigateListeners = new Set<PdfNavigateListener>();

  updateSnapshot(next: EditorRuntimeSnapshot): void {
    this.snapshot = structuredClone(next);
  }

  clear(): void {
    this.snapshot = structuredClone(EMPTY_SNAPSHOT);
  }

  getSnapshot(): EditorRuntimeSnapshot {
    return structuredClone(this.snapshot);
  }

  hasDirtyBufferForPath(relativePath: string): boolean {
    if (this.snapshot.activeDocument?.path === relativePath && this.snapshot.activeDocument.dirty) {
      return true;
    }
    return this.snapshot.openDocuments.some((doc) => doc.path === relativePath && doc.dirty);
  }

  onNavigatePdf(listener: PdfNavigateListener): () => void {
    this.pdfNavigateListeners.add(listener);
    return () => this.pdfNavigateListeners.delete(listener);
  }

  navigatePdf(page: number): { navigated: boolean; page: number } {
    const safePage = Math.max(1, Math.floor(page));
    const maxPages = this.snapshot.pdf.pageCount;
    const bounded = maxPages > 0 ? Math.min(safePage, maxPages) : safePage;
    this.snapshot = {
      ...this.snapshot,
      pdf: { ...this.snapshot.pdf, currentPage: bounded }
    };
    for (const listener of this.pdfNavigateListeners) {
      listener(bounded);
    }
    return { navigated: true, page: bounded };
  }
}
