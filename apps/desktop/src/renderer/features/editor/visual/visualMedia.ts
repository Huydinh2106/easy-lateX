import type { DesktopApi } from '@easy-latex/shared-types';
import { visualImageMime, visualImageTypes } from '../../../../visualImages';
import { stripLatexComments } from './articleLayout';

type TikzInput = Parameters<DesktopApi['visual']['previewTikz']>[0];

export interface VisualMediaContext {
  image(requested: string, sourcePath: string): Promise<string | undefined>;
  diagram(source: string): Promise<string>;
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

export function resolveVisualImage(requested: string, sourcePath: string, paths: ReadonlySet<string>, graphicsPaths: string[]): string | undefined {
  if (requested.startsWith('/') || /[\\{}%#$~:\r\n]/.test(requested)) return undefined;
  const variants = /\.[^/]+$/.test(requested) ? [requested] : Object.keys(visualImageTypes).map(extension => requested + '.' + extension);
  const sourceDirectory = sourcePath.slice(0, sourcePath.lastIndexOf('/') + 1);
  for (const directory of ['', ...graphicsPaths, sourceDirectory]) {
    for (const variant of variants) {
      const candidate = projectRelativePath(directory + variant);
      if (candidate && visualImageMime(candidate) && paths.has(candidate)) return candidate;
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

export function createVisualMedia(paths: readonly string[], input: Omit<TikzInput, 'source'>): VisualMediaContext {
  const files = new Set(paths);
  const declarations = stripLatexComments(input.preamble).matchAll(/\\graphicspath\s*\{((?:\s*\{[^{}]*\})+\s*)\}/g);
  const directories = [...declarations].at(-1)?.[1] ?? '';
  const graphicsPaths = [...directories.matchAll(/\{([^{}]+)\}/g)].map(match => match[1]!.trim().replace(/\/?$/, '/'));
  const images = new Map<string, Promise<string>>();
  const diagrams = new Map<string, Promise<string>>();

  function load(cache: Map<string, Promise<string>>, key: string, request: () => Promise<string>, limit: number) {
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

  return {
    async image(requested, path) {
      const file = resolveVisualImage(requested, path, files, graphicsPaths);
      if (!file) return undefined;
      return load(images, file, () => window.desktop.visual.readImage(input.workspacePath, file), 24);
    },
    diagram(source) {
      return load(diagrams, source, async () => {
        const [pdf, renderer] = await Promise.all([
          window.desktop.visual.previewTikz({...input, source}),
          import('./visualTikzImage')
        ]);
        return renderer.renderTikzImage(pdf);
      }, 24);
    }
  };
}
