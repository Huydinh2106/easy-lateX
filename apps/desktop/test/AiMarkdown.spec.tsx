// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiChatMessage, AiDesktopApi, AiRunEvent, AiSession, AiSessionSummary, AiSettings } from "@easy-latex/shared-types";
import { AiChatPanel } from "../src/renderer/features/ai/AiChatPanel";
import { AiMarkdown } from "../src/renderer/features/ai/AiMarkdown";
import { parseMarkdown, sanitizeHref, splitTableRow } from "../src/renderer/features/ai/aiMarkdownParser";
import { SessionManager } from "../src/ai/sessions/session-manager";
import { DatabaseService } from "../src/main/services/database/DatabaseService";

const SAMPLE_LATEX_CODE = [
  "\\begin{equation}",
  "  % Giữ nguyên khoảng trắng đầu dòng và dấu gạch chéo ngược",
  "  I = \\int_0^1 x^2\\,dx = \\frac{1}{3} \\\\",
  "  % Ký hiệu toán $x + y$ và $$a^2 + b^2$$ trong khối mã giữ nguyên",
  "\\end{equation}"
].join("\n");

const SAMPLE_MERMAID_CODE = [
  "flowchart TD",
  "  A[Soạn mã LaTeX] --> B[Biên dịch PDF]",
  "  B --> C{Có lỗi?}",
  "  C -- Có --> A",
  "  C -- Không --> D[Xem trước PDF]"
].join("\n");

const RICH_SAMPLE_RESPONSE = [
  "# Tổng hợp kỹ thuật LaTeX",
  "",
  "Phản hồi này có **chữ đậm**, *chữ nghiêng*, `\\alpha  +  \\beta` nội dòng (giữ `$a+b$` nguyên dạng), và [Tài liệu KaTeX](https://katex.org/docs/supported.html).",
  "",
  "> Ghi chú quan trọng: chi phí tham khảo là $5 (hoặc từ $5 đến $10), còn công thức inline là $E = mc^2$ và $x \\in \\mathbb{R}$.",
  "",
  "- Mục chính thứ nhất",
  "  - Mục con có mã `foo_bar_baz`",
  "- Mục chính thứ hai",
  "",
  "1. Bước một",
  "2. Bước hai",
  "",
  "## Bảng GFM căn cột",
  "",
  "| Thành phần | Công thức | Giá trị |",
  "| :--- | :---: | ---: |",
  "| Tích phân | $\\int_0^1 x\\,dx$ | 0.50 |",
  "| Chuẩn vector | $\\|v\\|_2$ và $|x| \\le 1$ | 1.00 |",
  "| Phí tham khảo | $5 | 5.00 |",
  "",
  "## Công thức hiển thị riêng dòng",
  "",
  "$$",
  "\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}",
  "$$",
  "",
  "## Khối mã LaTeX",
  "",
  "```latex",
  SAMPLE_LATEX_CODE,
  "```",
  "",
  "## Sơ đồ quy trình (Mermaid)",
  "",
  "```mermaid",
  SAMPLE_MERMAID_CODE,
  "```",
  "",
  "## Bảng rộng nhiều cột",
  "",
  "| Cột 1 | Cột 2 | Cột 3 | Cột 4 | Cột 5 | Cột 6 | Cột 7 |",
  "| :--- | :--- | :---: | :---: | ---: | ---: | ---: |",
  "| `main.tex` | Chương mở đầu dài hơn để kiểm tra cuộn ngang | `pdflatex` | Đạt | 120ms | 14KB | 0 |"
].join("\n");

function mockClipboard() {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true
  });
  return writeText;
}

function createChatMock(storedSessions: Map<string, AiSession>) {
  let listener: ((event: AiRunEvent) => void) | null = null;
  const sessionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const settings: AiSettings = {
    approvalPolicy: "auto-safe",
    autoCompile: true,
    maxCompileRetries: 3,
    providerSource: "gateway"
  };

  const toSummaries = (): AiSessionSummary[] =>
    Array.from(storedSessions.values()).map((session) => ({
      id: session.id,
      title: session.title,
      updatedAt: session.updatedAt,
      messageCount: session.messages.length
    }));

  const ai: AiDesktopApi = {
    status: vi.fn().mockResolvedValue({
      available: true,
      tier: "guest",
      guestAllowed: true,
      configuredProviders: ["Codex"],
      dailyLimit: 20,
      dailyUsed: 0,
      remainingDaily: 20
    }),
    getSettings: vi.fn().mockResolvedValue(settings),
    updateSettings: vi.fn().mockResolvedValue(settings),
    listSessions: vi.fn().mockImplementation(() => Promise.resolve(toSummaries())),
    getSession: vi.fn().mockImplementation((_scope: string, id: string) =>
      Promise.resolve(storedSessions.get(id) ?? null)
    ),
    createSession: vi.fn().mockImplementation(() => {
      const created: AiSession = {
        id: sessionId,
        title: "Kiểm tra hiển thị phản hồi AI",
        createdAt: "2026-12-02T08:00:00.000Z",
        updatedAt: "2026-12-02T08:00:00.000Z",
        messages: []
      };
      storedSessions.set(created.id, created);
      return Promise.resolve(created);
    }),
    deleteSession: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn().mockResolvedValue({ runId: "run-rich" }),
    cancelRun: vi.fn().mockResolvedValue(true),
    resolveApproval: vi.fn().mockResolvedValue(true),
    resolveOutline: vi.fn().mockResolvedValue(true),
    revertCheckpoint: vi.fn().mockResolvedValue({ turnId: "run-rich", restoredPaths: [], removedPaths: [] }),
    onEvent: vi.fn((callback: (event: AiRunEvent) => void) => {
      listener = callback;
      return () => {
        listener = null;
      };
    })
  };

  Object.defineProperty(window, "desktop", {
    value: { ai },
    configurable: true
  });

  return {
    ai,
    sessionId,
    emit(event: AiRunEvent) {
      listener?.(event);
    }
  };
}

function assertRichResponseRendered(container: HTMLElement) {
  // 1. Basic Markdown: headings, bold, italic, lists, blockquote, links
  expect(within(container).getByRole("heading", { level: 1, name: "Tổng hợp kỹ thuật LaTeX" })).toBeVisible();
  expect(within(container).getByRole("heading", { level: 2, name: "Bảng GFM căn cột" })).toBeVisible();

  const bold = container.querySelector("strong");
  expect(bold).toHaveTextContent("chữ đậm");
  const italic = container.querySelector("em");
  expect(italic).toHaveTextContent("chữ nghiêng");

  const link = within(container).getByRole("link", { name: "Tài liệu KaTeX" });
  expect(link).toHaveAttribute("href", "https://katex.org/docs/supported.html");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");

  const quote = container.querySelector("blockquote.ai-blockquote");
  expect(quote).toBeInTheDocument();
  expect(quote?.textContent).toContain("$5");
  expect(quote?.textContent).toContain("$10");

  // Nested list + ordered list
  expect(container.querySelectorAll("ul.ai-list").length).toBeGreaterThanOrEqual(2);
  expect(container.querySelector("ol.ai-list")).toBeInTheDocument();

  // 2. Inline code preserves multiple spaces, backslashes, and literal math symbols
  const inlineCodes = Array.from(container.querySelectorAll("code.ai-inline-code"));
  expect(inlineCodes.some((el) => el.textContent === "\\alpha  +  \\beta")).toBe(true);
  expect(inlineCodes.some((el) => el.textContent === "$a+b$")).toBe(true);
  // Math symbols inside inline code must NOT render KaTeX
  for (const codeEl of inlineCodes) {
    expect(codeEl.querySelector(".katex")).toBeNull();
  }

  // 3. GFM table: headers, rows, alignments, and scrollable wrapper
  const tableWrappers = container.querySelectorAll(".ai-table-scroll");
  expect(tableWrappers.length).toBe(2);

  const firstTable = tableWrappers[0]!.querySelector("table.ai-table")!;
  const headers = Array.from(firstTable.querySelectorAll("thead th"));
  expect(headers.map((th) => th.textContent?.trim())).toEqual(["Thành phần", "Công thức", "Giá trị"]);
  expect(headers[0]).toHaveStyle({ textAlign: "left" });
  expect(headers[1]).toHaveStyle({ textAlign: "center" });
  expect(headers[2]).toHaveStyle({ textAlign: "right" });

  const bodyRows = Array.from(firstTable.querySelectorAll("tbody tr"));
  expect(bodyRows).toHaveLength(3);
  const secondRowCells = Array.from(bodyRows[1]!.querySelectorAll("td"));
  expect(secondRowCells).toHaveLength(3);
  expect(secondRowCells[0]).toHaveStyle({ textAlign: "left" });
  expect(secondRowCells[1]).toHaveStyle({ textAlign: "center" });
  expect(secondRowCells[2]).toHaveStyle({ textAlign: "right" });
  // LaTeX norm \|v\|_2 and |x| inside table cell stayed in one cell and rendered via KaTeX
  expect(secondRowCells[1]!.querySelectorAll(".ai-math-inline .katex").length).toBe(2);

  // Currency `$5` in table cell stays plain text (no KaTeX)
  const thirdRowCells = Array.from(bodyRows[2]!.querySelectorAll("td"));
  expect(thirdRowCells[1]!.textContent).toBe("$5");
  expect(thirdRowCells[1]!.querySelector(".katex")).toBeNull();

  // Wide 7-column GFM table
  const wideTable = tableWrappers[1]!.querySelector("table.ai-table")!;
  expect(wideTable.querySelectorAll("thead th")).toHaveLength(7);
  expect(wideTable.querySelectorAll("tbody td")).toHaveLength(7);

  // 4. Inline math & display math rendered via KaTeX, currency `$5` stays text
  expect(container.querySelectorAll(".ai-math-inline .katex").length).toBeGreaterThanOrEqual(4);
  const displayMath = container.querySelector(".ai-math-display");
  expect(displayMath).toBeInTheDocument();
  expect(displayMath?.querySelector(".katex-display")).toBeInTheDocument();

  // 5. LaTeX code block preserves exact newlines, indentation, backslashes, and math symbols untouched
  const latexBlock = container.querySelector('.ai-code-block[data-language="latex"]');
  expect(latexBlock).toBeInTheDocument();
  const latexCode = latexBlock?.querySelector("code");
  expect(latexCode?.textContent).toBe(SAMPLE_LATEX_CODE);
  expect(latexBlock?.querySelector(".katex")).toBeNull();

  // 6. Mermaid block renders as a clean readable code block
  const mermaidBlock = container.querySelector('.ai-code-block[data-language="mermaid"]');
  expect(mermaidBlock).toBeInTheDocument();
  expect(mermaidBlock?.querySelector("code")?.textContent).toBe(SAMPLE_MERMAID_CODE);
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "desktop");
});

describe("aiMarkdownParser", () => {
  it("keeps $5 currency strings as plain text while parsing real inline and display math", () => {
    const blocks = parseMarkdown(
      [
        "Giá là $5 và từ $5 đến $10.",
        "Chi phí ($5) hoặc ($10), sau đó tính $x^2 + 1$ và $5 + 3 = 8$.",
        "Ký hiệu thoát \\$5 vẫn là chữ thường, còn $\\frac{1}{2}$ là toán.",
        "Giữa câu $$a^2 + b^2 = c^2$$ tự tách xuống dòng riêng."
      ].join("\n\n")
    );

    const p0 = blocks[0];
    expect(p0?.type).toBe("paragraph");
    if (p0?.type === "paragraph") {
      expect(p0.children.every((node) => node.type === "text")).toBe(true);
      expect(p0.children.map((n) => (n.type === "text" ? n.value : "")).join("")).toBe(
        "Giá là $5 và từ $5 đến $10."
      );
    }

    const p1 = blocks[1];
    expect(p1?.type).toBe("paragraph");
    if (p1?.type === "paragraph") {
      const mathNodes = p1.children.filter((n) => n.type === "math");
      expect(mathNodes.map((n) => (n.type === "math" ? n.content : ""))).toEqual([
        "x^2 + 1",
        "5 + 3 = 8"
      ]);
      const fullText = p1.children.filter((n) => n.type === "text").map((n) => (n.type === "text" ? n.value : "")).join("");
      expect(fullText).toContain("($5)");
      expect(fullText).toContain("($10)");
    }

    const p2 = blocks[2];
    expect(p2?.type).toBe("paragraph");
    if (p2?.type === "paragraph") {
      const mathNodes = p2.children.filter((n) => n.type === "math");
      expect(mathNodes).toHaveLength(1);
      expect(mathNodes[0]?.type === "math" && mathNodes[0].content).toBe("\\frac{1}{2}");
      const textOnly = p2.children.filter((n) => n.type === "text").map((n) => (n.type === "text" ? n.value : "")).join("");
      expect(textOnly).toContain("$5");
    }

    // Mid-paragraph $$...$$ splits into separate display math block
    expect(blocks.some((b) => b.type === "math" && b.content === "a^2 + b^2 = c^2")).toBe(true);
  });

  it("blocks unsafe link schemes and preserves intraword underscores", () => {
    expect(sanitizeHref("https://example.com/path_(1)")).toBe("https://example.com/path_(1)");
    expect(sanitizeHref("mailto:test@example.com")).toBe("mailto:test@example.com");
    expect(sanitizeHref("javascript:alert(1)")).toBeNull();
    expect(sanitizeHref("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeHref("file:///etc/passwd")).toBeNull();

    const { container } = render(
      <AiMarkdown content="Kiểm tra [nguy hiểm](javascript:alert(1)) và biến my_latex_var_name." />
    );
    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector("em")).toBeNull();
    expect(container.textContent).toContain("nguy hiểm");
    expect(container.textContent).toContain("my_latex_var_name");
  });

  it("splits GFM table rows without breaking inline code pipes, inline math pipes, or escaped pipes", () => {
    const cells = splitTableRow("| $|x| \\le 1$ và $\\|v\\|_2$ | `a | b` | x \\| y |");
    expect(cells).toEqual(["$|x| \\le 1$ và $\\|v\\|_2$", "`a | b`", "x | y"]);
  });

  it("handles nested formatting, tilde fences, task lists, autolinks, horizontal rules, and TeX delimiters", () => {
    const markdown = [
      "### Tiêu đề cấp 3",
      "",
      "***Đậm nghiêng***, ~~gạch ngang~~, `a  b\\c`, ``code `tick`\\n``, xem https://ctan.org/pkg/amsmath.",
      "",
      "---",
      "",
      "- [x] Đã kiểm tra \\(x^2 + y^2\\)",
      "- [ ] Chờ biên dịch",
      "",
      "3. Bắt đầu từ mục ba",
      "",
      "\\[",
      "\\det(A) = ad - bc",
      "\\]",
      "",
      "~~~tex",
      "\\newcommand{\\R}{\\mathbb{R}}",
      "~~~"
    ].join("\n");

    const { container } = render(<AiMarkdown content={markdown} />);
    expect(within(container).getByRole("heading", { level: 3, name: "Tiêu đề cấp 3" })).toBeVisible();
    expect(container.querySelector("strong em")).toHaveTextContent("Đậm nghiêng");
    expect(container.querySelector("del")).toHaveTextContent("gạch ngang");
    expect(within(container).getByRole("link", { name: "https://ctan.org/pkg/amsmath" })).toHaveAttribute(
      "href",
      "https://ctan.org/pkg/amsmath"
    );
    expect(container.querySelector("hr.ai-hr")).toBeInTheDocument();

    const checkboxes = container.querySelectorAll<HTMLInputElement>("input.ai-task-checkbox");
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]?.checked).toBe(true);
    expect(checkboxes[1]?.checked).toBe(false);

    const ol = container.querySelector("ol.ai-list");
    expect(ol).toHaveAttribute("start", "3");

    expect(container.querySelector(".ai-math-inline .katex")).toBeInTheDocument();
    expect(container.querySelector(".ai-math-display .katex-display")).toBeInTheDocument();

    const texBlock = container.querySelector('.ai-code-block[data-language="tex"] code');
    expect(texBlock?.textContent).toBe("\\newcommand{\\R}{\\mathbb{R}}");

    const inlineCodes = Array.from(container.querySelectorAll("code.ai-inline-code")).map((n) => n.textContent);
    expect(inlineCodes).toContain("a  b\\c");
    expect(inlineCodes).toContain("code `tick`\\n");
  });

  it("preserves exact Markdown, GFM tables, formulas, and LaTeX backslashes across SQLite SessionManager save/load", () => {
    const db = new DatabaseService(":memory:");
    try {
      const sessions = new SessionManager(db);
      const created = sessions.createConversation("/projects/demo", "codex", "Phản hồi đầy đủ");
      sessions.saveConversation({
        ...created,
        messages: [
          {
            id: "u-db",
            role: "user",
            content: "Tạo ví dụ",
            createdAt: "2026-12-02T08:00:00.000Z",
            status: "completed"
          },
          {
            id: "a-db",
            role: "assistant",
            content: RICH_SAMPLE_RESPONSE,
            createdAt: "2026-12-02T08:00:02.000Z",
            status: "completed"
          }
        ]
      });

      const reloaded = sessions.getConversation(created.id);
      expect(reloaded?.messages[1]?.content).toBe(RICH_SAMPLE_RESPONSE);

      const { container } = render(<AiMarkdown content={reloaded!.messages[1]!.content} />);
      assertRichResponseRendered(container);
    } finally {
      db.close();
    }
  });
});

describe("AiMarkdown & AiChatPanel rendering lifecycle", () => {
  it("copies exact raw LaTeX source from code blocks including newlines, spaces, and backslashes", async () => {
    const writeText = mockClipboard();
    const { container } = render(<AiMarkdown content={RICH_SAMPLE_RESPONSE} />);

    const latexBlock = container.querySelector('.ai-code-block[data-language="latex"]') as HTMLElement;
    expect(latexBlock).toBeInTheDocument();

    const copyBtn = within(latexBlock).getByRole("button", { name: "Copy code" });
    fireEvent.click(copyBtn);

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(SAMPLE_LATEX_CODE));
    expect(within(latexBlock).getByText("Copied")).toBeVisible();

    const mermaidBlock = container.querySelector('.ai-code-block[data-language="mermaid"]') as HTMLElement;
    const mermaidCopyBtn = within(mermaidBlock).getByRole("button", { name: "Copy code" });
    fireEvent.click(mermaidCopyBtn);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(SAMPLE_MERMAID_CODE));
  });

  it("renders rich responses correctly while streaming incrementally, when completed, and after reopening from history", async () => {
    const writeText = mockClipboard();
    const storedSessions = new Map<string, AiSession>();
    const { ai, sessionId, emit } = createChatMock(storedSessions);

    const { container } = render(
      <AiChatPanel context={{ workspaceScope: "/projects/demo", activeFilePath: "main.tex" }} />
    );
    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());

    const input = screen.getByRole("textbox", { name: "Message AI" });
    fireEvent.change(input, { target: { value: "Tạo ví dụ bảng GFM, công thức và mã LaTeX" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(ai.sendMessage).toHaveBeenCalledOnce());

    const userMsg: AiChatMessage = {
      id: "u-rich",
      role: "user",
      content: "Tạo ví dụ bảng GFM, công thức và mã LaTeX",
      createdAt: "2026-12-02T08:00:00.000Z",
      status: "completed"
    };
    const assistantMsg: AiChatMessage = {
      id: "a-rich",
      role: "assistant",
      content: "",
      createdAt: "2026-12-02T08:00:01.000Z",
      status: "streaming"
    };

    act(() => {
      emit({ type: "run-started", runId: "run-rich", sessionId, userMessage: userMsg, assistantMessage: assistantMsg });
    });

    // Stage 1: Stream incrementally in small slices (crossing headings, table rows, display math, and code fences)
    const chunkSize = 48;
    let streamedSoFar = "";
    for (let offset = 0; offset < RICH_SAMPLE_RESPONSE.length; offset += chunkSize) {
      const delta = RICH_SAMPLE_RESPONSE.slice(offset, offset + chunkSize);
      streamedSoFar += delta;
      act(() => {
        emit({ type: "text-delta", runId: "run-rich", sessionId, messageId: "a-rich", delta });
      });

      // Mid-stream checkpoints: table starts rendering once delimiter row arrives, code block opens before closing fence
      if (streamedSoFar.includes("| :--- | :---: | ---: |\n| Tích phân")) {
        expect(container.querySelector("table.ai-table")).toBeInTheDocument();
      }
      if (streamedSoFar.includes("```latex\n\\begin{equation}") && !streamedSoFar.includes("\\end{equation}\n```")) {
        const streamingCode = container.querySelector('.ai-code-block[data-language="latex"]');
        expect(streamingCode).toBeInTheDocument();
        expect(streamingCode).toHaveAttribute("data-streaming", "true");
      }
    }

    // All rich content is already rendered at the end of streaming
    assertRichResponseRendered(container);

    // Stage 2: Completed message
    const completedAssistant: AiChatMessage = {
      ...assistantMsg,
      content: RICH_SAMPLE_RESPONSE,
      status: "completed",
      providerLabel: "Codex"
    };
    storedSessions.set(sessionId, {
      id: sessionId,
      title: "Kiểm tra hiển thị phản hồi AI",
      createdAt: "2026-12-02T08:00:00.000Z",
      updatedAt: "2026-12-02T08:00:05.000Z",
      messages: [userMsg, completedAssistant]
    });

    act(() => {
      emit({
        type: "run-completed",
        runId: "run-rich",
        sessionId,
        sessionTitle: "Kiểm tra hiển thị phản hồi AI",
        message: completedAssistant
      });
    });

    assertRichResponseRendered(container);
    expect(container.querySelector('.ai-code-block[data-streaming="true"]')).toBeNull();

    // Stage 3: Start a new chat, then reopen the saved conversation from History
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(container.querySelector(".ai-markdown")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Conversation history" }));
    const historyDialog = screen.getByRole("dialog", { name: "Conversation history" });
    const sessionButton = await within(historyDialog).findByRole("button", { name: /^Kiểm tra hiển thị phản hồi AI/ });
    fireEvent.click(sessionButton);

    await waitFor(() =>
      expect(within(container).getByRole("heading", { level: 1, name: "Tổng hợp kỹ thuật LaTeX" })).toBeVisible()
    );
    assertRichResponseRendered(container);

    // Copy still works after reopening from history
    const reopenedLatexBlock = container.querySelector('.ai-code-block[data-language="latex"]') as HTMLElement;
    fireEvent.click(within(reopenedLatexBlock).getByRole("button", { name: "Copy code" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(SAMPLE_LATEX_CODE));
  });
});
