import { ipcRenderer } from "electron";
import type { DesktopApi, EditorSyncSnapshot } from "@easy-latex/shared-types";
import { channels } from "../../shared/constants/channels";

export const editorBridge: NonNullable<DesktopApi["editor"]> = {
  syncState: (snapshot: EditorSyncSnapshot) => ipcRenderer.invoke(channels.editorSyncState, snapshot),
  onNavigatePdf(callback) {
    const listener = (_event: Electron.IpcRendererEvent, value: { page: number }): void => callback(value);
    ipcRenderer.on(channels.editorNavigatePdf, listener);
    return () => ipcRenderer.removeListener(channels.editorNavigatePdf, listener);
  }
};
