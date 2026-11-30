// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiDesktopApi, AiRunEvent, AiSession, AiSessionSummary } from "@easy-latex/shared-types";
import { AiChatPanel } from "../src/renderer/features/ai/AiChatPanel";

const sessionId = "11111111-1111-4111-8111-111111111111";

function createAiMock(initialSessions: AiSessionSummary[] = []) {
  let listener: ((event: AiRunEvent) => void) | null = null;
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
    listSessions: vi.fn().mockResolvedValue(initialSessions),
    getSession: vi.fn().mockResolvedValue(session),
    createSession: vi.fn().mockResolvedValue(session),
    deleteSession: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn().mockResolvedValue({ runId: "run-1" }),
    cancelRun: vi.fn().mockResolvedValue(true),
    resolveApproval: vi.fn().mockResolvedValue(true),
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
});
