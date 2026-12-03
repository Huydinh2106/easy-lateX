import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CompileManager } from "../../../main/services/compiler/CompileManager";
import type { EditorStateService } from "../../../main/services/project/EditorStateService";
import type { SyncTeXManager } from "../../../main/services/synctex/SyncTeXManager";

function jsonResult(data: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {})
  };
}

export function registerPdfMcpTools(
  server: McpServer,
  deps: {
    editorState: EditorStateService;
    compiler: CompileManager;
    synctex?: SyncTeXManager | undefined;
  }
): void {
  server.registerTool(
    "get_current_pdf_page",
    {
      title: "Get Current PDF Page",
      description: "Returns the page number currently displayed in the Easy LaTeX PDF preview panel."
    },
    () => {
      const pdf = deps.editorState.getSnapshot().pdf;
      return jsonResult({
        hasPdf: Boolean(pdf.pdfUrl),
        currentPage: pdf.currentPage,
        pageCount: pdf.pageCount
      });
    }
  );

  server.registerTool(
    "get_pdf_page_count",
    {
      title: "Get PDF Page Count",
      description: "Returns the total page count of the currently rendered PDF preview."
    },
    () => {
      const pdf = deps.editorState.getSnapshot().pdf;
      return jsonResult({
        hasPdf: Boolean(pdf.pdfUrl),
        pageCount: pdf.pageCount
      });
    }
  );

  server.registerTool(
    "get_pdf_page",
    {
      title: "Get PDF Page Info",
      description: "Returns metadata and SyncTeX source location estimate (when available) for a specific 1-based PDF page.",
      inputSchema: {
        page: z.number().int().positive().describe("1-based PDF page number.")
      }
    },
    async ({ page }) => {
      const pdf = deps.editorState.getSnapshot().pdf;
      const last = deps.compiler.getLastResult();
      if (!pdf.pdfUrl && !last?.pdfUrl) {
        return jsonResult({ error: "No compiled PDF is available yet." }, true);
      }
      if (pdf.pageCount > 0 && page > pdf.pageCount) {
        return jsonResult({ error: `Requested page ${page} exceeds total page count (${pdf.pageCount}).` }, true);
      }
      const pdfUrl = pdf.pdfUrl ?? last?.pdfUrl;
      const inverse = pdfUrl && deps.synctex
        ? await deps.synctex.inverse({ pdfUrl, page, x: 72, y: 72 }).catch(() => null)
        : null;

      return jsonResult({
        page,
        pageCount: pdf.pageCount,
        isCurrentPage: page === pdf.currentPage,
        ...(inverse?.available && inverse.file
          ? { sourceLocation: { file: inverse.file, line: inverse.line } }
          : {})
      });
    }
  );

  server.registerTool(
    "navigate_pdf",
    {
      title: "Navigate PDF Preview",
      description: "Scrolls the Easy LaTeX PDF preview pane to the specified 1-based page number.",
      inputSchema: {
        page: z.number().int().positive().describe("1-based PDF page number to display.")
      }
    },
    ({ page }) => {
      const outcome = deps.editorState.navigatePdf(page);
      return jsonResult(outcome);
    }
  );
}
