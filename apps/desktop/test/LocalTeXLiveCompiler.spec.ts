import { chmod, mkdir, mkdtemp, readlink, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildLatexmkArguments, LocalTeXLiveCompiler } from "../src/main/services/compiler/LocalTeXLiveCompiler";
import {
  buildPortableFontconfigXml,
  parseOpenTypeFontMetadata
} from "../src/main/services/compiler/texlive/TeXLiveFontRegistry";
import {
  detectMissingTeXResources,
  extractDeclaredSourceResources,
  normalizeFontLookupKey
} from "../src/main/services/compiler/texlive/TeXLiveMissingPackageDetector";
import {
  buildManagedTeXLiveEnv,
  COMPACT_CORE_PACKAGES,
  MANAGED_TEXLIVE_YEAR,
  READY_MARKER_FILENAME,
  resolveCoreFormatPaths,
  resolveTeXLiveArch,
  resolveTeXLiveBinDir,
  resolveTeXLiveExecutable,
  resolveTlmgrInvocation
} from "../src/main/services/compiler/texlive/TeXLivePaths";
import { TeXLiveManager } from "../src/main/services/compiler/texlive/TeXLiveManager";
import {
  buildPackageCatalogFromTlpdb,
  parseTlpdbSummary,
  resolveMatchingTeXLiveRepository,
  resolveResourcesFromCatalog,
  saveCachedPackageCatalog,
  TeXLiveNetworkError,
  TeXLiveVersionMismatchError
} from "../src/main/services/compiler/texlive/TeXLiveRepository";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const SAMPLE_REMOTE_TLPDB = `name 00texlive.config
category TLCore
revision 71515
depend release/2026
depend revision/81402

name texlive-scripts
category TLCore
revision 81402
runfiles size=10
 texmf-dist/scripts/texlive/tlmgr.pl

name vntex
category Package
revision 50000
runfiles size=20
 texmf-dist/tex/latex/vntex/vietnam.sty
 texmf-dist/tex/latex/vntex/t5enc.def
 texmf-dist/fonts/tfm/vntex/vnr/vnr10.tfm

name booktabs
category Package
revision 60000
runfiles size=5
 texmf-dist/tex/latex/booktabs/booktabs.sty

name pgf
category Package
revision 70000
runfiles size=100
 texmf-dist/tex/latex/pgf/frontendlayer/tikz.sty
 texmf-dist/tex/generic/pgf/frontendlayer/tikz/libraries/tikzlibrarypositioning.code.tex

name tex-gyre
category Package
revision 65000
runfiles size=300
 texmf-dist/fonts/opentype/public/tex-gyre/texgyretermes-regular.otf
 texmf-dist/fonts/opentype/public/tex-gyre/texgyretermes-bold.otf

name babel-vietnamese
category Package
revision 61000
runfiles size=4
 texmf-dist/tex/generic/babel-vietnamese/vietnamese.ldf

name biblatex
category Package
revision 75000
runfiles size=50
 texmf-dist/tex/latex/biblatex/biblatex.sty
 texmf-dist/tex/latex/biblatex/bbx/authoryear.bbx

name ieeetran
category Package
revision 55000
runfiles size=12
 texmf-dist/bibtex/bst/ieeetran/IEEEtran.bst

name collection-latexrecommended
category Collection
revision 80000
runfiles size=1
 texmf-dist/tex/latex/booktabs/booktabs.sty
`;

async function createFakeManagedTeXLive(
  rootDir: string,
  installedPackages: string[] = ["pdftex", "latex", "xetex", "luatex", "bibtex", "biber", "latexmk"]
): Promise<void> {
  const binDir = resolveTeXLiveBinDir(rootDir);
  await mkdir(binDir, { recursive: true });
  await mkdir(path.join(rootDir, "tlpkg"), { recursive: true });
  await mkdir(path.join(rootDir, "texmf-local"), { recursive: true });
  await mkdir(path.join(rootDir, "texmf-dist"), { recursive: true });

  for (const tool of ["pdflatex", "xelatex", "lualatex", "bibtex", "biber", "latexmk", "tlmgr"] as const) {
    const exe = resolveTeXLiveExecutable(rootDir, tool);
    await writeFile(exe, "#!/bin/sh\nexit 0\n", "utf8");
    if (process.platform !== "win32") await chmod(exe, 0o755);
  }
  for (const fmtPath of resolveCoreFormatPaths(rootDir)) {
    await mkdir(path.dirname(fmtPath), { recursive: true });
    await writeFile(fmtPath, "fake-fmt", "utf8");
  }

  const localTlpdb = [
    "name 00texlive.config",
    "category TLCore",
    "depend release/2026",
    "depend revision/81402",
    "",
    "name texlive-scripts",
    "category TLCore",
    "revision 81402",
    "",
    ...installedPackages.flatMap((pkg) => [`name ${pkg}`, "category Package", "revision 1000", ""])
  ].join("\n");
  await writeFile(path.join(rootDir, "tlpkg", "texlive.tlpdb"), localTlpdb, "utf8");

  await writeFile(
    path.join(rootDir, READY_MARKER_FILENAME),
    JSON.stringify({
      schemaVersion: 1,
      texLiveYear: MANAGED_TEXLIVE_YEAR,
      architecture: resolveTeXLiveArch(),
      bootstrappedAt: Date.now(),
      repositoryUrl: "https://mirror.example.org/texlive/2026/tlnet"
    }),
    "utf8"
  );

  const catalog = buildPackageCatalogFromTlpdb(SAMPLE_REMOTE_TLPDB, {
    repositoryUrl: "https://mirror.example.org/texlive/2026/tlnet"
  });
  await saveCachedPackageCatalog(rootDir, catalog);
}

function buildSyntheticSfntWithNameTable(family: string, subfamily: string): Uint8Array {
  const encUtf16BE = (text: string): Buffer => {
    const out = Buffer.alloc(text.length * 2);
    for (let i = 0; i < text.length; i++) {
      out.writeUInt16BE(text.charCodeAt(i), i * 2);
    }
    return out;
  };
  const familyBytes = encUtf16BE(family);
  const subBytes = encUtf16BE(subfamily);
  const headerSize = 12 + 16; // offset table + 1 table record ('name')
  const nameHeaderSize = 6 + 2 * 12;
  const nameTableLength = nameHeaderSize + familyBytes.length + subBytes.length;
  const buf = Buffer.alloc(headerSize + nameTableLength);

  // SFNT header
  buf.write("OTTO", 0, "ascii");
  buf.writeUInt16BE(1, 4); // numTables
  // Table directory entry for 'name'
  buf.write("name", 12, "ascii");
  buf.writeUInt32BE(headerSize, 20); // offset
  buf.writeUInt32BE(nameTableLength, 24); // length

  // name table header
  buf.writeUInt16BE(0, headerSize); // format
  buf.writeUInt16BE(2, headerSize + 2); // count
  buf.writeUInt16BE(nameHeaderSize, headerSize + 4); // stringOffset

  // Record 0: Name ID 16 (Preferred Family)
  const rec0 = headerSize + 6;
  buf.writeUInt16BE(3, rec0); // platform Windows
  buf.writeUInt16BE(1, rec0 + 2); // Unicode BMP
  buf.writeUInt16BE(0x0409, rec0 + 4); // en-US
  buf.writeUInt16BE(16, rec0 + 6); // nameID
  buf.writeUInt16BE(familyBytes.length, rec0 + 8);
  buf.writeUInt16BE(0, rec0 + 10);

  // Record 1: Name ID 17 (Preferred Subfamily)
  const rec1 = rec0 + 12;
  buf.writeUInt16BE(3, rec1);
  buf.writeUInt16BE(1, rec1 + 2);
  buf.writeUInt16BE(0x0409, rec1 + 4);
  buf.writeUInt16BE(17, rec1 + 6);
  buf.writeUInt16BE(subBytes.length, rec1 + 8);
  buf.writeUInt16BE(familyBytes.length, rec1 + 10);

  familyBytes.copy(buf, headerSize + nameHeaderSize);
  subBytes.copy(buf, headerSize + nameHeaderSize + familyBytes.length);
  return buf;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
});

describe("LocalTeXLiveCompiler & managed TeX Live services", () => {
  it("maps pdfLaTeX, XeLaTeX, and LuaLaTeX to hardened latexmk arguments", () => {
    expect(buildLatexmkArguments("pdflatex", "/out", "main.tex")).toEqual([
      "-pdf",
      "-gg",
      "-f",
      "-interaction=nonstopmode",
      "-file-line-error",
      "-synctex=1",
      "-no-shell-escape",
      "-outdir=/out",
      "main.tex"
    ]);
    expect(buildLatexmkArguments("xelatex", "/out", "main.tex")).toContain("-xelatex");
    expect(buildLatexmkArguments("lualatex", "/out", "main.tex")).toContain("-lualatex");
  });

  it("isolates managed TeX Live environment from host TeX variables and configures Biber/security safely", () => {
    expect(resolveTeXLiveArch("darwin", "arm64")).toBe("universal-darwin");
    expect(resolveTeXLiveArch("darwin", "x64")).toBe("universal-darwin");
    expect(resolveTeXLiveArch("win32", "x64")).toBe("windows");
    expect(resolveTeXLiveArch("linux", "x64")).toBe("x86_64-linux");
    expect(resolveTeXLiveArch("linux", "arm64")).toBe("aarch64-linux");

    const env = buildManagedTeXLiveEnv("/app-data/texlive/2026", {
      platform: "darwin",
      arch: "arm64",
      baseEnv: {
        PATH: "/Library/TeX/texbin:/usr/local/bin:/usr/bin:/bin",
        TEXMFHOME: "/Users/someone/texmf",
        TEXINPUTS: "/evil/path",
        PAR_GLOBAL_TMPDIR: "/broken/biber",
        PERL5LIB: "/opt/homebrew/perl"
      }
    });

    expect(env.PATH).toBe(`/app-data/texlive/2026/bin/universal-darwin${path.delimiter}/usr/bin${path.delimiter}/bin`);
    expect(env.TEXINPUTS).toBeUndefined();
    expect(env.PAR_GLOBAL_TMPDIR).toBeUndefined();
    expect(env.PERL5LIB).toBeUndefined();
    expect(env.TEXMFHOME).toBe(path.join("/app-data/texlive/2026", "texmf-local"));
    expect(env.shell_escape).toBe("f");
    expect(env.openout_any).toBe("p");
    expect(env.max_print_line).toBe("1000");
    expect(env.TMPDIR?.endsWith(path.sep)).toBe(true);

    const winTlmgr = resolveTlmgrInvocation("C:\\EasyLaTeX\\texlive\\2026", "win32", "x64");
    expect(winTlmgr.command).toContain("perl.exe");
    expect(winTlmgr.prefixArgs[0]).toContain("tlmgr.pl");
  });

  it("detects missing packages, fonts, TikZ libraries, BibTeX styles, and ignores workspace assets", () => {
    const log = [
      "./main.tex:3: LaTeX Error: File `vietnam.sty' not found.",
      "! Package babel Error: Unknown option `vietnamese'. Either you misspelled it or the language definition file vietnamese.ldf was not found.",
      "./main.tex:4: Package fontspec Error:",
      '(fontspec)                The font "TeX Gyre Termes" cannot be found; this',
      "! Package tikz Error: I did not find the tikz library 'positioning'.",
      "I couldn't open style file IEEEtran.bst",
      "I couldn't open database file references.bib",
      "! LaTeX Error: File `chapters/intro.tex' not found.",
      "! LaTeX Error: File `figure1.png' not found.",
      "! Font T5/cmr/m/n/10=vnr10 at 10.0pt not loadable: Metric (TFM) file not found."
    ].join("\n");

    const detected = detectMissingTeXResources(log);
    expect(detected).toEqual(
      expect.arrayContaining([
        { kind: "file", name: "vietnam.sty" },
        { kind: "file", name: "vietnamese.ldf" },
        { kind: "package", name: "babel-vietnamese" },
        { kind: "font", name: "TeX Gyre Termes" },
        { kind: "file", name: "tikzlibrarypositioning.code.tex" },
        { kind: "file", name: "IEEEtran.bst" },
        { kind: "file", name: "vnr10.tfm" }
      ])
    );
    expect(detected.some((item) => item.name.includes("references.bib"))).toBe(false);
    expect(detected.some((item) => item.name.includes("chapters/intro.tex"))).toBe(false);
    expect(detected.some((item) => item.name.includes("figure1.png"))).toBe(false);

    const declared = extractDeclaredSourceResources(`
      \\documentclass{article}
      % \\usepackage{commented-out}
      \\usepackage{booktabs, listings}
      \\usepackage[vietnamese]{babel}
      \\usetikzlibrary{positioning, calc}
      \\setmainfont{TeX Gyre Termes}
      \\bibliographystyle{IEEEtran}
    `);
    expect(declared).toEqual(
      expect.arrayContaining([
        { kind: "file", name: "booktabs.sty" },
        { kind: "file", name: "listings.sty" },
        { kind: "file", name: "vietnamese.ldf" },
        { kind: "file", name: "tikzlibrarypositioning.code.tex" },
        { kind: "font", name: "TeX Gyre Termes" },
        { kind: "file", name: "IEEEtran.bst" }
      ])
    );
    expect(declared.some((item) => item.name.includes("commented-out"))).toBe(false);
    expect(normalizeFontLookupKey("TeX Gyre Termes")).toBe("texgyretermes");
  });

  it("parses texlive.tlpdb, resolves files & fonts to exact packages, and enforces matching TeX Live version", async () => {
    const summary = parseTlpdbSummary(SAMPLE_REMOTE_TLPDB);
    expect(summary.releaseYear).toBe("2026");
    expect(summary.revision).toBe(81402);
    expect(summary.scriptsRevision).toBe(81402);
    expect(summary.installedPackages.has("vntex")).toBe(true);
    expect(summary.installedPackages.has("collection-latexrecommended")).toBe(false);

    const catalog = buildPackageCatalogFromTlpdb(SAMPLE_REMOTE_TLPDB, {
      repositoryUrl: "https://mirror.example.org/tlnet"
    });
    const resolved = resolveResourcesFromCatalog(
      catalog,
      [
        { kind: "file", name: "vietnam.sty" },
        { kind: "file", name: "booktabs.sty" },
        { kind: "font", name: "TeX Gyre Termes" },
        { kind: "file", name: "tikzlibrarypositioning.code.tex" },
        { kind: "file", name: "IEEEtran.bst" },
        { kind: "file", name: "easy-latex-intentionally-missing.sty" }
      ],
      new Set(["booktabs"]) // already installed -> must be skipped
    );

    expect(resolved.packagesToInstall).toEqual(["vntex", "tex-gyre", "pgf", "ieeetran"]);
    expect(resolved.unresolved).toEqual([{ kind: "file", name: "easy-latex-intentionally-missing.sty" }]);

    // Verify strict version matching against a local filesystem mirror serving the wrong year (2027).
    const wrongYearMirror = await makeTempDir("easy-latex-mirror-2027-");
    const tlRoot = await makeTempDir("easy-latex-tl-root-");
    await mkdir(path.join(wrongYearMirror, "tlpkg"), { recursive: true });
    await writeFile(
      path.join(wrongYearMirror, "tlpkg", "texlive.tlpdb"),
      SAMPLE_REMOTE_TLPDB.replace("depend release/2026", "depend release/2027"),
      "utf8"
    );

    await expect(
      resolveMatchingTeXLiveRepository({
        rootDir: tlRoot,
        expectedYear: "2026",
        repositoryOverride: wrongYearMirror
      })
    ).rejects.toBeInstanceOf(TeXLiveVersionMismatchError);
  });

  it("parses OpenType SFNT name tables and generates portable fontconfig XML", () => {
    const sfnt = buildSyntheticSfntWithNameTable("TeX Gyre Termes", "Bold Italic");
    expect(parseOpenTypeFontMetadata(sfnt)).toEqual({
      family: "TeX Gyre Termes",
      subfamily: "Bold Italic"
    });

    const xml = buildPortableFontconfigXml("/Users/test/Easy LaTeX/texlive/2026", "darwin");
    expect(xml).toContain("/Users/test/Easy LaTeX/texlive/2026/texmf-dist/fonts/opentype");
    expect(xml).toContain("/System/Library/Fonts");
  });

  it("automatically downloads missing packages from the matching repo, caches them for shared reuse, and recompiles", async () => {
    const tlRoot = await makeTempDir("easy-latex-shared-tl-");
    const projectA = await makeTempDir("easy-latex-proj-a-");
    const projectB = await makeTempDir("easy-latex-proj-b-");
    await createFakeManagedTeXLive(tlRoot);

    await mkdir(path.join(projectA, ".easy-latex/build"), { recursive: true });
    await writeFile(
      path.join(projectA, "main.tex"),
      "\\documentclass{article}\n\\usepackage{vietnam}\n\\begin{document}Xin chào\\end{document}\n"
    );
    await mkdir(path.join(projectB, ".easy-latex/build"), { recursive: true });
    await writeFile(
      path.join(projectB, "main.tex"),
      "\\documentclass{article}\n\\usepackage{vietnam}\n\\begin{document}Dự án 2\\end{document}\n"
    );

    const installed = new Set<string>(["pdftex", "latex"]);
    const tlmgrCalls: string[][] = [];
    const manager = new TeXLiveManager({
      rootDirectory: tlRoot,
      runTlmgr: async (args) => {
        tlmgrCalls.push(args);
        const installIdx = args.indexOf("install");
        if (installIdx >= 0) {
          for (const pkg of args.slice(installIdx + 1)) installed.add(pkg);
          // Persist installed package into local tlpdb so future projects see it offline!
          const tlpdbPath = path.join(tlRoot, "tlpkg", "texlive.tlpdb");
          const current = await import("node:fs/promises").then((fs) => fs.readFile(tlpdbPath, "utf8"));
          const extra = args
            .slice(installIdx + 1)
            .map((pkg) => `\nname ${pkg}\ncategory Package\nrevision 50000\n`)
            .join("");
          await writeFile(tlpdbPath, `${current}${extra}`, "utf8");
        }
        return { exitCode: 0, output: "install: vntex [200k]\n" };
      }
    });

    const runLatexmk = vi.fn(async ({ args }: { args: string[] }) => {
      const outArg = args.find((arg) => arg.startsWith("-outdir="))!;
      const outDir = outArg.slice("-outdir=".length);
      if (!installed.has("vntex")) {
        const log = "./main.tex:2: LaTeX Error: File `vietnam.sty' not found.\n";
        await writeFile(path.join(outDir, "main.log"), log, "utf8");
        return { exitCode: 1, output: log, cancelled: false };
      }
      await writeFile(path.join(outDir, "main.pdf"), "%PDF-1.7 ok", "utf8");
      await writeFile(path.join(outDir, "main.synctex.gz"), "synctex", "utf8");
      await writeFile(path.join(outDir, "main.log"), "Output written on main.pdf\n", "utf8");
      return { exitCode: 0, output: "Latexmk: All targets up-to-date\n", cancelled: false };
    });

    const compiler = new LocalTeXLiveCompiler(manager, { runLatexmk });
    const statuses: string[] = [];

    // 1. Project A misses `vntex` -> auto-installs from matching repo and recompiles automatically!
    const resultA = await compiler.compile({
      workspacePath: projectA,
      outputDirectory: path.join(projectA, ".easy-latex/build"),
      rootDocument: "main.tex",
      engine: "pdflatex",
      onOutput: () => undefined,
      onStatus: (message) => statuses.push(message)
    });

    expect(resultA.success).toBe(true);
    expect(resultA.pdfPath).toBeDefined();
    expect(resultA.synctexPath).toBeDefined();
    expect(resultA.installedPackages).toEqual(["vntex"]);
    expect(tlmgrCalls).toHaveLength(1);
    expect(tlmgrCalls[0]).toContain("vntex");
    expect(statuses.some((s) => s.includes("Installing missing TeX Live packages"))).toBe(true);
    expect(statuses.some((s) => s.includes("Recompiling"))).toBe(true);

    // 2. Project B uses the same package while OFFLINE -> zero tlmgr calls, compiles on first try!
    const resultB = await compiler.compile({
      workspacePath: projectB,
      outputDirectory: path.join(projectB, ".easy-latex/build"),
      rootDocument: "main.tex",
      engine: "pdflatex",
      onOutput: () => undefined
    });
    expect(resultB.success).toBe(true);
    expect(resultB.installedPackages).toBeUndefined();
    expect(tlmgrCalls).toHaveLength(1);
  });

  it("reports offline connection required and omits broken PDF output so the latest PDF is kept", async () => {
    const tlRoot = await makeTempDir("easy-latex-offline-tl-");
    const projectDir = await makeTempDir("easy-latex-offline-proj-");
    await createFakeManagedTeXLive(tlRoot);
    await mkdir(path.join(projectDir, ".easy-latex/build"), { recursive: true });
    await writeFile(
      path.join(projectDir, "main.tex"),
      "\\documentclass{article}\n\\usepackage{fontspec}\n\\setmainfont{TeX Gyre Termes}\n\\begin{document}Hi\\end{document}\n"
    );

    const manager = new TeXLiveManager({
      rootDirectory: tlRoot,
      resolveRepository: () =>
        Promise.reject(new TeXLiveNetworkError("Offline", ["tex-gyre"])),
      runTlmgr: () =>
        Promise.resolve({
          exitCode: 1,
          output:
            "tlmgr: TLPDB::from_file could not get texlive.tlpdb from: http://127.0.0.1:1/offline-texlive/tlpkg/texlive.tlpdb\nMaybe the repository setting should be changed."
        })
    });

    const compiler = new LocalTeXLiveCompiler(manager, {
      runLatexmk: async ({ args }) => {
        const outDir = args.find((arg) => arg.startsWith("-outdir="))!.slice("-outdir=".length);
        // Simulate XeLaTeX writing a broken 714-byte nullfont PDF while reporting missing font.
        await writeFile(path.join(outDir, "main.pdf"), "%PDF-broken-nullfont", "utf8");
        const log = './main.tex:3: Package fontspec Error:\n(fontspec) The font "TeX Gyre Termes" cannot be found;\n';
        await writeFile(path.join(outDir, "main.log"), log, "utf8");
        return { exitCode: 1, output: log, cancelled: false };
      }
    });

    const result = await compiler.compile({
      workspacePath: projectDir,
      outputDirectory: path.join(projectDir, ".easy-latex/build"),
      rootDocument: "main.tex",
      engine: "xelatex",
      onOutput: () => undefined
    });

    expect(result.success).toBe(false);
    expect(result.offlineRequired).toBe(true);
    expect(result.missingPackages).toEqual(["tex-gyre"]);
    expect(result.pdfPath).toBeUndefined();
    expect(result.synctexPath).toBeUndefined();
    expect(result.errors[0]?.message).toMatch(/Internet connection required/i);
    expect(result.errors[0]?.message).toContain("tex-gyre");
  });

  it("fails over cleanly when a CTAN mirror is older than the local TeX Live installation", async () => {
    const tlRoot = await makeTempDir("easy-latex-failover-tl-");
    const projectDir = await makeTempDir("easy-latex-failover-proj-");
    await createFakeManagedTeXLive(tlRoot);
    await mkdir(path.join(projectDir, ".easy-latex/build"), { recursive: true });
    await writeFile(
      path.join(projectDir, "main.tex"),
      "\\documentclass{article}\n\\usepackage{booktabs}\n\\begin{document}Hi\\end{document}\n"
    );

    let booktabsInstalled = false;
    const reposTried: string[] = [];
    const manager = new TeXLiveManager({
      rootDirectory: tlRoot,
      resolveRepository: () =>
        Promise.resolve({
          url: "https://fresh.ctan.example.org/tlnet",
          year: "2026",
          revision: 81405,
          scriptsRevision: 81405,
          catalog: buildPackageCatalogFromTlpdb(SAMPLE_REMOTE_TLPDB, {
            repositoryUrl: "https://fresh.ctan.example.org/tlnet"
          })
        }),
      runTlmgr: (args) => {
        const repoIdx = args.indexOf("--repository");
        const repo = repoIdx >= 0 ? args[repoIdx + 1] ?? "" : "";
        reposTried.push(repo);
        if (repo.includes("mirror.example.org")) {
          return Promise.resolve({
            exitCode: 1,
            output: "tlmgr: Remote database seems to be older than the local installation"
          });
        }
        booktabsInstalled = true;
        return Promise.resolve({ exitCode: 0, output: "install: booktabs [10k]\n" });
      }
    });

    const compiler = new LocalTeXLiveCompiler(manager, {
      runLatexmk: async ({ args }) => {
        const outDir = args.find((arg) => arg.startsWith("-outdir="))!.slice("-outdir=".length);
        if (!booktabsInstalled) {
          const log = "./main.tex:2: LaTeX Error: File `booktabs.sty' not found.\n";
          await writeFile(path.join(outDir, "main.log"), log, "utf8");
          return { exitCode: 1, output: log, cancelled: false };
        }
        await writeFile(path.join(outDir, "main.pdf"), "%PDF-1.7 ok", "utf8");
        await writeFile(path.join(outDir, "main.log"), "Output written on main.pdf\n", "utf8");
        return { exitCode: 0, output: "ok", cancelled: false };
      }
    });

    const result = await compiler.compile({
      workspacePath: projectDir,
      outputDirectory: path.join(projectDir, ".easy-latex/build"),
      rootDocument: "main.tex",
      engine: "pdflatex",
      onOutput: () => undefined
    });

    expect(result.success).toBe(true);
    expect(reposTried).toEqual([
      "https://mirror.example.org/texlive/2026/tlnet",
      "https://fresh.ctan.example.org/tlnet"
    ]);
  });

  it("reports real missing-file diagnostics for non-CTAN files without misclassifying as offline", async () => {
    const tlRoot = await makeTempDir("easy-latex-nonctan-tl-");
    const projectDir = await makeTempDir("easy-latex-nonctan-proj-");
    await createFakeManagedTeXLive(tlRoot);
    await mkdir(path.join(projectDir, ".easy-latex/build"), { recursive: true });
    await writeFile(
      path.join(projectDir, "main.tex"),
      "\\documentclass{article}\n\\usepackage{easy-latex-intentionally-missing}\n\\begin{document}x\\end{document}\n"
    );

    const runTlmgr = vi.fn();
    const manager = new TeXLiveManager({ rootDirectory: tlRoot, runTlmgr });
    const compiler = new LocalTeXLiveCompiler(manager, {
      runLatexmk: async ({ args }) => {
        const outDir = args.find((arg) => arg.startsWith("-outdir="))!.slice("-outdir=".length);
        const log = "./main.tex:2: LaTeX Error: File `easy-latex-intentionally-missing.sty' not found.\n./main.tex:2: Emergency stop.\n";
        await writeFile(path.join(outDir, "main.log"), log, "utf8");
        return { exitCode: 1, output: log, cancelled: false };
      }
    });

    const result = await compiler.compile({
      workspacePath: projectDir,
      outputDirectory: path.join(projectDir, ".easy-latex/build"),
      rootDocument: "main.tex",
      engine: "pdflatex",
      onOutput: () => undefined
    });

    expect(result.success).toBe(false);
    expect(result.offlineRequired).toBeUndefined();
    expect(runTlmgr).not.toHaveBeenCalled();
    expect(result.errors[0]?.message).toContain("easy-latex-intentionally-missing.sty");
  });

  it("rejects rootDocument paths escaping the active workspace", async () => {
    const tlRoot = await makeTempDir("easy-latex-escape-tl-");
    const parentDir = await makeTempDir("easy-latex-escape-parent-");
    const projectDir = path.join(parentDir, "project");
    await mkdir(path.join(projectDir, ".easy-latex/build"), { recursive: true });
    await writeFile(path.join(parentDir, "outside.tex"), "\\documentclass{article}", "utf8");
    await createFakeManagedTeXLive(tlRoot);

    const compiler = new LocalTeXLiveCompiler(new TeXLiveManager({ rootDirectory: tlRoot }));
    await expect(
      compiler.compile({
        workspacePath: projectDir,
        outputDirectory: path.join(projectDir, ".easy-latex/build"),
        rootDocument: "../outside.tex",
        engine: "pdflatex",
        onOutput: () => undefined
      })
    ).rejects.toThrow(/escapes/i);
  });

  it("defines a deduplicated curated core package list without heavy optional font suites", () => {
    expect(new Set(COMPACT_CORE_PACKAGES).size).toBe(COMPACT_CORE_PACKAGES.length);
    for (const expected of [
      "metafont",
      "mfware",
      "modes",
      "vntex",
      "babel-vietnamese",
      "polyglossia",
      "booktabs",
      "siunitx",
      "mathtools",
      "pgf",
      "pgfplots",
      "tcolorbox",
      "biblatex",
      "natbib",
      "listings",
      "algorithm2e",
      "beamer",
      "exam"
    ]) {
      expect(COMPACT_CORE_PACKAGES).toContain(expected);
    }
    expect(COMPACT_CORE_PACKAGES).not.toContain("tex-gyre");
    expect(COMPACT_CORE_PACKAGES).not.toContain("newtx");
    expect(COMPACT_CORE_PACKAGES).not.toContain("lipsum");
  });

  it("seeds offline from a bundled TeX Live directory while preserving relative symlinks", async () => {
    const seedDir = await makeTempDir("easy-latex-seed-src-");
    const targetParent = await makeTempDir("easy-latex-seed-dst-");
    const targetRoot = path.join(targetParent, "texlive-2026");

    await createFakeManagedTeXLive(seedDir, ["pdftex", "latex", "vntex", "pgf", "beamer"]);
    if (process.platform !== "win32") {
      const binDir = resolveTeXLiveBinDir(seedDir);
      const tlmgrScript = path.join(seedDir, "texmf-dist", "scripts", "texlive", "tlmgr.pl");
      await mkdir(path.dirname(tlmgrScript), { recursive: true });
      await writeFile(tlmgrScript, "#!/usr/bin/env perl\n", "utf8");
      await rm(path.join(binDir, "tlmgr"), { force: true });
      await symlink("../../texmf-dist/scripts/texlive/tlmgr.pl", path.join(binDir, "tlmgr"));
    }

    const resolveRepository = vi.fn(() => Promise.reject(new Error("must not touch network during offline seed")));
    const manager = new TeXLiveManager({
      rootDirectory: targetRoot,
      seedDirectory: seedDir,
      resolveRepository
    });

    await manager.ensureReady();

    expect(resolveRepository).not.toHaveBeenCalled();
    const status = await manager.getStatus();
    expect(status.installed).toBe(true);
    expect(status.offlineReady).toBe(true);
    expect(status.installedPackageCount).toBeGreaterThanOrEqual(5);

    if (process.platform !== "win32") {
      const copiedTlmgrLink = await readlink(path.join(resolveTeXLiveBinDir(targetRoot), "tlmgr"));
      expect(copiedTlmgrLink).toBe("../../texmf-dist/scripts/texlive/tlmgr.pl");
      expect(copiedTlmgrLink).not.toContain(seedDir);
    }
  });

  it("uses a space-free TMPDIR with trailing separator when the managed TeX Live root contains spaces", () => {
    const spacedRoot = "/Users/example/Library/Application Support/@easy-latex/desktop/texlive/2026";
    const env = buildManagedTeXLiveEnv(spacedRoot, { platform: "darwin", arch: "arm64", baseEnv: {} });
    expect(env.TMPDIR).toBeDefined();
    expect(env.TMPDIR).not.toMatch(/\s/);
    expect(env.TMPDIR?.endsWith("/")).toBe(true);
    expect(env.TEMP).not.toMatch(/\s/);
  });

  it("self-heals an existing installation missing core .fmt files from a valid bundled seed offline", async () => {
    const seedDir = await makeTempDir("easy-latex-heal-seed-");
    const brokenRoot = await makeTempDir("easy-latex-heal-broken-");

    await createFakeManagedTeXLive(seedDir, ["pdftex", "latex", "vntex", "pgf", "beamer"]);
    await createFakeManagedTeXLive(brokenRoot, ["pdftex", "latex"]);
    // Simulate a broken install whose formats failed to generate.
    for (const fmtPath of resolveCoreFormatPaths(brokenRoot)) {
      await rm(fmtPath, { force: true });
    }

    const resolveRepository = vi.fn(() => Promise.reject(new Error("must repair offline from seed")));
    const manager = new TeXLiveManager({
      rootDirectory: brokenRoot,
      seedDirectory: seedDir,
      resolveRepository
    });

    expect((await manager.getStatus()).installed).toBe(false);
    await manager.ensureReady();

    expect(resolveRepository).not.toHaveBeenCalled();
    const status = await manager.getStatus();
    expect(status.installed).toBe(true);
    expect(status.offlineReady).toBe(true);
    expect(status.installedPackageCount).toBeGreaterThanOrEqual(5);
  });

  it("detects METAFONT bitmap generator packages when pdfTeX fails with Font <name> at <dpi> not found", () => {
    const detected = detectMissingTeXResources(
      "!pdfTeX error: pdflatex (file tcrm1200): Font tcrm1200 at 600 not found\n ==> Fatal error occurred, no output PDF file produced!"
    );
    expect(detected).toContainEqual({ kind: "file", name: "tcrm1200.pfb" });
    expect(detected).toContainEqual({ kind: "file", name: "tcrm1200.tfm" });
    expect(detected).toContainEqual({ kind: "file", name: "tcrm1200.mf" });
    expect(detected).toContainEqual({ kind: "package", name: "metafont" });
    expect(detected).toContainEqual({ kind: "package", name: "mfware" });
    expect(detected).toContainEqual({ kind: "package", name: "modes" });
  });
});
