export interface OpenEditorDocumentState {
  path: string;
  content: string;
  dirty: boolean;
  modifiedAt?: number | undefined;
  cursorLine?: number | undefined;
  cursorColumn?: number | undefined;
}

export interface EditorSelectionState {
  path: string;
  startLine: number;
  endLine: number;
  text: string;
  sourceMode?: "code" | "visual" | undefined;
}

export interface PdfViewportState {
  pdfUrl?: string | undefined;
  currentPage: number;
  pageCount: number;
}

export interface EditorRuntimeSnapshot {
  workspacePath?: string | undefined;
  activeDocument?: OpenEditorDocumentState | undefined;
  openDocuments: OpenEditorDocumentState[];
  selection?: EditorSelectionState | undefined;
  pdf: PdfViewportState;
}
