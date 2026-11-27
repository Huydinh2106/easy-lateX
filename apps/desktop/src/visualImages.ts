export const visualImageTypes = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp'
} as const;

export function visualImageMime(path: string): string | undefined {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase();
  return extension && Object.hasOwn(visualImageTypes, extension)
    ? visualImageTypes[extension as keyof typeof visualImageTypes] : undefined;
}

export function isTikzPageOverlay(source: string): boolean {
  return /\(\s*current page\b|^\\begin\{tikzpicture\}\s*\[[^\]]*\boverlay\b/.test(source);
}
