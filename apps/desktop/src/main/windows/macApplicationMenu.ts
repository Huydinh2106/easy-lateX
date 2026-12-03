import { app, ipcMain, Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import { z } from "zod";
import { engineLabels } from "../../latexEngines";
import { macMenuChannels, type MacMenuCommand, type MacMenuState } from "../../macMenu";
import { assertTrustedSender } from "../security/ipcGuard";

const stateSchema = z.discriminatedUnion("screen", [
  z.object({ screen: z.literal("projects"), canOpenProjects: z.boolean() }),
  z.object({
    screen: z.literal("editor"),
    canLeave: z.boolean(),
    canSave: z.boolean(),
    engine: z.enum(["pdflatex", "xelatex", "lualatex"]),
    autoCompile: z.boolean(),
    compileLabel: z.enum(["Recompile", "Cancel", "Cancelling…"]),
    compileDisabled: z.boolean(),
    problemsOpen: z.boolean()
  })
]);

export function registerMacApplicationMenu(getWindow: () => BrowserWindow | null): void {
  const send = (command: MacMenuCommand) => getWindow()?.webContents.send(macMenuChannels.command, command);
  const update = (state: MacMenuState | null) => {
    const editor = state?.screen === "editor" ? state : null;
    const canOpenProjects = state?.screen === "projects" && state.canOpenProjects;
    const separator = { type: "separator" } as const;
    const fileItems: MenuItemConstructorOptions[] = editor ? [
      { label: "Projects", enabled: editor.canLeave, click: () => send("projects") },
      separator,
      { label: "Save", accelerator: "Command+S", enabled: editor.canSave, click: () => send("save") },
      { label: editor.compileLabel, accelerator: "Command+R", enabled: !editor.compileDisabled, click: () => send("compile") },
      { label: "Auto Compile", type: "checkbox", checked: editor.autoCompile, click: () => send("toggleAutoCompile") },
      {
        label: "LaTeX Engine",
        submenu: (["pdflatex", "xelatex", "lualatex"] as const).map(engine => ({
          id: engine,
          label: engineLabels[engine],
          type: "radio",
          checked: engine === editor.engine,
          enabled: editor.compileLabel === "Recompile",
          click: (item) => {
            // Keep the saved engine selected until the renderer confirms the change.
            const selected = item.menu.getMenuItemById(editor.engine);
            if (selected) selected.checked = true;
            send(engine);
          }
        }))
      }
    ] : [
      { label: "New Project…", accelerator: "Command+N", enabled: canOpenProjects, click: () => send("newProject") },
      { label: "Open Project…", accelerator: "Command+O", enabled: canOpenProjects, click: () => send("openProject") }
    ];

    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: "Easy LaTeX", submenu: [
        { role: "about", label: "About Easy LaTeX" },
        separator,
        { role: "services" },
        separator,
        { role: "hide", label: "Hide Easy LaTeX" },
        { role: "hideOthers" },
        { role: "unhide" },
        separator,
        { role: "quit", label: "Quit Easy LaTeX" }
      ] },
      { label: "File", submenu: [...fileItems, separator, { role: "close" }] },
      { label: "Edit", submenu: [
        ...(editor ? [
          { label: "Undo", accelerator: "Command+Z", click: () => send("undo") },
          { label: "Redo", accelerator: "Command+Shift+Z", click: () => send("redo") }
        ] : [{ role: "undo" as const }, { role: "redo" as const }]),
        separator,
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        editor ? { label: "Select All", accelerator: "Command+A", click: () => send("selectAll") } : { role: "selectAll" }
      ] },
      { label: "View", submenu: [
        ...(editor ? [
          { label: "PDF Preview", click: () => send("pdf") },
          { label: "AI Chat", click: () => send("ai") },
          { label: editor.problemsOpen ? "Hide Problems" : "Show Problems", click: () => send("toggleProblems") },
          separator
        ] : []),
        { role: "togglefullscreen" }
      ] },
      { role: "windowMenu" }
    ]));
  };

  update(null);
  app.on("window-all-closed", () => update(null));
  ipcMain.handle(macMenuChannels.update, (event, value: unknown) => {
    assertTrustedSender(event, getWindow()?.webContents ?? null);
    update(stateSchema.parse(value));
  });
}
