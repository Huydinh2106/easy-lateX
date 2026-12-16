import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { dialog, type BrowserWindow } from "electron";
import { findRootCandidates } from "@easy-latex/latex";
import { templateFiles } from "../../../templates/sources";
import type { CachedPdfCoverSource, FileMutationResult, OpenProjectResult, Project, RecentProject, SaveProjectCoverInput } from "@easy-latex/shared-types";
import type { ArtifactRegistry } from "../compiler/ArtifactRegistry";
import type { PreviewCacheManager } from "../compiler/PreviewCacheManager";
import type { DatabaseService } from "../database/DatabaseService";
import type { FileManager } from "../filesystem/FileManager";
import type { SettingsManager } from "../settings/SettingsManager";
import type { FileWatcher } from "../watcher/FileWatcher";

interface ProjectMetadata {
  rootDocument?: string;
}

const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function validateProjectName(value: string): string {
  const name = value.trim().normalize("NFC");
  if (!name || name.length > 80) throw new Error("Project name must contain between 1 and 80 characters");
  const hasControlCharacter = [...name].some((character) => character.charCodeAt(0) < 32);
  if (name === "." || name === ".." || /[<>:"/\\|?*]/.test(name) || hasControlCharacter || /[. ]$/.test(name) || WINDOWS_RESERVED_NAMES.test(name)) {
    throw new Error("Project name contains characters that cannot be used in a folder name");
  }
  return name;
}

const INITIAL_DOCUMENT = `\\documentclass{article}

\\title{Untitled Document}
\\author{}
\\date{\\today}

\\begin{document}
\\maketitle

Start writing here.

\\end{document}
`;

const INITIAL_GITIGNORE = `.easy-latex/
*.aux
*.fdb_latexmk
*.fls
*.log
*.out
*.synctex.gz
`;

export class ProjectService {
  private currentProject: OpenProjectResult | null = null;
  private readonly projectChangeListeners = new Set<(project: OpenProjectResult | null) => void>();

  constructor(
    private readonly files: FileManager,
    private readonly watcher: FileWatcher,
    private readonly settings: SettingsManager,
    private readonly previewCache?: PreviewCacheManager,
    private readonly artifacts?: ArtifactRegistry,
    private readonly database?: DatabaseService
  ) {}

  onProjectChanged(listener: (project: OpenProjectResult | null) => void): () => void {
    this.projectChangeListeners.add(listener);
    return () => this.projectChangeListeners.delete(listener);
  }

  private notifyProjectChanged(): void {
    const snapshot = this.current();
    for (const listener of this.projectChangeListeners) {
      listener(snapshot);
    }
  }

  async open(parent: BrowserWindow | null): Promise<OpenProjectResult | null> {
    const options = {
      title: "Open LaTeX Project",
      buttonLabel: "Open Project",
      properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory">
    };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    const selected = result.filePaths[0];
    if (result.canceled || !selected) return null;
    return this.openPath(selected);
  }

  async create(name: string, templateId?: string): Promise<OpenProjectResult> {
    const projectName = validateProjectName(name);
    const files: [string, string][] = templateId === undefined
      ? [["main.tex", INITIAL_DOCUMENT]]
      : templateFiles(templateId);
    const configuredDirectory = await this.settings.get("projectsDirectory");
    await mkdir(configuredDirectory, { recursive: true });
    const projectsDirectory = await realpath(configuredDirectory);
    const workspacePath = path.join(projectsDirectory, projectName);

    try {
      await mkdir(workspacePath, { mode: 0o755 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error(`A project named "${projectName}" already exists in the selected location`);
      }
      throw error;
    }

    try {
      files.push([".gitignore", INITIAL_GITIGNORE]);
      for (const [filename, content] of files) {
        await writeFile(path.join(workspacePath, filename), content, { encoding: "utf8", flag: "wx", mode: 0o644 });
      }
    } catch (error) {
      await rm(workspacePath, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    await this.openPath(workspacePath);
    await this.setRoot("main.tex");
    const result = this.current();
    if (!result) throw new Error("The new project could not be opened");
    return result;
  }

  async chooseProjectsDirectory(parent: BrowserWindow | null): Promise<string | null> {
    const current = await this.settings.get("projectsDirectory");
    const options = {
      title: "Choose Default Projects Folder",
      buttonLabel: "Use This Folder",
      defaultPath: current,
      properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory">
    };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    const selected = result.filePaths[0];
    if (result.canceled || !selected) return null;
    const canonical = await realpath(selected);
    const info = await stat(canonical);
    if (!info.isDirectory()) throw new Error("The selected projects location is not a folder");
    await this.settings.set("projectsDirectory", canonical);
    return canonical;
  }

  async openPath(workspacePath: string): Promise<OpenProjectResult> {
    await this.files.setWorkspace(workspacePath);
    const canonical = this.files.getWorkspaceRoot();
    const rootCandidates = await this.discoverRootCandidates();
    const metadata = await this.readMetadata();
    const configuredRoot = metadata.rootDocument && rootCandidates.includes(metadata.rootDocument) ? metadata.rootDocument : undefined;
    const rootDocument = configuredRoot ?? rootCandidates[0];
    const project: Project = {
      name: path.basename(canonical),
      workspacePath: canonical,
      ...(rootDocument ? { rootDocument } : {})
    };
    this.currentProject = { project, rootCandidates };
    this.watcher.start(canonical);
    await this.settings.addRecentProject(canonical);
    this.database?.upsertProject({
      workspacePath: canonical,
      name: project.name,
      ...(rootDocument ? { rootDocument } : {}),
      lastOpenedAt: new Date().toISOString()
    });
    this.notifyProjectChanged();
    return structuredClone(this.currentProject);
  }

  async openRecent(workspacePath: string): Promise<OpenProjectResult> {
    const recentProjects = await this.settings.get("recentProjects");
    const requested = await this.canonicalPathKey(workspacePath);
    let remembered: string | undefined;
    for (const candidate of recentProjects) {
      if (await this.canonicalPathKey(candidate) === requested) {
        remembered = candidate;
        break;
      }
    }
    if (!remembered) throw new Error("This folder is not in your recent projects");
    try {
      return await this.openPath(remembered);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        throw new Error("The project folder is no longer available at its previous location");
      }
      throw error;
    }
  }

  async recent(): Promise<RecentProject[]> {
    const recentProjects = await this.settings.get("recentProjects");
    return Promise.all(recentProjects.map(async (workspacePath) => {
      const available = await stat(workspacePath).then((info) => info.isDirectory()).catch(() => false);
      const summary = available && this.previewCache
        ? await this.previewCache.getProjectSummary(workspacePath).catch(() => null)
        : null;
      return {
        name: path.basename(workspacePath),
        workspacePath,
        available,
        ...(summary?.coverUrl ? { coverUrl: summary.coverUrl } : {}),
        ...(summary?.lastCompiledAt !== undefined ? { lastCompiledAt: summary.lastCompiledAt } : {}),
        ...(summary?.hasCachedPdf ? { hasCachedPdf: true } : {})
      };
    }));
  }

  async forgetRecent(workspacePath: string): Promise<RecentProject[]> {
    const recentProjects = await this.settings.get("recentProjects");
    const requested = await this.canonicalPathKey(workspacePath);
    let remembered: string | undefined;
    for (const candidate of recentProjects) {
      if (await this.canonicalPathKey(candidate) === requested) {
        remembered = candidate;
        break;
      }
    }
    if (!remembered) throw new Error("This folder is not in your recent projects");
    await this.settings.removeRecentProject(remembered);
    await this.previewCache?.removeProject(remembered).catch(() => undefined);
    return this.recent();
  }

  async saveCover(input: SaveProjectCoverInput): Promise<string | null> {
    if (!this.previewCache) return null;
    const targetPath = await this.resolveAuthorizedProjectPath(input.workspacePath);
    if (!targetPath) throw new Error("This folder is not an authorized project");
    return this.previewCache.saveCover(targetPath, input.imageBytes, input.compiledAt);
  }

  async cachedPdfForCover(workspacePath: string): Promise<CachedPdfCoverSource | null> {
    if (!this.previewCache || !this.artifacts) return null;
    const targetPath = await this.resolveAuthorizedProjectPath(workspacePath);
    if (!targetPath) throw new Error("This folder is not in your recent projects");
    const cached = await this.previewCache.loadBuild(targetPath);
    if (!cached) return null;
    const pdfUrl = await this.artifacts.registerPdf(cached.pdfPath, path.dirname(cached.pdfPath));
    return { pdfUrl, compiledAt: cached.compiledAt };
  }

  private async resolveAuthorizedProjectPath(workspacePath?: string): Promise<string | null> {
    const currentPath = this.currentProject?.project.workspacePath;
    if (!workspacePath) return currentPath ?? null;
    const requested = await this.canonicalPathKey(workspacePath);
    if (currentPath && await this.canonicalPathKey(currentPath) === requested) {
      return currentPath;
    }
    const recentProjects = await this.settings.get("recentProjects");
    for (const candidate of recentProjects) {
      if (await this.canonicalPathKey(candidate) === requested) {
        return candidate;
      }
    }
    return null;
  }

  current(): OpenProjectResult | null {
    return this.currentProject ? structuredClone(this.currentProject) : null;
  }

  async setRoot(rootDocument: string): Promise<Project> {
    if (!this.currentProject) throw new Error("Open a project folder first");
    const relative = this.files.normalizeRelativePath(rootDocument);
    if (!relative.toLowerCase().endsWith(".tex")) throw new Error("The root document must be a .tex file");
    await this.files.resolveExistingFile(relative);
    const project: Project = { ...this.currentProject.project, rootDocument: relative };
    this.currentProject = {
      project,
      rootCandidates: this.currentProject.rootCandidates.includes(relative)
        ? this.currentProject.rootCandidates
        : [relative, ...this.currentProject.rootCandidates]
    };
    await this.writeMetadata({ rootDocument: relative });
    this.database?.upsertProject({
      workspacePath: project.workspacePath,
      name: project.name,
      rootDocument: relative,
      lastOpenedAt: new Date().toISOString()
    });
    this.notifyProjectChanged();
    return structuredClone(project);
  }

  async movePath(sourcePath: string, targetPath: string): Promise<FileMutationResult> {
    if (!this.currentProject) throw new Error("Open a project folder first");
    const source = this.files.normalizeRelativePath(sourcePath);
    const target = this.files.normalizeRelativePath(targetPath);
    const currentRoot = this.currentProject.project.rootDocument;
    const preferredRoot = currentRoot ? this.remapDescendantPath(currentRoot, source, target) : undefined;
    const result = await this.files.movePath(source, target);
    await this.refreshProjectFiles(preferredRoot);
    return result;
  }

  async removePath(relativePath: string): Promise<FileMutationResult> {
    if (!this.currentProject) throw new Error("Open a project folder first");
    const relative = this.files.normalizeRelativePath(relativePath);
    const currentRoot = this.currentProject.project.rootDocument;
    const preferredRoot = currentRoot && !this.isSameOrDescendant(currentRoot, relative) ? currentRoot : undefined;
    const result = await this.files.removePath(relative);
    await this.refreshProjectFiles(preferredRoot);
    return result;
  }

  async refreshFromFilesystem(): Promise<OpenProjectResult | null> {
    if (!this.currentProject) return null;
    await this.refreshProjectFiles(this.currentProject.project.rootDocument);
    return this.current();
  }

  requireRootDocument(override?: string): string {
    if (!this.currentProject) throw new Error("Open a project folder first");
    const candidate = override ?? this.currentProject.project.rootDocument;
    if (!candidate) throw new Error("Choose a root .tex document before compiling");
    return this.files.normalizeRelativePath(candidate);
  }

  private async discoverRootCandidates(): Promise<string[]> {
    const tree = await this.files.list();
    const texFiles = tree.filter((entry) => entry.kind === "file" && entry.path.toLowerCase().endsWith(".tex")).slice(0, 200);
    const sources = await Promise.all(texFiles.map(async (entry) => {
      try {
        const file = await this.files.read(entry.path);
        return { path: entry.path, content: file.content };
      } catch {
        return null;
      }
    }));
    return findRootCandidates(sources.filter((source): source is { path: string; content: string } => source !== null));
  }

  private async refreshProjectFiles(preferredRoot?: string): Promise<void> {
    if (!this.currentProject) throw new Error("Open a project folder first");
    const discovered = await this.discoverRootCandidates();
    const preferredExists = preferredRoot
      ? preferredRoot.toLowerCase().endsWith(".tex") && await this.files.resolveExistingFile(preferredRoot).then(() => true).catch(() => false)
      : false;
    const rootDocument = preferredExists ? preferredRoot : discovered[0];
    const project: Project = {
      name: this.currentProject.project.name,
      workspacePath: this.currentProject.project.workspacePath,
      ...(rootDocument ? { rootDocument } : {})
    };
    this.currentProject = {
      project,
      rootCandidates: rootDocument && !discovered.includes(rootDocument) ? [rootDocument, ...discovered] : discovered
    };
    await this.writeMetadata(rootDocument ? { rootDocument } : {});
    this.notifyProjectChanged();
  }

  private remapDescendantPath(value: string, source: string, target: string): string {
    if (value === source) return target;
    return value.startsWith(`${source}/`) ? `${target}${value.slice(source.length)}` : value;
  }

  private isSameOrDescendant(value: string, ancestor: string): boolean {
    return value === ancestor || value.startsWith(`${ancestor}/`);
  }

  private async readMetadata(): Promise<ProjectMetadata> {
    const metadataPath = path.join(this.files.getWorkspaceRoot(), ".easy-latex", "project.json");
    try {
      const parsed = JSON.parse(await readFile(metadataPath, "utf8")) as ProjectMetadata;
      return typeof parsed.rootDocument === "string" ? { rootDocument: parsed.rootDocument } : {};
    } catch {
      return {};
    }
  }

  private async writeMetadata(metadata: ProjectMetadata): Promise<void> {
    const directory = await this.files.ensureInternalDirectory(".easy-latex");
    const metadataPath = path.join(directory, "project.json");
    const temporary = `${metadataPath}.tmp`;
    await writeFile(temporary, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
    await rename(temporary, metadataPath);
  }

  private async canonicalPathKey(value: string): Promise<string> {
    const canonical = await realpath(value).catch(() => path.resolve(value));
    return process.platform === "win32" ? canonical.toLowerCase() : canonical;
  }
}

export { ProjectService as WorkspaceManager };
