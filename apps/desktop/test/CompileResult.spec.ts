import { describe, expect, it } from "vitest";
import type { CompileResult } from "@easy-latex/shared-types";
import { preserveLastPdf } from "../src/renderer/features/compile/preserveCompileResult";

const successful: CompileResult = {
  success: true,
  cancelled: false,
  pdfUrl: "easy-latex://pdf/previous",
  errors: [],
  warnings: [],
  duration: 100,
  engine: "pdflatex",
  rootDocument: "main.tex",
  log: ""
};

describe("preserveLastPdf", () => {
  it.each([false, true])("keeps the previous PDF when a later build fails (cancelled=%s)", (cancelled) => {
    const failed: CompileResult = {
      success: false,
      cancelled,
      errors: [{ severity: "error", message: "Compilation failed" }],
      warnings: [],
      duration: 100,
      engine: "pdflatex",
      rootDocument: "main.tex",
      log: ""
    };

    expect(preserveLastPdf(successful, failed)).toEqual({
      ...failed,
      pdfUrl: successful.pdfUrl
    });
  });

  it.each([true, false])("uses a newly generated PDF (successful=%s)", (success) => {
    const next = { ...successful, success, pdfUrl: "easy-latex://pdf/next" };
    expect(preserveLastPdf(successful, next)).toBe(next);
  });
});
