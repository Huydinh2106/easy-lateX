import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const desktopRoot = fileURLToPath(new URL("..", import.meta.url));

function defaultUserDataDir() {
  const home = os.homedir();
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "Easy LaTeX");
  if (process.platform === "win32") return path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "Easy LaTeX");
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "Easy LaTeX");
}

function parseCliArgs(argv) {
  const command = argv[0] || "check";
  let root;
  let repository = process.env.EASY_LATEX_TEXLIVE_REPOSITORY?.trim() || undefined;
  let bundle = false;

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--bundle") {
      bundle = true;
    } else if (arg === "--root" && argv[i + 1]) {
      root = path.resolve(argv[++i]);
    } else if (arg === "--repository" && argv[i + 1]) {
      repository = argv[++i];
    }
  }

  return { command, root, repository, bundle };
}

async function main() {
  const { command, root, repository, bundle } = parseCliArgs(process.argv.slice(2));
  const server = await createServer({
    root: desktopRoot,
    logLevel: "error",
    server: { middlewareMode: true, watch: null },
    optimizeDeps: { noDiscovery: true }
  });

  try {
    const { TeXLiveManager } = await server.ssrLoadModule("/src/main/services/compiler/texlive/TeXLiveManager.ts");
    const { MANAGED_TEXLIVE_YEAR, resolveTeXLiveBinDir } = await server.ssrLoadModule("/src/main/services/compiler/texlive/TeXLivePaths.ts");

    const targetRoot =
      root ||
      (bundle
        ? path.join(desktopRoot, "resources", "texlive")
        : process.env.EASY_LATEX_TEXLIVE_ROOT?.trim() || path.join(defaultUserDataDir(), "texlive", MANAGED_TEXLIVE_YEAR));

    const manager = new TeXLiveManager({
      rootDirectory: targetRoot,
      seedDirectory: bundle ? undefined : path.join(desktopRoot, "resources", "texlive"),
      ...(repository ? { repositoryOverride: repository } : {})
    });

    if (command === "prepare") {
      console.log(`Preparing compact managed TeX Live ${MANAGED_TEXLIVE_YEAR} in ${targetRoot}...`);
      await manager.ensureReady({
        onStatus: (message) => console.log(`[texlive] ${message}`)
      });
      const addedCore = await manager.syncCorePackages({
        onStatus: (message) => console.log(`[texlive] ${message}`)
      });
      if (addedCore.length > 0) {
        console.log(`[texlive] Installed ${addedCore.length} additional core package(s): ${addedCore.join(", ")}`);
      }
      if (bundle) {
        // Remove ephemeral build-machine temp/cache dirs and the dangling `man` doc symlink (docfiles=0).
        await Promise.all([
          rm(path.join(targetRoot, "cache", "tmp"), { recursive: true, force: true }),
          rm(path.join(targetRoot, "cache", "home"), { recursive: true, force: true }),
          rm(path.join(targetRoot, "texmf-var", "luatex-cache"), { recursive: true, force: true }),
          rm(path.join(resolveTeXLiveBinDir(targetRoot), "man"), { force: true })
        ]);
      }
      const status = await manager.getStatus();
      console.log(JSON.stringify(status, null, 2));
      return;
    }

    if (command === "check") {
      const status = await manager.getStatus();
      console.log(JSON.stringify({ rootDirectory: targetRoot, ...status }, null, 2));
      if (!status.installed) {
        console.error(
          "Managed TeX Live is not installed yet. Click Compile in Easy LaTeX or run `npm run compiler:prepare`."
        );
        process.exitCode = 1;
      }
      return;
    }

    console.error(`Unknown command: ${command}. Expected "prepare" or "check".`);
    process.exitCode = 1;
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
