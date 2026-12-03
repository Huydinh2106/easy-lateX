import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseSettingValue, parseUserSettingKey } from "../src/main/ipc/validation";
import { SettingsManager } from "../src/main/services/settings/SettingsManager";

describe("SettingsManager recent projects", () => {
  let directory: string;
  let settingsPath: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "easy-latex-settings-"));
    settingsPath = path.join(directory, "settings.json");
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("deduplicates, orders, persists, and forgets recent project paths", async () => {
    const first = path.join(directory, "paper-one");
    const second = path.join(directory, "paper-two");
    const settings = new SettingsManager(settingsPath);

    await settings.addRecentProject(first);
    await settings.addRecentProject(second);
    await settings.addRecentProject(first);
    expect(await settings.get("recentProjects")).toEqual([first, second]);

    await settings.removeRecentProject(first);
    const reloaded = new SettingsManager(settingsPath);
    expect(await reloaded.get("recentProjects")).toEqual([second]);
  });

  it("uses and persists the configurable default projects directory", async () => {
    const initial = path.join(directory, "Easy LaTeX");
    const changed = path.join(directory, "Research");
    const settings = new SettingsManager(settingsPath, initial);
    expect(await settings.get("projectsDirectory")).toBe(initial);
    await settings.set("projectsDirectory", changed);

    const reloaded = new SettingsManager(settingsPath, initial);
    expect(await reloaded.get("projectsDirectory")).toBe(changed);
  });

  it("persists rapid panel resizing atomically and clamps saved dimensions", async () => {
    const settings = new SettingsManager(settingsPath);
    await settings.load();
    await Promise.all([
      settings.set("explorerWidth", 260),
      settings.set("pdfWidth", 600),
      settings.set("problemsHeight", 300),
      ...[270, 280, 290].map((width) => settings.set("explorerWidth", width))
    ]);
    const reloaded = new SettingsManager(settingsPath);
    expect(await reloaded.all()).toMatchObject({ explorerWidth: 290, pdfWidth: 600, problemsHeight: 300 });
    await settings.set("pdfWidth", 9999);
    await settings.set("problemsHeight", 0);
    expect(await settings.all()).toMatchObject({ pdfWidth: 900, problemsHeight: 120 });
  });

  it("defaults, persists, validates, and sanitizes autoCompile", async () => {
    const settings = new SettingsManager(settingsPath);
    expect(await settings.get("autoCompile")).toBe(false);

    await settings.set("autoCompile", true);
    const reloaded = new SettingsManager(settingsPath);
    expect(await reloaded.get("autoCompile")).toBe(true);

    await writeFile(settingsPath, JSON.stringify({ autoCompile: "yes" }), "utf8");
    const sanitized = new SettingsManager(settingsPath);
    expect(await sanitized.get("autoCompile")).toBe(false);

    expect(parseUserSettingKey("autoCompile")).toBe("autoCompile");
    expect(parseSettingValue("autoCompile", true)).toBe(true);
    expect(parseSettingValue("autoCompile", false)).toBe(false);
    expect(() => parseSettingValue("autoCompile", "true")).toThrow(/boolean/i);
  });
});
