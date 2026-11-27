import { useCallback, useState } from "react";

export type PreviewMode = "pdf" | "ai";

/** Opening a PDF from Compile or SyncTeX also selects the PDF presentation. */
export function usePreviewPanel() {
  const [pdfOpen, setOpen] = useState(true);
  const [previewMode, setMode] = useState<PreviewMode>("ai");
  const setPreviewMode = useCallback((mode: PreviewMode) => {
    setMode(mode);
    setOpen(true);
  }, []);
  const setPdfOpen = useCallback((open: boolean) => {
    if (open) setMode("pdf");
    setOpen(open);
  }, []);
  return { pdfOpen, setPdfOpen, previewMode, setPreviewMode };
}
