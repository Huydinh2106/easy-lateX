import path from "node:path";
import { app, BrowserWindow } from "electron";
import { hardenBrowserWindow } from "../security/contentSecurity";

export function createMainWindow(onClosed: (window: BrowserWindow) => void): BrowserWindow {
  const icon = path.join(
    app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), "resources"),
    "app-icon.png"
  );
  app.dock?.setIcon(icon);

  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: "#fafafa",
    icon,
    title: "Easy LaTeX",
    titleBarStyle: "hidden",
    titleBarOverlay: process.platform === "darwin" ? true : {
      color: "#00000000",
      symbolColor: "#525252",
      height: 44
    },
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 16, y: 16 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false
    }
  });

  hardenBrowserWindow(window);
  window.once("ready-to-show", () => window.show());

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    void window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    void window.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
  }

  window.on("closed", () => onClosed(window));
  return window;
}
