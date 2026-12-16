import { ipcMain, type BrowserWindow } from "electron";
import { channels } from "./channels";
import { assertString, assertTrustedSender, parseSaveCoverInput } from "./validation";
import type { ProjectService } from "../services/project/ProjectService";

export function registerProjectIpc(workspace: ProjectService, getWindow: () => BrowserWindow | null): void {
  ipcMain.handle(channels.projectOpen, async (event) => {
    const window = getWindow();
    assertTrustedSender(event, window?.webContents ?? null);
    return workspace.open(window);
  });
  ipcMain.handle(channels.projectCreate, async (event, value: unknown, templateId?: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return workspace.create(
      assertString(value, "Project name", 80),
      templateId === undefined ? undefined : assertString(templateId, "Template ID", 80)
    );
  });
  ipcMain.handle(channels.projectChooseProjectsDirectory, async (event) => {
    const window = getWindow();
    assertTrustedSender(event, window?.webContents ?? null);
    return workspace.chooseProjectsDirectory(window);
  });
  ipcMain.handle(channels.projectOpenRecent, async (event, value: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return workspace.openRecent(assertString(value, "Recent project path"));
  });
  ipcMain.handle(channels.projectRecent, async (event) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return workspace.recent();
  });
  ipcMain.handle(channels.projectForgetRecent, async (event, value: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return workspace.forgetRecent(assertString(value, "Recent project path"));
  });
  ipcMain.handle(channels.projectCurrent, (event) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return workspace.current();
  });
  ipcMain.handle(channels.projectSetRoot, async (event, value: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return workspace.setRoot(assertString(value, "Root document"));
  });
  ipcMain.handle(channels.projectSaveCover, async (event, value: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return workspace.saveCover(parseSaveCoverInput(value));
  });
  ipcMain.handle(channels.projectCachedPdfForCover, async (event, value: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    return workspace.cachedPdfForCover(assertString(value, "Recent project path"));
  });
}
