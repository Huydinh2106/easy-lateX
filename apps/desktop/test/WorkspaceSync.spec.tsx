// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, CompileEvent, CompileResult, DesktopApi, FileChangeEvent, OpenProjectResult, SyncTeXResult } from '@easy-latex/shared-types';
import { AUTO_COMPILE_DELAY_MS, AUTO_SAVE_DELAY_MS, useWorkspaceController } from '../src/renderer/hooks/useWorkspaceController';

const firstUrl = 'easy-latex://pdf/11111111-1111-4111-8111-111111111111';
const secondUrl = 'easy-latex://pdf/22222222-2222-4222-8222-222222222222';
const project = (name: string): OpenProjectResult => ({project: {name, workspacePath: `/${name}`, rootDocument: 'main.tex'}, rootCandidates: ['main.tex']});
const compiled = (pdfUrl = firstUrl): CompileResult => ({success: true, cancelled: false, pdfUrl, errors: [], warnings: [], duration: 1, engine: 'pdflatex', rootDocument: 'main.tex', log: ''});
const deferred = <T,>() => {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(finish => { resolve = finish; });
  return {promise, resolve};
};
const settings: AppSettings = {compilerEngine: 'pdflatex', autoCompile: false, projectsDirectory: '/', explorerWidth: 232, pdfWidth: 520, problemsHeight: 220, recentProjects: [], collaborationApiUrl: ''};
let fileChangeListener: ((event: FileChangeEvent) => void) | null = null;
const api = {
  project: {current: vi.fn(), recent: vi.fn(), openRecent: vi.fn()},
  file: {list: vi.fn(), read: vi.fn(), write: vi.fn(), onChanged: vi.fn()},
  settings: {all: vi.fn(), set: vi.fn()}, git: {status: vi.fn()},
  compiler: {build: vi.fn<DesktopApi['compiler']['build']>(), cached: vi.fn<DesktopApi['compiler']['cached']>(), cancel: vi.fn(), onEvent: vi.fn()},
  synctex: {forward: vi.fn<DesktopApi['synctex']['forward']>(), inverse: vi.fn<DesktopApi['synctex']['inverse']>()},
};

beforeEach(() => {
  vi.resetAllMocks();
  fileChangeListener = null;
  api.project.current.mockResolvedValue(project('a')); api.project.recent.mockResolvedValue([]);
  api.project.openRecent.mockResolvedValue(project('b'));
  api.file.list.mockResolvedValue([{path: 'main.tex', name: 'main.tex', parentPath: '', kind: 'file'}]);
  api.file.read.mockResolvedValue({path: 'main.tex', content: 'source', modifiedAt: 1, size: 6});
  api.file.write.mockImplementation(({path, content}: {path: string; content: string}) => Promise.resolve({path, modifiedAt: Date.now(), size: content.length}));
  api.file.onChanged.mockImplementation((cb: (event: FileChangeEvent) => void) => {
    fileChangeListener = cb;
    return () => { fileChangeListener = null; };
  });
  api.compiler.onEvent.mockReturnValue(() => {});
  api.settings.all.mockResolvedValue({...settings});
  api.settings.set.mockImplementation((key: keyof AppSettings, value: AppSettings[keyof AppSettings]) => Promise.resolve({...settings, [key]: value}));
  api.git.status.mockResolvedValue({available: true, isRepository: false});
  api.compiler.cancel.mockResolvedValue(true); api.compiler.build.mockResolvedValue(compiled()); api.compiler.cached.mockResolvedValue(null);
  api.synctex.forward.mockResolvedValue({available: true, page: 2, x: 100, y: 190});
  window.desktop = api as unknown as DesktopApi;
});
afterEach(() => { vi.useRealTimers(); cleanup(); });
const start = async () => {
  const view = renderHook(() => useWorkspaceController());
  await waitFor(() => expect(view.result.current.activeFile?.path).toBe('main.tex'));
  return view;
};

describe('Local PDF navigation identity', () => {
  it('opens PDF when compiling from AI mode, before the build finishes', async () => {
    const view = await start(), pending = deferred<CompileResult>();
    api.compiler.build.mockReturnValueOnce(pending.promise);
    expect(view.result.current.previewMode).toBe('ai');
    expect(view.result.current.pdfOpen).toBe(true);
    let building: Promise<void> = Promise.resolve();
    act(() => { building = view.result.current.compile(); });
    await waitFor(() => expect(api.compiler.build).toHaveBeenCalledOnce());
    expect(view.result.current.previewMode).toBe('pdf');
    expect(view.result.current.pdfOpen).toBe(true);
    await act(async () => { pending.resolve(compiled()); await building; });
  });

  it('selects PDF when navigating from an included source with AI chat selected', async () => {
    const view = await start();
    await act(() => view.result.current.compile());
    act(() => view.result.current.setPreviewMode('ai'));
    await act(() => view.result.current.syncToPdf(5, 9, 'chapters/intro.tex'));
    expect(api.synctex.forward).toHaveBeenCalledExactlyOnceWith({file: 'chapters/intro.tex', line: 5, column: 9, pdfUrl: firstUrl});
    expect(view.result.current.previewMode).toBe('pdf');
    expect(view.result.current.pdfJumpTarget).toMatchObject({page: 2, x: 100, y: 190});
  });

  it('does not use a previous project mapping before the current project has a PDF', async () => {
    const view = await start();
    await act(() => view.result.current.syncToPdf(5));
    expect(api.synctex.forward).not.toHaveBeenCalled();
    expect(view.result.current.error).toContain('Compile the document');
  });

  it('ignores a compilation that completes after switching between projects with main.tex', async () => {
    const view = await start(), pending = deferred<CompileResult>();
    api.compiler.build.mockReturnValueOnce(pending.promise);
    let building: Promise<void> = Promise.resolve();
    act(() => { building = view.result.current.compile(); });
    await waitFor(() => expect(api.compiler.build).toHaveBeenCalledOnce());
    await act(() => view.result.current.openRecentProject('/b'));
    await act(async () => { pending.resolve(compiled()); await building; });
    expect(view.result.current.projectResult?.project.workspacePath).toBe('/b');
    expect(view.result.current.previewMode).toBe('ai');
    expect(view.result.current.pdfOpen).toBe(true);
    expect(view.result.current.compileResult).toBeNull(); expect(view.result.current.pdfJumpTarget).toBeNull();
  });

  it('ignores a late navigation reply after a new PDF replaces the displayed artifact', async () => {
    const view = await start(); await act(() => view.result.current.compile());
    const pending = deferred<SyncTeXResult>(); api.synctex.forward.mockReturnValueOnce(pending.promise);
    let navigation: Promise<void> = Promise.resolve();
    act(() => { navigation = view.result.current.syncToPdf(5); });
    await waitFor(() => expect(api.synctex.forward).toHaveBeenCalledWith({file: 'main.tex', line: 5, pdfUrl: firstUrl}));
    api.compiler.build.mockResolvedValueOnce(compiled(secondUrl));
    await act(() => view.result.current.compile());
    await act(async () => { pending.resolve({available: true, page: 9, x: 10, y: 20}); await navigation; });
    expect(view.result.current.compileResult?.pdfUrl).toBe(secondUrl); expect(view.result.current.pdfJumpTarget).toBeNull();
  });

  it('ignores a late navigation reply after switching projects', async () => {
    const view = await start(); await act(() => view.result.current.compile());
    const pending = deferred<SyncTeXResult>(); api.synctex.forward.mockReturnValueOnce(pending.promise);
    let navigation: Promise<void> = Promise.resolve();
    act(() => { navigation = view.result.current.syncToPdf(5); });
    await act(() => view.result.current.openRecentProject('/b'));
    await act(async () => { pending.resolve({available: true, page: 9, x: 10, y: 20}); await navigation; });
    expect(view.result.current.pdfJumpTarget).toBeNull(); expect(view.result.current.compileResult).toBeNull();
  });

  it('uses the preserved PDF identity after a failed recompile', async () => {
    const view = await start(); await act(() => view.result.current.compile());
    const failed = {...compiled(), success: false}; delete failed.pdfUrl;
    api.compiler.build.mockResolvedValueOnce(failed);
    await act(() => view.result.current.compile());
    await act(() => view.result.current.syncToPdf(5));
    expect(view.result.current.pdfStale).toBe(true);
    expect(api.synctex.forward).toHaveBeenCalledWith({file: 'main.tex', line: 5, pdfUrl: firstUrl});
    expect(view.result.current.pdfJumpTarget).toMatchObject({page: 2, x: 100, y: 190});
  });

  it('opens a newly generated PDF alongside its compilation errors', async () => {
    const view = await start();
    const errors = [{severity: 'error' as const, message: 'BibTeX: Illegal, another \\bibstyle command'}];
    api.compiler.build.mockResolvedValueOnce({...compiled(), success: false, errors});
    await act(() => view.result.current.compile());
    expect(view.result.current.compileResult?.pdfUrl).toBe(firstUrl);
    expect(view.result.current.pdfStale).toBe(false);
    expect(view.result.current.problemsOpen).toBe(true);
    expect(view.result.current.diagnostics).toEqual(errors);
  });

  it('includes the displayed PDF identity in inverse navigation too', async () => {
    const view = await start(); await act(() => view.result.current.compile());
    api.synctex.inverse.mockResolvedValueOnce({available: true, file: 'main.tex', line: 7});
    await act(() => view.result.current.syncFromPdf({page: 2, x: 100, y: 190}));
    expect(api.synctex.inverse).toHaveBeenCalledWith({page: 2, x: 100, y: 190, pdfUrl: firstUrl});
    expect(view.result.current.jumpTarget).toMatchObject({path: 'main.tex', line: 7});
  });

  it('restores a cached PDF and switches to PDF preview when opening a previously compiled project', async () => {
    api.compiler.cached.mockResolvedValueOnce({
      ...compiled(firstUrl),
      compiledAt: 123456,
      stale: true,
      hasCover: true
    });
    const view = await start();
    await waitFor(() => expect(view.result.current.compileResult?.pdfUrl).toBe(firstUrl));
    expect(view.result.current.previewMode).toBe('pdf');
    expect(view.result.current.pdfOpen).toBe(true);
    expect(view.result.current.pdfStale).toBe(true);
    expect(api.compiler.build).not.toHaveBeenCalled();
  });
});

describe('Auto Save', () => {
  const advance = async (ms: number) => {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  };

  it('writes only the latest edit after one idle second without Auto Compile or a main document', async () => {
    api.project.current.mockResolvedValue({...project('a'), project: {...project('a').project, rootDocument: null}});
    const view = await start();
    vi.useFakeTimers();
    act(() => view.result.current.changeContent('first'));
    await advance(800);
    act(() => view.result.current.changeContent('latest'));
    await advance(999);
    expect(api.file.write).not.toHaveBeenCalled();
    await advance(1);
    expect(api.file.write).toHaveBeenCalledExactlyOnceWith({path: 'main.tex', content: 'latest', expectedModifiedAt: 1});
    expect(view.result.current.saveState).toBe('saved');
    expect(api.compiler.build).not.toHaveBeenCalled();
  });

  it('serializes edits made during a slow write using the updated disk timestamp', async () => {
    const view = await start();
    const pending = deferred<{path: string; modifiedAt: number; size: number}>();
    api.file.write.mockReturnValueOnce(pending.promise);
    vi.useFakeTimers();
    act(() => view.result.current.changeContent('first'));
    await advance(AUTO_SAVE_DELAY_MS);
    act(() => view.result.current.changeContent('second'));
    await advance(AUTO_SAVE_DELAY_MS);
    expect(api.file.write).toHaveBeenCalledOnce();
    await act(async () => {
      pending.resolve({path: 'main.tex', modifiedAt: 20, size: 5});
      await pending.promise;
    });
    expect(api.file.write).toHaveBeenCalledTimes(2);
    expect(api.file.write).toHaveBeenLastCalledWith({path: 'main.tex', content: 'second', expectedModifiedAt: 20});
    expect(view.result.current.saveState).toBe('saved');
  });

  it('flushes on file switch and cancels pending work on unmount', async () => {
    const view = await start();
    vi.useFakeTimers();
    act(() => view.result.current.changeContent('first'));
    api.file.read.mockResolvedValueOnce({path: 'next.tex', content: '', modifiedAt: 2, size: 0});
    await act(async () => { await view.result.current.openFile('next.tex'); });
    expect(api.file.write).toHaveBeenCalledExactlyOnceWith({path: 'main.tex', content: 'first', expectedModifiedAt: 1});
    act(() => view.result.current.changeContent('second'));
    view.unmount();
    await advance(AUTO_SAVE_DELAY_MS);
    expect(api.file.write).toHaveBeenCalledOnce();
  });

  it('pauses on an external change and resumes after Keep Mine', async () => {
    const view = await start();
    vi.useFakeTimers();
    act(() => view.result.current.changeContent('mine'));
    api.file.read.mockResolvedValueOnce({path: 'main.tex', content: 'disk', modifiedAt: 2, size: 4});
    await act(async () => {
      fileChangeListener?.({kind: 'changed', path: 'main.tex', source: 'external'});
      await Promise.resolve();
    });
    await advance(AUTO_SAVE_DELAY_MS);
    expect(view.result.current.saveState).toBe('conflict');
    expect(api.file.write).not.toHaveBeenCalled();
    act(() => view.result.current.resolveFileConflict('keep-mine'));
    await advance(AUTO_SAVE_DELAY_MS);
    expect(api.file.write).toHaveBeenCalledExactlyOnceWith({path: 'main.tex', content: 'mine', expectedModifiedAt: 2});
  });
});

describe('Auto Compile lifecycle', () => {
  it('does not invalidate the preview or compile again on unchanged editor and disk notifications', async () => {
    api.settings.all.mockResolvedValue({...settings, autoCompile: true});
    api.compiler.cached.mockResolvedValueOnce({...compiled(), compiledAt: 100, stale: false, hasCover: true});
    const view = await start();
    await waitFor(() => expect(view.result.current.compileResult?.pdfUrl).toBe(firstUrl));
    vi.useFakeTimers();
    act(() => view.result.current.changeContent('source'));
    api.file.read.mockResolvedValue({path: 'main.tex', content: 'source', modifiedAt: 2, size: 6});
    await act(async () => {
      fileChangeListener?.({kind: 'changed', path: 'main.tex', source: 'editor'});
      await vi.advanceTimersByTimeAsync(AUTO_COMPILE_DELAY_MS * 2);
      fileChangeListener?.({kind: 'rescan', source: 'external'});
      await vi.advanceTimersByTimeAsync(AUTO_COMPILE_DELAY_MS * 2);
    });
    expect(view.result.current.pdfStale).toBe(false);
    expect(view.result.current.activeFile?.modifiedAt).toBe(2);
    expect(api.compiler.build).not.toHaveBeenCalled();
    expect(api.file.write).not.toHaveBeenCalled();

    api.file.read.mockResolvedValue({path: 'main.tex', content: 'actual edit', modifiedAt: 3, size: 11});
    await act(async () => {
      fileChangeListener?.({kind: 'changed', path: 'main.tex', source: 'external'});
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(view.result.current.pdfStale).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTO_COMPILE_DELAY_MS); });
    expect(api.compiler.build).toHaveBeenCalledOnce();
    expect(view.result.current.pdfStale).toBe(false);
  });

  it('detects a real edit in another file in a batch that also contains a save echo', async () => {
    const intro = {kind: 'file', path: 'chapter.tex', size: 7, modifiedAt: 1};
    api.file.list.mockResolvedValue([{kind: 'file', path: 'main.tex'}, intro]);
    const view = await start();
    await act(() => view.result.current.compile());
    api.file.list.mockResolvedValue([{kind: 'file', path: 'main.tex'}, {...intro, modifiedAt: 2}]);
    await act(async () => {
      fileChangeListener?.({kind: 'rescan', source: 'external', changes: [
        {kind: 'changed', path: 'main.tex'}, {kind: 'changed', path: 'chapter.tex'}
      ]});
      await Promise.resolve();
    });
    expect(view.result.current.pdfStale).toBe(true);
  });

  it('persists autoCompile, compiles immediately when enabled on an uncompiled project, and debounces edits', async () => {
    const view = await start();
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});

    await act(async () => {
      await view.result.current.setAutoCompile(true);
    });
    expect(api.settings.set).toHaveBeenCalledWith('autoCompile', true);
    expect(view.result.current.settings.autoCompile).toBe(true);

    // Turning Auto Compile On schedules an immediate automatic compile without yanking away from AI mode
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.compiler.build).toHaveBeenCalledTimes(1);
    expect(view.result.current.previewMode).toBe('ai');
    expect(view.result.current.compileResult?.pdfUrl).toBe(firstUrl);

    // Rapid edits coalesce into a single debounced auto-compile
    act(() => {
      view.result.current.changeContent('edit 1');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUTO_COMPILE_DELAY_MS - 100);
    });
    expect(api.compiler.build).toHaveBeenCalledTimes(1);

    act(() => {
      view.result.current.changeContent('edit 2');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUTO_COMPILE_DELAY_MS - 100);
    });
    expect(api.compiler.build).toHaveBeenCalledTimes(1);

    api.compiler.build.mockResolvedValueOnce(compiled(secondUrl));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(api.file.write).toHaveBeenCalledWith(expect.objectContaining({path: 'main.tex', content: 'edit 2'}));
    expect(api.file.write).toHaveBeenCalledTimes(2);
    expect(api.compiler.build).toHaveBeenCalledTimes(2);
    expect(view.result.current.compileResult?.pdfUrl).toBe(secondUrl);
  });

  it('cancels pending auto-compile when turned off and compiles immediately on explicit save when on', async () => {
    api.settings.all.mockResolvedValue({...settings, autoCompile: true});
    api.compiler.cached.mockResolvedValueOnce({...compiled(firstUrl), compiledAt: 100, stale: false, hasCover: true});
    const view = await start();
    await waitFor(() => expect(view.result.current.compileResult?.pdfUrl).toBe(firstUrl));
    expect(api.compiler.build).not.toHaveBeenCalled();

    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    act(() => {
      view.result.current.changeContent('draft edit');
    });
    await act(async () => {
      await view.result.current.setAutoCompile(false);
      await vi.advanceTimersByTimeAsync(AUTO_COMPILE_DELAY_MS * 2);
    });
    expect(api.compiler.build).not.toHaveBeenCalled();

    // Re-enable Auto Compile -> dirty edit triggers immediate compile, then explicit save compiles immediately
    await act(async () => {
      await view.result.current.setAutoCompile(true);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.compiler.build).toHaveBeenCalledTimes(1);

    act(() => {
      view.result.current.changeContent('saved immediately');
    });
    await act(async () => {
      await view.result.current.save({triggerAutoCompile: true});
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.compiler.build).toHaveBeenCalledTimes(2);
  });

  it('queues one follow-up auto-compile if edits happen during an active build and skips after cancel', async () => {
    api.settings.all.mockResolvedValue({...settings, autoCompile: true});
    api.compiler.cached.mockResolvedValueOnce({...compiled(firstUrl), compiledAt: 100, stale: false, hasCover: true});
    const view = await start();
    await waitFor(() => expect(view.result.current.compileResult?.pdfUrl).toBe(firstUrl));

    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const firstBuild = deferred<CompileResult>();
    api.compiler.build.mockReturnValueOnce(firstBuild.promise);

    act(() => { view.result.current.changeContent('v1'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTO_COMPILE_DELAY_MS); });
    expect(api.compiler.build).toHaveBeenCalledTimes(1);

    // Edit while build 1 is running
    act(() => { view.result.current.changeContent('v2'); });
    await act(async () => {
      firstBuild.resolve(compiled(firstUrl));
      await Promise.resolve();
    });
    expect(api.compiler.build).toHaveBeenCalledTimes(1);

    api.compiler.build.mockResolvedValueOnce(compiled(secondUrl));
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTO_COMPILE_DELAY_MS); });
    expect(api.compiler.build).toHaveBeenCalledTimes(2);

    // Cancelled build must not re-schedule auto-compile
    const cancelledBuild = deferred<CompileResult>();
    api.compiler.build.mockReturnValueOnce(cancelledBuild.promise);
    act(() => { view.result.current.changeContent('v3'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTO_COMPILE_DELAY_MS); });
    expect(api.compiler.build).toHaveBeenCalledTimes(3);

    act(() => { view.result.current.changeContent('v4'); });
    await act(async () => {
      await view.result.current.cancelCompile();
      cancelledBuild.resolve({...compiled(secondUrl), success: false, cancelled: true});
      await vi.advanceTimersByTimeAsync(AUTO_COMPILE_DELAY_MS * 2);
    });
    expect(api.compiler.build).toHaveBeenCalledTimes(3);
  });

  it('auto-compiles on external file edits but ignores agent-sourced file watcher echoes', async () => {
    api.settings.all.mockResolvedValue({...settings, autoCompile: true});
    api.compiler.cached.mockResolvedValueOnce({...compiled(firstUrl), compiledAt: 100, stale: false, hasCover: true});
    const view = await start();
    await waitFor(() => expect(view.result.current.compileResult?.pdfUrl).toBe(firstUrl));

    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    // Agent file change should not trigger redundant renderer auto-compile
    await act(async () => {
      fileChangeListener?.({kind: 'changed', path: 'chapters/intro.tex', source: 'agent'});
      await vi.advanceTimersByTimeAsync(AUTO_COMPILE_DELAY_MS * 2);
    });
    expect(api.compiler.build).not.toHaveBeenCalled();

    // External change to another LaTeX file triggers debounced auto-compile
    await act(async () => {
      fileChangeListener?.({kind: 'changed', path: 'chapters/intro.tex', source: 'external'});
      await vi.advanceTimersByTimeAsync(AUTO_COMPILE_DELAY_MS);
    });
    expect(api.compiler.build).toHaveBeenCalledTimes(1);
  });

  it('shows an offline connection alert and preserves the previous PDF when missing packages need internet access', async () => {
    const view = await start();
    await act(() => view.result.current.compile());
    expect(view.result.current.compileResult?.pdfUrl).toBe(firstUrl);

    const offlineResult: CompileResult = {
      success: false,
      cancelled: false,
      offlineRequired: true,
      missingPackages: ['vntex'],
      errors: [{ severity: 'error', message: 'Internet connection required to download missing LaTeX package(s): vntex.' }],
      warnings: [],
      duration: 25,
      engine: 'pdflatex',
      rootDocument: 'main.tex',
      log: ''
    };
    api.compiler.build.mockResolvedValueOnce(offlineResult);
    await act(() => view.result.current.compile());

    expect(view.result.current.compileResult?.pdfUrl).toBe(firstUrl);
    expect(view.result.current.pdfStale).toBe(true);
    expect(view.result.current.error).toContain('Internet connection required');
    expect(view.result.current.problemsOpen).toBe(true);
  });

  it('transitions compileEvent out of running when build resolves before a trailing failed IPC event arrives', async () => {
    let compileEventListener: ((event: CompileEvent) => void) | undefined;
    api.compiler.onEvent.mockImplementation((listener: (event: CompileEvent) => void) => {
      compileEventListener = listener;
      return () => undefined;
    });
    const view = await start();
    const pending = deferred<CompileResult>();
    api.compiler.build.mockReturnValueOnce(pending.promise);

    let compilePromise!: Promise<void>;
    await act(async () => {
      compilePromise = view.result.current.compile();
      await Promise.resolve();
      compileEventListener?.({ phase: 'running', message: 'Compiling with pdflatex…' });
    });
    expect(view.result.current.compileEvent.phase).toBe('running');

    await act(async () => {
      pending.resolve({
        success: false,
        cancelled: false,
        errors: [{ severity: 'error', message: 'Compilation failed (exit code 12). See the technical log for details.' }],
        warnings: [],
        duration: 80,
        engine: 'pdflatex',
        rootDocument: 'main.tex',
        log: ''
      });
      await compilePromise;
    });

    expect(view.result.current.compileEvent.phase).toBe('failed');
  });
});
