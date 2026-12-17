import { ipcMain, type BrowserWindow } from "electron";
import { z } from "zod";
import type {
  AiAttachedFileContext,
  AiContextSnapshot,
  AiMessageAttachment,
  AiSelectionContext,
  AiSendMessageInput,
  AiSettingsUpdateInput,
  Diagnostic
} from "@easy-latex/shared-types";
import type { AgentManager } from "../../ai/core/agent-manager";
import { MAX_AI_SELECTION_CHARS } from "../../shared/constants/files";
import { channels } from "./channels";
import { assertString, assertTrustedSender } from "./validation";

const agentIdSchema = z.enum(["builtin", "codex", "claude", "antigravity"]);
const permissionModeSchema = z.enum(["ask", "agent", "full-access"]);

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

const pdfSelectionSchema = z.object({
  text: z.string().max(MAX_AI_SELECTION_CHARS).regex(/\S/),
  page: z.number().int().positive(),
  endPage: z.number().int().positive(),
  source: z.object({
    path: z.string().max(1024).regex(/\S/),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive()
  }).refine(({ startLine, endLine }) => startLine <= endLine, {
    message: "PDF source lines must be in order."
  }).optional()
}).refine(({ page, endPage }) => page <= endPage, {
  message: "PDF pages must be in order."
});

const attachedFileSchema = z.object({
  path: z.string().min(1).max(1024),
  kind: z.enum(["file", "directory"]).optional(),
  content: z.string().max(250_000).optional()
});

const contextSchema = z.object({
  workspaceScope: z.string().min(1).max(2048),
  projectName: z.string().max(256).optional(),
  rootDocument: z.string().max(1024).optional(),
  compilerEngine: z.enum(["pdflatex", "xelatex", "lualatex"]).optional(),
  autoCompile: z.boolean().optional(),
  activeFilePath: z.string().max(1024).optional(),
  activeFileContent: z.string().max(500_000).optional(),
  cursorLine: z.number().int().positive().optional(),
  diagnostics: z.array(diagnosticSchema).max(100).optional(),
  projectFiles: z.array(z.string().max(1024)).max(500).optional(),
  projectDirectories: z.array(z.string().max(1024)).max(250).optional(),
  selection: selectionSchema.optional(),
  pdfSelection: pdfSelectionSchema.optional(),
  attachedFiles: z.array(attachedFileSchema).max(20).optional()
});

const attachmentSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(256),
  mimeType: z.string().min(1).max(128),
  kind: z.enum(["image", "file"]),
  // For text and ZIP files this is the original size. Only extracted text crosses IPC.
  size: z.number().int().min(0),
  dataBase64: z.string().min(1).max(14 * 1024 * 1024).optional(),
  textContent: z.string().max(250_000).optional()
}).refine(
  (att) => att.kind !== "image" || att.size <= 10 * 1024 * 1024,
  { message: "Image attachment is too large." }
).refine(
  (att) =>
    att.kind !== "image" ||
    (Boolean(att.dataBase64) &&
      (att.mimeType === "image/png" || att.mimeType === "image/jpeg" || att.mimeType === "image/webp")),
  { message: "Image attachments must include base64 PNG, JPEG, or WebP data." }
);

const sendMessageSchema = z.object({
  scope: z.string().min(1).max(2048),
  sessionId: z.string().regex(/^[a-f0-9-]{8,64}$/i, "Invalid session ID"),
  prompt: z.string().max(32_000),
  agentId: agentIdSchema.optional(),
  mode: z.enum(["agent", "outline", "ask", "full-access"]).optional(),
  context: contextSchema.optional(),
  attachments: z.array(attachmentSchema).max(6).optional()
}).refine(
  (input) => input.prompt.trim().length > 0 || (input.attachments && input.attachments.length > 0),
  { message: "Message prompt or at least one attachment is required." }
);

const sessionLookupSchema = z.object({
  scope: z.string().min(1).max(2048),
  sessionId: z.string().regex(/^[a-f0-9-]{8,64}$/i, "Invalid session ID")
});

const approvalDecisionSchema = z.object({
  approvalId: z.string().regex(/^[a-f0-9-]{8,64}$/i, "Invalid approval ID"),
  approved: z.boolean(),
  optionId: z.string().max(128).optional(),
  reason: z.string().max(1000).optional()
});

const settingsUpdateSchema = z.object({
  approvalPolicy: z.enum(["auto-safe", "ask-every-edit"]).optional(),
  autoCompile: z.boolean().optional(),
  maxCompileRetries: z.number().int().min(1).max(25).optional(),
  activeAgentId: agentIdSchema.optional(),
  activeModelId: z.string().max(128).optional(),
  activeThinkingLevel: z.string().max(64).optional(),
  permissionMode: permissionModeSchema.optional(),
  fullAccessAcknowledged: z.boolean().optional()
});

const revertCheckpointSchema = z.object({
  scope: z.string().min(1).max(2048),
  turnId: z.string().regex(/^[a-zA-Z0-9_-]{8,80}$/, "Invalid checkpoint turn ID"),
  sessionId: z.string().regex(/^[a-f0-9-]{8,64}$/i, "Invalid session ID").optional(),
  messageId: z.string().regex(/^[a-f0-9-]{8,64}$/i, "Invalid message ID").optional()
});

const acceptCheckpointSchema = z.object({
  scope: z.string().min(1).max(2048),
  turnId: z.string().regex(/^[a-zA-Z0-9_-]{8,80}$/, "Invalid checkpoint turn ID")
});

const installRuntimeSchema = z.object({
  agentId: agentIdSchema,
  userConsented: z.boolean()
});

const quotasOptionsSchema = z.object({
  force: z.boolean().optional()
}).optional();

const loginSchema = z.object({
  agentId: agentIdSchema,
  methodId: z.string().max(128).optional()
});

const setApiKeySchema = z.object({
  agentId: agentIdSchema,
  apiKey: z.string().max(1024).nullable()
});

const selectModelSchema = z.object({
  agentId: agentIdSchema,
  modelId: z.string().min(1).max(128),
  thinkingLevel: z.string().max(64).optional()
});

const setConfigSchema = z.object({
  agentId: agentIdSchema,
  configId: z.string().min(1).max(128),
  value: z.union([z.string().max(256), z.boolean()])
});

const setModeSchema = z.object({
  mode: permissionModeSchema,
  agentId: agentIdSchema.optional(),
  fullAccessAcknowledged: z.boolean().optional()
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
      ? raw.attachedFiles.map((item) => ({
          path: item.path,
          ...(item.kind !== undefined ? { kind: item.kind } : {}),
          ...(item.content !== undefined ? { content: item.content } : {})
        }))
      : undefined;

    context = {
      workspaceScope: raw.workspaceScope,
      ...(raw.projectName !== undefined ? { projectName: raw.projectName } : {}),
      ...(raw.rootDocument !== undefined ? { rootDocument: raw.rootDocument } : {}),
      ...(raw.compilerEngine !== undefined ? { compilerEngine: raw.compilerEngine } : {}),
      ...(raw.autoCompile !== undefined ? { autoCompile: raw.autoCompile } : {}),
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
      ...(raw.projectDirectories !== undefined ? { projectDirectories: raw.projectDirectories } : {}),
      ...(selection ? { selection } : {}),
      ...(raw.pdfSelection ? { pdfSelection: raw.pdfSelection } : {}),
      ...(attachedFiles ? { attachedFiles } : {})
    };
  }
  const attachments: AiMessageAttachment[] | undefined = parsed.attachments
    ? parsed.attachments.map((att): AiMessageAttachment => ({
        id: att.id,
        name: att.name,
        mimeType: att.mimeType,
        kind: att.kind,
        size: att.size,
        ...(att.dataBase64 !== undefined ? { dataBase64: att.dataBase64 } : {}),
        ...(att.textContent !== undefined ? { textContent: att.textContent } : {})
      }))
    : undefined;

  return {
    scope: parsed.scope,
    sessionId: parsed.sessionId,
    prompt: parsed.prompt,
    ...(parsed.agentId !== undefined ? { agentId: parsed.agentId } : {}),
    ...(parsed.mode !== undefined ? { mode: parsed.mode } : {}),
    ...(context ? { context } : {}),
    ...(attachments && attachments.length > 0 ? { attachments } : {})
  };
}

function parseSettingsUpdateInput(value: unknown): AiSettingsUpdateInput {
  const parsed = settingsUpdateSchema.parse(value);
  return {
    ...(parsed.approvalPolicy !== undefined ? { approvalPolicy: parsed.approvalPolicy } : {}),
    ...(parsed.autoCompile !== undefined ? { autoCompile: parsed.autoCompile } : {}),
    ...(parsed.maxCompileRetries !== undefined ? { maxCompileRetries: parsed.maxCompileRetries } : {}),
    ...(parsed.activeAgentId !== undefined ? { activeAgentId: parsed.activeAgentId } : {}),
    ...(parsed.activeModelId !== undefined ? { activeModelId: parsed.activeModelId } : {}),
    ...(parsed.activeThinkingLevel !== undefined ? { activeThinkingLevel: parsed.activeThinkingLevel } : {}),
    ...(parsed.permissionMode !== undefined ? { permissionMode: parsed.permissionMode } : {}),
    ...(parsed.fullAccessAcknowledged !== undefined ? { fullAccessAcknowledged: parsed.fullAccessAcknowledged } : {})
  };
}

export function registerAiIpc(ai: AgentManager, getWindow: () => BrowserWindow | null): void {
  ipcMain.handle(channels.aiStatus, async (event) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.status();
  });

  ipcMain.handle(channels.aiAgentsList, async (event) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.listAgents();
  });

  ipcMain.handle(channels.aiRuntimeCheck, async (event, agentId: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.checkRuntime(agentIdSchema.parse(agentId));
  });

  ipcMain.handle(channels.aiRuntimeInstall, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const parsed = installRuntimeSchema.parse(payload);
    return ai.installRuntime(parsed.agentId, parsed.userConsented);
  });

  ipcMain.handle(channels.aiAuthStatus, async (event, agentId: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.getAuthStatus(agentIdSchema.parse(agentId));
  });

  ipcMain.handle(channels.aiAgentQuotas, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const parsed = quotasOptionsSchema.parse(payload);
    return ai.getAgentQuotas(parsed ? { ...(parsed.force !== undefined ? { force: parsed.force } : {}) } : {});
  });

  ipcMain.handle(channels.aiAuthLogin, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const parsed = loginSchema.parse(payload);
    return ai.login(parsed.agentId, parsed.methodId);
  });

  ipcMain.handle(channels.aiAuthSetApiKey, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const parsed = setApiKeySchema.parse(payload);
    return ai.setApiKey(parsed.agentId, parsed.apiKey);
  });

  ipcMain.handle(channels.aiAuthLogout, async (event, agentId: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.logout(agentIdSchema.parse(agentId));
  });

  ipcMain.handle(channels.aiModelsList, async (event, agentId: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return ai.listModels(agentIdSchema.parse(agentId));
  });

  ipcMain.handle(channels.aiModelSelect, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const parsed = selectModelSchema.parse(payload);
    return ai.selectModel(parsed.agentId, parsed.modelId, parsed.thinkingLevel);
  });

  ipcMain.handle(channels.aiConfigSet, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const parsed = setConfigSchema.parse(payload);
    return ai.setSessionConfigOption(parsed.agentId, parsed.configId, parsed.value);
  });

  ipcMain.handle(channels.aiModeSet, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const parsed = setModeSchema.parse(payload);
    return ai.setPermissionMode(parsed.mode, {
      ...(parsed.agentId ? { agentId: parsed.agentId } : {}),
      ...(parsed.fullAccessAcknowledged !== undefined
        ? { fullAccessAcknowledged: parsed.fullAccessAcknowledged }
        : {})
    });
  });

  ipcMain.handle(channels.aiSettingsGet, (event) => {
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
      ...(parsed.optionId !== undefined ? { optionId: parsed.optionId } : {}),
      ...(parsed.reason !== undefined ? { reason: parsed.reason } : {})
    });
  });

  ipcMain.handle(channels.aiOutlineResolve, (event) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return false;
  });

  ipcMain.handle(channels.aiCheckpointRevert, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const parsed = revertCheckpointSchema.parse(payload);
    return ai.revertCheckpoint(parsed.scope, parsed.turnId, parsed.sessionId, parsed.messageId);
  });

  ipcMain.handle(channels.aiCheckpointAccept, async (event, payload: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    const parsed = acceptCheckpointSchema.parse(payload);
    return ai.acceptCheckpoint(parsed.scope, parsed.turnId);
  });
}
