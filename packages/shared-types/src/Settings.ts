import type { LatexEngine } from "./Project";

export interface AppSettings {
  compilerEngine: LatexEngine;
  autoCompile: boolean;
  projectsDirectory: string;
  explorerWidth: number;
  pdfWidth: number;
  problemsHeight: number;
  recentProjects: string[];
  collaborationApiUrl: string;
}

export type AppSettingKey = keyof AppSettings;

export type UserSettingKey = "compilerEngine" | "autoCompile" | "explorerWidth" | "pdfWidth" | "problemsHeight";
