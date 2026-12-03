import { ipcMain, type BrowserWindow } from "electron";
import { z } from "zod";
import type { EditorStateService } from "../services/project/EditorStateService";
import { channels } from "./channels";
import { assertTrustedSender } from "./validation";

const openDocumentSchema = z.object({
  path: z.string().min(1).max(1024),
  content: z.string().max(2_000_000),
  dirty: z.boolean(),
  modifiedAt: z.number().finite().optional(),
  cursorLine: z.number().int().positive().optional(),
  cursorColumn: z.number().int().positive().optional()
});

const editorSnapshotSchema = z.object({
  workspacePath: z.string().max(2048).optional(),
  activeDocument: openDocumentSchema.optional(),
  openDocuments: z.array(openDocumentSchema).max(50),
  selection: z.object({
    path: z.string().min(1).max(1024),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    text: z.string().max(100_000),
    sourceMode: z.enum(["code", "visual"]).optional()
  }).optional(),
  pdf: z.object({
    pdfUrl: z.string().max(512).optional(),
    currentPage: z.number().int().positive(),
    pageCount: z.number().int().min(0)
  })
});

export function registerEditorIpc(
  editorState: EditorStateService,
  getWindow: () => BrowserWindow | null
): void {
  ipcMain.handle(channels.editorSyncState, (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const parsed = editorSnapshotSchema.parse(payload);
    editorState.updateSnapshot({
      ...(parsed.workspacePath !== undefined ? { workspacePath: parsed.workspacePath } : {}),
      ...(parsed.activeDocument !== undefined ? { activeDocument: parsed.activeDocument } : {}),
      openDocuments: parsed.openDocuments,
      ...(parsed.selection !== undefined ? { selection: parsed.selection } : {}),
      pdf: parsed.pdf
    });
  });

  editorState.onNavigatePdf((page) => {
    getWindow()?.webContents.send(channels.editorNavigatePdf, { page });
  });
}
