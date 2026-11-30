export type LatexEngine = "pdflatex" | "xelatex" | "lualatex";

export interface Project {
  name: string;
  workspacePath: string;
  rootDocument?: string;
}

export interface OpenProjectResult {
  project: Project;
  rootCandidates: string[];
}

export interface RecentProject {
  name: string;
  workspacePath: string;
  available: boolean;
  coverUrl?: string;
  lastCompiledAt?: number;
  hasCachedPdf?: boolean;
}

export interface SaveProjectCoverInput {
  workspacePath?: string;
  imageBytes: Uint8Array;
  compiledAt?: number;
}

export interface CachedPdfCoverSource {
  pdfUrl: string;
  compiledAt: number;
}
