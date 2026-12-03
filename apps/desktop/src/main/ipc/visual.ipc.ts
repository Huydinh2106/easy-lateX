import { open } from 'node:fs/promises';
import { ipcMain, type BrowserWindow } from 'electron';
import { visualImageMime } from '../../visualImages';
import type { FileManager } from '../services/filesystem/FileManager';
import type { TikzPreviewCompiler } from '../services/compiler/TikzPreviewCompiler';
import { channels } from './channels';
import { assertString, assertTrustedSender, parseCompileOptions } from './validation';

export function registerVisualIpc(files: FileManager, tikz: TikzPreviewCompiler, getWindow: () => BrowserWindow | null): void {
  ipcMain.handle(channels.visualReadImage, async (event, workspace: unknown, value: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    if (workspace !== files.getWorkspaceRoot()) throw new Error('The active project changed.');
    const file = assertString(value, 'Image path');
    const mime = visualImageMime(file);
    if (!mime || file.split('/').some(part => part.startsWith('.'))) throw new Error('Unsupported project image.');
    const source = await files.resolveExistingFile(file);
    const image = await open(source, 'r');
    try {
      const info = await image.stat();
      if (info.size > 16 * 1024 * 1024) throw new Error('Image exceeds the preview size limit.');
      return 'data:' + mime + ';base64,' + (await image.readFile()).toString('base64');
    } finally {
      await image.close();
    }
  });
  ipcMain.handle(channels.visualReadPdf, async (event, workspace: unknown, value: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    if (workspace !== files.getWorkspaceRoot()) throw new Error('The active project changed.');
    const file = assertString(value, 'PDF figure path');
    if (!file.toLowerCase().endsWith('.pdf') || file.split('/').some(part => part.startsWith('.'))) {
      throw new Error('Unsupported PDF figure.');
    }
    const source = await files.resolveExistingFile(file);
    const handle = await open(source, 'r');
    try {
      const info = await handle.stat();
      if (info.size > 16 * 1024 * 1024) throw new Error('PDF figure exceeds the preview size limit.');
      return new Uint8Array(await handle.readFile());
    } finally {
      await handle.close();
    }
  });
  ipcMain.handle(channels.visualPreviewTikz, (event, value: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    if (!value || typeof value !== 'object') throw new Error('Invalid TikZ preview request.');
    const input = value as Record<string, unknown>;
    const {engine} = parseCompileOptions(input);
    const source = assertString(input.source, 'TikZ diagram', 100_000);
    if (!engine || !source.startsWith('\\begin{tikzpicture}') || !source.endsWith('\\end{tikzpicture}')) {
      throw new Error('Invalid TikZ preview request.');
    }
    return tikz.preview({
      workspacePath: assertString(input.workspacePath, 'Active project path'),
      preamble: assertString(input.preamble, 'LaTeX preamble', 250_000),
      engine, source
    });
  });
}
