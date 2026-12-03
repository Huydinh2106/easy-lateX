import { ipcRenderer } from "electron";
import type { AppSettings, DesktopApi } from "@easy-latex/shared-types";
import { channels } from "../../shared/constants/channels";

export const authBridge: DesktopApi["auth"] = {
  state: () => ipcRenderer.invoke(channels.accountAction, "state"),
  configure: (url) => ipcRenderer.invoke(channels.accountAction, "configure", url),
  signIn: (input) => ipcRenderer.invoke(channels.accountAction, "signIn", input),
  signInWithGoogle: () => ipcRenderer.invoke(channels.accountAction, "signInWithGoogle"),
  signUp: (input) => ipcRenderer.invoke(channels.accountAction, "signUp", input),
  resetPassword: (email) => ipcRenderer.invoke(channels.accountAction, "resetPassword", email),
  updatePassword: (password) => ipcRenderer.invoke(channels.accountAction, "updatePassword", password),
  cancel: () => ipcRenderer.invoke(channels.accountAction, "cancel"),
  signOut: () => ipcRenderer.invoke(channels.accountAction, "signOut")
};

export const settingsBridge: DesktopApi["settings"] = {
  all: () => ipcRenderer.invoke(channels.settingsAll),
  get: (key) => ipcRenderer.invoke(channels.settingsGet, key),
  set: (key, value) => ipcRenderer.invoke(channels.settingsSet, key, value),
  onChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, next: AppSettings) => callback(next);
    ipcRenderer.on(channels.settingsChanged, listener);
    return () => ipcRenderer.removeListener(channels.settingsChanged, listener);
  }
};

export const formulaBridge: DesktopApi["formula"] = {
  recognize: (pixels) => ipcRenderer.invoke(channels.formulaRecognize, pixels)
};

export const visualBridge: DesktopApi["visual"] = {
  readImage: (workspacePath, file) => ipcRenderer.invoke(channels.visualReadImage, workspacePath, file),
  readPdf: (workspacePath, file) => ipcRenderer.invoke(channels.visualReadPdf, workspacePath, file),
  previewTikz: (input) => ipcRenderer.invoke(channels.visualPreviewTikz, input)
};

export const synctexBridge: DesktopApi["synctex"] = {
  forward: (input) => ipcRenderer.invoke(channels.synctexForward, input),
  inverse: (input) => ipcRenderer.invoke(channels.synctexInverse, input)
};

export const gitBridge: DesktopApi["git"] = {
  status: () => ipcRenderer.invoke(channels.gitStatus)
};
