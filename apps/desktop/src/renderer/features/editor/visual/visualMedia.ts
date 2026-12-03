import { visualImageMime, visualImageTypes } from '../../../../visualImages';
import { stripLatexComments } from './articleLayout';

export interface VisualMediaContext {
  image(requested: string, sourcePath: string): Promise<string | undefined>;
  texImage?(texPath: string, sourcePath: string): Promise<string | undefined>;
}

function projectRelativePath(input: string): string | undefined {
  if (input.startsWith('/') || /[\\{}%#$~:\r\n]/.test(input)) return undefined;
  const parts: string[] = [];
  for (const part of input.split('/')) {
    if (part === '..') {
      if (!parts.pop()) return undefined;
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/').normalize('NFC');
}

function buildNormalizedLookup(paths: ReadonlySet<string>): Map<string, string> {
  const map = new Map<string, string>();
  for (const path of paths) {
    const nfc = path.normalize('NFC');
    map.set(nfc, path);
    // Also index lowercased extension variant for case-insensitive extensions (e.g. .PNG, .PDF)
    const dot = nfc.lastIndexOf('.');
    if (dot > nfc.lastIndexOf('/')) {
      const lowerExtKey = nfc.slice(0, dot) + nfc.slice(dot).toLowerCase();
      if (!map.has(lowerExtKey)) map.set(lowerExtKey, path);
    }
  }
  return map;
}

export function resolveVisualImage(requested: string, sourcePath: string, paths: ReadonlySet<string>, graphicsPaths: string[]): string | undefined {
  if (requested.startsWith('/') || /[\\{}%#$~:\r\n]/.test(requested)) return undefined;
  const variants = /\.[^/]+$/.test(requested) ? [requested] : Object.keys(visualImageTypes).map(extension => requested + '.' + extension);
  const sourceDirectory = sourcePath.slice(0, sourcePath.lastIndexOf('/') + 1);
  const lookup = buildNormalizedLookup(paths);
  for (const directory of ['', ...graphicsPaths, sourceDirectory]) {
    for (const variant of variants) {
      const candidate = projectRelativePath(directory + variant);
      if (!candidate) continue;
      const dot = candidate.lastIndexOf('.');
      const normalized = dot > candidate.lastIndexOf('/') ? candidate.slice(0, dot) + candidate.slice(dot).toLowerCase() : candidate;
      const matched = lookup.get(candidate) ?? lookup.get(normalized);
      if (matched && visualImageMime(matched)) return matched;
    }
  }
  return undefined;
}

export function resolveVisualPdf(requested: string, sourcePath: string, paths: ReadonlySet<string>, graphicsPaths: string[]): string | undefined {
  if (requested.startsWith('/') || /[\\{}%#$~:\r\n]/.test(requested)) return undefined;
  const variants = /\.pdf$/i.test(requested) ? [requested] : /\.[^/]+$/.test(requested) ? [] : [`${requested}.pdf`];
  if (!variants.length) return undefined;
  const sourceDirectory = sourcePath.slice(0, sourcePath.lastIndexOf('/') + 1);
  const lookup = buildNormalizedLookup(paths);
  for (const directory of ['', ...graphicsPaths, sourceDirectory]) {
    for (const variant of variants) {
      const candidate = projectRelativePath(directory + variant);
      if (!candidate) continue;
      const dot = candidate.lastIndexOf('.');
      const normalized = dot > candidate.lastIndexOf('/') ? candidate.slice(0, dot) + candidate.slice(dot).toLowerCase() : candidate;
      const matched = lookup.get(candidate) ?? lookup.get(normalized);
      if (matched && /\.pdf$/i.test(matched)) return matched;
    }
  }
  return undefined;
}

export function visualGraphicWidth(width: string | undefined): string | undefined {
  if (!width) return undefined;
  const relative = /^(?:(\d*\.?\d+)\s*)?\\(?:linewidth|textwidth|columnwidth)$/.exec(width);
  if (relative) return String(Math.min(100, Number(relative[1] ?? 1) * 100)) + '%';
  const length = /^(\d*\.?\d+)\s*(cm|mm|in|pt|bp)$/.exec(width);
  return length ? length[1]! + (length[2] === 'bp' ? 'pt' : length[2]!) : undefined;
}

/** Extract an `\includegraphics` image path from a `.tex` figure wrapper (never compiles TikZ). */
export function extractTexIncludedImagePath(source: string): string | undefined {
  const uncommented = stripLatexComments(source);
  if (/\\begin\{tikzpicture\}/.test(uncommented)) return undefined;
  const imgMatch = /\\includegraphics\*?\s*(?:\[[^\]]*\]\s*)?\{\s*([^}]+)\s*\}/.exec(uncommented);
  const imgPath = imgMatch?.[1]?.trim();
  if (!imgPath || /[\\{}%#$~:\r\n]/.test(imgPath) || imgPath.startsWith('/')) return undefined;
  return imgPath;
}

export interface CreateVisualMediaOptions {
  workspacePath: string;
  preamble: string;
  readTexSource?: ((path: string) => string | undefined) | undefined;
}

export function createVisualMedia(paths: readonly string[], options: CreateVisualMediaOptions): VisualMediaContext {
  const files = new Set(paths);
  const uncommentedPreamble = stripLatexComments(options.preamble);
  const declarations = uncommentedPreamble.matchAll(/\\graphicspath\s*\{((?:\s*\{[^{}]*\})+\s*)\}/g);
  const directories = [...declarations].at(-1)?.[1] ?? '';
  const graphicsPaths = [...directories.matchAll(/\{([^{}]+)\}/g)].map(match => match[1]!.trim().replace(/\/?$/, '/'));
  const macroPrefixes = [...uncommentedPreamble.matchAll(/\\includegraphics\*?(?:\[[^\]]*\])?\{([^}#\r\n]+)#[12]/g)]
    .map(match => match[1]!.trim().replace(/\/?$/, '/'));
  const searchPaths = [...new Set([...graphicsPaths, ...macroPrefixes])];
  const images = new Map<string, Promise<string>>();
  const texImages = new Map<string, Promise<string | undefined>>();

  function load<T>(cache: Map<string, Promise<T>>, key: string, request: () => Promise<T>, limit: number): Promise<T> {
    const saved = cache.get(key);
    if (saved) return saved;
    const loading = request().catch(error => {
      if (cache.get(key) === loading) cache.delete(key);
      throw error;
    });
    cache.set(key, loading);
    if (cache.size > limit) cache.delete(cache.keys().next().value!);
    return loading;
  }

  const context: VisualMediaContext = {
    async image(requested, path) {
      const file = resolveVisualImage(requested, path, files, searchPaths);
      if (file) {
        return load(images, file, () => window.desktop.visual.readImage(options.workspacePath, file), 32);
      }
      const pdfFile = resolveVisualPdf(requested, path, files, searchPaths);
      if (pdfFile && window.desktop.visual.readPdf) {
        return load(images, pdfFile, async () => {
          const [pdf, renderer] = await Promise.all([
            window.desktop.visual.readPdf!(options.workspacePath, pdfFile),
            import('./visualPdfFigure')
          ]);
          return renderer.renderPdfFigureImage(pdf);
        }, 32);
      }
      return undefined;
    },
    texImage(texPath) {
      return load(texImages, texPath, async () => {
        let content = options.readTexSource?.(texPath);
        if (content === undefined && window.desktop.file?.read) {
          const file = await window.desktop.file.read(texPath);
          content = file.content;
        }
        if (!content) return undefined;
        const imgPath = extractTexIncludedImagePath(content);
        if (!imgPath) return undefined;
        return context.image(imgPath, texPath);
      }, 32);
    }
  };

  return context;
}
