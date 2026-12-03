export function isSameOrDescendant(value: string, ancestor: string): boolean {
  return value === ancestor || value.startsWith(`${ancestor}/`);
}

export function remapDescendantPath(value: string, source: string, target: string): string {
  if (value === source) return target;
  return value.startsWith(`${source}/`) ? `${target}${value.slice(source.length)}` : value;
}

export function normalizePosixRelativePath(value: string): string {
  if (typeof value !== "string" || !value || value.includes("\0") || value.includes("\\")) {
    throw new Error("Path must be a non-empty project-relative path");
  }
  if (value.startsWith("/") || /^[a-zA-Z]:/.test(value)) {
    throw new Error("Path must be a non-empty project-relative path");
  }
  const normalized = value.normalize("NFC");
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error("Path escapes the active workspace");
  }
  return normalized;
}
