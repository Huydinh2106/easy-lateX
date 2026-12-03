import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArtifactRegistry } from '../src/main/services/compiler/ArtifactRegistry';
import { CompileManager } from '../src/main/services/compiler/CompileManager';
import type { CompilerBackend, CompilerRequest } from '../src/main/services/compiler/CompilerBackend';
import { FileManager } from '../src/main/services/filesystem/FileManager';
import type { SettingsManager } from '../src/main/services/settings/SettingsManager';
import { SyncTeXManager } from '../src/main/services/synctex/SyncTeXManager';
import type { WorkspaceManager } from '../src/main/services/project/ProjectService';

const mapping = (page: number) => `SyncTeX Version:1\nInput:1:/workspace/main.tex\nOutput:pdf\nMagnification:1000\nUnit:1\nX Offset:0\nY Offset:0\nContent:\n{${page}\nh1,5:6578176,13156352:6578176,657817,131563\n}\nPostamble:\n`;

describe('Preview PDF and SyncTeX identity', () => {
  let directory: string, compiler: CompileManager, synctex: SyncTeXManager, artifacts: ArtifactRegistry;
  const build = vi.fn<CompilerBackend['compile']>();
  let result = {success: true, cancelled: false, page: 1, withMapping: true};

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'easy-latex-compile-mapping-'));
    await writeFile(path.join(directory, 'main.tex'), 'source');
    const files = new FileManager(); await files.setWorkspace(directory);
    const workspace = {current: () => ({project: {workspacePath: directory, rootDocument: 'main.tex'}}), requireRootDocument: () => 'main.tex'} as unknown as WorkspaceManager;
    synctex = new SyncTeXManager(workspace, files); artifacts = new ArtifactRegistry();
    result = {success: true, cancelled: false, page: 1, withMapping: true};
    build.mockReset();
    build.mockImplementation(async (request: CompilerRequest) => {
      await mkdir(request.outputDirectory, {recursive: true});
      const pdfPath = path.join(request.outputDirectory, 'main.pdf'), synctexPath = path.join(request.outputDirectory, 'main.synctex.gz');
      await writeFile(pdfPath, `PDF build ${result.page}`);
      await writeFile(synctexPath, gzipSync(mapping(result.page)));
      return {...result, exitCode: result.success ? 0 : 1, duration: 1, log: '', errors: [], warnings: [], pdfPath, ...(result.withMapping ? {synctexPath} : {})};
    });
    compiler = new CompileManager({compile: build, cancel: vi.fn().mockResolvedValue(true)}, workspace, files, {get: () => Promise.resolve('pdflatex')} as unknown as SettingsManager, artifacts, synctex);
  });
  afterEach(async () => { await rm(directory, {recursive: true, force: true}); });

  it('keeps the previous PDF and mapping when a build is cancelled', async () => {
    const first = await compiler.build(); expect(first.pdfUrl).toBeDefined();
    result = {success: false, cancelled: true, page: 8, withMapping: true};
    const failed = await compiler.build(); expect(failed.pdfUrl).toBeUndefined();
    expect(await readFile(artifacts.resolve(first.pdfUrl!)!, 'utf8')).toBe('PDF build 1');
    expect((await synctex.forward({pdfUrl: first.pdfUrl!, file: 'main.tex', line: 5})).page).toBe(1);
  });

  it('publishes a new PDF and mapping from a build with errors', async () => {
    const first = await compiler.build();
    result = {success: false, cancelled: false, page: 8, withMapping: true};
    const next = await compiler.build();
    expect(next.success).toBe(false);
    expect(next.pdfUrl).toBeDefined();
    expect(next.pdfUrl).not.toBe(first.pdfUrl);
    expect(await readFile(artifacts.resolve(next.pdfUrl!)!, 'utf8')).toBe('PDF build 8');
    expect((await synctex.forward({pdfUrl: next.pdfUrl!, file: 'main.tex', line: 5})).page).toBe(8);
    expect((await synctex.forward({pdfUrl: first.pdfUrl!, file: 'main.tex', line: 5})).page).toBe(1);
  });

  it('does not reuse an older mapping when a successful PDF has no SyncTeX output', async () => {
    const first = await compiler.build();
    result = {success: true, cancelled: false, page: 2, withMapping: false};
    const next = await compiler.build(); expect(next.pdfUrl).toBeDefined();
    expect((await synctex.forward({pdfUrl: next.pdfUrl!, file: 'main.tex', line: 5})).available).toBe(false);
    expect((await synctex.forward({pdfUrl: first.pdfUrl!, file: 'main.tex', line: 5})).page).toBe(1);
  });

  it('keeps the previous PDF and emits offlineRequired when a build needs offline downloads', async () => {
    const first = await compiler.build();
    expect(first.pdfUrl).toBeDefined();

    build.mockImplementationOnce(async (request: CompilerRequest) => {
      await mkdir(request.outputDirectory, {recursive: true});
      const pdfPath = path.join(request.outputDirectory, 'main.pdf');
      await writeFile(pdfPath, 'partial broken pdf');
      return {
        success: false,
        cancelled: false,
        exitCode: 1,
        duration: 5,
        log: 'offline',
        pdfPath,
        offlineRequired: true,
        missingPackages: ['vntex'],
        errors: [{severity: 'error', message: 'Internet connection required to download missing LaTeX package(s): vntex.'}],
        warnings: []
      };
    });

    const events: Array<{ phase: string; offlineRequired?: boolean; missingPackages?: string[] }> = [];
    compiler.subscribe((ev) => events.push(ev));

    const offline = await compiler.build();
    expect(offline.success).toBe(false);
    expect(offline.offlineRequired).toBe(true);
    expect(offline.missingPackages).toEqual(['vntex']);
    // Must not register or overwrite preview with a broken PDF when offlineRequired is true.
    expect(offline.pdfUrl).toBeUndefined();
    expect(await readFile(artifacts.resolve(first.pdfUrl!)!, 'utf8')).toBe('PDF build 1');
    expect(events.at(-1)).toMatchObject({ phase: 'failed', offlineRequired: true, missingPackages: ['vntex'] });
  });
});
