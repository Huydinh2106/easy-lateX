import { projectTemplates } from "./catalog";

// Bundle only editable sources in the main process. IPC callers supply an ID,
// never a directory, a filename or document contents.
const sources = import.meta.glob<string>("./*/*.{tex,bib}", {
  query: "?raw", import: "default", eager: true
});

export function templateFiles(id: string): [string, string][] {
  if (!projectTemplates.some(template => template.id === id)) {
    throw new Error("Unknown project template");
  }
  const prefix = `./${id}/`;
  const files: [string, string][] = [];
  for (const [path, content] of Object.entries(sources)) {
    if (path.startsWith(prefix)) files.push([path.slice(prefix.length), content]);
  }
  if (!files.some(([name]) => name === "main.tex")) {
    throw new Error("The project template is missing main.tex");
  }
  return files;
}
