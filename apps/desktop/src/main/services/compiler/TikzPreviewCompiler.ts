import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DesktopApi } from '@easy-latex/shared-types';
import { isTikzPageOverlay } from '../../../visualImages';
import type { CompilerBackend } from './CompilerBackend';

type PreviewInput = Parameters<DesktopApi['visual']['previewTikz']>[0];

function previewDocument({preamble, source}: PreviewInput): string {
  // Page-relative drawings need a physical page so TikZ can resolve its anchors.
  const overlay = isTikzPageOverlay(source);
  const crop = ['\\usepackage[active,tightpage]{preview}', '\\setlength{\\PreviewBorder}{4pt}', '\\PreviewEnvironment{tikzpicture}'];
  return [
    preamble, '\\usepackage{tikz}', ...(overlay ? [] : crop), '\\begin{document}',
    '\\pagestyle{empty}', overlay ? '\\noindent\\null' : '', source, '\\end{document}', ''
  ].join('\n');
}

export class TikzPreviewCompiler {
  private queue: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private closed = false;

  constructor(private readonly compiler: CompilerBackend, private readonly currentWorkspace: () => string) {}

  preview(input: PreviewInput): Promise<Uint8Array> {
    if (this.queued >= 12) return Promise.reject(new Error('Too many diagrams are waiting to be previewed.'));
    this.queued++;
    const result = this.queue.then(() => this.compile(input)).finally(() => {this.queued--;});
    this.queue = result.catch(() => undefined);
    return result;
  }

  close(): Promise<boolean> {
    this.closed = true;
    return this.compiler.cancel();
  }

  private async compile(input: PreviewInput): Promise<Uint8Array> {
    if (this.closed || input.workspacePath !== this.currentWorkspace()) throw new Error('The active project changed.');
    const outputDirectory = await mkdtemp(path.join(tmpdir(), 'easy-latex-tikz-'));
    const filename = 'visual-tikz.tex';
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const targetFile = path.join(outputDirectory, filename);
      await writeFile(targetFile, previewDocument(input), { encoding: 'utf8', flag: 'wx' });
      timeout = setTimeout(() => void this.compiler.cancel().catch(() => undefined), 45_000);
      const result = await this.compiler.compile({
        workspacePath: input.workspacePath,
        outputDirectory,
        rootDocument: targetFile,
        engine: input.engine,
        onOutput: () => undefined
      });
      if (!result.success || !result.pdfPath) throw new Error('TikZ preview could not be compiled.');
      if ((await stat(result.pdfPath)).size > 8 * 1024 * 1024) throw new Error('TikZ preview exceeds the size limit.');
      return new Uint8Array(await readFile(result.pdfPath));
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      await rm(outputDirectory, { recursive: true, force: true });
    }
  }
}
