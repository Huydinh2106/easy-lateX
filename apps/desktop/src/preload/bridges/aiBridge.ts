import { ipcRenderer } from "electron";
import type { AiRunEvent, DesktopApi } from "@easy-latex/shared-types";
import { channels } from "../../shared/constants/channels";

export const aiBridge: DesktopApi["ai"] = {
  status: () => ipcRenderer.invoke(channels.aiStatus),
  listAgents: () => ipcRenderer.invoke(channels.aiAgentsList),
  checkRuntime: (agentId) => ipcRenderer.invoke(channels.aiRuntimeCheck, agentId),
  installRuntime: (agentId, userConsented) =>
    ipcRenderer.invoke(channels.aiRuntimeInstall, { agentId, userConsented }),
  getAuthStatus: (agentId) => ipcRenderer.invoke(channels.aiAuthStatus, agentId),
  getAgentQuotas: (options) =>
    ipcRenderer.invoke(channels.aiAgentQuotas, options ? { ...(options.force !== undefined ? { force: options.force } : {}) } : undefined),
  loginAgent: (agentId, methodId) =>
    ipcRenderer.invoke(channels.aiAuthLogin, { agentId, ...(methodId ? { methodId } : {}) }),
  setAgentApiKey: (agentId, apiKey) =>
    ipcRenderer.invoke(channels.aiAuthSetApiKey, { agentId, apiKey }),
  logoutAgent: (agentId) => ipcRenderer.invoke(channels.aiAuthLogout, agentId),
  listModels: (agentId) => ipcRenderer.invoke(channels.aiModelsList, agentId),
  selectModel: (agentId, modelId, thinkingLevel) =>
    ipcRenderer.invoke(channels.aiModelSelect, {
      agentId,
      modelId,
      ...(thinkingLevel !== undefined ? { thinkingLevel } : {})
    }),
  setConfigOption: (agentId, configId, value) =>
    ipcRenderer.invoke(channels.aiConfigSet, { agentId, configId, value }),
  setPermissionMode: (mode, options) =>
    ipcRenderer.invoke(channels.aiModeSet, {
      mode,
      ...(options?.agentId ? { agentId: options.agentId } : {}),
      ...(options?.fullAccessAcknowledged !== undefined
        ? { fullAccessAcknowledged: options.fullAccessAcknowledged }
        : {})
    }),
  getSettings: () => ipcRenderer.invoke(channels.aiSettingsGet),
  updateSettings: (input) => ipcRenderer.invoke(channels.aiSettingsUpdate, input),
  listSessions: (scope) => ipcRenderer.invoke(channels.aiSessionList, scope),
  getSession: (scope, sessionId) => ipcRenderer.invoke(channels.aiSessionGet, { scope, sessionId }),
  createSession: (scope) => ipcRenderer.invoke(channels.aiSessionCreate, scope),
  deleteSession: (scope, sessionId) => ipcRenderer.invoke(channels.aiSessionDelete, { scope, sessionId }),
  sendMessage: (input) => ipcRenderer.invoke(channels.aiSend, input),
  cancelRun: (runId) => ipcRenderer.invoke(channels.aiCancel, runId),
  resolveApproval: (input) => ipcRenderer.invoke(channels.aiApprovalResolve, input),
  resolveOutline: (input) => ipcRenderer.invoke(channels.aiOutlineResolve, input),
  revertCheckpoint: (scope, turnId, sessionId, messageId) =>
    ipcRenderer.invoke(channels.aiCheckpointRevert, {
      scope,
      turnId,
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(messageId !== undefined ? { messageId } : {})
    }),
  acceptCheckpoint: (scope, turnId) =>
    ipcRenderer.invoke(channels.aiCheckpointAccept, { scope, turnId }),
  onEvent(callback) {
    const listener = (_event: Electron.IpcRendererEvent, value: AiRunEvent): void => callback(value);
    ipcRenderer.on(channels.aiEvent, listener);
    return () => ipcRenderer.removeListener(channels.aiEvent, listener);
  }
};
