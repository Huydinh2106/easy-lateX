// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import claudeLogo from "@lobehub/icons-static-svg/icons/claude-color.svg";
import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiAgentId, AiAgentModelDiscovery, AiAgentSummary, AiDesktopApi, AiRunEvent, AiSession, AiSessionSummary, AiSettings, AiSettingsUpdateInput } from "@easy-latex/shared-types";
import { AiChatPanel, type PdfEditHandle } from "../src/renderer/features/ai/AiChatPanel";
import { buildActivityHeadline, filterVisibleToolCalls, formatToolActivity } from "../src/renderer/features/ai/aiActivityPresentation";

const sessionId = "11111111-1111-4111-8111-111111111111";

const defaultAiSettings: AiSettings = {
  approvalPolicy: "auto-safe",
  autoCompile: true,
  maxCompileRetries: 3,
  providerSource: "gateway"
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
        ...(input.activeAgentId !== undefined ? { activeAgentId: input.activeAgentId } : {})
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

describe("PDF edits through AI chat", () => {
  const selection = { text: "Chương này trình bày kết quả.", page: 2, endPage: 2, source: { path: "results.tex", startLine: 3, endLine: 5 } };
  const context = { workspaceScope: "/projects/report", activeFilePath: "main.tex" };

  it("sends PDF data separately from instructions and preserves the chat draft and attachments", async () => {
    const { ai } = createAiMock();
    const pdfEditRef = createRef<PdfEditHandle>();
    const onBeforeSend = vi.fn().mockResolvedValue(true);
    render(<AiChatPanel hidden context={context} pdfEditRef={pdfEditRef} onBeforeSend={onBeforeSend}
      pendingAttachment={{ id: 1, path: "notes.tex", kind: "file" }} />);
    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());
    const input = screen.getByRole("textbox", { name: "Message AI" });
    fireEvent.change(input, { target: { value: "Chat draft" } });

    await act(async () => {
      await expect(pdfEditRef.current!.send("Rút gọn", selection, () => true)).resolves.toBe("run-1");
    });
    expect(onBeforeSend).toHaveBeenCalledOnce();
    expect(ai.sendMessage).toHaveBeenCalledExactlyOnceWith({
      scope: context.workspaceScope, sessionId, mode: "agent", prompt: "PDF p. 2 · Rút gọn",
      context: { ...context, pdfSelection: selection }
    });
    expect(input).toHaveValue("Chat draft");
    expect(screen.getByRole("button", { name: "Remove file notes.tex" })).toBeInTheDocument();
    await expect(pdfEditRef.current!.send("Again", selection, () => true)).rejects.toThrow(/busy/);
    expect(ai.sendMessage).toHaveBeenCalledOnce();
  });

  it("rejects a stale selection even when it changes during session creation", async () => {
    const { ai } = createAiMock();
    const pdfEditRef = createRef<PdfEditHandle>();
    let current = true;
    const create = ai.createSession;
    ai.createSession = vi.fn((scope: string) => {
      current = false;
      return create(scope);
    });
    render(<AiChatPanel context={context} pdfEditRef={pdfEditRef} />);
    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());
    await act(async () => {
      await expect(pdfEditRef.current!.send("Shorten", selection, () => current)).rejects.toThrow(/selection changed/);
    });
    expect(ai.sendMessage).not.toHaveBeenCalled();
  });

  it("refuses to run edits in read-only mode", async () => {
    const { ai } = createAiMock();
    const pdfEditRef = createRef<PdfEditHandle>();
    vi.mocked(ai.getSettings).mockResolvedValue({ ...defaultAiSettings, permissionMode: "ask" });
    render(<AiChatPanel context={context} pdfEditRef={pdfEditRef} />);
    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());
    await act(async () => {
      await expect(pdfEditRef.current!.send("Shorten", selection, () => true)).rejects.toThrow(/Agent mode/);
    });
    expect(ai.createSession).not.toHaveBeenCalled();
    expect(ai.sendMessage).not.toHaveBeenCalled();
  });
});

describe("AiChatPanel", () => {
  it("opens ready to chat without API key entry, streams responses, and supports Stop", async () => {
    const { ai, emit } = createAiMock();
    render(
      <AiChatPanel
        context={{
          workspaceScope: "/projects/report",
          projectName: "Report",
          activeFilePath: "main.tex",
          projectFiles: ["main.tex", "references.bib"],
          cursorLine: 7
        }}
      />
    );

    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());
    const input = screen.getByRole("textbox", { name: "Message AI" });
    expect(input.closest(".ai-composer-card")?.querySelector(".ai-composer-top")).toBeNull();
    const sendButton = screen.getByRole("button", { name: "Send message" });
    expect(sendButton).toBeDisabled();

    fireEvent.change(input, { target: { value: "Viết công thức tích phân" } });
    expect(sendButton).toBeEnabled();
    fireEvent.click(sendButton);

    await waitFor(() => expect(ai.sendMessage).toHaveBeenCalledOnce());
    expect(vi.mocked(ai.sendMessage).mock.calls[0]?.[0].context).toMatchObject({
      projectName: "Report",
      activeFilePath: "main.tex",
      projectFiles: ["main.tex", "references.bib"],
      cursorLine: 7
    });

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
    expect(within(history).getByText("No conversations in this project yet.")).toBeVisible();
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

    // Tool steps stay collapsed under one compact activity toggle by default; expand to jump to file or view diff.
    const activityToggle = screen.getByRole("button", { name: /Sửa main\.tex \(\+1 -1\)/ });
    expect(activityToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "main.tex:4" })).not.toBeInTheDocument();
    fireEvent.click(activityToggle);
    expect(activityToggle).toHaveAttribute("aria-expanded", "true");

    // Click file pill on tool row -> displays plain "line 4" (no #L symbol) and jumps to editor line.
    const fileJumpButton = screen.getByRole("button", { name: "main.tex:4" });
    expect(fileJumpButton).toHaveTextContent("line 4");
    expect(fileJumpButton).not.toHaveTextContent("#L4");
    fireEvent.click(fileJumpButton);
    expect(onOpenFile).toHaveBeenCalledWith("main.tex", 4);

    // Toggle inline Diff on tool row.
    fireEvent.click(screen.getByRole("button", { name: "View diff" }));
    expect(screen.getByText("Đoạn ngắn gọn mới")).toBeVisible();

    // Collapse activity details again.
    fireEvent.click(activityToggle);
    expect(activityToggle).toHaveAttribute("aria-expanded", "false");

    // Approval card lists references and lets user click reference link or Approve/Reject.
    expect(screen.getByText("Xác nhận xóa tệp sections/old.tex")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "main.tex:12" }));
    expect(onOpenFile).toHaveBeenCalledWith("main.tex", 12);

    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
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

    const undoButton = screen.getByRole("button", { name: "Undo turn" });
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

    expect(screen.getByText("Reverted")).toBeVisible();
  });

  it("supports editable AiOutlineCard and View PDF action after compilation", async () => {
    const { ai, emit } = createAiMock();
    const onOpenPdf = vi.fn();

    render(
      <AiChatPanel
        context={{ workspaceScope: "/projects/report", activeFilePath: "main.tex", projectFiles: ["main.tex", "sections/ch1.tex"] }}
        onOpenPdf={onOpenPdf}
      />
    );
    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());

    fireEvent.change(screen.getByRole("textbox", { name: "Message AI" }), {
      target: { value: "Write a LaTeX research report" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(ai.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ mode: "agent" })));

    const userMsg = { id: "u-out", role: "user" as const, content: "Write a LaTeX research report", createdAt: "2026-12-01T00:00:00.000Z", status: "completed" as const };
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
          title: "Project Report",
          compilerEngine: "pdflatex",
          targetFiles: ["main.tex"],
          sections: [
            { id: "sec-1", level: "section", title: "Introduction", notes: "Problem statement" },
            { id: "sec-2", level: "section", title: "Conclusion" }
          ],
          status: "pending"
        }
      });
    });

    const titleInput = screen.getByLabelText("Document title");
    fireEvent.change(titleInput, { target: { value: "AI Research Report" } });
    fireEvent.click(screen.getByRole("button", { name: "Add section" }));
    fireEvent.change(screen.getByLabelText("Section 3 title"), { target: { value: "References" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve & Draft" }));

    await waitFor(() => expect(ai.resolveOutline).toHaveBeenCalledOnce());
    const outlineDecision = vi.mocked(ai.resolveOutline).mock.calls[0]?.[0];
    expect(outlineDecision?.outlineId).toBe("22222222-2222-4222-8222-222222222222");
    expect(outlineDecision?.approved).toBe(true);
    expect(outlineDecision?.title).toBe("AI Research Report");
    expect(outlineDecision?.sections?.map(s => s.title)).toEqual(["Introduction", "Conclusion", "References"]);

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
          summary: "Compile pdflatex · Success (1.2s)",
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

    fireEvent.click(screen.getByRole("button", { name: "View PDF" }));
    expect(onOpenPdf).toHaveBeenCalledOnce();
  });

  it("supports selection chips, quick Fix errors button, auto-intent composer without @/slash/mode clutter, and tabbed AI settings dialog", async () => {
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
          text: "\\section{Intro}\nLong paragraph.",
          sourceMode: "visual"
        }}
        onClearSelection={onClearSelection}
      />
    );
    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());

    // Selection chip is visible.
    expect(screen.getByText(/Selection: main\.tex:5-9/)).toBeVisible();

    // Composer has no @ mention button or popup — AI discovers target files autonomously.
    expect(screen.queryByRole("button", { name: /Attach folder or file/i })).not.toBeInTheDocument();
    const input = screen.getByRole("textbox", { name: "Message AI" });
    fireEvent.change(input, { target: { value: "Shorten this based on @sec", selectionStart: 26 } });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(ai.sendMessage).toHaveBeenCalledOnce());
    const firstSend = vi.mocked(ai.sendMessage).mock.calls[0]?.[0];
    expect(firstSend?.context?.selection).toMatchObject({ path: "main.tex", startLine: 5, endLine: 9, sourceMode: "visual" });
    expect(onClearSelection).toHaveBeenCalledOnce();

    // Finish first run so quick fix, slash commands, history, and settings become active again.
    act(() => {
      emit({
        type: "run-completed",
        runId: "run-1",
        sessionId,
        sessionTitle: "Shorten",
        message: {
          id: "a-sel",
          role: "assistant",
          content: "Shortened the section.",
          createdAt: "2026-12-01T00:00:00.000Z",
          status: "completed"
        }
      });
    });

    // Composer does not render slash command menu or manual Ask/Agent mode switcher (AI decides intent automatically).
    expect(screen.queryByRole("button", { name: "LaTeX commands" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /AI mode/i })).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "/out", selectionStart: 4 } });
    expect(screen.queryByRole("listbox", { name: /LaTeX commands/i })).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "", selectionStart: 0 } });

    // Quick "Fix errors" button works directly from the composer context bar.
    const fixButton = screen.getByRole("button", { name: /Fix errors/ });
    fireEvent.click(fixButton);
    await waitFor(() => expect(ai.sendMessage).toHaveBeenCalledTimes(2));

    act(() => {
      emit({
        type: "run-completed",
        runId: "run-1",
        sessionId,
        sessionTitle: "Fix errors",
        message: {
          id: "a-fix",
          role: "assistant",
          content: "Fixed compilation errors.",
          createdAt: "2026-12-01T00:00:00.000Z",
          status: "completed"
        }
      });
    });

    // Open minimalist AI Settings dialog (no Permissions or Compilation tabs; closes cleanly).
    fireEvent.click(screen.getByRole("button", { name: "AI settings" }));
    const dialog = screen.getByRole("dialog", { name: "AI Settings" });
    expect(within(dialog).queryByRole("tablist")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("tab", { name: "Permissions" })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("tab", { name: "Compilation" })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("combobox")).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByRole("dialog", { name: "AI Settings" })).not.toBeInTheDocument();
  });

  it("selects models across ready agents, streams thinking and plans, and opens setup for missing agents", async () => {
    const { ai, emit } = createAiMock();
    const agents: AiAgentSummary[] = [
      {
        id: "codex",
        name: "Codex",
        vendor: "OpenAI",
        protocol: "acp",
        description: "OpenAI Codex ACP",
        pinnedVersion: "2.12.1",
        runtime: {
          agentId: "codex",
          state: "installed",
          installed: true,
          bundled: true,
          installable: false,
          pinnedVersion: "2.12.1",
          detectedVersion: "2.12.1",
          source: "bundled",
          license: "Apache-2.0",
          redistributionAllowed: true
        },
        auth: {
          agentId: "codex",
          state: "authenticated",
          method: "api-key",
          hasApiKey: true,
          secureStorageAvailable: true,
          availableMethods: []
        },
        capabilities: {
          supportsStreaming: true,
          supportsNativeWorkspace: true,
          supportsMcpHttp: true,
          supportsMcpStdio: true,
          supportsSessionLoad: true,
          supportsSessionResume: true,
          supportsSessionList: true,
          supportsModelSelection: true,
          supportsThinkingLevel: true,
          supportsModes: true,
          supportsPlanUpdates: true,
          supportsSystemPrompt: true,
          supportsFullAccessMode: true,
          supportsBrowserAuth: true,
          supportsApiKeyAuth: true
        }
      },
      {
        id: "claude",
        name: "Claude Code",
        vendor: "Anthropic",
        protocol: "acp",
        description: "Anthropic Claude Agent ACP",
        pinnedVersion: "0.114.0",
        runtime: {
          agentId: "claude",
          state: "not-installed",
          installed: false,
          bundled: false,
          installable: true,
          pinnedVersion: "0.114.0",
          source: "none",
          license: "Proprietary",
          redistributionAllowed: false
        },
        auth: {
          agentId: "claude",
          state: "unauthenticated",
          hasApiKey: false,
          secureStorageAvailable: true,
          availableMethods: []
        },
        capabilities: {
          supportsStreaming: true,
          supportsNativeWorkspace: true,
          supportsMcpHttp: true,
          supportsMcpStdio: true,
          supportsSessionLoad: true,
          supportsSessionResume: true,
          supportsSessionList: true,
          supportsModelSelection: true,
          supportsThinkingLevel: false,
          supportsModes: true,
          supportsPlanUpdates: true,
          supportsSystemPrompt: true,
          supportsFullAccessMode: true,
          supportsBrowserAuth: false,
          supportsApiKeyAuth: true
        }
      }
    ];
    const codex = agents[0]!;
    agents.push({
      ...codex,
      id: "antigravity",
      name: "Antigravity",
      vendor: "Google",
      runtime: { ...codex.runtime, agentId: "antigravity", source: "system", bundled: false },
      auth: { ...codex.auth, agentId: "antigravity" }
    });
    ai.listAgents = vi.fn().mockResolvedValue(agents);
    const codexCatalog: AiAgentModelDiscovery = {
      agentId: "codex",
      supported: true,
      models: [
        { id: "gpt-5.4-codex", name: "GPT-5.4 Codex", isCurrent: true },
        { id: "sol-6.2", name: "6.2 Sol" }
      ],
      currentModelId: "gpt-5.4-codex",
      thinkingLevels: [
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" }
      ],
      currentThinkingLevel: "medium",
      configOptions: [{ id: "work_summary", name: "Work summary", type: "boolean", currentValue: false }]
    };
    const geminiCatalog: AiAgentModelDiscovery = {
      agentId: "antigravity",
      supported: true,
      models: [
        { id: "gemini-pro", name: "Gemini Pro", isCurrent: true },
        { id: "anthropic/claude-opus", name: "Opus" }
      ],
      currentModelId: "gemini-pro",
      thinkingLevels: [{ value: "low", name: "Low" }],
      currentThinkingLevel: "low",
      configOptions: [{
        id: "answer_style", name: "Answer style", type: "select", currentValue: "concise",
        options: [{ value: "concise", name: "Concise" }, { value: "detailed", name: "Detailed" }]
      }]
    };
    const catalogs = new Map<AiAgentId, AiAgentModelDiscovery>([["codex", codexCatalog], ["antigravity", geminiCatalog]]);
    ai.listModels = vi.fn((agentId: AiAgentId) => Promise.resolve(catalogs.get(agentId)!));
    ai.selectModel = vi.fn((agentId: AiAgentId, modelId: string, thinkingLevel?: string) => {
      const catalog = catalogs.get(agentId)!;
      const next = {
        ...catalog,
        models: catalog.models.map(model => ({ ...model, isCurrent: model.id === modelId })),
        currentModelId: modelId,
        currentThinkingLevel: thinkingLevel
      };
      catalogs.set(agentId, next);
      return Promise.resolve(next);
    });
    ai.setConfigOption = vi.fn((agentId: AiAgentId, configId: string, value: string | boolean) => {
      const catalog = catalogs.get(agentId)!;
      const configOptions = catalog.configOptions.map(option => option.id === configId ? { ...option, currentValue: value } : option);
      catalogs.set(agentId, { ...catalog, configOptions });
      return Promise.resolve(configOptions);
    });
    ai.installRuntime = vi.fn().mockResolvedValue({
      agentId: "claude",
      state: "installed",
      installed: true,
      bundled: false,
      installable: true,
      pinnedVersion: "0.114.0",
      detectedVersion: "0.114.0",
      source: "managed",
      license: "Proprietary",
      redistributionAllowed: false
    });
    ai.acceptCheckpoint = vi.fn().mockResolvedValue({ turnId: "run-1", acceptedAt: "2026-12-02T00:00:00.000Z" });
    ai.setPermissionMode = vi.fn().mockImplementation((mode) => Promise.resolve(mode));

    render(<AiChatPanel context={{ workspaceScope: "/projects/report", activeFilePath: "main.tex" }} />);

    const agentTrigger = await screen.findByRole("button", { name: "AI Agent and Model" });
    await waitFor(() => expect(agentTrigger).toHaveTextContent(/^GPT-5\.4 Codex · Medium$/));
    fireEvent.click(agentTrigger);

    const selectorDialog = screen.getByRole("dialog", { name: "Agent and model selector" });
    const modelList = within(selectorDialog).getByRole("radiogroup", { name: "AI Model" });
    expect(within(modelList).getByRole("radio", { name: "GPT-5.4 Codex" })).toHaveAttribute("aria-checked", "true");
    expect(await within(modelList).findByRole("radio", { name: "Gemini Pro" })).toHaveAttribute("aria-checked", "false");
    expect(within(modelList).getByRole("radio", { name: "Claude Opus" })).toBeVisible();
    expect(within(selectorDialog).getAllByRole("radiogroup")).toEqual([modelList]);
    expect(ai.listModels).not.toHaveBeenCalledWith("claude");
    const solRow = within(modelList).getByRole("radio", { name: "ChatGPT 6.2 Sol" });
    fireEvent.pointerEnter(solRow);
    const hoveredPanel = screen.getByRole("group", { name: "Options for ChatGPT 6.2 Sol" });
    const hoveredEffort = within(hoveredPanel).getByRole("group", { name: "Thinking effort" });
    const hoveredOptions = within(hoveredPanel).getByRole("group", { name: "Options" });
    expect(hoveredEffort.nextElementSibling).toBe(hoveredOptions);
    expect(within(hoveredOptions).getByRole("checkbox", { name: "Work summary" })).toBeVisible();
    expect(selectorDialog).toHaveFocus();
    expect(solRow).toHaveAttribute("aria-checked", "false");
    expect(ai.selectModel).not.toHaveBeenCalled();
    fireEvent.pointerLeave(solRow, { relatedTarget: hoveredPanel });
    fireEvent.pointerEnter(hoveredPanel, { relatedTarget: solRow });
    fireEvent.click(within(hoveredEffort).getByRole("button", { name: "Medium" }));
    await waitFor(() => expect(ai.selectModel).toHaveBeenCalledWith("codex", "sol-6.2", "medium"));

    // The options button also opens the panel and Escape restores focus.
    await waitFor(() => expect(solRow).toHaveAttribute("aria-checked", "true"));
    const effortTrigger = within(selectorDialog).getByRole("button", { name: "Options for ChatGPT 6.2 Sol" });
    expect(screen.queryByRole("group", { name: "Thinking effort" })).not.toBeInTheDocument();
    fireEvent.click(effortTrigger);
    const effortOptions = screen.getByRole("group", { name: "Thinking effort" });
    expect(within(effortOptions).getByRole("button", { name: "Medium" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(effortOptions, { key: "Escape" });
    expect(effortTrigger).toHaveFocus();
    expect(effortTrigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(effortTrigger);
    fireEvent.click(within(screen.getByRole("group", { name: "Thinking effort" })).getByRole("button", { name: "High" }));
    await waitFor(() => expect(ai.selectModel).toHaveBeenCalledWith("codex", "sol-6.2", "high"));
    await waitFor(() => expect(agentTrigger).toHaveTextContent(/^ChatGPT 6\.2 Sol · High$/));

    // Extra options apply to the hovered provider while keeping the current model.
    const geminiRow = within(modelList).getByRole("radio", { name: "Gemini Pro" });
    fireEvent.pointerEnter(geminiRow);
    const geminiPanel = screen.getByRole("group", { name: "Options for Gemini Pro" });
    const answerStyle = within(geminiPanel).getByRole("combobox", { name: "Answer style" });
    fireEvent.change(answerStyle, { target: { value: "detailed" } });
    await waitFor(() => expect(answerStyle).toHaveValue("detailed"));
    expect(ai.setConfigOption).toHaveBeenCalledWith("antigravity", "answer_style", "detailed");
    expect(agentTrigger).toHaveTextContent(/^ChatGPT 6\.2 Sol · High$/);
    fireEvent.click(within(geminiPanel).getByRole("button", { name: "Low" }));
    await waitFor(() => expect(ai.selectModel).toHaveBeenCalledWith("antigravity", "gemini-pro", "low"));
    expect(ai.updateSettings).toHaveBeenCalledWith({ activeAgentId: "antigravity" });
    await waitFor(() => expect(agentTrigger).toHaveTextContent(/^Gemini Pro · Low$/));
    fireEvent.keyDown(selectorDialog, { key: "Escape" });

    // Set permissions from the composer and require explicit confirmation for Full Access.
    const permissionTrigger = screen.getByRole("button", { name: "Permissions: Agent" });
    expect(permissionTrigger.closest(".ai-popover-anchor-permission")?.nextElementSibling)
      .toBe(screen.getByRole("button", { name: "Send message" }));
    fireEvent.click(permissionTrigger);
    const permissions = screen.getByRole("dialog", { name: "AI permissions" });
    fireEvent.click(within(permissions).getByRole("radio", { name: /Full Access/ }));
    const confirmation = screen.getByRole("dialog", { name: "Confirm Full Access" });
    expect(within(confirmation).getByRole("button", { name: "Back" })).toHaveFocus();
    expect(ai.setPermissionMode).not.toHaveBeenCalled();
    fireEvent.keyDown(confirmation, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Confirm Full Access" })).not.toBeInTheDocument();
    fireEvent.click(within(permissions).getByRole("radio", { name: /Full Access/ }));
    fireEvent.click(screen.getByRole("button", { name: "Enable Full Access" }));
    const fullAccessTrigger = await screen.findByRole("button", { name: "Permissions: Full Access" });
    expect(ai.setPermissionMode).toHaveBeenCalledWith("full-access", { agentId: "antigravity", fullAccessAcknowledged: true });
    await waitFor(() => expect(fullAccessTrigger).toBeEnabled());
    fireEvent.click(fullAccessTrigger);
    fireEvent.click(screen.getByRole("radio", { name: /Read-only/ }));
    const readOnlyTrigger = await screen.findByRole("button", { name: "Permissions: Read-only" });
    await waitFor(() => expect(readOnlyTrigger).toBeEnabled());

    // Send prompt and stream real thinking + plan + checkpoint with Accept button
    const input = screen.getByRole("textbox", { name: "Message AI" });
    fireEvent.change(input, { target: { value: "Improve abstract" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(ai.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ agentId: "antigravity", mode: "ask" })));

    const userMsg = { id: "u-acp", role: "user" as const, content: "Improve abstract", createdAt: "2026-12-02T00:00:00.000Z", status: "completed" as const };
    const assistantMsg = { id: "a-acp", role: "assistant" as const, content: "", createdAt: "2026-12-02T00:00:00.000Z", status: "streaming" as const };

    act(() => {
      emit({ type: "run-started", runId: "run-1", sessionId, userMessage: userMsg, assistantMessage: assistantMsg });
      emit({ type: "thinking-delta", runId: "run-1", sessionId, messageId: "a-acp", delta: "Checking section structure..." });
      emit({
        type: "plan-updated",
        runId: "run-1",
        sessionId,
        messageId: "a-acp",
        plan: [
          { id: "p1", content: "Inspect main.tex", status: "completed" },
          { id: "p2", content: "Refine abstract", status: "in_progress" }
        ]
      });
      emit({
        type: "run-completed",
        runId: "run-1",
        sessionId,
        sessionTitle: "Improve abstract",
        message: {
          ...assistantMsg,
          content: "Abstract refined.",
          durationMs: 38_000,
          thinking: "Checking section structure...",
          plan: [
            { id: "p1", content: "Inspect main.tex", status: "completed" },
            { id: "p2", content: "Refine abstract", status: "completed" }
          ],
          status: "completed",
          checkpoint: {
            turnId: "run-1",
            createdAt: "2026-12-02T00:00:00.000Z",
            changes: [{ path: "main.tex", kind: "modified", addedLines: 2, removedLines: 1 }]
          }
        }
      });
    });

    // Reasoning and Plan stay neatly tucked inside one compact toggle with duration, keeping only the AI reply prominent.
    expect(screen.getByText("Abstract refined.")).toBeVisible();
    const summaryToggle = screen.getByRole("button", { name: /Planned 2 steps.*38s/ });
    expect(summaryToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Reasoning")).not.toBeInTheDocument();
    expect(screen.queryByText("Inspect main.tex")).not.toBeInTheDocument();

    fireEvent.click(summaryToggle);
    expect(summaryToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Reasoning")).toBeVisible();
    expect(screen.getByText("Plan")).toBeVisible();
    expect(screen.getByText("Inspect main.tex")).toBeVisible();

    // Prompt history recall with ArrowUp when composer is empty
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input).toHaveValue("Improve abstract");
    fireEvent.change(input, { target: { value: "" } });

    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(ai.acceptCheckpoint).toHaveBeenCalledWith("/projects/report", "run-1"));
    expect(screen.getByText("Accepted")).toBeVisible();

    // The footer opens minimalist AI Settings showing stacked providers (no tabs or active-agent radio selector).
    fireEvent.click(agentTrigger);
    const selectorAfterRun = screen.getByRole("dialog", { name: "Agent and model selector" });
    fireEvent.click(within(selectorAfterRun).getByRole("button", { name: "Manage agents" }));
    expect(selectorAfterRun).not.toBeInTheDocument();
    const dialog = screen.getByRole("dialog", { name: "AI Settings" });
    expect(within(dialog).queryByRole("tablist")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("radio")).not.toBeInTheDocument();

    const claudeItem = within(dialog).getByRole("listitem", { name: "Claude Code" });
    fireEvent.click(within(claudeItem).getByRole("button", { name: "Install" }));
    await waitFor(() => expect(ai.installRuntime).toHaveBeenCalledWith("claude", true));
    expect(ai.updateSettings).not.toHaveBeenCalledWith(expect.objectContaining({ activeAgentId: "claude" }));

    fireEvent.click(within(dialog).getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByRole("dialog", { name: "AI Settings" })).not.toBeInTheDocument();
  });

  it("uploads images and files via picker/paste and renders sent attachment previews", async () => {
    const { ai, emit } = createAiMock();
    const onConsumeAttachment = vi.fn();

    render(
      <AiChatPanel
        context={{
          workspaceScope: "/projects/thesis",
          projectName: "MyThesis",
          rootDocument: "main.tex",
          projectDirectories: ["chapters", "figures"],
          projectFiles: ["main.tex", "chapters/ch1.tex", "refs.bib"]
        }}
        pendingAttachment={{ id: 1, path: "figures", kind: "directory" }}
        onConsumeAttachment={onConsumeAttachment}
      />
    );

    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());
    expect(onConsumeAttachment).toHaveBeenCalledOnce();

    expect(screen.queryByText("MyThesis")).not.toBeInTheDocument();
    expect(screen.getByText("figures/")).toBeVisible();

    // Upload a PNG image and a .bib text file via the composer file input.
    const fileInput = screen.getByLabelText("Upload images or files");
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const imageFile = new File([pngBytes], "formula.png", { type: "image/png" });
    const bibFile = new File(["@article{knuth1984,\n  title={The TeXbook}\n}\n"], "extra.bib", { type: "text/plain" });

    fireEvent.change(fileInput, { target: { files: [imageFile, bibFile] } });

    const previewImg = await screen.findByRole("img", { name: "formula.png" });
    expect(previewImg).toBeVisible();
    expect(screen.getByText("extra.bib")).toBeVisible();

    // Send button is enabled even with empty prompt text when attachments are present!
    const sendBtn = screen.getByRole("button", { name: "Send message" });
    expect(sendBtn).toBeEnabled();
    fireEvent.click(sendBtn);

    await waitFor(() => expect(ai.sendMessage).toHaveBeenCalledOnce());
    const sent = vi.mocked(ai.sendMessage).mock.calls[0]?.[0];
    expect(sent?.context?.projectDirectories).toEqual(["chapters", "figures"]);
    expect(sent?.context?.attachedFiles).toEqual([{ path: "figures", kind: "directory" }]);
    expect(sent?.attachments).toHaveLength(2);
    expect(sent?.attachments?.[0]).toMatchObject({
      name: "formula.png",
      kind: "image",
      mimeType: "image/png"
    });
    expect(sent?.attachments?.[0]?.dataBase64?.length).toBeGreaterThan(0);
    expect(sent?.attachments?.[1]).toMatchObject({
      name: "extra.bib",
      kind: "file"
    });
    expect(sent?.attachments?.[1]?.textContent).toContain("@article{knuth1984");

    // Simulate run-started event and verify image thumbnail & file chip render in conversation log.
    act(() => {
      emit({
        type: "run-started",
        runId: "run-img",
        sessionId,
        userMessage: {
          id: "u-img",
          role: "user",
          content: "",
          createdAt: "2026-12-02T00:00:00.000Z",
          status: "completed",
          attachments: sent?.attachments
        },
        assistantMessage: {
          id: "a-img",
          role: "assistant",
          content: "",
          createdAt: "2026-12-02T00:00:00.000Z",
          status: "streaming"
        }
      });
    });

    expect(screen.getByRole("img", { name: "formula.png" })).toBeVisible();
    expect(screen.getByText("extra.bib")).toBeVisible();

    // Finish run and test clipboard image paste + removal.
    act(() => {
      emit({
        type: "run-completed",
        runId: "run-img",
        sessionId,
        sessionTitle: "Attached formula.png",
        message: {
          id: "a-img",
          role: "assistant",
          content: "Transcribed formula.",
          createdAt: "2026-12-02T00:00:00.000Z",
          status: "completed"
        }
      });
    });

    const pastedImg = new File([pngBytes], "pasted.png", { type: "image/png" });
    const textarea = screen.getByRole("textbox", { name: "Message AI" });
    fireEvent.paste(textarea, { clipboardData: { files: [pastedImg] } });
    expect(await screen.findByRole("img", { name: "pasted.png" })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Remove image pasted.png" }));
    expect(screen.queryByRole("img", { name: "pasted.png" })).not.toBeInTheDocument();
  });

  it("supports built-in Easy LaTeX AI alongside ACP agents for users without OpenAI/Claude/Antigravity", async () => {
    const { ai } = createAiMock();
    ai.listAgents = vi.fn().mockResolvedValue([
      {
        id: "builtin",
        name: "Easy LaTeX AI",
        vendor: "Easy LaTeX",
        protocol: "native",
        description: "Built-in LaTeX agent — ready immediately via Easy LaTeX Free Gateway.",
        pinnedVersion: "1.0.0",
        runtime: {
          agentId: "builtin",
          state: "installed",
          installed: true,
          bundled: true,
          installable: false,
          pinnedVersion: "1.0.0",
          detectedVersion: "1.0.0",
          source: "bundled",
          license: "Built-in (MIT)",
          redistributionAllowed: true
        },
        auth: {
          agentId: "builtin",
          state: "authenticated",
          method: "native",
          accountLabel: "Free Gateway",
          hasApiKey: false,
          secureStorageAvailable: true,
          availableMethods: []
        },
        capabilities: {
          supportsStreaming: true,
          supportsNativeWorkspace: true,
          supportsMcpHttp: false,
          supportsMcpStdio: false,
          supportsSessionLoad: false,
          supportsSessionResume: false,
          supportsSessionList: false,
          supportsModelSelection: false,
          supportsThinkingLevel: false,
          supportsModes: true,
          supportsPlanUpdates: false,
          supportsSystemPrompt: true,
          supportsFullAccessMode: false,
          supportsBrowserAuth: false,
          supportsApiKeyAuth: false
        }
      },
      {
        id: "codex",
        name: "OpenAI Codex",
        vendor: "OpenAI",
        protocol: "acp",
        description: "OpenAI Codex ACP",
        pinnedVersion: "2.12.1",
        runtime: {
          agentId: "codex",
          state: "installed",
          installed: true,
          bundled: true,
          installable: false,
          pinnedVersion: "2.12.1",
          detectedVersion: "2.12.1",
          source: "bundled",
          license: "Apache-2.0",
          redistributionAllowed: true
        },
        auth: {
          agentId: "codex",
          state: "unauthenticated",
          hasApiKey: false,
          secureStorageAvailable: true,
          availableMethods: []
        },
        capabilities: {
          supportsStreaming: true,
          supportsNativeWorkspace: true,
          supportsMcpHttp: true,
          supportsMcpStdio: true,
          supportsSessionLoad: true,
          supportsSessionResume: true,
          supportsSessionList: true,
          supportsModelSelection: true,
          supportsThinkingLevel: true,
          supportsModes: true,
          supportsPlanUpdates: true,
          supportsSystemPrompt: true,
          supportsFullAccessMode: true,
          supportsBrowserAuth: true,
          supportsApiKeyAuth: true
        }
      }
    ]);
    ai.listModels = vi.fn().mockResolvedValue({
      agentId: "builtin",
      supported: true,
      models: [{ id: "gateway", name: "Easy LaTeX Free", group: "Built-in Free", isCurrent: true }],
      currentModelId: "gateway",
      thinkingLevels: [],
      configOptions: []
    });
    ai.selectModel = vi.fn();
    ai.setPermissionMode = vi.fn();

    render(<AiChatPanel context={{ workspaceScope: "/projects/thesis", projectName: "Thesis", activeFilePath: "main.tex" }} />);

    // Default trigger displays Easy LaTeX Free out of the box without needing external AI accounts
    const trigger = await screen.findByRole("button", { name: "AI Agent and Model" });
    await waitFor(() => expect(trigger).toHaveTextContent("Easy LaTeX Free"));

    fireEvent.click(trigger);
    const popover = screen.getByRole("dialog", { name: "Agent and model selector" });
    const models = within(popover).getByRole("radiogroup", { name: "AI Model" });
    const freeModel = within(models).getByRole("radio", { name: /Easy LaTeX Free/ });
    expect(freeModel).toHaveAttribute("aria-checked", "true");
    expect(within(models).getAllByRole("radio")).toEqual([freeModel]);
    expect(ai.listModels).not.toHaveBeenCalledWith("codex");
    fireEvent.pointerEnter(freeModel);
    expect(screen.queryByRole("group", { name: "Thinking effort" })).not.toBeInTheDocument();
    expect(within(popover).queryByText("Local / Custom")).not.toBeInTheDocument();
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole("button", { name: "Permissions: Agent" }));
    const permissions = screen.getByRole("dialog", { name: "AI permissions" });
    expect(within(permissions).getByRole("radio", { name: /Full Access/ })).toBeDisabled();
    fireEvent.keyDown(permissions, { key: "Escape" });

    fireEvent.click(screen.getByRole("button", { name: "AI settings" }));
    const dialog = screen.getByRole("dialog", { name: "AI Settings" });
    expect(within(dialog).getByText("Ready · Free")).toBeVisible();
    expect(within(dialog).queryByRole("combobox")).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText("Easy LaTeX AI API Key")).not.toBeInTheDocument();
  });

  it("translates technical MCP, regex, and shell commands into plain everyday activity descriptions", () => {
    const tools = [
      { id: "t1", name: "mcp.easy-latex.get_project_settings", arguments: {}, status: "completed" as const, summary: "mcp.easy-latex.get_project_settings" },
      { id: "guardian_assessment:1", name: "think", arguments: {}, status: "completed" as const, summary: "Guardian Review" },
      { id: "t2", name: "search", arguments: {}, status: "completed" as const, summary: "Search for '\\\\includegraphics|logo' in /Users/me/thesis/cover.tex", targetPath: "cover.tex" },
      { id: "t3", name: "edit", arguments: {}, status: "completed" as const, summary: "Editing files", targetPath: "cover.tex", targetLine: 18 },
      { id: "t4", name: "mcp.easy-latex.compile_latex", arguments: {}, status: "completed" as const, summary: "mcp.easy-latex.compile_latex" }
    ];

    const visible = filterVisibleToolCalls(tools);
    expect(visible.map(item => item.id)).toEqual(["t1", "t2", "t3", "t4"]);

    expect(formatToolActivity(tools[0]!)).toMatchObject({ verb: "Checked", subject: "project settings" });
    expect(formatToolActivity(tools[2]!)).toMatchObject({
      verb: "Looked for",
      subject: "images in",
      fileName: "cover.tex",
      fileBadge: { label: "TEX", tone: "tex" }
    });
    expect(formatToolActivity(tools[3]!)).toMatchObject({
      verb: "Updated",
      subject: "",
      fileName: "cover.tex",
      fileLine: 18,
      fileBadge: { label: "TEX", tone: "tex" }
    });
    expect(formatToolActivity(tools[4]!)).toMatchObject({ verb: "Built", subject: "PDF" });

    // Raw shell commands, quotes, absolute paths, and native tool summaries become plain everyday language
    expect(
      formatToolActivity({
        id: "sh1",
        name: "execute",
        arguments: {},
        status: "completed",
        summary: "nl -ba cover.tex | sed -n '1,40p'"
      })
    ).toMatchObject({ verb: "Read", subject: "", fileName: "cover.tex" });

    expect(
      formatToolActivity({
        id: "sh2",
        name: "execute",
        arguments: {},
        status: "completed",
        summary: 'rg -n "\\\\includegraphics|logo" cover.tex'
      })
    ).toMatchObject({ verb: "Looked for", subject: "images in", fileName: "cover.tex" });

    expect(
      formatToolActivity({
        id: "sh3",
        name: "execute",
        arguments: {},
        status: "completed",
        summary: "ls -la figures/"
      })
    ).toMatchObject({ verb: "Checked", subject: "files in figures" });

    expect(
      formatToolActivity({
        id: "sh4",
        name: "read",
        arguments: {},
        status: "completed",
        summary: "Read file '/Users/me/thesis/main.tex'"
      })
    ).toMatchObject({ verb: "Read", subject: "", fileName: "main.tex" });

    expect(
      formatToolActivity({
        id: "sh5",
        name: "search_workspace",
        arguments: {},
        status: "completed",
        summary: 'Searched "\\\\cite{smith}" (2 matches)'
      })
    ).toMatchObject({ verb: "Looked for", subject: "citations in project files", statusNote: "2 matches" });

    expect(
      formatToolActivity({
        id: "sh6",
        name: "edit_file_patch",
        arguments: {},
        status: "completed",
        summary: "Edited cover.tex",
        targetPath: "cover.tex"
      })
    ).toMatchObject({ verb: "Updated", subject: "", fileName: "cover.tex" });

    expect(
      formatToolActivity({
        id: "guardian_assessment:2",
        name: "think",
        arguments: {},
        status: "error",
        summary: "Guardian Review"
      })
    ).toMatchObject({ verb: "Checked", subject: "action safety", statusNote: "Could not complete", isErrorNote: true });

    expect(
      buildActivityHeadline(
        {
          id: "m1",
          role: "assistant",
          content: "Done.",
          createdAt: "2026-12-03T00:00:00.000Z",
          status: "completed",
          toolCalls: tools
        },
        false
      )
    ).toBe("Updated cover.tex and built PDF");

    expect(
      buildActivityHeadline(
        {
          id: "m2",
          role: "assistant",
          content: "",
          createdAt: "2026-12-03T00:00:00.000Z",
          status: "streaming",
          thinking: "**Inspecting cover logo layout in cover.tex**\nChecking image height..."
        },
        true
      )
    ).toBe("Inspecting cover logo layout in cover.tex");
  });

  it("lets the user sign in to Claude with one click in AI Settings and discovers models immediately", async () => {
    const { ai } = createAiMock();
    const agents: AiAgentSummary[] = [
      {
        id: "builtin",
        name: "Easy LaTeX AI",
        vendor: "Easy LaTeX",
        protocol: "native",
        description: "Built-in assistant",
        pinnedVersion: "1.0.0",
        runtime: {
          agentId: "builtin",
          state: "installed",
          installed: true,
          bundled: true,
          installable: false,
          pinnedVersion: "1.0.0",
          source: "bundled",
          license: "MIT",
          redistributionAllowed: true
        },
        auth: {
          agentId: "builtin",
          state: "authenticated",
          accountLabel: "Free Gateway",
          hasApiKey: false,
          secureStorageAvailable: true,
          availableMethods: []
        },
        capabilities: {
          supportsStreaming: true,
          supportsNativeWorkspace: true,
          supportsMcpHttp: false,
          supportsMcpStdio: false,
          supportsSessionLoad: false,
          supportsSessionResume: false,
          supportsSessionList: false,
          supportsModelSelection: false,
          supportsThinkingLevel: false,
          supportsModes: true,
          supportsPlanUpdates: false,
          supportsSystemPrompt: true,
          supportsFullAccessMode: false,
          supportsBrowserAuth: false,
          supportsApiKeyAuth: false
        }
      },
      {
        id: "claude",
        name: "Claude (Anthropic)",
        vendor: "Anthropic",
        protocol: "acp",
        description: "Anthropic Claude coding agent",
        pinnedVersion: "0.114.0",
        runtime: {
          agentId: "claude",
          state: "installed",
          installed: true,
          bundled: false,
          installable: true,
          pinnedVersion: "0.114.0",
          detectedVersion: "0.114.0",
          source: "managed",
          license: "Apache-2.0 adapter",
          redistributionAllowed: false
        },
        auth: {
          agentId: "claude",
          state: "unauthenticated",
          hasApiKey: false,
          secureStorageAvailable: true,
          availableMethods: [{ id: "claude-ai-login", name: "Claude Subscription", kind: "terminal" }]
        },
        capabilities: {
          supportsStreaming: true,
          supportsNativeWorkspace: true,
          supportsMcpHttp: true,
          supportsMcpStdio: true,
          supportsSessionLoad: true,
          supportsSessionResume: true,
          supportsSessionList: true,
          supportsModelSelection: true,
          supportsThinkingLevel: true,
          supportsModes: true,
          supportsPlanUpdates: true,
          supportsSystemPrompt: true,
          supportsFullAccessMode: true,
          supportsBrowserAuth: true,
          supportsApiKeyAuth: true
        }
      }
    ];

    ai.listAgents = vi.fn().mockImplementation(() => Promise.resolve(agents.map(item => ({ ...item, auth: { ...item.auth } }))));
    ai.loginAgent = vi.fn().mockImplementation((agentId: string) => {
      if (agentId === "claude") {
        agents[1] = {
          ...agents[1]!,
          auth: {
            ...agents[1]!.auth,
            state: "authenticated",
            method: "browser",
            accountLabel: "user@example.com"
          }
        };
      }
      return Promise.resolve({ authenticated: true, status: agents[1]!.auth });
    });
    ai.setAgentApiKey = vi.fn().mockImplementation((agentId: string, apiKey: string | null) => {
      if (agentId === "claude") {
        agents[1] = {
          ...agents[1]!,
          auth: {
            ...agents[1]!.auth,
            hasApiKey: Boolean(apiKey),
            state: apiKey ? "authenticated" : "unauthenticated"
          }
        };
      }
      return Promise.resolve(agents[1]!.auth);
    });
    ai.listModels = vi.fn().mockImplementation((agentId: string) => {
      if (agentId === "claude") {
        return Promise.resolve({
          agentId: "claude",
          supported: true,
          models: [{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", isCurrent: true }],
          currentModelId: "claude-sonnet-4-5",
          thinkingLevels: [],
          configOptions: []
        });
      }
      return Promise.resolve({
        agentId,
        supported: true,
        models: [{ id: "gateway", name: "Easy LaTeX Free", isCurrent: true }],
        currentModelId: "gateway",
        thinkingLevels: [],
        configOptions: []
      });
    });

    render(<AiChatPanel context={{ workspaceScope: "/projects/thesis", activeFilePath: "main.tex", projectFiles: ["main.tex"] }} />);
    await waitFor(() => expect(ai.listAgents).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "AI settings" }));
    const dialog = screen.getByRole("dialog", { name: "AI Settings" });
    const claudeItem = within(dialog).getByRole("listitem", { name: "Claude (Anthropic)" });

    const signInButton = within(claudeItem).getByRole("button", { name: "Sign in" });
    fireEvent.click(signInButton);

    await waitFor(() => expect(ai.loginAgent).toHaveBeenCalledWith("claude", undefined));
    await waitFor(() => expect(within(claudeItem).getByText("user@example.com")).toBeVisible());
    expect(within(claudeItem).getByRole("button", { name: "Sign out" })).toBeVisible();
    expect(ai.listModels).toHaveBeenCalledWith("claude");

    // Inline API key drawer expands per provider without cluttering default view
    const apiKeyToggle = within(claudeItem).getByRole("button", { name: "Claude (Anthropic) API key" });
    await waitFor(() => expect(apiKeyToggle).toBeEnabled());
    fireEvent.click(apiKeyToggle);
    fireEvent.change(within(claudeItem).getByLabelText("Claude (Anthropic) API Key"), { target: { value: "sk-ant-test-key" } });
    fireEvent.click(within(claudeItem).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(ai.setAgentApiKey).toHaveBeenCalledWith("claude", "sk-ant-test-key"));
  });

  it("shows Installing state on the provider row while keeping other providers actionable", async () => {
    const { ai } = createAiMock();
    const agents: AiAgentSummary[] = [
      {
        id: "builtin",
        name: "Easy LaTeX AI",
        vendor: "Easy LaTeX",
        protocol: "native",
        description: "Built-in assistant",
        pinnedVersion: "1.0.0",
        runtime: {
          agentId: "builtin",
          state: "installed",
          installed: true,
          bundled: true,
          installable: false,
          pinnedVersion: "1.0.0",
          source: "bundled",
          license: "MIT",
          redistributionAllowed: true
        },
        auth: {
          agentId: "builtin",
          state: "authenticated",
          accountLabel: "Free Gateway",
          hasApiKey: false,
          secureStorageAvailable: true,
          availableMethods: []
        },
        capabilities: {
          supportsStreaming: true,
          supportsNativeWorkspace: true,
          supportsMcpHttp: false,
          supportsMcpStdio: false,
          supportsSessionLoad: false,
          supportsSessionResume: false,
          supportsSessionList: false,
          supportsModelSelection: false,
          supportsThinkingLevel: false,
          supportsModes: true,
          supportsPlanUpdates: false,
          supportsSystemPrompt: true,
          supportsFullAccessMode: false,
          supportsBrowserAuth: false,
          supportsApiKeyAuth: false
        }
      },
      {
        id: "claude",
        name: "Claude (Anthropic)",
        vendor: "Anthropic",
        protocol: "acp",
        description: "Anthropic Claude coding agent",
        pinnedVersion: "0.114.0",
        runtime: {
          agentId: "claude",
          state: "not-installed",
          installed: false,
          bundled: false,
          installable: true,
          pinnedVersion: "0.114.0",
          source: "none",
          license: "Apache-2.0 adapter",
          redistributionAllowed: false
        },
        auth: {
          agentId: "claude",
          state: "unknown",
          hasApiKey: false,
          secureStorageAvailable: true,
          availableMethods: []
        },
        capabilities: {
          supportsStreaming: true,
          supportsNativeWorkspace: true,
          supportsMcpHttp: true,
          supportsMcpStdio: true,
          supportsSessionLoad: true,
          supportsSessionResume: true,
          supportsSessionList: true,
          supportsModelSelection: true,
          supportsThinkingLevel: true,
          supportsModes: true,
          supportsPlanUpdates: true,
          supportsSystemPrompt: true,
          supportsFullAccessMode: true,
          supportsBrowserAuth: true,
          supportsApiKeyAuth: true
        }
      }
    ];

    let resolveInstall!: (runtime: AiAgentSummary["runtime"]) => void;
    ai.listAgents = vi.fn().mockImplementation(() => Promise.resolve(agents.map(item => ({ ...item, runtime: { ...item.runtime } }))));
    ai.installRuntime = vi.fn().mockImplementation(
      () =>
        new Promise<AiAgentSummary["runtime"]>(resolve => {
          resolveInstall = resolve;
        })
    );

    render(<AiChatPanel context={{ workspaceScope: "/projects/thesis", activeFilePath: "main.tex", projectFiles: ["main.tex"] }} />);
    await waitFor(() => expect(ai.listAgents).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "AI settings" }));
    const dialog = screen.getByRole("dialog", { name: "AI Settings" });

    const claudeItem = within(dialog).getByRole("listitem", { name: "Claude (Anthropic)" });
    fireEvent.click(within(claudeItem).getByRole("button", { name: "Install" }));

    await waitFor(() => expect(within(claudeItem).getByRole("button", { name: "Installing…" })).toBeDisabled());
    expect(within(dialog).getByRole("listitem", { name: "Easy LaTeX AI" })).toBeVisible();

    // Complete installation and verify Sign in becomes immediately available.
    agents[1] = {
      ...agents[1]!,
      runtime: {
        ...agents[1]!.runtime,
        state: "installed",
        installed: true,
        detectedVersion: "0.114.0",
        source: "managed"
      }
    };
    act(() => {
      resolveInstall(agents[1]!.runtime);
    });
    await waitFor(() => expect(within(claudeItem).getByRole("button", { name: "Sign in" })).toBeEnabled());
  });

  it("loads quota only for visible chat and distinguishes missing limits from exhausted ones after a run", async () => {
    const { ai, emit } = createAiMock();
    ai.listAgents = vi.fn().mockResolvedValue([
      { id: "builtin", name: "Easy LaTeX AI", runtime: { installed: true }, auth: { state: "authenticated" }, capabilities: {} },
      { id: "claude", name: "Claude", runtime: { installed: true }, auth: { state: "authenticated" }, capabilities: {} },
      { id: "codex", name: "Codex", runtime: { installed: false }, auth: { state: "unknown" }, capabilities: {} }
    ]);
    ai.getAgentQuotas = vi.fn()
      .mockResolvedValueOnce({ claude: { items: [], note: "Usage limits are managed in your Claude account." } })
      .mockResolvedValue({
        builtin: { items: [{ id: "daily-requests", label: "Daily requests", remainingPercent: 0 }] }
      });
    const { rerender } = render(<AiChatPanel hidden />);
    await waitFor(() => expect(ai.listAgents).toHaveBeenCalled());
    expect(ai.getAgentQuotas).not.toHaveBeenCalled();
    rerender(<AiChatPanel />);
    expect(await screen.findByRole("button", { name: "Easy LaTeX AI quota, Daily requests 100% left" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Codex quota/ })).toBeNull();
    const claude = screen.getByRole("button", { name: /Claude quota, Usage limits/ });
    expect(claude).toHaveClass("is-unknown");
    expect(claude.querySelector("img")).toHaveAttribute("src", claudeLogo);

    const userMessage = { id: "u1", role: "user" as const, content: "Hello", createdAt: new Date().toISOString(), status: "completed" as const };
    const assistantMessage = { ...userMessage, id: "a1", role: "assistant" as const };
    act(() => emit({ type: "run-started", runId: "run-1", sessionId, userMessage, assistantMessage }));
    expect(ai.getAgentQuotas).toHaveBeenCalledOnce();
    act(() => emit({ type: "run-completed", runId: "run-1", sessionId, message: assistantMessage, sessionTitle: "Hello" }));
    const exhausted = await screen.findByRole("button", { name: "Easy LaTeX AI quota, Daily requests 0% left" });
    expect(exhausted.querySelector('[data-window="full"]')).toHaveClass("is-danger");
    expect(exhausted.querySelector(".ai-quota-arc")).toBeNull();
    expect(ai.getAgentQuotas).toHaveBeenCalledTimes(2);
  });

  it("shows provider rings in chat and opens live quota bars and manual refresh in AI Settings", async () => {
    const { ai } = createAiMock();
    const agents: AiAgentSummary[] = [
      {
        id: "builtin",
        name: "Easy LaTeX AI",
        vendor: "Easy LaTeX",
        protocol: "native",
        description: "Built-in assistant",
        pinnedVersion: "1.0.0",
        runtime: {
          agentId: "builtin",
          state: "installed",
          installed: true,
          bundled: true,
          installable: false,
          pinnedVersion: "1.0.0",
          detectedVersion: "1.0.0",
          source: "bundled",
          license: "MIT",
          redistributionAllowed: true
        },
        auth: {
          agentId: "builtin",
          state: "authenticated",
          accountLabel: "Free Gateway",
          hasApiKey: false,
          secureStorageAvailable: true,
          availableMethods: []
        },
        capabilities: {
          supportsStreaming: true,
          supportsNativeWorkspace: true,
          supportsMcpHttp: false,
          supportsMcpStdio: false,
          supportsSessionLoad: false,
          supportsSessionResume: false,
          supportsSessionList: false,
          supportsModelSelection: false,
          supportsThinkingLevel: false,
          supportsModes: true,
          supportsPlanUpdates: false,
          supportsSystemPrompt: true,
          supportsFullAccessMode: false,
          supportsBrowserAuth: false,
          supportsApiKeyAuth: false
        }
      },
      {
        id: "codex",
        name: "Codex (OpenAI)",
        vendor: "OpenAI",
        protocol: "acp",
        description: "OpenAI Codex",
        pinnedVersion: "2.12.1",
        runtime: {
          agentId: "codex",
          state: "installed",
          installed: true,
          bundled: true,
          installable: false,
          pinnedVersion: "2.12.1",
          detectedVersion: "2.12.1",
          source: "bundled",
          license: "Apache-2.0",
          redistributionAllowed: true
        },
        auth: {
          agentId: "codex",
          state: "authenticated",
          method: "browser",
          accountLabel: "team@example.com",
          hasApiKey: false,
          secureStorageAvailable: true,
          availableMethods: []
        },
        capabilities: {
          supportsStreaming: true,
          supportsNativeWorkspace: true,
          supportsMcpHttp: true,
          supportsMcpStdio: true,
          supportsSessionLoad: true,
          supportsSessionResume: true,
          supportsSessionList: true,
          supportsModelSelection: true,
          supportsThinkingLevel: true,
          supportsModes: true,
          supportsPlanUpdates: true,
          supportsSystemPrompt: true,
          supportsFullAccessMode: true,
          supportsBrowserAuth: true,
          supportsApiKeyAuth: true
        }
      },
      {
        id: "antigravity",
        name: "Gemini (Antigravity)",
        vendor: "Google",
        protocol: "acp",
        description: "Google Antigravity",
        pinnedVersion: "1.5.22",
        runtime: {
          agentId: "antigravity",
          state: "installed",
          installed: true,
          bundled: false,
          installable: true,
          pinnedVersion: "1.5.22",
          detectedVersion: "1.5.22",
          source: "managed",
          license: "Google Antigravity ToS",
          redistributionAllowed: false
        },
        auth: {
          agentId: "antigravity",
          state: "authenticated",
          method: "native",
          planLabel: "Google AI Pro",
          hasApiKey: false,
          secureStorageAvailable: true,
          availableMethods: []
        },
        capabilities: {
          supportsStreaming: true,
          supportsNativeWorkspace: true,
          supportsMcpHttp: true,
          supportsMcpStdio: true,
          supportsSessionLoad: true,
          supportsSessionResume: true,
          supportsSessionList: true,
          supportsModelSelection: true,
          supportsThinkingLevel: true,
          supportsModes: true,
          supportsPlanUpdates: true,
          supportsSystemPrompt: true,
          supportsFullAccessMode: false,
          supportsBrowserAuth: true,
          supportsApiKeyAuth: true
        }
      }
    ];

    const futureFiveHour = new Date(Date.now() + 3 * 3600 * 1000).toISOString();
    ai.listAgents = vi.fn().mockResolvedValue(agents);
    ai.getAgentQuotas = vi.fn().mockResolvedValue({
      builtin: {
        agentId: "builtin",
        planLabel: "Free · Guest",
        items: [{ id: "daily-requests", label: "Daily requests", used: 2, limit: 15, remaining: 13, remainingPercent: 87 }],
        fetchedAt: new Date().toISOString()
      },
      codex: {
        agentId: "codex",
        planLabel: "ChatGPT Team",
        accountLabel: "team@example.com",
        items: [
          { id: "codex-secondary", label: "Weekly limit", remainingPercent: 91 },
          { id: "codex-primary", label: "5-hour limit", remainingPercent: 41, resetsAt: futureFiveHour },
          { id: "codex-credits", label: "Extra credits", valueText: "Available" }
        ],
        fetchedAt: new Date().toISOString()
      },
      antigravity: {
        agentId: "antigravity",
        planLabel: "Google AI Pro",
        items: [
          { id: "gemini-5h", group: "Gemini Models", label: "5-hour limit", remainingPercent: 60, resetsAt: futureFiveHour },
          { id: "gemini-weekly", group: "Gemini Models", label: "Weekly limit", remainingPercent: 79 }
        ],
        fetchedAt: new Date().toISOString()
      }
    });

    render(<AiChatPanel context={{ workspaceScope: "/projects/thesis", activeFilePath: "main.tex", projectFiles: ["main.tex"] }} />);
    await waitFor(() => expect(ai.listAgents).toHaveBeenCalled());

    const rings = within(await screen.findByRole("group", { name: "Remaining AI quota" }));
    expect(rings.getAllByRole("button")).toHaveLength(3);
    const codexRing = await rings.findByRole("button", { name: "Codex (OpenAI) quota, 5-hour limit 41% left, Weekly limit 91% left" });
    expect(codexRing.querySelector('[data-window="hourly"] .ai-quota-arc')).toHaveAttribute("stroke-dashoffset", "59");
    expect(codexRing.querySelector('[data-window="weekly"] .ai-quota-arc')).toHaveAttribute("stroke-dashoffset", "9");
    expect(rings.getByRole("button", { name: "Easy LaTeX AI quota, Daily requests 87% left" })).toBeVisible();
    const geminiRing = rings.getByRole("button", { name: /Gemini \(Antigravity\) quota/ });
    expect(geminiRing.querySelector('[data-window="hourly"] .ai-quota-arc')).toHaveAttribute("stroke-dashoffset", "40");
    expect(geminiRing.querySelector('[data-window="weekly"] .ai-quota-arc')).toHaveAttribute("stroke-dashoffset", "21");
    fireEvent.mouseEnter(codexRing);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Weekly limit91% left");
    fireEvent.mouseLeave(codexRing);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.focus(codexRing);
    expect(screen.getByRole("tooltip")).toHaveTextContent("5-hour limit41% left");
    fireEvent.keyDown(codexRing, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.click(codexRing);
    const dialog = screen.getByRole("dialog", { name: "AI Settings" });
    await waitFor(() => expect(ai.getAgentQuotas).toHaveBeenCalledWith(undefined));

    const builtinCard = within(dialog).getByRole("listitem", { name: "Easy LaTeX AI" });
    expect(await within(builtinCard).findByText("13 / 15 left")).toBeVisible();
    expect(within(builtinCard).getByText("Free · Guest")).toBeVisible();
    expect(within(builtinCard).getByRole("progressbar", { name: "Daily requests" })).toHaveAttribute("aria-valuenow", "87");

    const codexCard = within(dialog).getByRole("listitem", { name: "Codex (OpenAI)" });
    expect(within(codexCard).getByText("ChatGPT Team")).toBeVisible();
    expect(within(codexCard).getByText("v2.12.1 · Bundled")).toBeVisible();
    expect(within(codexCard).getByText("41% left")).toBeVisible();
    expect(within(codexCard).getByText("91% left")).toBeVisible();

    const agyCard = within(dialog).getByRole("listitem", { name: "Gemini (Antigravity)" });
    expect(within(agyCard).getByText("Google AI Pro")).toBeVisible();
    expect(within(agyCard).getByText("Gemini Models")).toBeVisible();
    expect(within(agyCard).getByText("60% left")).toBeVisible();
    expect(within(agyCard).getByText("79% left")).toBeVisible();

    fireEvent.click(within(dialog).getByRole("button", { name: "Refresh quota and status" }));
    await waitFor(() => expect(ai.getAgentQuotas).toHaveBeenCalledWith({ force: true }));
  });

  it("opens a zoomable lightbox when clicking sent chat images, navigates multi-image attachments, and dismisses cleanly", async () => {
    const recent: AiSessionSummary[] = [
      { id: sessionId, title: "Đề toán lớp 9", updatedAt: "2026-12-03T04:00:00.000Z", messageCount: 2 }
    ];
    const img1Base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kL7sAAAAASUVORK5CYII=";
    const img2Base64 = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAQAAAD415z0AAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const { ai } = createAiMock(recent);
    vi.mocked(ai.getSession).mockResolvedValueOnce({
      id: sessionId,
      title: "Đề toán lớp 9",
      createdAt: "2026-12-03T04:00:00.000Z",
      updatedAt: "2026-12-03T04:00:00.000Z",
      messages: [
        {
          id: "u-photos",
          role: "user",
          content: "Chuyển đề toán này sang LaTeX",
          createdAt: "2026-12-03T04:00:00.000Z",
          status: "completed",
          attachments: [
            {
              id: "att-1",
              name: "de-toan-1.png",
              mimeType: "image/png",
              kind: "image",
              size: 4096,
              dataBase64: img1Base64
            },
            {
              id: "att-2",
              name: "de-toan-2.jpg",
              mimeType: "image/jpeg",
              kind: "image",
              size: 8192,
              dataBase64: img2Base64
            }
          ]
        },
        {
          id: "a-photos",
          role: "assistant",
          content: "Đã chuyển sang LaTeX.",
          createdAt: "2026-12-03T04:01:00.000Z",
          status: "completed"
        }
      ]
    });

    const props = { context: { workspaceScope: "/projects/math" } };
    const { rerender } = render(<AiChatPanel {...props} />);
    await waitFor(() => expect(ai.listSessions).toHaveBeenCalledOnce());

    // Open the saved thread with sent image attachments.
    fireEvent.click(screen.getByRole("button", { name: "Conversation history" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Conversation history" })).getByRole("button", { name: /^Đề toán lớp 9/ }));
    expect(await screen.findByText("Chuyển đề toán này sang LaTeX")).toBeVisible();

    // Click the second sent image thumbnail to open the lightbox at 2 / 2.
    const secondThumbBtn = screen.getByRole("button", { name: "View image de-toan-2.jpg" });
    secondThumbBtn.focus();
    fireEvent.click(secondThumbBtn);

    const lightbox = screen.getByRole("dialog", { name: "de-toan-2.jpg" });
    expect(lightbox).toBeVisible();
    expect(within(lightbox).getByText("2 / 2")).toBeVisible();
    expect(within(lightbox).getByRole("button", { name: "Next image" })).toBeDisabled();
    expect(within(lightbox).getByRole("button", { name: "Previous image" })).toBeEnabled();

    const fullImg = within(lightbox).getByRole("img", { name: "de-toan-2.jpg" });
    expect(fullImg).toHaveAttribute("src", `data:image/jpeg;base64,${img2Base64}`);

    // Simulate image dimensions loaded and verify metadata & zoom controls.
    Object.defineProperty(fullImg, "naturalWidth", { configurable: true, value: 1200 });
    Object.defineProperty(fullImg, "naturalHeight", { configurable: true, value: 900 });
    fireEvent.load(fullImg);
    expect(within(lightbox).getByText("1200 × 900 · 8 KB · JPEG")).toBeVisible();

    const fitBtn = within(lightbox).getByRole("button", { name: "Fit image to view" });
    const actualBtn = within(lightbox).getByRole("button", { name: "Actual size" });
    expect(fitBtn).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(within(lightbox).getByRole("button", { name: "Zoom in" }));
    expect(fitBtn).toHaveAttribute("aria-pressed", "false");
    expect(within(lightbox).getByText("125%")).toBeVisible();
    expect(fullImg).toHaveStyle({ width: "1500px", height: "1125px" });

    fireEvent.click(actualBtn);
    expect(actualBtn).toHaveAttribute("aria-pressed", "true");
    expect(within(lightbox).getByText("100%")).toBeVisible();

    fireEvent.click(within(lightbox).getByRole("button", { name: "Zoom out" }));
    expect(within(lightbox).getByText("75%")).toBeVisible();

    // Navigate back to the first image with ArrowLeft and verify zoom resets to Fit.
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    const firstDialog = screen.getByRole("dialog", { name: "de-toan-1.png" });
    expect(within(firstDialog).getByText("1 / 2")).toBeVisible();
    expect(within(firstDialog).getByRole("button", { name: "Previous image" })).toBeDisabled();
    expect(within(firstDialog).getByRole("button", { name: "Fit image to view" })).toHaveAttribute("aria-pressed", "true");
    expect(within(firstDialog).getByRole("img", { name: "de-toan-1.png" })).toHaveAttribute(
      "src",
      `data:image/png;base64,${img1Base64}`
    );

    // Double-click toggles zoom on the image.
    const firstFullImg = within(firstDialog).getByRole("img", { name: "de-toan-1.png" });
    fireEvent.doubleClick(firstFullImg);
    expect(within(firstDialog).getByRole("button", { name: "Fit image to view" })).toHaveAttribute("aria-pressed", "false");
    fireEvent.doubleClick(firstFullImg);
    expect(within(firstDialog).getByRole("button", { name: "Fit image to view" })).toHaveAttribute("aria-pressed", "true");

    // Dismiss via Escape and verify focus restores to the clicked thumbnail button.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "de-toan-1.png" })).not.toBeInTheDocument();
    expect(secondThumbBtn).toHaveFocus();

    // Reopen and dismiss via backdrop click.
    fireEvent.click(screen.getByRole("button", { name: "View image de-toan-1.png" }));
    const reopened = screen.getByRole("dialog", { name: "de-toan-1.png" });
    const backdrop = reopened.parentElement!;
    fireEvent.mouseDown(backdrop);
    expect(screen.queryByRole("dialog", { name: "de-toan-1.png" })).not.toBeInTheDocument();

    // Reopen and verify hiding the AI panel closes the lightbox automatically.
    fireEvent.click(screen.getByRole("button", { name: "View image de-toan-1.png" }));
    expect(screen.getByRole("dialog", { name: "de-toan-1.png" })).toBeVisible();
    rerender(<AiChatPanel {...props} hidden />);
    rerender(<AiChatPanel {...props} />);
    expect(screen.queryByRole("dialog", { name: "de-toan-1.png" })).not.toBeInTheDocument();
  });

  it("also lets users preview staged composer images before sending and handles image decode errors", async () => {
    const { ai } = createAiMock();
    render(<AiChatPanel context={{ workspaceScope: "/projects/math" }} />);
    await waitFor(() => expect(ai.status).toHaveBeenCalledOnce());

    const fileInput = screen.getByLabelText("Upload images or files");
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const imageFile = new File([pngBytes], "draft-diagram.png", { type: "image/png" });
    fireEvent.change(fileInput, { target: { files: [imageFile] } });

    const viewDraftBtn = await screen.findByRole("button", { name: "View image draft-diagram.png" });
    fireEvent.click(viewDraftBtn);

    const dialog = screen.getByRole("dialog", { name: "draft-diagram.png" });
    expect(dialog).toBeVisible();
    // Single image should not render Prev/Next navigation buttons.
    expect(within(dialog).queryByRole("button", { name: "Previous image" })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Next image" })).not.toBeInTheDocument();

    // Trigger image error fallback inside the lightbox.
    fireEvent.error(within(dialog).getByRole("img", { name: "draft-diagram.png" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/Could not display image/i);

    fireEvent.click(within(dialog).getByRole("button", { name: "Close image preview" }));
    expect(screen.queryByRole("dialog", { name: "draft-diagram.png" })).not.toBeInTheDocument();
    // Staged attachment remains attached after closing preview.
    expect(screen.getByRole("button", { name: "Remove image draft-diagram.png" })).toBeVisible();
  });
});
