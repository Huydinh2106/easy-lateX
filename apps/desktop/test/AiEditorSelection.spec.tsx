// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiSelectionContext } from "@easy-latex/shared-types";
import { DocumentEditor, type DocumentEditorHandle } from "../src/renderer/features/editor/DocumentEditor";

afterEach(cleanup);

const sampleLatex = [
  "\\documentclass{article}",
  "\\begin{document}",
  "\\section{Mở đầu}",
  "Đoạn văn mở đầu cần được rút gọn cho súc tích hơn.",
  "\\section{Kết luận}",
  "Nội dung kết luận giữ nguyên.",
  "\\end{document}"
].join("\n");

describe("Edit selection with AI (Visual & Code modes)", () => {
  it("exposes 'Sửa mục này với AI' in Visual block context menu and 'Sửa phần này với AI' in Visual toolbar", () => {
    const onEditSelectionWithAi = vi.fn<(selection: AiSelectionContext) => void>();

    render(
      <DocumentEditor
        path="main.tex"
        value={sampleLatex}
        diagnostics={[]}
        onChange={vi.fn()}
        onSave={vi.fn()}
        onEditSelectionWithAi={onEditSelectionWithAi}
      />
    );

    // Switch to Visual mode
    fireEvent.click(screen.getByRole("switch", { name: "Visual mode" }));

    // Focus the paragraph in Visual mode -> toolbar "Sửa phần này với AI" enables and sends the block
    const paragraph = screen.getByRole("textbox", { name: "Paragraph 2" });
    fireEvent.focus(paragraph);

    const visualAiButton = screen.getByRole("button", { name: "Sửa phần này với AI" });
    expect(visualAiButton).toBeEnabled();
    fireEvent.click(visualAiButton);

    expect(onEditSelectionWithAi).toHaveBeenCalledOnce();
    const paragraphSelection = onEditSelectionWithAi.mock.calls[0]?.[0];
    expect(paragraphSelection?.path).toBe("main.tex");
    expect(paragraphSelection?.sourceMode).toBe("visual");
    expect(paragraphSelection?.text).toContain("Đoạn văn mở đầu cần được rút gọn");

    // Right-click the Heading 1 ("Mở đầu") -> context menu offers "Sửa mục này với AI" covering the entire section
    onEditSelectionWithAi.mockClear();
    const heading = screen.getByRole("textbox", { name: "Heading 1" });
    fireEvent.contextMenu(heading.closest(".visual-block")!);
    const menuItem = screen.getByRole("menuitem", { name: "Sửa mục này với AI" });
    fireEvent.click(menuItem);

    expect(onEditSelectionWithAi).toHaveBeenCalledOnce();
    const sectionSelection = onEditSelectionWithAi.mock.calls[0]?.[0];
    expect(sectionSelection?.path).toBe("main.tex");
    expect(sectionSelection?.sourceMode).toBe("visual");
    expect(sectionSelection?.startLine).toBe(3);
    expect(sectionSelection?.text).toContain("\\section{Mở đầu}");
    expect(sectionSelection?.text).toContain("Đoạn văn mở đầu");
    expect(sectionSelection?.text).not.toContain("Kết luận");
  });

  it("shows 'Sửa phần này với AI' in Code mode when text is selected and emits the selected range", () => {
    const onEditSelectionWithAi = vi.fn<(selection: AiSelectionContext) => void>();
    const editorRef = createRef<DocumentEditorHandle>();

    render(
      <DocumentEditor
        ref={editorRef}
        path="main.tex"
        value={sampleLatex}
        diagnostics={[]}
        onChange={vi.fn()}
        onSave={vi.fn()}
        onEditSelectionWithAi={onEditSelectionWithAi}
      />
    );

    // No selection initially -> button not shown
    expect(screen.queryByRole("button", { name: "Sửa phần này với AI" })).not.toBeInTheDocument();

    // Select all in Code mode via editor command
    act(() => {
      editorRef.current?.runCommand("selectAll");
    });

    const codeAiButton = screen.getByRole("button", { name: "Sửa phần này với AI" });
    expect(codeAiButton).toBeVisible();
    fireEvent.click(codeAiButton);

    expect(onEditSelectionWithAi).toHaveBeenCalledWith({
      path: "main.tex",
      sourceMode: "code",
      startLine: 1,
      endLine: 7,
      text: sampleLatex
    });
  });
});
