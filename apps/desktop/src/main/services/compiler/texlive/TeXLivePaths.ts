import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const MANAGED_TEXLIVE_YEAR = "2026";
export const READY_MARKER_FILENAME = ".easy-latex-texlive-ready.json";

/**
 * Compact core TeX Live 2026 package set providing pdfLaTeX, XeLaTeX, LuaLaTeX,
 * BibTeX, Biber, SyncTeX, latexmk, essential base macros/fonts, plus a curated set
 * of widely used LaTeX packages (Vietnamese, tables/layout, math, TikZ/pgfplots,
 * BibLaTeX/natbib, listings/algorithms, Beamer/exam) for fast offline compilation.
 * Additional packages and heavy font suites (e.g. tex-gyre, newtx, lipsum)
 * are downloaded automatically on demand from the matching TeX Live repository.
 */
export const COMPACT_CORE_PACKAGES: readonly string[] = [
  // Core engines, LaTeX kernel & base macros/fonts
  "pdftex",
  "latex-bin",
  "latex",
  "latexconfig",
  "latex-fonts",
  "l3kernel",
  "l3packages",
  "tools",
  "amsmath",
  "amscls",
  "amsfonts",
  "graphics",
  "graphics-def",
  "graphics-cfg",
  "cm",
  "ec",
  "lm",
  "metafont",
  "mfware",
  "modes",
  "etex",
  "etex-pkg",
  "knuth-lib",
  "plain",
  "babel",
  "babel-english",
  "pdftexcmds",
  "infwarerr",
  "kvoptions",
  "kvsetkeys",
  "ltxcmds",
  "hycolor",
  "atbegshi",
  "atveryend",
  "auxhook",
  "bigintcalc",
  "bitset",
  "etoolbox",
  "gettitlestring",
  "hobsub",
  "intcalc",
  "kvdefinekeys",
  "letltxmacro",
  "pdfescape",
  "refcount",
  "rerunfilecheck",
  "stringenc",
  "uniquecounter",
  "url",
  "hyperref",
  "xcolor",
  "geometry",
  "xetex",
  "dvipdfmx",
  "dvips",
  "glyphlist",
  "xetexconfig",
  "fontspec",
  "euenc",
  "luatex",
  "luahbtex",
  "luatex85",
  "luaotfload",
  "luatexbase",
  "lualibs",
  "ctablestack",
  "unicode-data",
  "preview",
  "bibtex",
  "biber",
  "latexmk",

  // Curated popular packages — Group 1: Vietnamese & multilingual support
  "vntex",
  "babel-vietnamese",
  "hyphen-vietnamese",
  "polyglossia",
  "csquotes",

  // Curated popular packages — Group 2: Tables, lists, math & document layout
  "booktabs",
  "multirow",
  "makecell",
  "enumitem",
  "fancyhdr",
  "titlesec",
  "setspace",
  "parskip",
  "caption",
  "float",
  "wrapfig",
  "microtype",
  "footmisc",
  "appendix",
  "tocbibind",
  "pdflscape",
  "pdfpages",
  "soul",
  "ulem",
  "colortbl",
  "framed",
  "siunitx",
  "mathtools",
  "cancel",

  // Curated popular packages — Group 3: Graphics, plots & content boxes
  "pgf",
  "pgfplots",
  "tcolorbox",
  "pdfcol",
  "tikzfill",
  "listingsutf8",
  "adjustbox",
  "standalone",

  // Curated popular packages — Group 4: Citations & bibliographies
  "natbib",
  "biblatex",
  "cite",

  // Curated popular packages — Group 5: Code listings & algorithms
  "listings",
  "algorithm2e",
  "ifoddpage",
  "relsize",
  "algorithms",
  "algorithmicx",

  // Curated popular packages — Group 7: Presentations & exams
  "beamer",
  "exam"
];

export type TeXLiveToolName =
  | "pdflatex"
  | "xelatex"
  | "lualatex"
  | "bibtex"
  | "biber"
  | "latexmk"
  | "tlmgr"
  | "fmtutil-sys"
  | "mktexlsr"
  | "kpsewhich"
  | "luaotfload-tool";

export function resolveCoreFormatPaths(rootDir: string): string[] {
  return [
    path.join(rootDir, "texmf-var", "web2c", "pdftex", "pdflatex.fmt"),
    path.join(rootDir, "texmf-var", "web2c", "xetex", "xelatex.fmt"),
    path.join(rootDir, "texmf-var", "web2c", "luahbtex", "lualatex.fmt")
  ];
}

export function resolveTeXLiveArch(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  if (platform === "darwin") return "universal-darwin";
  if (platform === "win32") return "windows";
  if (platform === "linux") {
    if (arch === "arm64") return "aarch64-linux";
    return "x86_64-linux";
  }
  throw new Error(`Unsupported operating system for managed TeX Live: ${platform} (${arch})`);
}

export function resolveTeXLiveBinDir(
  rootDir: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  return path.join(rootDir, "bin", resolveTeXLiveArch(platform, arch));
}

export function resolveTeXLiveExecutable(
  rootDir: string,
  tool: TeXLiveToolName,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  const binDir = resolveTeXLiveBinDir(rootDir, platform, arch);
  if (platform === "win32") {
    const ext = tool === "tlmgr" ? ".bat" : ".exe";
    return path.join(binDir, `${tool}${ext}`);
  }
  return path.join(binDir, tool);
}

/**
 * Resolves the direct command + base arguments to run `tlmgr` with `shell: false`
 * across macOS, Linux, and Windows (avoiding `.bat` shell invocation on Windows).
 */
export function resolveTlmgrInvocation(
  rootDir: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): { command: string; prefixArgs: string[] } {
  if (platform === "win32") {
    const perlExe = path.join(rootDir, "tlpkg", "tlperl", "bin", "perl.exe");
    const tlmgrScript = path.join(rootDir, "texmf-dist", "scripts", "texlive", "tlmgr.pl");
    return { command: perlExe, prefixArgs: [tlmgrScript] };
  }
  return {
    command: resolveTeXLiveExecutable(rootDir, "tlmgr", platform, arch),
    prefixArgs: []
  };
}

/**
 * Resolves a Perl executable for running `install-tl` (bundled tlperl on Windows,
 * standard system Perl on macOS/Linux).
 */
export function resolveInstallTlPerl(
  installerDir: string,
  platform: NodeJS.Platform = process.platform,
  fileExists: (candidate: string) => boolean = existsSync
): string {
  if (platform === "win32") {
    return path.join(installerDir, "tlpkg", "tlperl", "bin", "perl.exe");
  }
  const candidates = ["/usr/bin/perl", "/usr/local/bin/perl", "/opt/homebrew/bin/perl"];
  return candidates.find((candidate) => fileExists(candidate)) ?? "perl";
}

export function resolveBundledXzExecutable(
  rootDir: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  fileExists: (candidate: string) => boolean = existsSync
): string | null {
  const tlArch = resolveTeXLiveArch(platform, arch);
  const bundledCandidates =
    platform === "win32"
      ? [path.join(rootDir, "tlpkg", "installer", "xz", "xz.exe")]
      : [
          path.join(rootDir, "tlpkg", "installer", "xz", `xz.${tlArch}`),
          "/usr/bin/xz",
          "/opt/homebrew/bin/xz",
          "/usr/local/bin/xz"
        ];
  return bundledCandidates.find((candidate) => fileExists(candidate)) ?? null;
}

/**
 * Upstream TeX Live `tlmgr` passes `--status-file=$TMPDIR/...` to `fmtutil-sys` without
 * shell-quoting `$TMPDIR`. When the managed TeX Live root lives under a path with spaces
 * (e.g. macOS `~/Library/Application Support/Easy LaTeX/...`), placing `TMPDIR` inside the
 * root causes `fmtutil-sys` to abort with exit 255 and leave `.fmt` files unbuilt.
 * Always select a space-free temporary directory when `rootDir` contains whitespace.
 */
function resolveSpaceFreeTmpDir(
  rootDir: string,
  defaultTmpDir: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (!/\s/.test(defaultTmpDir)) return defaultTmpDir;
  const hash = createHash("sha256").update(path.resolve(rootDir)).digest("hex").slice(0, 12);
  const systemTmp = os.tmpdir();
  if (systemTmp && !/\s/.test(systemTmp)) {
    return path.join(systemTmp, "easy-latex-texlive-tmp", hash);
  }
  if (platform !== "win32") {
    return path.join("/tmp", "easy-latex-texlive-tmp", hash);
  }
  return defaultTmpDir;
}

export function resolveManagedCachePaths(
  rootDir: string,
  platform: NodeJS.Platform = process.platform
): {
  cacheDir: string;
  homeDir: string;
  tmpDir: string;
  fontConfigFile: string;
  fontCacheDir: string;
  localFontsDir: string;
  remoteCatalogFile: string;
} {
  const cacheDir = path.join(rootDir, "cache");
  return {
    cacheDir,
    homeDir: path.join(cacheDir, "home"),
    tmpDir: resolveSpaceFreeTmpDir(rootDir, path.join(cacheDir, "tmp"), platform),
    fontConfigFile: path.join(rootDir, "texmf-config", "fonts", "fonts.conf"),
    fontCacheDir: path.join(rootDir, "texmf-var", "fonts", "cache"),
    localFontsDir: path.join(rootDir, "texmf-local", "tex", "latex", "easy-latex-fonts"),
    remoteCatalogFile: path.join(cacheDir, "remote-catalog.json")
  };
}

const HOST_ENV_VARS_TO_STRIP = [
  "TEXMF",
  "TEXMFDIST",
  "TEXMFMAIN",
  "TEXMFLOCAL",
  "TEXMFHOME",
  "TEXMFVAR",
  "TEXMFCONFIG",
  "TEXMFSYSVAR",
  "TEXMFSYSCONFIG",
  "TEXMFCNF",
  "TEXMFCACHE",
  "TEXINPUTS",
  "BIBINPUTS",
  "BSTINPUTS",
  "MFINPUTS",
  "MPINPUTS",
  "TFMFONTS",
  "T1FONTS",
  "OPENTYPEFONTS",
  "TTFONTS",
  "OSFONTDIR",
  "PERL5LIB",
  "PERLLIB",
  "PAR_GLOBAL_TMPDIR",
  "PAR_TMPDIR",
  "FONTCONFIG_FILE",
  "FONTCONFIG_PATH"
];

/**
 * Builds a clean, isolated child-process environment strictly scoped to Easy LaTeX's
 * app-managed TeX Live tree. Never inherits host TeX Live / MacTeX / MiKTeX paths.
 */
export function buildManagedTeXLiveEnv(
  rootDir: string,
  options: {
    platform?: NodeJS.Platform;
    arch?: string;
    baseEnv?: NodeJS.ProcessEnv;
    includeSystemPathForInstaller?: boolean;
  } = {}
): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const baseEnv = options.baseEnv ?? process.env;
  const binDir = resolveTeXLiveBinDir(rootDir, platform, arch);
  const paths = resolveManagedCachePaths(rootDir, platform);

  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (HOST_ENV_VARS_TO_STRIP.includes(key.toUpperCase())) continue;
    env[key] = value;
  }

  const safeSystemDirs =
    platform === "win32"
      ? [
          path.join(rootDir, "tlpkg", "tlperl", "bin"),
          path.join(baseEnv.SystemRoot ?? "C:\\Windows", "System32"),
          baseEnv.SystemRoot ?? "C:\\Windows"
        ]
      : ["/usr/bin", "/bin"];

  env.PATH = [binDir, ...safeSystemDirs].join(path.delimiter);
  env.TEXMFHOME = path.join(rootDir, "texmf-local");
  env.TEXMFLOCAL = path.join(rootDir, "texmf-local");
  env.TEXMFVAR = path.join(rootDir, "texmf-var");
  env.TEXMFCONFIG = path.join(rootDir, "texmf-config");
  env.HOME = paths.homeDir;
  // PAR::Packer (used by TeX Live's macOS Biber binary) requires a trailing separator on TMPDIR.
  const tmpWithSlash = paths.tmpDir.endsWith(path.sep) ? paths.tmpDir : `${paths.tmpDir}${path.sep}`;
  env.TMPDIR = tmpWithSlash;
  env.TEMP = paths.tmpDir;
  env.TMP = paths.tmpDir;
  env.FONTCONFIG_FILE = paths.fontConfigFile;
  env.LC_ALL = baseEnv.LC_ALL ?? "C.UTF-8";
  env.LANG = baseEnv.LANG ?? "C.UTF-8";

  // Hardening & deterministic log formatting:
  env.shell_escape = "f";
  env.openout_any = "p";
  env.max_print_line = "1000";
  env.error_line = "254";
  env.half_error_line = "238";
  env.TEXLIVE_INSTALL_ENV_NOCHECK = "1";

  return env;
}

export function buildPortableInstallProfile(rootDir: string, platform: NodeJS.Platform = process.platform): string {
  const normalized = platform === "win32" ? rootDir.replace(/\\/g, "/") : rootDir;
  return [
    "selected_scheme scheme-infraonly",
    `TEXDIR ${normalized}`,
    "TEXMFCONFIG $TEXMFSYSCONFIG",
    "TEXMFHOME $TEXMFLOCAL",
    `TEXMFLOCAL ${normalized}/texmf-local`,
    `TEXMFSYSCONFIG ${normalized}/texmf-config`,
    `TEXMFSYSVAR ${normalized}/texmf-var`,
    "TEXMFVAR $TEXMFSYSVAR",
    "instopt_adjustpath 0",
    "instopt_adjustrepo 1",
    "instopt_letter 0",
    "instopt_portable 1",
    "instopt_write18_restricted 0",
    "tlpdbopt_autobackup 0",
    "tlpdbopt_create_formats 1",
    "tlpdbopt_desktop_integration 0",
    "tlpdbopt_file_assocs 0",
    "tlpdbopt_generate_updmap 0",
    "tlpdbopt_install_docfiles 0",
    "tlpdbopt_install_srcfiles 0",
    "tlpdbopt_post_code 1",
    "tlpdbopt_w32_multi_user 0",
    ""
  ].join("\n");
}
