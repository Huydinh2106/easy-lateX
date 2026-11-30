import { describe, expect, it } from "vitest";
import { validateLatexStructure } from "../src";

describe("validateLatexStructure", () => {
  it("accepts balanced LaTeX documents with Vietnamese text, escaped braces, comments, and verbatim blocks", () => {
    const source = `\\documentclass{article}
\\usepackage[utf8]{inputenc}
\\usepackage[T5]{fontenc}
\\usepackage[vietnamese]{babel}
\\begin{document}
\\section{Giới thiệu}
Tập hợp $\\{ x \\in \\mathbb{R} \\mid x > 0 \\}$ và dấu phần trăm 50\\%.
% \\begin{unclosed} { comment brace should be ignored
\\begin{verbatim}
\\begin{broken} { unmatched in verbatim
\\end{verbatim}
\\begin{lstlisting}
function f() { return 1;
\\end{lstlisting}
Inline \\verb|\\begin{fake}{unmatched| và \\verb*+{ok+.
\\begin{itemize}
  \\item Mục 1
\\end{itemize}
\\end{document}
`;
    const result = validateLatexStructure(source);
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("detects unclosed environments, mismatched environments, and unexpected end tags with line numbers", () => {
    const source = [
      "\\begin{document}",
      "\\begin{itemize}",
      "\\item First",
      "\\end{enumerate}",
      "\\end{document}",
      "\\end{extra}"
    ].join("\n");
    const result = validateLatexStructure(source);
    expect(result.valid).toBe(false);
    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "mismatched-env", envName: "enumerate", expectedEnv: "itemize", line: 4 }),
        expect.objectContaining({ kind: "unexpected-end", envName: "extra", line: 6 })
      ])
    );
  });

  it("detects unbalanced braces while respecting escaped braces", () => {
    const source = [
      "\\section{Tiêu đề hợp lệ}",
      "Nội dung \\{ hợp lệ \\}",
      "\\textbf{Chưa đóng"
    ].join("\n");
    const result = validateLatexStructure(source);
    expect(result.valid).toBe(false);
    expect(result.issues).toEqual([
      expect.objectContaining({ kind: "unclosed-brace", line: 3 })
    ]);
  });

  it("reports both unclosed opening braces and stray closing braces accurately", () => {
    const unclosed = "\\section{Missing close\nNext line";
    expect(validateLatexStructure(unclosed)).toMatchObject({
      valid: false,
      issues: [expect.objectContaining({ kind: "unclosed-brace", line: 1 })]
    });

    const extraClose = "\\section{Ok}}\n";
    expect(validateLatexStructure(extraClose)).toMatchObject({
      valid: false,
      issues: [expect.objectContaining({ kind: "unexpected-brace", line: 1 })]
    });

    const unclosedVerbatim = "\\begin{document}\n\\begin{verbatim}\nno end";
    expect(validateLatexStructure(unclosedVerbatim)).toMatchObject({
      valid: false,
      issues: expect.arrayContaining([expect.objectContaining({ kind: "unclosed-env", envName: "verbatim", line: 2 })])
    });
  });
});
