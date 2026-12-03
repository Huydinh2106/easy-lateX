import { ipcRenderer } from "electron";
import type { CompileEvent, CompileOptions, DesktopApi } from "@easy-latex/shared-types";
import { channels } from "../../shared/constants/channels";

export const compilerBridge: DesktopApi["compiler"] = {
  build: (options?: CompileOptions) => ipcRenderer.invoke(channels.compilerBuild, options),
  cached: () => ipcRenderer.invoke(channels.compilerCached),
  cancel: () => ipcRenderer.invoke(channels.compilerCancel),
  onEvent(callback) {
    const listener = (_event: Electron.IpcRendererEvent, value: CompileEvent): void => callback(value);
    ipcRenderer.on(channels.compilerEvent, listener);
    return () => ipcRenderer.removeListener(channels.compilerEvent, listener);
  }
};
