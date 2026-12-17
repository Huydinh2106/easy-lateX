export const MAX_TEXT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_AI_SELECTION_CHARS = 8_000;
export const MAX_IMAGE_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_TREE_ENTRIES = 20_000;

export const IGNORED_DIRECTORIES = new Set([".git", "node_modules", ".easy-latex"]);
export const PROTECTED_DIRECTORIES = new Set([".easy-latex", ".git", "node_modules"]);

export const IGNORED_BUILD_EXTENSIONS = new Set([
  ".aux",
  ".bbl",
  ".bcf",
  ".blg",
  ".fdb_latexmk",
  ".fls",
  ".lof",
  ".log",
  ".lot",
  ".out",
  ".run.xml",
  ".synctex.gz",
  ".toc"
]);

export const EDITABLE_EXTENSIONS = new Set([
  ".tex",
  ".bib",
  ".sty",
  ".cls",
  ".bst",
  ".ltx",
  ".md",
  ".txt"
]);

export const EDITABLE_FILE_PATTERN = /\.(?:tex|bib|sty|cls|bst|ltx|md|txt)$/i;

export const IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif"
};

export function extensionForPath(value: string): string {
  const lower = value.toLowerCase();
  if (lower.endsWith(".synctex.gz")) return ".synctex.gz";
  if (lower.endsWith(".run.xml")) return ".run.xml";
  const lastSlash = lower.lastIndexOf("/");
  const base = lastSlash === -1 ? lower : lower.slice(lastSlash + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot);
}

export function isEditableTextPath(value: string): boolean {
  return EDITABLE_EXTENSIONS.has(extensionForPath(value));
}

export function imageMimeTypeForPath(value: string): string | undefined {
  const ext = extensionForPath(value);
  return ext && Object.hasOwn(IMAGE_MIME_TYPES, ext) ? IMAGE_MIME_TYPES[ext] : undefined;
}

export function isImageFilePath(value: string): boolean {
  return imageMimeTypeForPath(value) !== undefined;
}

export function isProtectedRelativePath(relativePath: string): boolean {
  return relativePath.split("/").some((segment) => PROTECTED_DIRECTORIES.has(segment.toLowerCase()));
}
