import type { CompilerRuntimeStatus, Diagnostic, LatexEngine } from "@easy-latex/shared-types";

export interface CompilerRequest {
  workspacePath: string;
  outputDirectory: string;
  rootDocument: string;
  engine: LatexEngine;
  onOutput(chunk: string): void;
  onStatus?(message: string, detail?: string): void;
}

export interface CompilerOutput {
  success: boolean;
  cancelled: boolean;
  exitCode: number | null;
  duration: number;
  log: string;
  pdfPath?: string;
  synctexPath?: string;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  installedPackages?: string[];
  offlineRequired?: boolean;
  missingPackages?: string[];
}

export interface CompilerBackend {
  compile(request: CompilerRequest): Promise<CompilerOutput>;
  cancel(): Promise<boolean>;
  status?(): Promise<CompilerRuntimeStatus>;
}
