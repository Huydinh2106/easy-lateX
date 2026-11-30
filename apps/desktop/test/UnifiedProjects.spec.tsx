// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountState, CompileEvent, FileEntry, LatexEngine, OpenProjectResult, RecentProject } from '@easy-latex/shared-types';

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const workspace = vi.hoisted(() => ({
  projectResult: null as OpenProjectResult | null,
  recentProjects: [] as RecentProject[],
  settings: {
    projectsDirectory: '/local/projects',
    compilerEngine: 'pdflatex' as LatexEngine,
    explorerWidth: 232,
    pdfWidth: 520,
    problemsHeight: 220
  },
  error: null as string | null,
  activeFile: null,
  files: [] as FileEntry[],
  content: '',
  saveState: 'saved' as const,
  compileEvent: { phase: 'idle', message: 'Ready to compile' } as CompileEvent,
  compileResult: null,
  diagnostics: [],
  pdfOpen: true,
  previewMode: 'ai' as const,
  pdfStale: false,
  problemsOpen: false,
  jumpTarget: null,
  pdfJumpTarget: null,
  setPreviewMode: vi.fn(),
  setPdfOpen: vi.fn(),
  setPdfJumpTarget: vi.fn(),
  setProblemsOpen: vi.fn(),
  setProjectCoverUrl: vi.fn(),
  clearError: vi.fn(),
  createProject: vi.fn(),
  chooseProjectsDirectory: vi.fn(),
  openProject: vi.fn(),
  openRecentProject: vi.fn(),
  forgetRecentProject: vi.fn(),
  openFile: vi.fn(),
  createFile: vi.fn(),
  createDirectory: vi.fn(),
  movePath: vi.fn(),
  removePath: vi.fn(),
  importFiles: vi.fn(),
  importFolder: vi.fn(),
  importDropped: vi.fn(),
  save: vi.fn(),
  changeContent: vi.fn(),
  compile: vi.fn(),
  cancelCompile: vi.fn(),
  setRoot: vi.fn(),
  setEngine: vi.fn(),
  resizePanel: vi.fn(),
  selectDiagnostic: vi.fn(),
  syncToPdf: vi.fn(),
  syncFromPdf: vi.fn(),
  showProjects: vi.fn()
}));

const renderPdfCoverMock = vi.hoisted(() => vi.fn().mockResolvedValue(null));
vi.mock('../src/renderer/hooks/useWorkspaceController', () => ({ useWorkspaceController: () => workspace }));
vi.mock('../src/renderer/features/pdf/renderPdfCover', () => ({ renderPdfCover: renderPdfCoverMock }));
import { App } from '../src/renderer/App';

const anonymous: AccountState = { configured: true, googleEnabled: false, account: null, recovery: false };
const signedIn: AccountState = { ...anonymous, account: { id: 'alice', displayName: 'Alice', email: 'alice@example.test' } };
const auth = { state: vi.fn(), signIn: vi.fn(), cancel: vi.fn(), signOut: vi.fn() };
const projectApi = { cachedPdfForCover: vi.fn(), saveCover: vi.fn() };
const aiApi = {
  status: vi.fn(),
  listSessions: vi.fn(),
  getSession: vi.fn(),
  createSession: vi.fn(),
  deleteSession: vi.fn(),
  sendMessage: vi.fn(),
  cancelRun: vi.fn(),
  onEvent: vi.fn()
};

beforeEach(() => {
  window.localStorage.clear();
  workspace.projectResult = null;
  workspace.files = [];
  workspace.compileEvent = { phase: 'idle', message: 'Ready to compile' };
  workspace.settings.compilerEngine = 'pdflatex';
  workspace.recentProjects = [
    {
      name: 'Local paper',
      workspacePath: '/local/paper',
      available: true,
      coverUrl: 'easy-latex://cover/0123456789abcdef0123456789abcdef?v=100',
      hasCachedPdf: true
    },
    {
      name: 'Draft notes',
      workspacePath: '/local/notes',
      available: true
    }
  ];
  vi.resetAllMocks();
  auth.state.mockResolvedValue(anonymous);
  auth.signIn.mockResolvedValue(signedIn);
  auth.cancel.mockResolvedValue(undefined);
  auth.signOut.mockResolvedValue(undefined);
  projectApi.cachedPdfForCover.mockResolvedValue(null);
  projectApi.saveCover.mockResolvedValue(null);
  aiApi.status.mockResolvedValue({ available: false, configuredProviders: [], quota: null });
  aiApi.listSessions.mockResolvedValue([]);
  aiApi.onEvent.mockReturnValue(() => {});
  renderPdfCoverMock.mockResolvedValue(null);
  workspace.openRecentProject.mockResolvedValue(true);
  workspace.save.mockResolvedValue(true);
  workspace.createProject.mockResolvedValue(true);
  workspace.showProjects.mockResolvedValue(undefined);
  Object.defineProperty(window, 'desktop', { value: { auth, project: projectApi, ai: aiApi }, configurable: true });
});

afterEach(cleanup);

describe('Local projects dashboard and covers', () => {
  it('renders PDF cover thumbnails without per-card Collaborate buttons and creates local projects directly', async () => {
    render(<App />);
    await waitFor(() => expect(auth.state).toHaveBeenCalled());

    expect(screen.queryByRole('button', { name: /Collaborate on/ })).not.toBeInTheDocument();
    const coverImg = document.querySelector<HTMLImageElement>('img.dashboard-project-cover-image');
    expect(coverImg).toBeInTheDocument();
    expect(coverImg?.getAttribute('src')).toBe('easy-latex://cover/0123456789abcdef0123456789abcdef?v=100');

    fireEvent.click(screen.getByRole('button', { name: /Local paper.*On this device$/ }));
    expect(workspace.openRecentProject).toHaveBeenCalledWith('/local/paper');

    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    expect(screen.getByText('Save new projects to')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('My research paper'), { target: { value: 'Thesis' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    await waitFor(() => expect(workspace.createProject).toHaveBeenCalledWith('Thesis'));
    expect(screen.queryByRole('dialog', { name: 'Sign in' })).not.toBeInTheDocument();
  });

  it('keeps account sign-in menu available without migration or collaboration options', async () => {
    auth.state.mockResolvedValue(signedIn);
    render(<App />);
    await screen.findByTitle('Account menu');
    fireEvent.click(screen.getByTitle('Account menu'));
    const menu = within(screen.getByRole('menu', { name: 'Account menu' }));
    expect(menu.getByText('alice@example.test')).toBeInTheDocument();
    expect(menu.getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('keeps only the single Collaborate button in the workspace toolbar as a coming-soon placeholder', async () => {
    workspace.projectResult = {
      project: { name: 'Local paper', workspacePath: '/local/paper', rootDocument: 'main.tex' },
      rootCandidates: ['main.tex']
    };
    render(<App />);
    const button = await screen.findByRole('button', { name: 'Collaborate' });
    fireEvent.click(button);
    expect(await screen.findByText('Collaboration is coming soon.')).toBeInTheDocument();
  });

  it('sets a nested LaTeX file as the main document from the project tree', async () => {
    const project = { name: 'Local paper', workspacePath: '/local/paper', rootDocument: 'main.tex' };
    workspace.projectResult = { project, rootCandidates: ['main.tex'] };
    workspace.files = [
      { path: 'main.tex', name: 'main.tex', parentPath: '', kind: 'file' },
      { path: 'chapters', name: 'chapters', parentPath: '', kind: 'directory' },
      { path: 'chapters/intro.TEX', name: 'intro.TEX', parentPath: 'chapters', kind: 'file' },
      { path: 'notes.txt', name: 'notes.txt', parentPath: '', kind: 'file' }
    ];
    workspace.setRoot.mockResolvedValue(undefined);
    const view = render(<App />);
    await waitFor(() => expect(auth.state).toHaveBeenCalled());
    expect(screen.queryByRole('combobox', { name: 'Root document' })).not.toBeInTheDocument();

    const main = screen.getByText('main.tex').closest('[role="treeitem"]') as HTMLElement;
    const next = screen.getByRole('treeitem', { name: 'intro.TEX' });
    expect(within(main).getByRole('img', { name: 'Main document' })).toBeInTheDocument();
    fireEvent.contextMenu(screen.getByRole('treeitem', { name: 'notes.txt' }));
    expect(screen.queryByRole('menuitem', { name: 'Set as Main Document' })).not.toBeInTheDocument();

    fireEvent.contextMenu(next, { clientX: 40, clientY: 60 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Set as Main Document' }));
    await waitFor(() => expect(workspace.setRoot).toHaveBeenCalledWith('chapters/intro.TEX'));

    workspace.projectResult = { project: { ...project, rootDocument: 'chapters/intro.TEX' }, rootCandidates: ['chapters/intro.TEX'] };
    view.rerender(<App />);
    expect(within(main).queryByRole('img', { name: 'Main document' })).not.toBeInTheDocument();
    expect(within(next).getByRole('img', { name: 'Main document' })).toBeInTheDocument();

    workspace.compileEvent = { phase: 'running', message: 'Compiling' };
    view.rerender(<App />);
    fireEvent.keyDown(main, { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menuitem', { name: 'Set as Main Document' })).toBeDisabled();
  });

  it('lists the compiler choices in Edit and marks the selected engine', async () => {
    workspace.projectResult = { project: { name: 'Local paper', workspacePath: '/local/paper' }, rootCandidates: [] };
    const view = render(<App />);
    await waitFor(() => expect(auth.state).toHaveBeenCalled());
    expect(screen.queryByRole('combobox', { name: 'LaTeX engine' })).not.toBeInTheDocument();
    const edit = screen.getByRole('button', { name: 'Edit', exact: true });
    fireEvent.keyDown(edit, { key: 'ArrowDown' });
    const engines = () => within(screen.getByRole('group', { name: 'LaTeX engine' }));
    expect(engines().getByRole('menuitemradio', { name: 'pdfLaTeX', checked: true })).toHaveFocus();
    fireEvent.click(engines().getByRole('menuitemradio', { name: 'XeLaTeX', checked: false }));
    expect(workspace.setEngine).toHaveBeenCalledWith('xelatex');

    workspace.settings.compilerEngine = 'xelatex';
    workspace.compileEvent = { phase: 'running', message: 'Compiling' };
    view.rerender(<App />);
    fireEvent.click(edit);
    expect(engines().getByRole('menuitemradio', { name: 'XeLaTeX', checked: true })).toBeDisabled();
    expect(engines().getByRole('menuitemradio', { name: 'LuaLaTeX', checked: false })).toBeDisabled();
  });

  it('backfills a missing cover image when a recent project already has a cached PDF', async () => {
    workspace.recentProjects = [
      { name: 'Existing build', workspacePath: '/local/existing', available: true, hasCachedPdf: true }
    ];
    const fakeWebp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    projectApi.cachedPdfForCover.mockResolvedValueOnce({ pdfUrl: 'easy-latex://pdf/11111111-1111-4111-8111-111111111111', compiledAt: 999 });
    renderPdfCoverMock.mockResolvedValueOnce(fakeWebp);
    projectApi.saveCover.mockResolvedValueOnce('easy-latex://cover/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa?v=999');

    render(<App />);
    await waitFor(() => expect(workspace.setProjectCoverUrl).toHaveBeenCalledWith(
      '/local/existing',
      'easy-latex://cover/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa?v=999'
    ));
    expect(projectApi.saveCover).toHaveBeenCalledWith({
      workspacePath: '/local/existing',
      imageBytes: fakeWebp,
      compiledAt: 999
    });
  });
});
