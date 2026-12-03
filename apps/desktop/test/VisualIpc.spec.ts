import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { expect, it, vi } from 'vitest';
import { channels } from '../src/main/ipc/channels';
import { registerVisualIpc } from '../src/main/ipc/visual.ipc';
import { TikzPreviewCompiler } from '../src/main/services/compiler/TikzPreviewCompiler';
import { FileManager } from '../src/main/services/filesystem/FileManager';

const handlers = vi.hoisted(() => new Map<string, (event: unknown, ...args: unknown[]) => unknown>());
vi.mock('electron', () => ({ipcMain: {handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
  handlers.set(channel, handler);
}}}));

it('serves an actual project PNG with its media type and checks the active workspace', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'easy-latex-visual-image-'));
  try {
    const file = 'figures/hình.png';
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kL7sAAAAASUVORK5CYII=';
    await mkdir(path.join(workspace, 'figures'));
    await writeFile(path.join(workspace, file), Buffer.from(png, 'base64'));
    const files = new FileManager();
    await files.setWorkspace(workspace);
    const root = files.getWorkspaceRoot();
    const compiler = new TikzPreviewCompiler({compile: vi.fn(), cancel: vi.fn()}, () => root);
    const frame = {};
    const getWindow = () => ({webContents: {id: 1, mainFrame: frame}} as BrowserWindow);
    registerVisualIpc(files, compiler, getWindow);

    const readImage = handlers.get(channels.visualReadImage)!;
    const readPdf = handlers.get(channels.visualReadPdf)!;
    const event = {sender: {id: 1}, senderFrame: frame};
    await expect(readImage(event, root, file)).resolves.toBe('data:image/png;base64,' + png);
    await expect(readImage(event, root, 'figures/missing.png')).rejects.toThrow();
    await expect(readImage(event, root, 'figures/vector.svg')).rejects.toThrow('Unsupported project image');
    await expect(readImage(event, path.join(root, 'other'), file)).rejects.toThrow('The active project changed');
    await expect(readImage({...event, senderFrame: {}}, root, file)).rejects.toThrow('untrusted frame');

    const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF\n');
    await writeFile(path.join(workspace, 'figures/diagram.pdf'), pdfBytes);
    const readBack = await readPdf(event, root, 'figures/diagram.pdf');
    expect(readBack).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(readBack as Uint8Array)).toEqual(pdfBytes);
    await expect(readPdf(event, root, 'figures/vector.svg')).rejects.toThrow('Unsupported PDF figure');
    await expect(readPdf(event, path.join(root, 'other'), 'figures/diagram.pdf')).rejects.toThrow('The active project changed');
    await expect(readPdf({...event, senderFrame: {}}, root, 'figures/diagram.pdf')).rejects.toThrow('untrusted frame');
  } finally {
    handlers.clear();
    await rm(workspace, {recursive: true, force: true});
  }
});
