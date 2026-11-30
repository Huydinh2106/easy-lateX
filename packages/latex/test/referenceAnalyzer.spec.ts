import { describe, expect, it } from "vitest";
import { extractLatexReferences, findReferencesToPath, rewriteLatexReferences } from "../src";

describe("referenceAnalyzer", () => {
  it("extracts input, include, subfile, includegraphics, bibliography, and addbibresource while skipping comments and verbatim", () => {
    const source = `\\documentclass{article}
\\addbibresource[location=local]{refs/main.bib}
\\begin{document}
\\input{sections/intro}
\\include{chapters/method.tex}
% \\input{sections/commented}
\\begin{verbatim}
\\input{sections/in-verbatim}
\\end{verbatim}
\\includegraphics[width=0.8\\textwidth]{figures/chart}
\\bibliography{refs/a, refs/b}
\\end{document}
`;
    const refs = extractLatexReferences(source, "main.tex");
    expect(refs.map(r => [r.command, r.rawTarget])).toEqual([
      ["addbibresource", "refs/main.bib"],
      ["input", "sections/intro"],
      ["include", "chapters/method.tex"],
      ["includegraphics", "figures/chart"],
      ["bibliography", "refs/a"],
      ["bibliography", "refs/b"]
    ]);
  });

  it("finds references to both individual files and folders (with or without implicit extensions)", () => {
    const sources = [
      {
        path: "main.tex",
        content: [
          "\\input{sections/intro}",
          "\\include{./sections/results.tex}",
          "\\includegraphics[scale=0.5]{assets/diagram}",
          "\\bibliography{refs}"
        ].join("\n")
      },
      {
        path: "sections/intro.tex",
        content: "\\input{sub/detail}\n"
      }
    ];

    expect(findReferencesToPath(sources, "sections/intro.tex")).toEqual([
      expect.objectContaining({ file: "main.tex", line: 1, command: "input", target: "sections/intro" })
    ]);

    expect(findReferencesToPath(sources, "sections")).toHaveLength(3);
    expect(findReferencesToPath(sources, "assets/diagram.png")).toHaveLength(1);
    expect(findReferencesToPath(sources, "refs.bib")).toHaveLength(1);
    expect(findReferencesToPath(sources, "sections/sub/detail.tex")).toEqual([
      expect.objectContaining({ file: "sections/intro.tex", line: 1, command: "input", target: "sub/detail" })
    ]);
  });

  it("rewrites references cleanly when moving a file or directory while preserving extension omission and ./ prefix", () => {
    const source = [
      "\\input{sections/intro}",
      "\\include{./sections/intro.tex}",
      "\\input{sections/other}",
      "% \\input{sections/intro}"
    ].join("\n");

    const singleMove = rewriteLatexReferences(source, "main.tex", "sections/intro.tex", "chapters/overview.tex");
    expect(singleMove.replacements).toBe(2);
    expect(singleMove.content).toBe([
      "\\input{chapters/overview}",
      "\\include{./chapters/overview.tex}",
      "\\input{sections/other}",
      "% \\input{sections/intro}"
    ].join("\n"));

    const folderMove = rewriteLatexReferences(source, "main.tex", "sections", "chapters");
    expect(folderMove.replacements).toBe(3);
    expect(folderMove.content).toBe([
      "\\input{chapters/intro}",
      "\\include{./chapters/intro.tex}",
      "\\input{chapters/other}",
      "% \\input{sections/intro}"
    ].join("\n"));
  });
});
