import { app, BrowserWindow } from "electron";
import { bootstrapApplication, type AppRuntimeContext } from "./bootstrap/bootstrap";
import { registerPrivilegedSchemes } from "./bootstrap/protocols";

registerPrivilegedSchemes();
app.enableSandbox();

let runtime: AppRuntimeContext | null = null;

void app.whenReady().then(async () => {
  runtime = await bootstrapApplication();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      runtime?.openWindowIfNeeded();
    }
  });
});

app.on("before-quit", () => {
  void runtime?.dispose();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
