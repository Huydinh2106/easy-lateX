// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountState, FileContent, FileEntry, OpenProjectResult, RecentProject } from '@easy-latex/shared-types';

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
    compilerEngine: 'pdflatex',
    autoCompile: false,
    explorerWidth: 232,
    pdfWidth: 520,
    problemsHeight: 220
  },
  error: null as string | null,
  activeFile: null as FileContent | null,
  files: [] as FileEntry[],
  content: '',
  saveState: 'saved' as const,
  compileEvent: { phase: 'idle', message: 'Ready to compile' },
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
  setAutoCompile: vi.fn(),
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
import { projectTemplates } from '../src/templates/catalog';

const anonymous: AccountState = { configured: true, googleEnabled: false, account: null, recovery: false };
const signedIn: AccountState = { ...anonymous, account: { id: 'alice', displayName: 'Alice', email: 'alice@example.test' } };
const auth = { state: vi.fn(), signIn: vi.fn(), cancel: vi.fn(), signOut: vi.fn() };
const projectApi = { cachedPdfForCover: vi.fn(), saveCover: vi.fn() };
const fileApi = { read: vi.fn() };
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
  workspace.activeFile = null;
  workspace.content = '';
  workspace.files = [];
  workspace.compileEvent = { phase: 'idle', message: 'Ready to compile' };
  workspace.settings.compilerEngine = 'pdflatex';
  workspace.settings.autoCompile = false;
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
  Object.defineProperty(window, 'desktop', { value: { auth, project: projectApi, file: fileApi, ai: aiApi }, configurable: true });
});

afterEach(cleanup);

describe('Local projects dashboard and covers', () => {
  it('shows every built-in template and updates the visible count for language and keyword filters', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Templates' }));
    const gallery = within(screen.getByRole('region', { name: 'Project templates' }));
    const language = gallery.getByRole('combobox', { name: 'Template language' });
    expect(new Set(projectTemplates.map(item => item.id)).size).toBe(projectTemplates.length);
    expect(gallery.getByRole('status')).toHaveTextContent(`${projectTemplates.length} templates`);
    for (const value of ['vi', 'en']) {
      fireEvent.change(language, { target: { value } });
      const entries = projectTemplates.filter(item => item.language === value);
      expect(gallery.getByRole('status')).toHaveTextContent(`${entries.length} templates`);
      for (const item of entries) expect(gallery.getByText(item.title)).toBeVisible();
    }
    fireEvent.change(gallery.getByRole('searchbox'), { target: { value: 'bieu do gantt' } });
    expect(gallery.getByRole('status')).toHaveTextContent(/^1 template$/);
    expect(gallery.getByText('Gantt chart')).toBeVisible();
  });

  it('filters templates without Vietnamese accents and creates a project from a multi-page preview', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Templates' }));
    fireEvent.click(screen.getByRole('button', { name: 'Academic' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Template language' }), { target: { value: 'vi' } });
    expect(screen.queryByText('Research paper')).not.toBeInTheDocument();
    const search = screen.getByRole('searchbox', { name: 'Search templates' });
    fireEvent.change(search, { target: { value: 'khoa luan' } });
    expect(screen.queryByText('Bảo vệ khóa luận')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Khóa luận tốt nghiệp/ }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByLabelText('Project name')).toHaveValue('Khóa luận tốt nghiệp');
    expect(dialog.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    fireEvent.click(dialog.getByRole('button', { name: 'Next page' }));
    expect(dialog.getByRole('img', { name: /page 2/ })).toHaveAttribute('src', expect.stringContaining('page-2.webp'));
    fireEvent.change(dialog.getByLabelText('Project name'), { target: { value: 'Khóa luận của tôi' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(workspace.createProject).toHaveBeenCalledWith('Khóa luận của tôi', 'thesis-vi'));
    expect(search).toHaveValue('khoa luan');
  });

  it('clears empty filters, returns to Projects and keeps a typed name when changing templates', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Templates' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing-matches' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('Đề kiểm tra Toán')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    const dialog = within(screen.getByRole('dialog'));
    const template = dialog.getByRole('combobox', { name: 'Template' });
    expect(template).toHaveValue('');
    fireEvent.change(dialog.getByLabelText('Project name'), { target: { value: 'My notes' } });
    fireEvent.change(template, { target: { value: 'lecture-notes' } });
    expect(dialog.getByRole('img', { name: /Lecture notes/ })).toBeVisible();
    expect(dialog.getByLabelText('Project name')).toHaveValue('My notes');
    fireEvent.keyDown(template, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(workspace.createProject).not.toHaveBeenCalled();
  });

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

  it('keeps the full Visual document and its editing buffer when selecting files in the project tree', async () => {
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });
    const sources = new Map([
      ['main.tex', '\\documentclass{article}\n\\begin{document}\nIntro paragraph.\n\\input{chapter}\n\\end{document}'],
      ['chapter.tex', 'Included paragraph.'],
      ['draft.tex', 'Separate draft.'],
      ['refs.bib', '@article{example, title={Reference}}']
    ]);
    const read = (path: string): FileContent => {
      const content = sources.get(path)!;
      return { path, content, modifiedAt: 1, size: content.length };
    };
    workspace.projectResult = {
      project: { name: 'Local paper', workspacePath: '/local/paper', rootDocument: 'main.tex' },
      rootCandidates: ['main.tex']
    };
    workspace.files = [...sources.keys()].map(path => ({ path, name: path, kind: 'file', parentPath: '' }));
    workspace.activeFile = read('main.tex');
    workspace.content = workspace.activeFile.content;
    fileApi.read.mockImplementation((path: string) => Promise.resolve(read(path)));

    const view = render(<App />);
    workspace.openFile.mockImplementation((path: string) => {
      workspace.activeFile = read(path);
      workspace.content = workspace.activeFile.content;
      view.rerender(<App />);
      return Promise.resolve(true);
    });
    const mode = screen.getByRole('switch', { name: 'Visual mode' });
    fireEvent.click(mode);
    const canvas = screen.getByRole('article', { name: 'Visual editor for main.tex' });
    expect(await within(canvas).findByText('Included paragraph.')).toBeVisible();
    const intro = within(canvas).getByText('Intro paragraph.');

    for (const name of ['chapter.tex', 'draft.tex', 'refs.bib']) {
      const row = screen.getByRole('treeitem', { name });
      fireEvent.click(row);
      expect(row).toHaveAttribute('aria-selected', 'true');
      expect(mode).toBeChecked();
      expect(within(canvas).getByText('Intro paragraph.')).toBe(intro);
      expect(within(canvas).getByText('Included paragraph.')).toBeVisible();
    }
    expect(workspace.openFile).not.toHaveBeenCalled();

    fireEvent.click(mode);
    await waitFor(() => expect(mode).not.toBeChecked());
    expect(workspace.openFile).toHaveBeenLastCalledWith('refs.bib');
    expect(screen.getByLabelText('Editing refs.bib')).toBeVisible();

    fireEvent.click(screen.getByRole('treeitem', { name: 'draft.tex' }));
    expect(workspace.openFile).toHaveBeenLastCalledWith('draft.tex');
    expect(screen.getByLabelText('Editing draft.tex')).toBeVisible();
    fireEvent.click(mode);
    await waitFor(() => expect(mode).toBeChecked());
    expect(workspace.openFile).toHaveBeenLastCalledWith('main.tex');
    expect(within(screen.getByRole('article', { name: 'Visual editor for main.tex' })).getByText('Included paragraph.')).toBeVisible();
  });

  it('lists the compiler choices in Edit and marks the selected engine', async () => {
    workspace.projectResult = { project: { name: 'Local paper', workspacePath: '/local/paper' }, rootCandidates: [] };
    const view = render(<App />);
    await waitFor(() => expect(auth.state).toHaveBeenCalled());
    expect(screen.queryByRole('combobox', { name: 'LaTeX engine' })).not.toBeInTheDocument();
    const edit = screen.getByRole('button', { name: 'Edit' });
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

  it('exposes Recompile and Auto Compile toggle in the File menu', async () => {
    workspace.projectResult = { project: { name: 'Local paper', workspacePath: '/local/paper', rootDocument: 'main.tex' }, rootCandidates: ['main.tex'] };
    const view = render(<App />);
    await waitFor(() => expect(auth.state).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: 'File' }));
    expect(screen.getByRole('menuitem', { name: 'Recompile' })).toBeInTheDocument();
    const autoItem = screen.getByRole('menuitemcheckbox', { name: 'Auto Compile', checked: false });
    fireEvent.click(autoItem);
    expect(workspace.setAutoCompile).toHaveBeenCalledWith(true);

    workspace.settings.autoCompile = true;
    view.rerender(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'File' }));
    expect(screen.getByRole('menuitemcheckbox', { name: 'Auto Compile', checked: true })).toBeInTheDocument();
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
