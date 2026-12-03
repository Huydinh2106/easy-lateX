import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AuthManager } from "../../ai/auth/auth-manager";

const RETIRED_SETTINGS = ["providerSource", "ollamaBaseUrl", "ollamaModel", "byokBaseUrl", "byokModel"];

async function removeRetiredSettings(configPath: string): Promise<void> {
  let saved: unknown;
  try {
    saved = JSON.parse(await readFile(configPath, "utf8")) as unknown;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;

  const settings = saved as Record<string, unknown>;
  if (!RETIRED_SETTINGS.some(key => Object.hasOwn(settings, key))) return;
  for (const key of RETIRED_SETTINGS) delete settings[key];

  const tempPath = `${configPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    await rename(tempPath, configPath);
  } finally {
    await rm(tempPath, { force: true });
  }
}

export async function removeRetiredBuiltinAiData(userDataDir: string, auth: AuthManager): Promise<void> {
  const configPath = path.join(userDataDir, "ai-config.json");
  // Before the shared vault, this file held only the built-in provider's API key.
  const secretsPath = path.join(userDataDir, "ai-secrets.json");
  const results = await Promise.allSettled([
    removeRetiredSettings(configPath),
    rm(`${configPath}.tmp`, { force: true }),
    rm(secretsPath, { force: true }),
    rm(`${secretsPath}.tmp`, { force: true }),
    auth.removeRetiredBuiltinApiKey()
  ]);
  if (results.some(result => result.status === "rejected")) {
    throw new Error("Could not remove some retired built-in AI settings or credentials.");
  }
}
