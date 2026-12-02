import { lstat, readFile, readdir, realpath, rmdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  CompileOptions,
  CompileResult,
  Diagnostic,
  FileContent,
  FileEntry,
  FileMutationResult,
  LatexEngine,
  Project,
  WriteFileResult
} from "@easy-latex/shared-types";
import type { FileManager } from "../../filesystem/FileManager";
import type { SettingsManager } from "../../settings/SettingsManager";
import type { WorkspaceManager } from "../../workspace/WorkspaceManager";

const EDITABLE_EXTENSIONS = new Set([".tex", ".bib", ".sty", ".cls", ".bst", ".ltx", ".md", ".txt"]);
const PROTECTED_SEGMENTS = new Set([".easy-latex", ".git", "node_modules"]);
const MAX_SNAPSHOT_FILE_BYTES = 25 * 1024 * 1024;

export interface WorkspaceProjectInfo {
  name: string;
  workspacePath: string;
  rootDocument?: string | undefined;
  compilerEngine: LatexEngine;
}

export interface WorkspacePathInfo {
  exists: boolean;
  kind?: "file" | "directory" | undefined;
  isEditableText?: boolean | undefined;
}

export interface CompileDiagnosticsSource {
  getLastResult(): CompileResult | null;
  build?(options?: CompileOptions): Promise<CompileResult>;
  cancel?(): Promise<boolean>;
}

export interface WorkspaceAdapter {
  matchesScope(scope: string): boolean;
  normalizeRelativePath(relativePath: string): string;
  isEditableTextPath(relativePath: string): boolean;
  getProjectInfo(): Promise<WorkspaceProjectInfo>;
  listFiles(): Promise<FileEntry[]>;
  readTextFile(relativePath: string): Promise<FileContent>;
  readRawBytes(relativePath: string): Promise<Buffer>;
  writeTextFile(relativePath: string, content: string): Promise<WriteFileResult>;
  createTextFile(relativePath: string, content: string): Promise<{ result: WriteFileResult; createdDirectories: string[] }>;
  createDirectory(relativePath: string): Promise<void>;
  ensureParentDirectories(relativePath: string): Promise<string[]>;
  movePath(sourcePath: string, targetPath: string): Promise<{ result: FileMutationResult; createdDirectories: string[] }>;
  removePath(relativePath: string): Promise<FileMutationResult>;
  removeEmptyDirectoryIfUnused(relativePath: string): Promise<boolean>;
  restoreFileBytes(relativePath: string, bytes: Buffer): Promise<WriteFileResult | null>;
  setRootDocument(rootDocument: string): Promise<Project>;
  setCompilerEngine(engine: LatexEngine): Promise<LatexEngine>;
  getLatestDiagnostics(): Promise<Diagnostic[]>;
  canCompile(): boolean;
  compileProject(options?: CompileOptions): Promise<CompileResult>;
  cancelCompile(): Promise<boolean>;
  inspectPath(relativePath: string): Promise<WorkspacePathInfo>;
  collectSubtreeEntries(relativePath: string): Promise<{ files: string[]; directories: string[] }>;
  ensureInternalDirectory(relativePath: string): Promise<string>;
}

function isProtectedRelativePath(relativePath: string): boolean {
  return relativePath.split("/").some(segment => PROTECTED_SEGMENTS.has(segment.toLowerCase()));
}

function compareWorkspacePaths(left: string, right: string): boolean {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export class LocalWorkspaceAdapter implements WorkspaceAdapter {
  constructor(
    private readonly files: FileManager,
    private readonly workspace: WorkspaceManager,
    private readonly settings: SettingsManager,
    private readonly compiler?: CompileDiagnosticsSource
  ) {}

  matchesScope(scope: string): boolean {
    if (!scope || !scope.trim()) return false;
    try {
      const root = this.files.getWorkspaceRoot();
      return compareWorkspacePaths(root, scope);
    } catch {
      return false;
    }
  }

  normalizeRelativePath(relativePath: string): string {
    return this.files.normalizeRelativePath(relativePath);
  }

  isEditableTextPath(relativePath: string): boolean {
    return EDITABLE_EXTENSIONS.has(path.posix.extname(relativePath.toLowerCase()));
  }

  async getProjectInfo(): Promise<WorkspaceProjectInfo> {
    const current = this.workspace.current();
    if (!current) throw new Error("Open a project folder first");
    const compilerEngine = await this.settings.get("compilerEngine");
    return {
      name: current.project.name,
      workspacePath: current.project.workspacePath,
      ...(current.project.rootDocument ? { rootDocument: current.project.rootDocument } : {}),
      compilerEngine
    };
  }

  listFiles(): Promise<FileEntry[]> {
    return this.files.list();
  }

  readTextFile(relativePath: string): Promise<FileContent> {
    const normalized = this.files.normalizeRelativePath(relativePath);
    if (isProtectedRelativePath(normalized)) {
      throw new Error(`Access to internal path "${normalized}" is not allowed`);
    }
    return this.files.read(normalized);
  }

  async readRawBytes(relativePath: string): Promise<Buffer> {
    const normalized = this.files.normalizeRelativePath(relativePath);
    if (isProtectedRelativePath(normalized)) {
      throw new Error(`Access to internal path "${normalized}" is not allowed`);
    }
    const absolute = await this.files.resolveExistingFile(normalized);
    const info = await stat(absolute);
    if (info.size > MAX_SNAPSHOT_FILE_BYTES) {
      throw new Error(`File "${normalized}" is too large to snapshot (${info.size} bytes)`);
    }
    return readFile(absolute);
  }

  writeTextFile(relativePath: string, content: string): Promise<WriteFileResult> {
    const normalized = this.files.normalizeRelativePath(relativePath);
    if (isProtectedRelativePath(normalized)) {
      throw new Error(`Cannot modify internal path "${normalized}"`);
    }
    return this.files.write({ path: normalized, content });
  }

  async ensureParentDirectories(relativePath: string): Promise<string[]> {
    const normalized = this.files.normalizeRelativePath(relativePath);
    if (isProtectedRelativePath(normalized)) {
      throw new Error(`Cannot modify internal path "${normalized}"`);
    }
    const segments = normalized.split("/");
    segments.pop();
    const created: string[] = [];
    let current = "";
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      const info = await this.inspectPath(current);
      if (info.exists) {
        if (info.kind !== "directory") {
          throw new Error(`Cannot create folder "${current}" because a file already exists at that path`);
        }
        continue;
      }
      await this.files.createDirectory(current);
      created.push(current);
    }
    return created;
  }

  async createDirectory(relativePath: string): Promise<void> {
    const normalized = this.files.normalizeRelativePath(relativePath);
    if (isProtectedRelativePath(normalized)) {
      throw new Error(`Cannot modify internal path "${normalized}"`);
    }
    await this.ensureParentDirectories(normalized);
    const info = await this.inspectPath(normalized);
    if (info.exists) {
      if (info.kind === "directory") return;
      throw new Error(`A file already exists at "${normalized}"`);
    }
    await this.files.createDirectory(normalized);
  }

  async createTextFile(relativePath: string, content: string): Promise<{ result: WriteFileResult; createdDirectories: string[] }> {
    const normalized = this.files.normalizeRelativePath(relativePath);
    if (isProtectedRelativePath(normalized)) {
      throw new Error(`Cannot create internal path "${normalized}"`);
    }
    if (!this.isEditableTextPath(normalized)) {
      throw new Error(`Unsupported text file extension for "${normalized}". Allowed extensions: .tex, .bib, .sty, .cls, .bst, .ltx, .md, .txt`);
    }
    const createdDirectories = await this.ensureParentDirectories(normalized);
    let result = await this.files.createFile(normalized);
    if (content.length > 0) {
      try {
        result = await this.files.write({ path: normalized, content });
      } catch (error) {
        await this.files.removePath(normalized).catch(() => undefined);
        throw error;
      }
    }
    return { result, createdDirectories };
  }

  async movePath(sourcePath: string, targetPath: string): Promise<{ result: FileMutationResult; createdDirectories: string[] }> {
    const source = this.files.normalizeRelativePath(sourcePath);
    const target = this.files.normalizeRelativePath(targetPath);
    if (isProtectedRelativePath(source) || isProtectedRelativePath(target)) {
      throw new Error("Internal project paths cannot be moved or renamed");
    }
    const createdDirectories = await this.ensureParentDirectories(target);
    try {
      const result = await this.workspace.movePath(source, target);
      return { result, createdDirectories };
    } catch (error) {
      for (const dir of [...createdDirectories].reverse()) {
        await this.removeEmptyDirectoryIfUnused(dir).catch(() => undefined);
      }
      throw error;
    }
  }

  removePath(relativePath: string): Promise<FileMutationResult> {
    const normalized = this.files.normalizeRelativePath(relativePath);
    if (isProtectedRelativePath(normalized)) {
      throw new Error(`Cannot delete internal path "${normalized}"`);
    }
    return this.workspace.removePath(normalized);
  }

  async removeEmptyDirectoryIfUnused(relativePath: string): Promise<boolean> {
    const normalized = this.files.normalizeRelativePath(relativePath);
    if (isProtectedRelativePath(normalized)) return false;
    const root = this.files.getWorkspaceRoot();
    const absolute = path.resolve(root, ...normalized.split("/"));
    try {
      const info = await lstat(absolute);
      if (info.isSymbolicLink() || !info.isDirectory()) return false;
      const canonical = await realpath(absolute);
      const rel = path.relative(root, canonical);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
      const children = await readdir(canonical);
      if (children.length > 0) return false;
      await rmdir(canonical);
      return true;
    } catch {
      return false;
    }
  }

  async restoreFileBytes(relativePath: string, bytes: Buffer): Promise<WriteFileResult | null> {
    const normalized = this.files.normalizeRelativePath(relativePath);
    if (isProtectedRelativePath(normalized)) {
      throw new Error(`Cannot restore internal path "${normalized}"`);
    }
    await this.ensureParentDirectories(normalized);
    const existing = await this.inspectPath(normalized);

    if (this.isEditableTextPath(normalized)) {
      const text = bytes.toString("utf8");
      if (!existing.exists) {
        await this.files.createFile(normalized);
      } else if (existing.kind === "directory") {
        await this.workspace.removePath(normalized);
        await this.files.createFile(normalized);
      }
      return this.files.write({ path: normalized, content: text });
    }

    // Non-text binary file restoration (e.g. an image restored after deleting a folder).
    const root = this.files.getWorkspaceRoot();
    const absolute = path.resolve(root, ...normalized.split("/"));
    const parentCanonical = await realpath(path.dirname(absolute));
    const parentRel = path.relative(root, parentCanonical);
    if (parentRel.startsWith("..") || path.isAbsolute(parentRel)) {
      throw new Error("Path escapes the active workspace");
    }
    const target = path.join(parentCanonical, path.posix.basename(normalized));
    try {
      const targetInfo = await lstat(target);
      if (targetInfo.isSymbolicLink()) {
        throw new Error("Cannot restore over a symbolic link");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await writeFile(target, bytes, { mode: 0o644 });
    return null;
  }

  setRootDocument(rootDocument: string): Promise<Project> {
    return this.workspace.setRoot(rootDocument);
  }

  async setCompilerEngine(engine: LatexEngine): Promise<LatexEngine> {
    const saved = await this.settings.set("compilerEngine", engine);
    return saved.compilerEngine;
  }

  getLatestDiagnostics(): Promise<Diagnostic[]> {
    const last = this.compiler?.getLastResult();
    if (!last) return Promise.resolve([]);
    return Promise.resolve([...last.errors, ...last.warnings]);
  }

  canCompile(): boolean {
    return typeof this.compiler?.build === "function";
  }

  compileProject(options?: CompileOptions): Promise<CompileResult> {
    if (!this.compiler?.build) {
      return Promise.reject(new Error("LaTeX compiler is not available in this workspace"));
    }
    return this.compiler.build(options);
  }

  cancelCompile(): Promise<boolean> {
    if (!this.compiler?.cancel) return Promise.resolve(false);
    return this.compiler.cancel();
  }

  async inspectPath(relativePath: string): Promise<WorkspacePathInfo> {
    const normalized = this.files.normalizeRelativePath(relativePath);
    if (isProtectedRelativePath(normalized)) {
      return { exists: false };
    }
    const root = this.files.getWorkspaceRoot();
    const candidate = path.resolve(root, ...normalized.split("/"));
    try {
      const info = await lstat(candidate);
      if (info.isSymbolicLink()) {
        throw new Error(`Symbolic link "${normalized}" is not allowed inside the workspace`);
      }
      const canonical = await realpath(candidate);
      const rel = path.relative(root, canonical);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new Error("Path escapes the active workspace");
      }
      if (info.isDirectory()) {
        return { exists: true, kind: "directory" };
      }
      if (info.isFile()) {
        return { exists: true, kind: "file", isEditableText: this.isEditableTextPath(normalized) };
      }
      return { exists: false };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { exists: false };
      }
      throw error;
    }
  }

  async collectSubtreeEntries(relativePath: string): Promise<{ files: string[]; directories: string[] }> {
    const normalized = this.files.normalizeRelativePath(relativePath);
    if (isProtectedRelativePath(normalized)) {
      throw new Error(`Access to internal path "${normalized}" is not allowed`);
    }
    const info = await this.inspectPath(normalized);
    if (!info.exists) {
      return { files: [], directories: [] };
    }
    if (info.kind === "file") {
      return { files: [normalized], directories: [] };
    }

    const root = this.files.getWorkspaceRoot();
    const filesList: string[] = [];
    const directoriesList: string[] = [normalized];

    const walk = async (relDir: string): Promise<void> => {
      const absDir = path.resolve(root, ...relDir.split("/"));
      const entries = await readdir(absDir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const childRel = `${relDir}/${entry.name}`;
        if (isProtectedRelativePath(childRel)) continue;
        if (entry.isDirectory()) {
          directoriesList.push(childRel);
          await walk(childRel);
        } else if (entry.isFile()) {
          filesList.push(childRel);
        }
      }
    };

    await walk(normalized);
    return { files: filesList, directories: directoriesList };
  }

  ensureInternalDirectory(relativePath: string): Promise<string> {
    return this.files.ensureInternalDirectory(relativePath);
  }
}
