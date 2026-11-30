import { ipcMain, type BrowserWindow } from "electron";
import { z } from "zod";
import type { AiContextSnapshot, AiSendMessageInput, Diagnostic } from "@easy-latex/shared-types";
import type { AgentOrchestrator } from "../services/ai/AgentOrchestrator";
import { channels } from "./channels";
import { assertString, assertTrustedSender } from "./validation";

const diagnosticSchema = z.object({
  severity: z.enum(["error", "warning"]),
  message: z.string().max(4096),
  file: z.string().max(1024).optional(),
  line: z.number().int().positive().optional(),
  column: z.number().int().positive().optional(),
  raw: z.string().max(8192).optional()
});

const contextSchema = z.object({
  workspaceScope: z.string().min(1).max(2048),
  projectName: z.string().max(256).optional(),
  rootDocument: z.string().max(1024).optional(),
  compilerEngine: z.enum(["pdflatex", "xelatex", "lualatex"]).optional(),
  activeFilePath: z.string().max(1024).optional(),
  activeFileContent: z.string().max(500_000).optional(),
  cursorLine: z.number().int().positive().optional(),
  diagnostics: z.array(diagnosticSchema).max(100).optional(),
  projectFiles: z.array(z.string().max(1024)).max(500).optional()
});

const sendMessageSchema = z.object({
  scope: z.string().min(1).max(2048),
  sessionId: z.string().regex(/^[a-f0-9-]{8,64}$/i, "Invalid session ID"),
  prompt: z.string().min(1).max(32_000),
  mode: z.enum(["agent", "ask"]).optional(),
  context: contextSchema.optional()
});

const sessionLookupSchema = z.object({
  scope: z.string().min(1).max(2048),
  sessionId: z.string().regex(/^[a-f0-9-]{8,64}$/i, "Invalid session ID")
});

const approvalDecisionSchema = z.object({
  approvalId: z.string().regex(/^[a-f0-9-]{8,64}$/i, "Invalid approval ID"),
  approved: z.boolean(),
  reason: z.string().max(1000).optional()
});

const revertCheckpointSchema = z.object({
  scope: z.string().min(1).max(2048),
  turnId: z.string().regex(/^[a-zA-Z0-9_-]{8,80}$/, "Invalid checkpoint turn ID"),
  sessionId: z.string().regex(/^[a-f0-9-]{8,64}$/i, "Invalid session ID").optional(),
  messageId: z.string().regex(/^[a-f0-9-]{8,64}$/i, "Invalid message ID").optional()
});

function parseSendMessageInput(value: unknown): AiSendMessageInput {
  const parsed = sendMessageSchema.parse(value);
  let context: AiContextSnapshot | undefined;
  if (parsed.context) {
    const raw = parsed.context;
    context = {
      workspaceScope: raw.workspaceScope,
      ...(raw.projectName !== undefined ? { projectName: raw.projectName } : {}),
      ...(raw.rootDocument !== undefined ? { rootDocument: raw.rootDocument } : {}),
      ...(raw.compilerEngine !== undefined ? { compilerEngine: raw.compilerEngine } : {}),
      ...(raw.activeFilePath !== undefined ? { activeFilePath: raw.activeFilePath } : {}),
      ...(raw.activeFileContent !== undefined ? { activeFileContent: raw.activeFileContent } : {}),
      ...(raw.cursorLine !== undefined ? { cursorLine: raw.cursorLine } : {}),
      ...(raw.diagnostics !== undefined
        ? {
            diagnostics: raw.diagnostics.map((diag): Diagnostic => ({
              severity: diag.severity,
              message: diag.message,
              ...(diag.file !== undefined ? { file: diag.file } : {}),
              ...(diag.line !== undefined ? { line: diag.line } : {}),
              ...(diag.column !== undefined ? { column: diag.column } : {}),
              ...(diag.raw !== undefined ? { raw: diag.raw } : {})
            }))
          }
        : {}),
      ...(raw.projectFiles !== undefined ? { projectFiles: raw.projectFiles } : {})
    };
  }
  return {
    scope: parsed.scope,
    sessionId: parsed.sessionId,
    prompt: parsed.prompt,
    ...(parsed.mode !== undefined ? { mode: parsed.mode } : {}),
    ...(context ? { context } : {})
  };
}

export function registerAiIpc(ai: AgentOrchestrator, getWindow: () => BrowserWindow | null): void {
  ipcMain.handle(channels.aiStatus, async (event) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.status();
  });

  ipcMain.handle(channels.aiSessionList, async (event, scope: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.listSessions(assertString(scope, "AI session scope", 2048));
  });

  ipcMain.handle(channels.aiSessionGet, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const { scope, sessionId } = sessionLookupSchema.parse(payload);
    return ai.getSession(scope, sessionId);
  });

  ipcMain.handle(channels.aiSessionCreate, async (event, scope: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.createSession(assertString(scope, "AI session scope", 2048));
  });

  ipcMain.handle(channels.aiSessionDelete, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const { scope, sessionId } = sessionLookupSchema.parse(payload);
    await ai.deleteSession(scope, sessionId);
  });

  ipcMain.handle(channels.aiSend, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.sendMessage(parseSendMessageInput(payload));
  });

  ipcMain.handle(channels.aiCancel, (event, runId: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    if (runId !== undefined) {
      return ai.cancel(assertString(runId, "AI run identifier", 128));
    }
    return ai.cancel();
  });

  ipcMain.handle(channels.aiApprovalResolve, (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const parsed = approvalDecisionSchema.parse(payload);
    return ai.resolveApproval({
      approvalId: parsed.approvalId,
      approved: parsed.approved,
      ...(parsed.reason !== undefined ? { reason: parsed.reason } : {})
    });
  });

  ipcMain.handle(channels.aiCheckpointRevert, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const parsed = revertCheckpointSchema.parse(payload);
    return ai.revertCheckpoint(parsed.scope, parsed.turnId, parsed.sessionId, parsed.messageId);
  });
}
