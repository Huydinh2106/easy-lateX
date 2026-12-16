import type { CachedCompileResult, CompileEvent, CompileOptions, CompileResult } from "./CompileResult";
import type { FileChangeEvent, FileContent, FileEntry, FileMutationResult, ImageFileContent, MoveFileInput, WriteFileInput, WriteFileResult } from "./FileEntry";
import type { CachedPdfCoverSource, LatexEngine, OpenProjectResult, Project, RecentProject, SaveProjectCoverInput } from "./Project";
import type { AppSettingKey, AppSettings, UserSettingKey } from "./Settings";

export interface SyncTeXForwardInput {
  pdfUrl?: string;
  file: string;
  line: number;
  column?: number;
}

export interface SyncTeXInverseInput {
  pdfUrl?: string;
  page: number;
  x: number;
  y: number;
}

export interface SyncTeXResult {
  available: boolean;
  reason?: string;
  file?: string;
  line?: number;
  column?: number;
  page?: number;
  x?: number;
  y?: number;
}

export interface GitStatus {
  available: boolean;
  isRepository: boolean;
}

export type FormulaRecognitionResult =
  | {latex: string}
  | {error: 'model' | 'recognition' | 'busy'};

export interface EditorSyncSnapshot {
  workspacePath?: string | undefined;
  activeDocument?: {
    path: string;
    content: string;
    dirty: boolean;
    modifiedAt?: number | undefined;
    cursorLine?: number | undefined;
    cursorColumn?: number | undefined;
  } | undefined;
  openDocuments: Array<{
    path: string;
    content: string;
    dirty: boolean;
    modifiedAt?: number | undefined;
    cursorLine?: number | undefined;
    cursorColumn?: number | undefined;
  }>;
  selection?: {
    path: string;
    startLine: number;
    endLine: number;
    text: string;
    sourceMode?: "code" | "visual" | undefined;
  } | undefined;
  pdf: {
    pdfUrl?: string | undefined;
    currentPage: number;
    pageCount: number;
  };
}

export interface DesktopApi {
  auth: {
    state(): Promise<import("./Collaboration").AccountState>;
    configure(url: string): Promise<import("./Collaboration").AccountState>;
    signIn(input: import("./Collaboration").Credentials): Promise<import("./Collaboration").AccountState>;
    signInWithGoogle(): Promise<import("./Collaboration").AccountState>;
    signUp(input: import("./Collaboration").Credentials & { displayName: string }): Promise<import("./Collaboration").AccountState>;
    resetPassword(email: string): Promise<import("./Collaboration").AccountState>;
    updatePassword(password: string): Promise<import("./Collaboration").AccountState>;
    cancel(): Promise<void>;
    signOut(): Promise<void>;
  };
  project: {
    open(): Promise<OpenProjectResult | null>;
    create(name: string, templateId?: string): Promise<OpenProjectResult>;
    chooseProjectsDirectory(): Promise<string | null>;
    openRecent(workspacePath: string): Promise<OpenProjectResult>;
    recent(): Promise<RecentProject[]>;
    forgetRecent(workspacePath: string): Promise<RecentProject[]>;
    current(): Promise<OpenProjectResult | null>;
    setRoot(rootDocument: string): Promise<Project>;
    saveCover(input: SaveProjectCoverInput): Promise<string | null>;
    cachedPdfForCover(workspacePath: string): Promise<CachedPdfCoverSource | null>;
  };
  file: {
    list(): Promise<FileEntry[]>;
    read(path: string): Promise<FileContent>;
    readImage(path: string): Promise<ImageFileContent>;
    write(input: WriteFileInput): Promise<WriteFileResult>;
    create(path: string): Promise<WriteFileResult>;
    createDirectory(path: string): Promise<FileMutationResult>;
    move(input: MoveFileInput): Promise<FileMutationResult>;
    remove(path: string): Promise<FileMutationResult>;
    importFiles(destinationDirectory: string): Promise<FileMutationResult>;
    importFolder(destinationDirectory: string): Promise<FileMutationResult>;
    importDropped(sourcePaths: string[], destinationDirectory: string): Promise<FileMutationResult>;
    pathForDroppedFile(file: File): string;
    onChanged(callback: (event: FileChangeEvent) => void): () => void;
  };
  compiler: {
    build(options?: CompileOptions): Promise<CompileResult>;
    cached(): Promise<CachedCompileResult | null>;
    cancel(): Promise<boolean>;
    onEvent(callback: (event: CompileEvent) => void): () => void;
  };
  formula: {
    recognize(pixels: Uint8Array): Promise<FormulaRecognitionResult>;
  };
  visual: {
    readImage(workspacePath: string, file: string): Promise<string>;
    readPdf?(workspacePath: string, file: string): Promise<Uint8Array>;
    previewTikz(input: { workspacePath: string; engine: LatexEngine; preamble: string; source: string }): Promise<Uint8Array>;
  };
  synctex: {
    forward(input: SyncTeXForwardInput): Promise<SyncTeXResult>;
    inverse(input: SyncTeXInverseInput): Promise<SyncTeXResult>;
  };
  git: {
    status(): Promise<GitStatus>;
  };
  ai: import("./AiAgent").AiDesktopApi;
  editor?: {
    syncState(snapshot: EditorSyncSnapshot): Promise<void>;
    onNavigatePdf(callback: (event: { page: number }) => void): () => void;
  };
  settings: {
    all(): Promise<AppSettings>;
    get<K extends AppSettingKey>(key: K): Promise<AppSettings[K]>;
    set<K extends UserSettingKey>(key: K, value: AppSettings[K]): Promise<AppSettings>;
    onChanged?(callback: (settings: AppSettings) => void): () => void;
  };
}
