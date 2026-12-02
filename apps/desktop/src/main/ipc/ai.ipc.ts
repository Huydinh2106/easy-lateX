import { ipcMain, type BrowserWindow } from "electron";
import { z } from "zod";
import type {
  AiAttachedFileContext,
  AiContextSnapshot,
  AiOutlineDecisionInput,
  AiSelectionContext,
  AiSendMessageInput,
  AiSettingsUpdateInput,
  Diagnostic
} from "@easy-latex/shared-types";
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

const selectionSchema = z.object({
  path: z.string().min(1).max(1024),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  text: z.string().min(1).max(50_000),
  sourceMode: z.enum(["code", "visual"]).optional(),
  label: z.string().max(256).optional()
});

const attachedFileSchema = z.object({
  path: z.string().min(1).max(1024),
  content: z.string().max(250_000).optional()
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
  projectFiles: z.array(z.string().max(1024)).max(500).optional(),
  selection: selectionSchema.optional(),
  attachedFiles: z.array(attachedFileSchema).max(10).optional()
});

const sendMessageSchema = z.object({
  scope: z.string().min(1).max(2048),
  sessionId: z.string().regex(/^[a-f0-9-]{8,64}$/i, "Invalid session ID"),
  prompt: z.string().min(1).max(32_000),
  mode: z.enum(["agent", "outline", "ask"]).optional(),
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

const outlineSectionSchema = z.object({
  id: z.string().min(1).max(64),
  level: z.enum(["chapter", "section", "subsection"]),
  title: z.string().min(1).max(300),
  notes: z.string().max(1000).optional()
});

const outlineDecisionSchema = z.object({
  outlineId: z.string().regex(/^[a-f0-9-]{8,64}$/i, "Invalid outline ID"),
  approved: z.boolean(),
  title: z.string().max(300).optional(),
  summary: z.string().max(1500).optional(),
  compilerEngine: z.enum(["pdflatex", "xelatex", "lualatex"]).optional(),
  targetFiles: z.array(z.string().min(1).max(512)).max(32).optional(),
  sections: z.array(outlineSectionSchema).max(60).optional(),
  userNote: z.string().max(2000).optional()
});

const settingsUpdateSchema = z.object({
  approvalPolicy: z.enum(["auto-safe", "ask-every-edit"]).optional(),
  autoCompile: z.boolean().optional(),
  maxCompileRetries: z.number().int().min(1).max(5).optional(),
  providerSource: z.enum(["gateway", "ollama", "byok-gemini", "byok-openai"]).optional(),
  ollamaBaseUrl: z.string().min(1).max(512).optional(),
  ollamaModel: z.string().min(1).max(128).optional(),
  byokBaseUrl: z.string().min(1).max(512).optional(),
  byokModel: z.string().min(1).max(128).optional(),
  byokApiKey: z.string().max(1024).nullable().optional()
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
    const selection: AiSelectionContext | undefined = raw.selection
      ? {
          path: raw.selection.path,
          startLine: raw.selection.startLine,
          endLine: raw.selection.endLine,
          text: raw.selection.text,
          ...(raw.selection.sourceMode !== undefined ? { sourceMode: raw.selection.sourceMode } : {}),
          ...(raw.selection.label !== undefined ? { label: raw.selection.label } : {})
        }
      : undefined;
    const attachedFiles: AiAttachedFileContext[] | undefined = raw.attachedFiles
      ? raw.attachedFiles.map(item => ({
          path: item.path,
          ...(item.content !== undefined ? { content: item.content } : {})
        }))
      : undefined;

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
      ...(raw.projectFiles !== undefined ? { projectFiles: raw.projectFiles } : {}),
      ...(selection ? { selection } : {}),
      ...(attachedFiles ? { attachedFiles } : {})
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

function parseOutlineDecisionInput(value: unknown): AiOutlineDecisionInput {
  const parsed = outlineDecisionSchema.parse(value);
  return {
    outlineId: parsed.outlineId,
    approved: parsed.approved,
    ...(parsed.title !== undefined ? { title: parsed.title } : {}),
    ...(parsed.summary !== undefined ? { summary: parsed.summary } : {}),
    ...(parsed.compilerEngine !== undefined ? { compilerEngine: parsed.compilerEngine } : {}),
    ...(parsed.targetFiles !== undefined ? { targetFiles: parsed.targetFiles } : {}),
    ...(parsed.sections !== undefined
      ? {
          sections: parsed.sections.map(section => ({
            id: section.id,
            level: section.level,
            title: section.title,
            ...(section.notes !== undefined ? { notes: section.notes } : {})
          }))
        }
      : {}),
    ...(parsed.userNote !== undefined ? { userNote: parsed.userNote } : {})
  };
}

function parseSettingsUpdateInput(value: unknown): AiSettingsUpdateInput {
  const parsed = settingsUpdateSchema.parse(value);
  return {
    ...(parsed.approvalPolicy !== undefined ? { approvalPolicy: parsed.approvalPolicy } : {}),
    ...(parsed.autoCompile !== undefined ? { autoCompile: parsed.autoCompile } : {}),
    ...(parsed.maxCompileRetries !== undefined ? { maxCompileRetries: parsed.maxCompileRetries } : {}),
    ...(parsed.providerSource !== undefined ? { providerSource: parsed.providerSource } : {}),
    ...(parsed.ollamaBaseUrl !== undefined ? { ollamaBaseUrl: parsed.ollamaBaseUrl } : {}),
    ...(parsed.ollamaModel !== undefined ? { ollamaModel: parsed.ollamaModel } : {}),
    ...(parsed.byokBaseUrl !== undefined ? { byokBaseUrl: parsed.byokBaseUrl } : {}),
    ...(parsed.byokModel !== undefined ? { byokModel: parsed.byokModel } : {}),
    ...(parsed.byokApiKey !== undefined ? { byokApiKey: parsed.byokApiKey } : {})
  };
}

export function registerAiIpc(ai: AgentOrchestrator, getWindow: () => BrowserWindow | null): void {
  ipcMain.handle(channels.aiStatus, async (event) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.status();
  });

  ipcMain.handle(channels.aiSettingsGet, async (event) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.getSettings();
  });

  ipcMain.handle(channels.aiSettingsUpdate, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.updateSettings(parseSettingsUpdateInput(payload));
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

  ipcMain.handle(channels.aiOutlineResolve, (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.resolveOutline(parseOutlineDecisionInput(payload));
  });

  ipcMain.handle(channels.aiCheckpointRevert, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const parsed = revertCheckpointSchema.parse(payload);
    return ai.revertCheckpoint(parsed.scope, parsed.turnId, parsed.sessionId, parsed.messageId);
  });
}
