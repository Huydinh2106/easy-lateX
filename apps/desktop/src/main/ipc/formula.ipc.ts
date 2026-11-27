import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { ipcMain, type BrowserWindow } from 'electron';
import type { FormulaRecognitionResult } from '@easy-latex/shared-types';
import { FORMULA_IMAGE_BYTES } from '../../formulaRecognition';
import { channels } from './channels';
import { assertTrustedSender } from './validation';

export function registerFormulaIpc(cacheDirectory: string, getWindow: () => BrowserWindow | null): void {
  let worker: Worker | undefined;
  let recognizing = false;

  ipcMain.handle(channels.formulaRecognize, async (event, pixels: unknown): Promise<FormulaRecognitionResult> => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    if (!(pixels instanceof Uint8Array) || pixels.byteLength !== FORMULA_IMAGE_BYTES) throw new Error('Invalid formula image');
    if (recognizing) return {error: 'busy'};

    recognizing = true;
    try {
      if (!worker) {
        const started = new Worker(path.join(__dirname, 'formula-recognition-worker.js'), {workerData: cacheDirectory});
        const reset = () => {if (worker === started) worker = undefined;};
        started.on('error', reset);
        started.once('exit', reset);
        worker = started;
      }
      const active = worker;
      active.ref();
      return await new Promise<FormulaRecognitionResult>((resolve) => {
        const finish = (result: FormulaRecognitionResult) => {
          active.off('message', finish);
          active.off('error', fail);
          active.off('exit', fail);
          active.unref();
          resolve(result);
        };
        const fail = () => {
          if (worker === active) worker = undefined;
          finish({error: 'recognition'});
        };
        active.once('message', finish);
        active.once('error', fail);
        active.once('exit', fail);
        try { active.postMessage(pixels); } catch { fail(); }
      });
    } catch {
      return {error: 'recognition'};
    } finally {
      recognizing = false;
    }
  });
}
