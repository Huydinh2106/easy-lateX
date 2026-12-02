import type { LatexEngine } from "@easy-latex/shared-types";

export const engineLabels = {
  pdflatex: "pdfLaTeX",
  xelatex: "XeLaTeX",
  lualatex: "LuaLaTeX"
} satisfies Record<LatexEngine, string>;
