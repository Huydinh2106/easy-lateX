import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseVisualDocument } from "@easy-latex/latex";
import { projectTemplates } from "../src/templates/catalog";
import { FileManager } from "../src/main/services/filesystem/FileManager";
import { FileWatcher } from "../src/main/services/watcher/FileWatcher";
import { SettingsManager } from "../src/main/services/settings/SettingsManager";
import { WorkspaceManager } from "../src/main/services/project/ProjectService";

describe("WorkspaceManager file mutations", () => {
  let temporaryDirectory: string;
  let projectDirectory: string;
  let watcher: FileWatcher;
  let workspace: WorkspaceManager;

  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "easy-latex-workspace-"));
    projectDirectory = path.join(temporaryDirectory, "paper");
    await mkdir(projectDirectory);
    const files = new FileManager();
    watcher = new FileWatcher();
    const settings = new SettingsManager(path.join(temporaryDirectory, "settings.json"), path.join(temporaryDirectory, "projects"));
    await settings.load();
    workspace = new WorkspaceManager(files, watcher, settings);
  });

  afterEach(async () => {
    watcher.stop();
    await rm(temporaryDirectory, { recursive: true, force: true });
  });

  it("creates the original starter when no template is selected and never overwrites it", async () => {
    const { project } = await workspace.create("Notes");
    const main = path.join(project.workspacePath, "main.tex");
    expect(await readFile(main, "utf8")).toContain("Start writing here.");
    await writeFile(main, "Edited notes");
    await expect(workspace.create("Notes", "research-paper")).rejects.toThrow(/already exists/);
    expect(await readFile(main, "utf8")).toBe("Edited notes");
  });

  it("rejects unknown template IDs before creating any folders", async () => {
    for (const id of ["", "../thesis-vi", "constructor", "unknown"]) {
      await expect(workspace.create("Notes", id)).rejects.toThrow(/Unknown project template/);
    }
    expect(await readdir(temporaryDirectory)).not.toContain("projects");
    expect(workspace.current()).toBeNull();
  });

  it.each(projectTemplates)("creates $id with every source file, excluding gallery images", async (template) => {
    const source = path.resolve(import.meta.dirname, "../src/templates", template.id);
    const files = await readdir(source);
    const sources = files.filter(file => /\.(tex|bib)$/.test(file));
    expect(files.some(file => /^page-0*1\.webp$/.test(file))).toBe(true);
    const { project, rootCandidates } = await workspace.create(template.title, template.id);
    expect(rootCandidates).toEqual(["main.tex"]);
    expect(project.rootDocument).toBe("main.tex");
    expect((await readdir(project.workspacePath)).sort()).toEqual([".easy-latex", ".gitignore", ...sources].sort());
    for (const file of sources) {
      expect(await readFile(path.join(project.workspacePath, file), "utf8"))
        .toBe(await readFile(path.join(source, file), "utf8"));
    }
  });

  it("recognizes the Vietnamese exam questions and correct choices in Visual", async () => {
    const { project } = await workspace.create("Exam", "exam-vi");
    const source = await readFile(path.join(project.workspacePath, "main.tex"), "utf8");
    const questions = parseVisualDocument(source).blocks.filter(block => block.exam);
    expect(questions.map(block => block.exam?.choices?.items.findIndex(item => item.isCorrect))).toEqual([2, 1, 0, 3]);
  });

  it("keeps root-document metadata valid after moving and deleting files", async () => {
    await writeFile(path.join(projectDirectory, "main.tex"), "\\documentclass{article}\\begin{document}Main\\end{document}");
    await writeFile(path.join(projectDirectory, "fallback.tex"), "\\documentclass{article}\\begin{document}Fallback\\end{document}");
    await mkdir(path.join(projectDirectory, "chapters"));
    await workspace.openPath(projectDirectory);
    await workspace.setRoot("main.tex");

    await workspace.movePath("main.tex", "chapters/paper.tex");
    expect(workspace.current()?.project.rootDocument).toBe("chapters/paper.tex");
    expect(JSON.parse(await readFile(path.join(projectDirectory, ".easy-latex", "project.json"), "utf8"))).toEqual({ rootDocument: "chapters/paper.tex" });

    await workspace.removePath("chapters");
    expect(workspace.current()?.project.rootDocument).toBe("fallback.tex");
    expect(JSON.parse(await readFile(path.join(projectDirectory, ".easy-latex", "project.json"), "utf8"))).toEqual({ rootDocument: "fallback.tex" });
  });
});
