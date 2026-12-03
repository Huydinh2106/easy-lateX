export type MissingTeXResource =
  | { kind: "file"; name: string }
  | { kind: "font"; name: string }
  | { kind: "package"; name: string };

const IGNORED_USER_EXTENSIONS = new Set([
  ".bib",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
  ".svg",
  ".pdf",
  ".eps",
  ".ps",
  ".csv",
  ".tsv",
  ".txt",
  ".md",
  ".json",
  ".yaml",
  ".yml",
  ".aux",
  ".toc",
  ".lof",
  ".lot",
  ".out",
  ".bbl",
  ".bcf",
  ".blg",
  ".log"
]);

const KNOWN_TEX_RESOURCE_EXTENSIONS = new Set([
  ".sty",
  ".cls",
  ".def",
  ".cfg",
  ".fd",
  ".clo",
  ".ldf",
  ".bbx",
  ".cbx",
  ".lbx",
  ".dbx",
  ".bst",
  ".tfm",
  ".mf",
  ".pfb",
  ".pfa",
  ".vf",
  ".enc",
  ".map",
  ".otf",
  ".ttf",
  ".ttc",
  ".tex",
  ".ltx",
  ".lua",
  ".dict",
  ".cmap",
  ".ist"
]);

export function normalizeFontLookupKey(fontName: string): string {
  return fontName
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/\.(?:otf|ttf|ttc)$/i, "")
    .replace(/:.*$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function normalizeCandidateFilename(raw: string, defaultExtension?: string): string | null {
  let cleaned = raw.trim().replace(/^['"`[]+|['"`\]]+$/g, "");
  if (!cleaned || cleaned.length > 200) return null;
  // Strip any leading ./ or drive prefix
  cleaned = cleaned.replace(/^\.\//, "");
  // Skip paths pointing into project subdirectories (likely local \input{chapters/foo})
  if (cleaned.includes("/") || cleaned.includes("\\")) return null;
  if (/\s/.test(cleaned)) return null;

  const dotIdx = cleaned.lastIndexOf(".");
  if (dotIdx === -1) {
    if (!defaultExtension) return null;
    cleaned = `${cleaned}${defaultExtension}`;
  } else {
    const ext = cleaned.slice(dotIdx).toLowerCase();
    if (IGNORED_USER_EXTENSIONS.has(ext)) return null;
    if (!KNOWN_TEX_RESOURCE_EXTENSIONS.has(ext)) return null;
  }

  return cleaned;
}

function resourceKey(resource: MissingTeXResource): string {
  return `${resource.kind}:${resource.name.toLowerCase()}`;
}

/**
 * Parses TeX/LaTeX/XeTeX/LuaTeX/BibTeX/Biber/latexmk logs and extracts missing
 * TeX Live files, OpenType/TrueType fonts, and tool packages.
 */
export function detectMissingTeXResources(log: string): MissingTeXResource[] {
  if (!log) return [];

  const results: MissingTeXResource[] = [];
  const seen = new Set<string>();
  const add = (resource: MissingTeXResource): void => {
    const trimmed = resource.name.trim();
    if (!trimmed) return;
    const item: MissingTeXResource = { ...resource, name: trimmed };
    const key = resourceKey(item);
    if (seen.has(key)) return;
    seen.add(key);
    results.push(item);
  };

  // Normalize line continuations from fontspec / package multi-line messages for robust scanning.
  const normalized = log.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";

    // 1. Standard LaTeX missing file: File `foo.sty' not found. / File 'foo.cls' not found.
    for (const match of line.matchAll(/LaTeX Error:\s*File [`'"]+([^`'"\s]+)[`'"]+\s+not found/gi)) {
      const candidate = normalizeCandidateFilename(match[1] ?? "");
      if (candidate) add({ kind: "file", name: candidate });
    }

    // 2. TeX I can't find file `foo.tex' / `tikzlibrarypositioning.code.tex' / `t5enc.def'
    for (const match of line.matchAll(/I can't find file [`'"]+([^`'"\s]+)[`'"]+/gi)) {
      const candidate = normalizeCandidateFilename(match[1] ?? "", ".tex");
      if (candidate) add({ kind: "file", name: candidate });
    }

    // 3. Encoding files (inputenc / fontenc)
    for (const match of line.matchAll(/Encoding file [`'"]+([^`'"\s]+)[`'"]+\s+not found/gi)) {
      const candidate = normalizeCandidateFilename(match[1] ?? "", ".def");
      if (candidate) add({ kind: "file", name: candidate });
    }

    // 4. Babel unknown option / language
    for (const match of line.matchAll(/Package babel Error:\s*Unknown (?:option|language)\s+[`'"]+([a-zA-Z0-9_-]+)[`'"]+/gi)) {
      const lang = (match[1] ?? "").toLowerCase();
      if (lang) {
        add({ kind: "file", name: `${lang}.ldf` });
        add({ kind: "package", name: `babel-${lang}` });
      }
    }
    for (const match of line.matchAll(/language definition file\s+([a-zA-Z0-9._-]+\.ldf)\s+was not found/gi)) {
      const candidate = normalizeCandidateFilename(match[1] ?? "");
      if (candidate) add({ kind: "file", name: candidate });
    }

    // 5. Polyglossia missing language gloss file
    for (const match of line.matchAll(/gloss-([a-zA-Z0-9_-]+)\.ldf/gi)) {
      const lang = match[1];
      if (lang) add({ kind: "file", name: `gloss-${lang}.ldf` });
    }

    // 6. Biblatex missing style or language
    for (const match of line.matchAll(/Package biblatex Error:\s*Style [`'"]+([a-zA-Z0-9_-]+)[`'"]+\s+not found/gi)) {
      const style = match[1];
      if (style) {
        add({ kind: "file", name: `${style}.bbx` });
        add({ kind: "file", name: `${style}.cbx` });
      }
    }
    for (const match of line.matchAll(/Package biblatex Error:\s*(?:Language|Localization) [`'"]+([a-zA-Z0-9_-]+)[`'"]+\s+not found/gi)) {
      const lang = match[1];
      if (lang) add({ kind: "file", name: `${lang}.lbx` });
    }

    // 7. TikZ / PGF libraries
    for (const match of line.matchAll(/I did not find the tikz library [`'"]+([a-zA-Z0-9._-]+)[`'"]+/gi)) {
      const lib = match[1];
      if (lib) add({ kind: "file", name: `tikzlibrary${lib}.code.tex` });
    }
    for (const match of line.matchAll(/I did not find the pgf library [`'"]+([a-zA-Z0-9._-]+)[`'"]+/gi)) {
      const lib = match[1];
      if (lib) add({ kind: "file", name: `pgflibrary${lib}.code.tex` });
    }

    // 8. BibTeX missing .bst style file (never .bib database files)
    for (const match of line.matchAll(/I couldn't open style file\s+([^\s'"]+)/gi)) {
      const candidate = normalizeCandidateFilename(match[1] ?? "", ".bst");
      if (candidate) add({ kind: "file", name: candidate });
    }

    // 9. Missing TFM / Metafont / Type1 PFB font metrics
    for (const match of line.matchAll(
      /Font [^=\n]+=(?:"([^"]+)"|([^\s:]+))\s+at\s+[^\n]+not loadable:\s*Metric \(TFM\) file(?:\s+or installed font)?\s+not found/gi
    )) {
      const quotedFont = match[1];
      const rawMetric = match[2];
      if (quotedFont) {
        if (/\.(?:otf|ttf|ttc)$/i.test(quotedFont)) {
          const candidate = normalizeCandidateFilename(quotedFont);
          if (candidate) add({ kind: "file", name: candidate });
        } else {
          add({ kind: "font", name: quotedFont.replace(/:.*$/, "").trim() });
        }
      } else if (rawMetric) {
        const cleaned = rawMetric.replace(/^\[|\]$/g, "").replace(/:.*$/, "");
        if (/\.(?:otf|ttf|ttc)$/i.test(cleaned)) {
          const candidate = normalizeCandidateFilename(cleaned);
          if (candidate) add({ kind: "file", name: candidate });
        } else {
          const candidate = normalizeCandidateFilename(cleaned, ".tfm");
          if (candidate) add({ kind: "file", name: candidate });
        }
      }
    }

    for (const match of line.matchAll(/!pdfTeX error:.*?\(file\s+([^\s)]+)\):\s*(cannot open Type 1 font file|Font\s+\S+\s+at\s+\d+\s+not found)/gi)) {
      const rawFile = match[1] ?? "";
      const errorKind = (match[2] ?? "").toLowerCase();
      const hasExt = rawFile.includes(".");
      const candidate = normalizeCandidateFilename(rawFile, hasExt ? undefined : ".pfb");
      if (candidate) add({ kind: "file", name: candidate });
      if (!hasExt) {
        const tfm = normalizeCandidateFilename(rawFile, ".tfm");
        if (tfm) add({ kind: "file", name: tfm });
        const mf = normalizeCandidateFilename(rawFile, ".mf");
        if (mf) add({ kind: "file", name: mf });
      }
      if (errorKind.startsWith("font ")) {
        // Bitmap PK fallback for METAFONT-backed fonts (e.g. `ec`/`tcrm1200`, `bbold`, `wasy`)
        // requires `metafont` (`mf-nowin`), `mfware` (`gftopk`), and `modes` (`modes.mf`).
        add({ kind: "package", name: "metafont" });
        add({ kind: "package", name: "mfware" });
        add({ kind: "package", name: "modes" });
      }
    }

    for (const match of line.matchAll(/dvipdfmx:fatal:\s*Unable to find TFM file [`'"]+([^`'"\s]+)[`'"]+/gi)) {
      const candidate = normalizeCandidateFilename(match[1] ?? "", ".tfm");
      if (candidate) add({ kind: "file", name: candidate });
    }

    for (const match of line.matchAll(/mktex(?:tfm|mf|pk):.*?(?:failed to make|not found).*?([a-zA-Z0-9._-]+\.(?:tfm|mf))/gi)) {
      const candidate = normalizeCandidateFilename(match[1] ?? "");
      if (candidate) add({ kind: "file", name: candidate });
    }

    for (const match of line.matchAll(/mktexpk:.*?don't know how to create bitmap font for\s+([a-zA-Z0-9._-]+)/gi)) {
      const fontName = match[1] ?? "";
      const pfb = normalizeCandidateFilename(fontName, ".pfb");
      if (pfb) add({ kind: "file", name: pfb });
      const mf = normalizeCandidateFilename(fontName, ".mf");
      if (mf) add({ kind: "file", name: mf });
      add({ kind: "package", name: "metafont" });
      add({ kind: "package", name: "mfware" });
      add({ kind: "package", name: "modes" });
    }

    // 10. fontspec / luaotfload missing OpenType/TrueType font (often spans lines)
    for (const match of line.matchAll(/The font ["`']([^"`'\n]+)["`']\s+cannot be found/gi)) {
      const fontName = (match[1] ?? "").replace(/:.*$/, "").trim();
      if (!fontName) continue;
      if (/\.(?:otf|ttf|ttc)$/i.test(fontName)) {
        const candidate = normalizeCandidateFilename(fontName);
        if (candidate) add({ kind: "file", name: candidate });
      } else {
        add({ kind: "font", name: fontName });
      }
    }

    for (const match of line.matchAll(/luaotfload\s*\|\s*load\s*:\s*.*?font\s+["`']([^"`'\n]+)["`']\s+not found/gi)) {
      const fontName = (match[1] ?? "").replace(/:.*$/, "").trim();
      if (fontName) add({ kind: "font", name: fontName });
    }

    // 11. Missing TeX Live companion binaries
    if (/(?:biber:\s*(?:command )?not found|Could not run.*?\bbiber\b)/i.test(line)) {
      add({ kind: "package", name: "biber" });
    }
    if (/(?:bibtex:\s*(?:command )?not found|Could not run.*?\bbibtex\b)/i.test(line)) {
      add({ kind: "package", name: "bibtex" });
    }
    if (/(?:makeindex:\s*(?:command )?not found|Could not run.*?\bmakeindex\b)/i.test(line)) {
      add({ kind: "package", name: "makeindex" });
    }
  }

  return results;
}

function stripLatexComments(source: string): string {
  return source
    .split(/\r?\n/)
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === "%") {
          let slashes = 0;
          for (let j = i - 1; j >= 0 && line[j] === "\\"; j--) slashes++;
          if (slashes % 2 === 0) return line.slice(0, i);
        }
      }
      return line;
    })
    .join("\n");
}

/**
 * Lightweight static scanner of declared packages, classes, TikZ libraries, BibTeX styles,
 * and fontspec fonts in a LaTeX source file. Used ONLY after a compile fails due to a
 * missing TeX Live resource so all remaining missing packages in the document can be
 * batch-installed in a single `tlmgr install` invocation.
 */
export function extractDeclaredSourceResources(source: string): MissingTeXResource[] {
  const cleaned = stripLatexComments(source);
  const results: MissingTeXResource[] = [];
  const seen = new Set<string>();
  const add = (resource: MissingTeXResource): void => {
    const key = resourceKey(resource);
    if (seen.has(key)) return;
    seen.add(key);
    results.push(resource);
  };

  for (const match of cleaned.matchAll(/\\documentclass(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
    const cls = normalizeCandidateFilename(match[1] ?? "", ".cls");
    if (cls) add({ kind: "file", name: cls });
  }

  for (const match of cleaned.matchAll(/\\(?:usepackage|RequirePackage)(?:\[([^\]]*)\])?\{([^}]+)\}/g)) {
    const opts = match[1] ?? "";
    const pkgList = (match[2] ?? "").split(",");
    for (const rawPkg of pkgList) {
      const sty = normalizeCandidateFilename(rawPkg, ".sty");
      if (sty) add({ kind: "file", name: sty });
      const pkgLower = rawPkg.trim().toLowerCase();
      if (pkgLower === "babel" && opts) {
        for (const opt of opts.split(",")) {
          const lang = opt.trim().toLowerCase();
          if (lang && /^[a-z]+$/.test(lang) && lang !== "main" && lang !== "shorthands") {
            add({ kind: "file", name: `${lang}.ldf` });
          }
        }
      }
      if (pkgLower === "biblatex" && opts) {
        const styleMatch = /\bstyle\s*=\s*([a-zA-Z0-9_-]+)/.exec(opts);
        if (styleMatch?.[1]) {
          add({ kind: "file", name: `${styleMatch[1]}.bbx` });
        }
      }
    }
  }

  for (const match of cleaned.matchAll(/\\usetikzlibrary\{([^}]+)\}/g)) {
    for (const rawLib of (match[1] ?? "").split(",")) {
      const lib = rawLib.trim();
      if (lib && /^[a-zA-Z0-9._-]+$/.test(lib)) {
        add({ kind: "file", name: `tikzlibrary${lib}.code.tex` });
      }
    }
  }

  for (const match of cleaned.matchAll(/\\bibliographystyle\{([^}]+)\}/g)) {
    const bst = normalizeCandidateFilename(match[1] ?? "", ".bst");
    if (bst) add({ kind: "file", name: bst });
  }

  for (const match of cleaned.matchAll(/\\(?:setmainfont|setsansfont|setmonofont|newfontfamily\s*\\[a-zA-Z]+)(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
    const fontName = (match[1] ?? "").trim();
    if (!fontName || fontName.startsWith("\\")) continue;
    if (/\.(?:otf|ttf|ttc)$/i.test(fontName)) {
      const candidate = normalizeCandidateFilename(fontName);
      if (candidate) add({ kind: "file", name: candidate });
    } else {
      add({ kind: "font", name: fontName });
    }
  }

  return results;
}
