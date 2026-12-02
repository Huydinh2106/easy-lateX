// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiDesktopApi, AiRunEvent, AiSession, AiSessionSummary, AiSettings, AiSettingsUpdateInput } from "@easy-latex/shared-types";
import { AiChatPanel } from "../src/renderer/features/ai/AiChatPanel";

const sessionId = "11111111-1111-4111-8111-111111111111";

const defaultAiSettings: AiSettings = {
  approvalPolicy: "auto-safe",
  autoCompile: true,
  maxCompileRetries: 3,
  providerSource: "gateway",
  ollamaBaseUrl: "http://127.0.0.1:11434/v1",
  ollamaModel: "qwen2.5-coder:7b",
  byokBaseUrl: "https://api.openai.com/v1",
  byokModel: "gemini-2.5-flash",
  hasByokApiKey: false,
  secureStorageAvailable: true
};

function createAiMock(initialSessions: AiSessionSummary[] = []) {
  let listener: ((event: AiRunEvent) => void) | null = null;
  let currentSettings: AiSettings = { ...defaultAiSettings };
  const session: AiSession = {
    id: sessionId,
    title: "Cuộc trò chuyện mới",
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T00:00:00.000Z",
    messages: []
  };

  const ai: AiDesktopApi = {
    status: vi.fn().mockResolvedValue({
      available: true,
      tier: "guest",
      guestAllowed: true,
      configuredProviders: ["Gemini Lite", "Groq"],
      dailyLimit: 15,
      dailyUsed: 0,
      remainingDaily: 15
    }),
    getSettings: vi.fn<() => Promise<AiSettings>>().mockImplementation(() => Promise.resolve(currentSettings)),
    updateSettings: vi.fn<(input: AiSettingsUpdateInput) => Promise<AiSettings>>().mockImplementation((input) => {
      currentSettings = {
        ...currentSettings,
        ...(input.approvalPolicy !== undefined ? { approvalPolicy: input.approvalPolicy } : {}),
        ...(input.autoCompile !== undefined ? { autoCompile: input.autoCompile } : {}),
        ...(input.maxCompileRetries !== undefined ? { maxCompileRetries: input.maxCompileRetries } : {}),
        ...(input.providerSource !== undefined ? { providerSource: input.providerSource } : {}),
        ...(input.ollamaBaseUrl !== undefined ? { ollamaBaseUrl: input.ollamaBaseUrl } : {}),
        ...(input.ollamaModel !== undefined ? { ollamaModel: input.ollamaModel } : {}),
        ...(input.byokBaseUrl !== undefined ? { byokBaseUrl: input.byokBaseUrl } : {}),
        ...(input.byokModel !== undefined ? { byokModel: input.byokModel } : {}),
        hasByokApiKey: input.byokApiKey === null
          ? false
          : typeof input.byokApiKey === "string" && input.byokApiKey.trim().length > 0
            ? true
            : currentSettings.hasByokApiKey
      };
      return Promise.resolve(currentSettings);
    }),
    listSessions: vi.fn().mockResolvedValue(initialSessions),
    getSession: vi.fn().mockResolvedValue(session),
    createSession: vi.fn().mockResolvedValue(session),
    deleteSession: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn().mockResolvedValue({ runId: "run-1" }),
    cancelRun: vi.fn().mockResolvedValue(true),
    resolveApproval: vi.fn().mockResolvedValue(true),
    resolveOutline: vi.fn().mockResolvedValue(true),
    revertCheckpoint: vi.fn().mockResolvedValue({
      turnId: "run-1",
      restoredPaths: ["main.tex"],
      removedPaths: []
    }),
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
    emit(event: AiRunEvent) {
      listener?.(event);
    }
  };
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "desktop");
});

describe("AiChatPanel", () => {
  it("opens ready to chat without API key entry, streams responses, and supports Stop", async () => {
    const { ai, emit } = createAiMock();
    render(
      <AiChatPanel
        context={{
          workspaceScope: "/projects/report",
          projectName: "Report",
          activeFilePath: "main.tex"
        }}
      />
    );

    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());
    expect(screen.getByText("main.tex")).toBeVisible();
    const input = screen.getByRole("textbox", { name: "Message AI" });
    const sendButton = screen.getByRole("button", { name: "Send message" });
    expect(sendButton).toBeDisabled();

    fireEvent.change(input, { target: { value: "Viết công thức tích phân" } });
    expect(sendButton).toBeEnabled();
    fireEvent.click(sendButton);

    await waitFor(() => expect(ai.sendMessage).toHaveBeenCalledOnce());

    const userMsg = { id: "u1", role: "user" as const, content: "Viết công thức tích phân", createdAt: "2026-11-30T00:00:00.000Z", status: "completed" as const };
    const assistantMsg = { id: "a1", role: "assistant" as const, content: "", createdAt: "2026-11-30T00:00:00.000Z", status: "streaming" as const };

    act(() => {
      emit({ type: "run-started", runId: "run-1", sessionId, userMessage: userMsg, assistantMessage: assistantMsg });
      emit({ type: "meta", runId: "run-1", sessionId, messageId: "a1", providerLabel: "Gemini Lite", remainingDaily: 14 });
      emit({ type: "text-delta", runId: "run-1", sessionId, messageId: "a1", delta: "Đây là mã mẫu:\n```latex\n\\int_0^1 x\\,dx\n```" });
    });

    expect(screen.getByText("Viết công thức tích phân")).toBeVisible();
    expect(screen.getByText("\\int_0^1 x\\,dx")).toBeVisible();
    const stopButton = screen.getByRole("button", { name: "Stop response" });
    fireEvent.click(stopButton);
    expect(ai.cancelRun).toHaveBeenCalledWith("run-1");

    act(() => {
      emit({
        type: "run-completed",
        runId: "run-1",
        sessionId,
        sessionTitle: "Viết công thức tích phân",
        remainingDaily: 14,
        message: { ...assistantMsg, content: "Đây là mã mẫu:\n```latex\n\\int_0^1 x\\,dx\n```", status: "completed", providerLabel: "Gemini Lite" }
      });
    });

    expect(screen.getAllByText("Gemini Lite").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Copy code" })).toBeVisible();
  });

  it("shows conversations only in the history popup and opens the selected thread", async () => {
    const recent: AiSessionSummary[] = [
      { id: "11111111-1111-4111-8111-111111111111", title: "Kiểm tra lỗi Visual Mode", updatedAt: new Date(Date.now() - 3_600_000).toISOString(), messageCount: 4 },
      { id: "22222222-2222-4222-8222-222222222222", title: "Tạo báo cáo đồ án", updatedAt: new Date(Date.now() - 7_200_000).toISOString(), messageCount: 2 },
      { id: "33333333-3333-4333-8333-333333333333", title: "Chỉnh bảng kết quả", updatedAt: new Date(Date.now() - 86_400_000).toISOString(), messageCount: 6 },
      { id: "44444444-4444-4444-8444-444444444444", title: "Sửa tài liệu tham khảo", updatedAt: new Date(Date.now() - 172_800_000).toISOString(), messageCount: 2 }
    ];
    const { ai } = createAiMock(recent);
    vi.mocked(ai.getSession).mockResolvedValueOnce({
      id: recent[0]!.id,
      title: recent[0]!.title,
      createdAt: recent[0]!.updatedAt,
      updatedAt: recent[0]!.updatedAt,
      messages: [
        { id: "m1", role: "user", content: "Kiểm tra lỗi giúp tôi", createdAt: recent[0]!.updatedAt, status: "completed" },
        { id: "m2", role: "assistant", content: "Đã kiểm tra xong.", createdAt: recent[0]!.updatedAt, status: "completed" }
      ]
    });

    render(<AiChatPanel context={{ workspaceScope: "/projects/report" }} />);

    const greeting = await screen.findByRole("heading", { name: "Welcome back. Where should we pick up?" });
    const historyButton = screen.getByRole("button", { name: "Conversation history" });
    expect(historyButton).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText("Kiểm tra lỗi Visual Mode")).not.toBeInTheDocument();
    expect(screen.queryByText("Sửa tài liệu tham khảo")).not.toBeInTheDocument();

    fireEvent.click(historyButton);
    const history = screen.getByRole("dialog", { name: "Conversation history" });
    expect(historyButton).toHaveAttribute("aria-expanded", "true");
    expect(history).toHaveFocus();
    expect(greeting).toBeVisible();
    expect(within(history).getAllByRole("listitem")).toHaveLength(4);
    expect(within(history).getByText("Sửa tài liệu tham khảo")).toBeVisible();

    fireEvent.click(within(history).getByRole("button", { name: /^(Kiểm tra lỗi Visual Mode)/ }));
    const reply = await screen.findByText("Đã kiểm tra xong.");
    expect(reply).toBeVisible();
    expect(screen.getByText("Kiểm tra lỗi Visual Mode")).toBeVisible();
    expect(history).not.toBeInTheDocument();
    expect(historyButton).toHaveFocus();

    fireEvent.click(historyButton);
    const reopened = screen.getByRole("dialog", { name: "Conversation history" });
    expect(reply).toBeVisible();
    expect(within(reopened).getByRole("button", { current: true })).toHaveTextContent("Kiểm tra lỗi Visual Mode");
    vi.mocked(ai.listSessions).mockResolvedValueOnce(recent.slice(0, 3));
    fireEvent.click(within(reopened).getByRole("button", { name: "Delete Sửa tài liệu tham khảo" }));
    await waitFor(() => expect(within(reopened).queryByText("Sửa tài liệu tham khảo")).not.toBeInTheDocument());
    expect(ai.deleteSession).toHaveBeenCalledWith("/projects/report", recent[3]!.id);
    expect(reopened).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(reopened).not.toBeInTheDocument();
    expect(screen.queryByText("Đã kiểm tra xong.")).not.toBeInTheDocument();
  });

  it("dismisses history with Escape, an outside click, or switching away from AI", async () => {
    const { ai } = createAiMock();
    const props = { context: { workspaceScope: "/projects/report" } };
    const { rerender } = render(<AiChatPanel {...props} />);
    await waitFor(() => expect(ai.listSessions).toHaveBeenCalledOnce());
    const historyButton = screen.getByRole("button", { name: "Conversation history" });

    fireEvent.click(historyButton);
    const history = screen.getByRole("dialog", { name: "Conversation history" });
    expect(within(history).getByText("Chưa có lịch sử trò chuyện nào trong dự án này.")).toBeVisible();
    fireEvent.keyDown(history, { key: "Escape" });
    expect(history).not.toBeInTheDocument();
    expect(historyButton).toHaveFocus();

    fireEvent.click(historyButton);
    fireEvent.pointerDown(screen.getByRole("textbox", { name: "Message AI" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(historyButton);
    rerender(<AiChatPanel {...props} hidden />);
    rerender(<AiChatPanel {...props} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(historyButton).toHaveAttribute("aria-expanded", "false");
  });

  it("shows a one-click Sign in action when guest quota is exhausted", async () => {
    const { ai } = createAiMock();
    const onSignIn = vi.fn();
    vi.mocked(ai.status).mockResolvedValueOnce({
      available: false,
      tier: "guest",
      guestAllowed: true,
      configuredProviders: ["Gemini Lite"],
      dailyLimit: 15,
      dailyUsed: 15,
      remainingDaily: 0,
      requiresSignIn: true,
      message: "Guest daily limit reached. Sign in free to continue."
    });

    render(<AiChatPanel context={{ workspaceScope: "/projects/report" }} onSignIn={onSignIn} />);

    const signInButton = await screen.findByRole("button", { name: "Sign in" });
    fireEvent.click(signInButton);
    expect(onSignIn).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
  });

  it("renders the app logo and personalized greeting without starter suggestions", async () => {
    const { ai } = createAiMock();
    const { container, rerender } = render(
      <AiChatPanel context={{ workspaceScope: "/projects/report" }} accountName="Huy" />
    );

    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());
    expect(container.querySelector(".ai-home-logo")).toBeInTheDocument();
    expect(container.querySelector(".ai-starter-chip")).not.toBeInTheDocument();
    expect(screen.queryByText("Easy LaTeX AI", { exact: true })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Welcome back, Huy. Where should we pick up?" })).toBeVisible();

    rerender(<AiChatPanel context={{ workspaceScope: "/projects/report" }} accountName={null} />);
    expect(screen.getByRole("heading", { name: "Welcome to Easy LaTeX. Where should we start?" })).toBeVisible();
  });

  it("renders tool call cards with diff toggle, approval cards with references, and 1-click Undo turn checkpoint", async () => {
    const { ai, emit } = createAiMock();
    const onBeforeSend = vi.fn().mockResolvedValue(true);
    const onOpenFile = vi.fn();

    render(
      <AiChatPanel
        context={{ workspaceScope: "/projects/report", activeFilePath: "main.tex" }}
        onBeforeSend={onBeforeSend}
        onOpenFile={onOpenFile}
      />
    );

    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());

    // Toggle to Ask mode and back to Agent mode.
    fireEvent.click(screen.getByRole("button", { name: "Chỉ hỏi đáp" }));
    fireEvent.click(screen.getByRole("button", { name: "Thực thi ngay" }));

    fireEvent.change(screen.getByRole("textbox", { name: "Message AI" }), {
      target: { value: "Rút gọn mục 1 và xóa tệp cũ" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => expect(onBeforeSend).toHaveBeenCalledOnce());
    await waitFor(() => expect(ai.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ mode: "agent" })));

    const userMsg = { id: "u2", role: "user" as const, content: "Rút gọn mục 1 và xóa tệp cũ", createdAt: "2026-11-30T00:00:00.000Z", status: "completed" as const };
    const assistantMsg = { id: "a2", role: "assistant" as const, content: "", createdAt: "2026-11-30T00:00:00.000Z", status: "streaming" as const };
    const sampleDiff = {
      path: "main.tex",
      kind: "modified" as const,
      addedLines: 1,
      removedLines: 1,
      hunks: [{
        oldStart: 4,
        oldLines: 1,
        newStart: 4,
        newLines: 1,
        lines: [
          { type: "remove" as const, content: "Đoạn dài cũ", oldLineNumber: 4 },
          { type: "add" as const, content: "Đoạn ngắn gọn mới", newLineNumber: 4 }
        ]
      }]
    };

    act(() => {
      emit({ type: "run-started", runId: "run-1", sessionId, userMessage: userMsg, assistantMessage: assistantMsg });
      emit({
        type: "tool-call-updated",
        runId: "run-1",
        sessionId,
        messageId: "a2",
        toolCall: {
          id: "tc-1",
          name: "edit_file_patch",
          arguments: { path: "main.tex" },
          status: "completed",
          summary: "Sửa main.tex (+1 -1)",
          targetPath: "main.tex",
          targetLine: 4,
          addedLines: 1,
          removedLines: 1,
          diff: sampleDiff
        }
      });
      emit({
        type: "approval-requested",
        runId: "run-1",
        sessionId,
        messageId: "a2",
        approval: {
          id: "apr-1",
          runId: "run-1",
          sessionId,
          messageId: "a2",
          toolCallId: "tc-2",
          toolName: "delete_path",
          kind: "delete-path",
          title: "Xác nhận xóa tệp sections/old.tex",
          description: "Xóa tệp sections/old.tex.",
          targetPath: "sections/old.tex",
          references: [{ file: "main.tex", line: 12, command: "input", target: "sections/old" }],
          status: "pending"
        }
      });
    });

    // Click file pill on tool card -> jumps to editor line.
    fireEvent.click(screen.getByRole("button", { name: "main.tex:4" }));
    expect(onOpenFile).toHaveBeenCalledWith("main.tex", 4);

    // Toggle inline Diff on tool card.
    fireEvent.click(screen.getByRole("button", { name: "Xem Diff" }));
    expect(screen.getByText("Đoạn ngắn gọn mới")).toBeVisible();

    // Approval card lists references and lets user click reference link or Approve/Reject.
    expect(screen.getByText("Xác nhận xóa tệp sections/old.tex")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "main.tex:12" }));
    expect(onOpenFile).toHaveBeenCalledWith("main.tex", 12);

    fireEvent.click(screen.getByRole("button", { name: "Từ chối" }));
    await waitFor(() => expect(ai.resolveApproval).toHaveBeenCalledWith({ approvalId: "apr-1", approved: false }));

    const checkpoint = {
      turnId: "run-1",
      createdAt: "2026-11-30T00:00:00.000Z",
      changes: [{ path: "main.tex", kind: "modified" as const, addedLines: 1, removedLines: 1, diff: sampleDiff }]
    };

    act(() => {
      emit({
        type: "run-completed",
        runId: "run-1",
        sessionId,
        sessionTitle: "Rút gọn mục 1 và xóa tệp cũ",
        message: {
          ...assistantMsg,
          content: "Đã rút gọn mục 1 và giữ nguyên `sections/old.tex` theo yêu cầu.",
          status: "completed",
          toolCalls: [{
            id: "tc-1",
            name: "edit_file_patch",
            arguments: { path: "main.tex" },
            status: "completed",
            summary: "Sửa main.tex (+1 -1)",
            targetPath: "main.tex",
            targetLine: 4,
            diff: sampleDiff
          }],
          checkpoint
        }
      });
    });

    const undoButton = screen.getByRole("button", { name: "Hoàn tác lượt này" });
    expect(undoButton).toBeEnabled();
    fireEvent.click(undoButton);
    await waitFor(() => expect(ai.revertCheckpoint).toHaveBeenCalledWith("/projects/report", "run-1", sessionId, "a2"));

    act(() => {
      emit({
        type: "checkpoint-reverted",
        sessionId,
        messageId: "a2",
        turnId: "run-1",
        result: { turnId: "run-1", restoredPaths: ["main.tex"], removedPaths: [] }
      });
    });

    expect(screen.getByText("Đã hoàn tác")).toBeVisible();
  });

  it("supports Outline-First mode with editable AiOutlineCard and View PDF action after compilation", async () => {
    const { ai, emit } = createAiMock();
    const onOpenPdf = vi.fn();

    render(
      <AiChatPanel
        context={{ workspaceScope: "/projects/report", activeFilePath: "main.tex", projectFiles: ["main.tex", "sections/ch1.tex"] }}
        onOpenPdf={onOpenPdf}
      />
    );
    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());

    fireEvent.click(screen.getByRole("button", { name: "Duyệt dàn ý" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Message AI" }), {
      target: { value: "Viết báo cáo đồ án tiếng Việt" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(ai.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ mode: "outline" })));

    const userMsg = { id: "u-out", role: "user" as const, content: "Viết báo cáo đồ án tiếng Việt", createdAt: "2026-12-01T00:00:00.000Z", status: "completed" as const };
    const assistantMsg = { id: "a-out", role: "assistant" as const, content: "", createdAt: "2026-12-01T00:00:00.000Z", status: "streaming" as const };

    act(() => {
      emit({ type: "run-started", runId: "run-1", sessionId, userMessage: userMsg, assistantMessage: assistantMsg });
      emit({
        type: "outline-proposed",
        runId: "run-1",
        sessionId,
        messageId: "a-out",
        outline: {
          id: "22222222-2222-4222-8222-222222222222",
          runId: "run-1",
          sessionId,
          messageId: "a-out",
          title: "Báo cáo đồ án",
          compilerEngine: "pdflatex",
          targetFiles: ["main.tex"],
          sections: [
            { id: "sec-1", level: "section", title: "Mở đầu", notes: "Đặt vấn đề" },
            { id: "sec-2", level: "section", title: "Kết luận" }
          ],
          status: "pending"
        }
      });
    });

    const titleInput = screen.getByLabelText("Tiêu đề tài liệu");
    fireEvent.change(titleInput, { target: { value: "Báo cáo nghiên cứu AI" } });
    fireEvent.click(screen.getByRole("button", { name: "Thêm mục" }));
    fireEvent.change(screen.getByLabelText("Tên mục 3"), { target: { value: "Tài liệu tham khảo" } });
    fireEvent.click(screen.getByRole("button", { name: "Duyệt & Tạo bản nháp" }));

    await waitFor(() => expect(ai.resolveOutline).toHaveBeenCalledOnce());
    const outlineDecision = vi.mocked(ai.resolveOutline).mock.calls[0]?.[0];
    expect(outlineDecision?.outlineId).toBe("22222222-2222-4222-8222-222222222222");
    expect(outlineDecision?.approved).toBe(true);
    expect(outlineDecision?.title).toBe("Báo cáo nghiên cứu AI");
    expect(outlineDecision?.sections?.map(s => s.title)).toEqual(["Mở đầu", "Kết luận", "Tài liệu tham khảo"]);

    act(() => {
      emit({
        type: "tool-call-updated",
        runId: "run-1",
        sessionId,
        messageId: "a-out",
        toolCall: {
          id: "tc-compile",
          name: "compile_project",
          arguments: {},
          status: "completed",
          summary: "Biên dịch pdflatex · Thành công (1.2s)",
          targetPath: "main.tex",
          compile: {
            success: true,
            cancelled: false,
            engine: "pdflatex",
            rootDocument: "main.tex",
            duration: 1200,
            errorCount: 0,
            warningCount: 0,
            attempt: 1,
            maxRetries: 3,
            pdfUrl: "easy-latex://pdf/11111111-1111-4111-8111-111111111111"
          }
        }
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "Xem PDF" }));
    expect(onOpenPdf).toHaveBeenCalledOnce();
  });

  it("supports @file mentions, selection chips, quick Fix Compile Errors button, and AI settings dialog", async () => {
    const { ai, emit } = createAiMock();
    const onClearSelection = vi.fn();

    render(
      <AiChatPanel
        context={{
          workspaceScope: "/projects/report",
          activeFilePath: "main.tex",
          projectFiles: ["main.tex", "sections/ch1.tex", "refs.bib"],
          diagnostics: [{ severity: "error", file: "main.tex", line: 7, message: "Undefined control sequence" }]
        }}
        pendingSelection={{
          path: "main.tex",
          startLine: 5,
          endLine: 9,
          text: "\\section{Mở đầu}\nĐoạn văn dài.",
          sourceMode: "visual"
        }}
        onClearSelection={onClearSelection}
      />
    );
    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());

    // Selection chip is visible.
    expect(screen.getByText(/Vùng chọn: main\.tex:5-9/)).toBeVisible();

    // Type @sec to trigger @file autocomplete and pick sections/ch1.tex.
    const input = screen.getByRole("textbox", { name: "Message AI" });
    fireEvent.change(input, { target: { value: "Rút gọn đoạn này dựa trên @sec", selectionStart: 29 } });
    const suggestion = await screen.findByRole("option", { name: "sections/ch1.tex" });
    fireEvent.click(suggestion);
    expect(screen.getByText("sections/ch1.tex")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(ai.sendMessage).toHaveBeenCalledOnce());
    const firstSend = vi.mocked(ai.sendMessage).mock.calls[0]?.[0];
    expect(firstSend?.context?.selection).toMatchObject({ path: "main.tex", startLine: 5, endLine: 9, sourceMode: "visual" });
    expect(firstSend?.context?.attachedFiles).toEqual([{ path: "sections/ch1.tex" }]);
    expect(onClearSelection).toHaveBeenCalledOnce();

    // Finish first run so quick fix and settings buttons become active again.
    act(() => {
      emit({
        type: "run-completed",
        runId: "run-1",
        sessionId,
        sessionTitle: "Rút gọn",
        message: {
          id: "a-sel",
          role: "assistant",
          content: "Đã rút gọn xong.",
          createdAt: "2026-12-01T00:00:00.000Z",
          status: "completed"
        }
      });
    });

    // Quick "Sửa lỗi biên dịch" button works directly from the shelf.
    const fixButton = screen.getByRole("button", { name: "Sửa lỗi biên dịch" });
    fireEvent.click(fixButton);
    await waitFor(() => expect(ai.sendMessage).toHaveBeenCalledTimes(2));

    act(() => {
      emit({
        type: "run-completed",
        runId: "run-1",
        sessionId,
        sessionTitle: "Sửa lỗi",
        message: {
          id: "a-fix",
          role: "assistant",
          content: "Đã sửa lỗi.",
          createdAt: "2026-12-01T00:00:00.000Z",
          status: "completed"
        }
      });
    });

    // Open AI Settings dialog, verify Advanced Ollama/BYOK is collapsed by default, then update settings.
    fireEvent.click(screen.getByRole("button", { name: "AI settings" }));
    const dialog = screen.getByRole("dialog", { name: "Cài đặt AI Agent" });
    const details = dialog.querySelector("details");
    expect(details).not.toHaveAttribute("open");

    fireEvent.change(within(dialog).getByLabelText("Chính sách duyệt thay đổi tệp"), {
      target: { value: "ask-every-edit" }
    });
    fireEvent.click(within(dialog).getByText(/Nâng cao: Dùng API Key riêng/));
    fireEvent.change(within(dialog).getByLabelText("Nguồn mô hình AI"), {
      target: { value: "ollama" }
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Lưu cài đặt" }));

    await waitFor(() => expect(ai.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        approvalPolicy: "ask-every-edit",
        providerSource: "ollama"
      })
    ));
  });
});
