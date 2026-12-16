import { cp, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { ArtifactRegistry } from "../src/main/services/compiler/ArtifactRegistry";
import { LocalTeXLiveCompiler } from "../src/main/services/compiler/LocalTeXLiveCompiler";
import { TeXLiveManager } from "../src/main/services/compiler/texlive/TeXLiveManager";
import { TikzPreviewCompiler } from "../src/main/services/compiler/TikzPreviewCompiler";
import type { CompilerRequest } from "../src/main/services/compiler/CompilerBackend";
import { projectTemplates, type ProjectTemplate } from "../src/templates/catalog";
import { templateFiles } from "../src/templates/sources";

const fixtureRoot = path.resolve(import.meta.dirname, "fixtures/compiler");
const integration = describe.runIf(process.env.EASY_LATEX_COMPILER_INTEGRATION === "1");

let sharedTeXLiveRoot = "";
let ownTeXLiveRoot = false;
let sharedManager: TeXLiveManager;

async function withProject(
  fixture: string | ProjectTemplate,
  run: (compiler: LocalTeXLiveCompiler, request: CompilerRequest) => Promise<void>,
  managerOverride?: TeXLiveManager
): Promise<void> {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), "easy-latex-integration-"));
  try {
    if (typeof fixture === "string") {
      await cp(path.join(fixtureRoot, fixture), workspacePath, { recursive: true });
    } else {
      for (const [name, content] of templateFiles(fixture.id)) {
        await writeFile(path.join(workspacePath, name), content);
      }
    }
    const outputDirectory = path.join(workspacePath, ".easy-latex/build");
    await mkdir(outputDirectory, { recursive: true });
    const compiler = new LocalTeXLiveCompiler(managerOverride ?? sharedManager);
    await run(compiler, {
      workspacePath,
      outputDirectory,
      rootDocument: "main.tex",
      engine: "pdflatex",
      onOutput: () => undefined
    });
  } finally {
    await rm(workspacePath, { recursive: true, force: true });
  }
}

integration("Local managed TeX Live compiler integration", () => {
  beforeAll(async () => {
    const configuredRoot = process.env.EASY_LATEX_TEXLIVE_ROOT?.trim();
    if (configuredRoot) {
      sharedTeXLiveRoot = configuredRoot;
      ownTeXLiveRoot = false;
    } else {
      sharedTeXLiveRoot = await mkdtemp(path.join(os.tmpdir(), "easy-latex-texlive-it-"));
      ownTeXLiveRoot = true;
    }
    sharedManager = new TeXLiveManager({
      rootDirectory: sharedTeXLiveRoot,
      seedDirectory: path.resolve(import.meta.dirname, "../resources/texlive"),
      ...(process.env.EASY_LATEX_TEXLIVE_REPOSITORY?.trim()
        ? { repositoryOverride: process.env.EASY_LATEX_TEXLIVE_REPOSITORY.trim() }
        : {})
    });
    await sharedManager.ensureReady();
  }, 300_000);

  afterAll(async () => {
    if (ownTeXLiveRoot && sharedTeXLiveRoot) {
      await rm(sharedTeXLiveRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it.each([
    ["pdflatex-basic", "pdflatex"],
    ["pdflatex-vietnamese", "pdflatex"],
    ["xelatex-unicode", "xelatex"],
    ["lualatex-unicode", "lualatex"],
    ["bibtex", "pdflatex"],
    ["biber", "pdflatex"],
    ["packages", "pdflatex"],
    ["multifile", "pdflatex"]
  ] as const)(
    "compiles %s with %s directly on the machine (auto-installing missing packages when needed)",
    async (fixture, engine) => {
      await withProject(fixture, async (compiler, request) => {
        const result = await compiler.compile({ ...request, engine });
        expect(result.success, result.log.slice(-6000)).toBe(true);
        expect(result.errors).toEqual([]);
        expect(result.pdfPath).toBeDefined();
        expect(result.synctexPath).toBeDefined();
      });
    },
    240_000
  );

  it.each(projectTemplates)("compiles built-in template $id with pdfLaTeX", async template => {
    await withProject(template, async (compiler, request) => {
      const result = await compiler.compile(request);
      expect(result.success, result.log.slice(-3000)).toBe(true);
      expect(result.errors).toEqual([]);
      expect(result.pdfPath).toBeDefined();
    });
  }, 60_000);

  it("compiles a new project completely offline once required packages exist in the shared TeX Live cache", async () => {
    const offlineManager = new TeXLiveManager({
      rootDirectory: sharedTeXLiveRoot,
      repositoryOverride: "http://127.0.0.1:1/offline-texlive"
    });
    await withProject(
      "pdflatex-vietnamese",
      async (compiler, request) => {
        const result = await compiler.compile(request);
        expect(result.success, result.log.slice(-4000)).toBe(true);
        expect(result.offlineRequired).toBeUndefined();
        expect(result.pdfPath).toBeDefined();
        expect(result.synctexPath).toBeDefined();
      },
      offlineManager
    );
  }, 60_000);

  it("reports offline network required and preserves the previous PDF when a missing TeX Live package cannot be downloaded", async () => {
    const offlineManager = new TeXLiveManager({
      rootDirectory: sharedTeXLiveRoot,
      repositoryOverride: "http://127.0.0.1:1/offline-texlive"
    });
    await withProject(
      "pdflatex-basic",
      async (compiler, request) => {
        // 1. First compile succeeds offline and produces a valid PDF snapshot.
        const initial = await compiler.compile(request);
        expect(initial.success).toBe(true);
        const registry = new ArtifactRegistry();
        const previousUrl = await registry.registerPdf(initial.pdfPath!, request.outputDirectory);
        const previousBytes = await readFile(registry.resolve(previousUrl)!);

        // 2. Add a real TeX Live package not yet installed (`lipsum` is not in compact core or other fixtures).
        await writeFile(
          path.join(request.workspacePath, "main.tex"),
          "\\documentclass{article}\n\\usepackage{lipsum}\n\\begin{document}\n\\lipsum[1]\n\\end{document}\n",
          "utf8"
        );
        const offlineFail = await compiler.compile(request);
        expect(offlineFail.success).toBe(false);
        expect(offlineFail.offlineRequired).toBe(true);
        expect(offlineFail.pdfPath).toBeUndefined();
        expect(offlineFail.missingPackages).toContain("lipsum");
        expect(offlineFail.errors.some((err) => /Internet connection required/i.test(err.message))).toBe(true);
        // Previous PDF snapshot bytes remain intact!
        expect(await readFile(registry.resolve(previousUrl)!)).toEqual(previousBytes);
      },
      offlineManager
    );
  }, 90_000);

  it.each([
    {
      name: "article with a preamble macro",
      engine: "pdflatex",
      preamble: "\\documentclass{article}\n\\newcommand{\\diagramWidth}{1}",
      drawing: "\\draw (0,0) -- (\\diagramWidth,1);",
      pageOverlay: false
    },
    {
      name: "book with Vietnamese labels and a TikZ library",
      engine: "xelatex",
      preamble:
        "\\documentclass{book}\n\\usepackage{fontspec}\n\\setmainfont{TeX Gyre Termes}\n\\usepackage{tikz}\n\\usetikzlibrary{positioning}",
      drawing: "\\node (start) {Tiếng Việt};\n\\node[right=of start] (end) {End};\n\\draw (start) -- (end);",
      label: "Tiếng Việt",
      pageOverlay: false
    },
    {
      name: "report with a project file in the preamble",
      engine: "lualatex",
      preamble: "\\documentclass{report}\n\\usepackage{tikz}\n\\input{diagram-settings.tex}",
      drawing: "\\draw[project line] (0,0) rectangle (2,1);",
      projectFile: "\\tikzset{project line/.style={blue,thick}}",
      pageOverlay: false
    },
    {
      name: "A4 report cover with page-relative coordinates",
      engine: "pdflatex",
      preamble: "\\documentclass[a4paper]{report}\n\\usepackage{tikz}\n\\usetikzlibrary{calc}",
      drawing: "\\draw ($(current page.north west)+(1cm,-1cm)$) rectangle ($(current page.south east)+(-1cm,1cm)$);",
      pageOverlay: true
    }
  ] as const)(
    "renders a TikZ preview for $name using $engine",
    async (entry) => {
      await withProject("pdflatex-basic", async (compiler, { workspacePath }) => {
        if ("projectFile" in entry) {
          await writeFile(path.join(workspacePath, "diagram-settings.tex"), entry.projectFile);
        }
        const options = entry.pageOverlay ? "[remember picture,overlay]" : "";
        const tikz = new TikzPreviewCompiler(compiler, () => workspacePath);
        const data = await tikz.preview({
          workspacePath,
          engine: entry.engine,
          preamble: entry.preamble,
          source: "\\begin{tikzpicture}" + options + "\n" + entry.drawing + "\n\\end{tikzpicture}"
        });
        const task = getDocument({ data, disableFontFace: true, useSystemFonts: false });
        try {
          const pdf = await task.promise;
          expect(pdf.numPages).toBe(1);
          const page = await pdf.getPage(1);
          const { width, height } = page.getViewport({ scale: 1 });
          if (entry.pageOverlay) {
            expect(Math.round(width)).toBe(595);
            expect(Math.round(height)).toBe(842);
          } else {
            expect(width).toBeLessThan(210);
            expect(height).toBeLessThan(90);
          }
          const { fnArray, argsArray } = await page.getOperatorList();
          expect(
            fnArray.some((fn, index) => {
              const args: unknown = argsArray[index];
              return fn === OPS.constructPath && Array.isArray(args) && args[0] === OPS.stroke;
            })
          ).toBe(true);
          if ("label" in entry) {
            const content = await page.getTextContent();
            const text = content.items.flatMap((item) => ("str" in item ? [item.str] : [])).join(" ");
            expect(text.normalize("NFC")).toContain(entry.label);
          }
        } finally {
          await task.destroy();
        }
      });
    },
    180_000
  );

  it("recovers the TikZ preview queue after a diagram fails to compile", async () => {
    await withProject("pdflatex-basic", async (compiler, { workspacePath, engine }) => {
      const tikz = new TikzPreviewCompiler(compiler, () => workspacePath);
      const preamble = "\\documentclass{article}";
      const failed = tikz.preview({
        workspacePath,
        engine,
        preamble: preamble + "\n\\usepackage{easy-latex-intentionally-missing}",
        source: "\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}"
      });
      const next = tikz.preview({
        workspacePath,
        engine,
        preamble,
        source: "\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}"
      });
      await expect(failed).rejects.toThrow("TikZ preview could not be compiled");
      expect(Buffer.from((await next).subarray(0, 4)).toString()).toBe("%PDF");
    });
  }, 120_000);

  it("reports the missing-package root cause from a real failed compile", async () => {
    await withProject("broken", async (compiler, request) => {
      const result = await compiler.compile(request);
      expect(result.success).toBe(false);
      expect(result.offlineRequired).toBeUndefined();
      expect(result.errors.some((error) => error.message.includes("easy-latex-intentionally-missing.sty"))).toBe(true);
      expect(result.errors.some((error) => /Emergency stop|Fatal error/i.test(error.message))).toBe(false);
    });
  }, 120_000);

  it("retries a cached failure when a runtime gains a previously missing package", async () => {
    await withProject("broken", async (compiler, request) => {
      expect((await compiler.compile(request)).success).toBe(false);
      await writeFile(
        path.join(request.workspacePath, "easy-latex-intentionally-missing.sty"),
        "\\ProvidesPackage{easy-latex-intentionally-missing}\n"
      );
      const retried = await compiler.compile(request);
      expect(retried.success, retried.log.slice(-6000)).toBe(true);
      expect(retried.errors).toEqual([]);
    });
  }, 120_000);

  it("produces a PDF with BibTeX errors and preserves the previous preview snapshot", async () => {
    await withProject("bibtex", async (compiler, request) => {
      const successful = await compiler.compile(request);
      expect(successful.success).toBe(true);
      const registry = new ArtifactRegistry();
      const previousUrl = await registry.registerPdf(successful.pdfPath!, request.outputDirectory);
      const previousBytes = await readFile(registry.resolve(previousUrl)!);
      const root = path.join(request.workspacePath, "main.tex");
      const source = await readFile(root, "utf8");
      const originalTime = await stat(root);
      await writeFile(root, source.replace("\\end{document}", "\\bibliographystyle{unsrt}\n\\end{document}"));
      await utimes(root, originalTime.atime, originalTime.mtime);
      const failed = await compiler.compile(request);
      expect(failed.success).toBe(false);
      expect(failed.errors.some((error) => /BibTeX: Illegal, another \\bibstyle command/.test(error.message))).toBe(true);
      expect(failed.pdfPath).toBeDefined();
      expect((await readFile(failed.pdfPath!)).subarray(0, 4).toString()).toBe("%PDF");
      expect(await readFile(registry.resolve(previousUrl)!)).toEqual(previousBytes);
      await writeFile(root, source);
      const repaired = await compiler.compile(request);
      expect(repaired.success, repaired.log.slice(-6000)).toBe(true);
      expect(repaired.errors).toEqual([]);
    });
  }, 120_000);

  it("produces a preview after a recoverable LaTeX error and clears it on a fatal build", async () => {
    await withProject("broken", async (compiler, request) => {
      const root = path.join(request.workspacePath, "main.tex");
      const fatalSource = await readFile(root, "utf8");
      await writeFile(root, "\\documentclass{article}\n\\begin{document}\n\\undefinedCommand\nPreview text.\n\\end{document}");
      const recoverable = await compiler.compile(request);
      expect(recoverable.success).toBe(false);
      expect(recoverable.errors.some((error) => /Undefined control sequence/.test(error.message))).toBe(true);
      expect(recoverable.pdfPath).toBeDefined();
      await writeFile(root, fatalSource);
      const fatal = await compiler.compile(request);
      expect(fatal.success).toBe(false);
      expect(fatal.pdfPath).toBeUndefined();
      expect(fatal.synctexPath).toBeUndefined();
    });
  }, 120_000);

  it("cancels an active local compile cleanly", async () => {
    await withProject("cancel", async (compiler, request) => {
      let running!: () => void;
      const started = new Promise<void>((resolve) => {
        running = resolve;
      });
      const build = compiler.compile({
        ...request,
        onOutput: (chunk) => {
          if (chunk.includes("entering extended mode")) running();
        }
      });
      await Promise.race([
        started,
        build.then(() => {
          throw new Error("Compiler exited before starting the cancellation fixture");
        })
      ]);
      const cancelledAt = performance.now();
      expect(await compiler.cancel()).toBe(true);
      const result = await build;
      expect(result.cancelled).toBe(true);
      expect(result.success).toBe(false);
      expect(performance.now() - cancelledAt).toBeLessThan(10_000);
    });
  }, 30_000);
});
