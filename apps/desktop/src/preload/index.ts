import { contextBridge, ipcRenderer } from "electron";
import { macMenuChannels, type MacMenuApi, type MacMenuCommand } from "../macMenu";
import { desktopApi } from "./desktop-api";

contextBridge.exposeInMainWorld("desktop", desktopApi);

if (process.platform === "darwin") {
  contextBridge.exposeInMainWorld("macMenu", {
    async update(state) { await ipcRenderer.invoke(macMenuChannels.update, state); },
    onCommand(callback) {
      const listener = (_event: Electron.IpcRendererEvent, command: MacMenuCommand) => callback(command);
      ipcRenderer.on(macMenuChannels.command, listener);
      return () => ipcRenderer.removeListener(macMenuChannels.command, listener);
    }
  } satisfies MacMenuApi);
}
