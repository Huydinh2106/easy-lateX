import { visualImageMime, visualImageTypes } from '../../../../visualImages';
import { stripLatexComments } from './articleLayout';

export interface VisualMediaContext {
  image(requested: string, sourcePath: string): Promise<string | undefined>;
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

export function createVisualMedia(paths: readonly string[], {workspacePath, preamble}: {workspacePath: string; preamble: string}): VisualMediaContext {
  const files = new Set(paths);
  const declarations = stripLatexComments(preamble).matchAll(/\\graphicspath\s*\{((?:\s*\{[^{}]*\})+\s*)\}/g);
  const directories = [...declarations].at(-1)?.[1] ?? '';
  const graphicsPaths = [...directories.matchAll(/\{([^{}]+)\}/g)].map(match => match[1]!.trim().replace(/\/?$/, '/'));
  const images = new Map<string, Promise<string>>();

  return {
    async image(requested, path) {
      const file = resolveVisualImage(requested, path, files, graphicsPaths);
      if (!file) return undefined;
      const saved = images.get(file);
      if (saved) return saved;
      const loading = window.desktop.visual.readImage(workspacePath, file).catch(error => {
        if (images.get(file) === loading) images.delete(file);
        throw error;
      });
      images.set(file, loading);
      if (images.size > 24) images.delete(images.keys().next().value!);
      return loading;
    }
  };
}
