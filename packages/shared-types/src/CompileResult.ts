import type { Diagnostic } from "./Diagnostic";
import type { LatexEngine } from "./Project";

export type CompilePhase = "idle" | "starting" | "running" | "cancelling" | "success" | "failed" | "cancelled";

export interface CompileOptions {
  engine?: LatexEngine;
  rootDocument?: string;
}

export interface CompilerRuntimeStatus {
  runtime: "managed-texlive";
  installed: boolean;
  offlineReady: boolean;
  texLiveYear: string;
  architecture: string;
  installedPackageCount: number;
  engines: {
    pdflatex: boolean;
    xelatex: boolean;
    lualatex: boolean;
    bibtex: boolean;
    biber: boolean;
    latexmk: boolean;
    tlmgr: boolean;
  };
  repositoryUrl?: string;
}

export interface CompileResult {
  success: boolean;
  cancelled: boolean;
  pdfUrl?: string;
  compiledAt?: number;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  duration: number;
  engine: LatexEngine;
  rootDocument: string;
  log: string;
  installedPackages?: string[];
  offlineRequired?: boolean;
  missingPackages?: string[];
}

export interface CachedCompileResult extends CompileResult {
  compiledAt: number;
  stale: boolean;
  hasCover: boolean;
}

export interface CompileEvent {
  phase: CompilePhase;
  message: string;
  detail?: string;
  elapsed?: number;
  offlineRequired?: boolean;
  missingPackages?: string[];
}
