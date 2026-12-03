import type { LatexEngine } from "@easy-latex/shared-types";

export type MacMenuCommand =
  | "newProject" | "openProject" | "projects" | "save" | "compile" | "toggleAutoCompile"
  | "undo" | "redo" | "selectAll"
  | LatexEngine | "pdf" | "ai" | "toggleProblems";

export type MacMenuState =
  | { screen: "projects"; canOpenProjects: boolean }
  | {
    screen: "editor";
    canLeave: boolean;
    canSave: boolean;
    engine: LatexEngine;
    autoCompile: boolean;
    compileLabel: "Recompile" | "Cancel" | "Cancelling…";
    compileDisabled: boolean;
    problemsOpen: boolean;
  };

export interface MacMenuApi {
  update(state: MacMenuState): Promise<void>;
  onCommand(callback: (command: MacMenuCommand) => void): () => void;
}

export const macMenuChannels = {
  update: "mac-menu:update",
  command: "mac-menu:command"
} as const;
