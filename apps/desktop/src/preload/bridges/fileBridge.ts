import { ipcRenderer, webUtils } from "electron";
import type { DesktopApi, FileChangeEvent } from "@easy-latex/shared-types";
import { channels } from "../../shared/constants/channels";

export const fileBridge: DesktopApi["file"] = {
  list: () => ipcRenderer.invoke(channels.fileList),
  read: (filePath) => ipcRenderer.invoke(channels.fileRead, filePath),
  readImage: (filePath) => ipcRenderer.invoke(channels.fileReadImage, filePath),
  write: (input) => ipcRenderer.invoke(channels.fileWrite, input),
  create: (filePath) => ipcRenderer.invoke(channels.fileCreate, filePath),
  createDirectory: (dirPath) => ipcRenderer.invoke(channels.fileCreateDirectory, dirPath),
  move: (input) => ipcRenderer.invoke(channels.fileMove, input),
  remove: (targetPath) => ipcRenderer.invoke(channels.fileRemove, targetPath),
  importFiles: (destinationDirectory) => ipcRenderer.invoke(channels.fileImportFiles, destinationDirectory),
  importFolder: (destinationDirectory) => ipcRenderer.invoke(channels.fileImportFolder, destinationDirectory),
  importDropped: (sourcePaths, destinationDirectory) =>
    ipcRenderer.invoke(channels.fileImportDropped, { sourcePaths, destinationDirectory }),
  pathForDroppedFile: (file) => webUtils.getPathForFile(file),
  onChanged(callback) {
    const listener = (_event: Electron.IpcRendererEvent, value: FileChangeEvent): void => callback(value);
    ipcRenderer.on(channels.fileChanged, listener);
    return () => ipcRenderer.removeListener(channels.fileChanged, listener);
  }
};
