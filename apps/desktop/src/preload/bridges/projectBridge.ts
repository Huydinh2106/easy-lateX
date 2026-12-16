import { ipcRenderer } from "electron";
import type { DesktopApi } from "@easy-latex/shared-types";
import { channels } from "../../shared/constants/channels";

export const projectBridge: DesktopApi["project"] = {
  open: () => ipcRenderer.invoke(channels.projectOpen),
  create: (name, templateId) => ipcRenderer.invoke(channels.projectCreate, name, templateId),
  chooseProjectsDirectory: () => ipcRenderer.invoke(channels.projectChooseProjectsDirectory),
  openRecent: (workspacePath) => ipcRenderer.invoke(channels.projectOpenRecent, workspacePath),
  recent: () => ipcRenderer.invoke(channels.projectRecent),
  forgetRecent: (workspacePath) => ipcRenderer.invoke(channels.projectForgetRecent, workspacePath),
  current: () => ipcRenderer.invoke(channels.projectCurrent),
  setRoot: (rootDocument) => ipcRenderer.invoke(channels.projectSetRoot, rootDocument),
  saveCover: (input) => ipcRenderer.invoke(channels.projectSaveCover, input),
  cachedPdfForCover: (workspacePath) => ipcRenderer.invoke(channels.projectCachedPdfForCover, workspacePath)
};
