import type { ForgeConfig } from "@electron-forge/shared-types";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { VitePlugin } from "@electron-forge/plugin-vite";
import { FuseV1Options, FuseVersion } from "@electron/fuses";
import path from 'node:path';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { normalizeApiUrl } from './src/main/services/account/ApiConfiguration';

const nativeIcon = path.resolve(__dirname, "resources/app-icon");
const bundledTeXLiveDir = path.resolve(__dirname, "resources/texlive");

let releaseConfiguration=path.resolve(__dirname,'resources/desktop-config.json');
if(process.env.EASY_LATEX_RELEASE_API_URL){
  releaseConfiguration=path.resolve(__dirname,'../../.local/desktop-release/desktop-config.json');
  mkdirSync(path.dirname(releaseConfiguration),{recursive:true});
  writeFileSync(releaseConfiguration,JSON.stringify({apiUrl:normalizeApiUrl(process.env.EASY_LATEX_RELEASE_API_URL)}));
}

const config: ForgeConfig = {
  packagerConfig: {
    icon: nativeIcon,
    asar: {
      unpack: '{**/node_modules/onnxruntime-node/bin/**/*,**/node_modules/@agentclientprotocol/codex-acp/**/*,**/node_modules/@openai/codex/**/*,**/node_modules/@openai/codex-*/**/*}'
    },
    // Sign after Packager has finalized Info.plist and ASAR integrity. The fuse
    // plugin's early arm64 ad-hoc signature is otherwise invalidated later.
    // Local ad-hoc signing is not a substitute for Developer ID/notarization.
    osxSign: process.env.EASY_LATEX_MAC_SIGN_IDENTITY?.trim()
      ? { identity: process.env.EASY_LATEX_MAC_SIGN_IDENTITY.trim() }
      : { identity: '-', identityValidation: false, preAutoEntitlements: false, preEmbedProvisioningProfile: false,
          // Hardened runtime requires a shared Developer ID team for dylibs.
          // Ad-hoc local builds have no team; signed releases keep the default.
          optionsForFile: () => ({ hardenedRuntime: false }) },
    extraResource: [
      releaseConfiguration,
      `${nativeIcon}.png`,
      path.resolve(__dirname, 'resources/licenses'),
      path.resolve(__dirname, 'resources/guides'),
      path.join(path.dirname(createRequire(__filename).resolve('dugite/package.json')), 'git'),
      ...(existsSync(path.join(bundledTeXLiveDir, 'tlpkg', 'texlive.tlpdb')) ? [bundledTeXLiveDir] : [])
    ],
    executableName: "easy-latex",
    name: "Easy LaTeX"
  },
  rebuildConfig: {},
  hooks: {
    // Forge's Vite plugin packages .vite output. Copy the worker's external runtime from its installed locations.
    packageAfterCopy: async (_config, buildPath, _electronVersion, platform, arch) => {
      const resolve = createRequire(__filename);
      const onnxRoot = path.dirname(resolve.resolve('onnxruntime-node/package.json'));
      const commonRoot = path.resolve(createRequire(path.join(onnxRoot, 'package.json')).resolve('onnxruntime-common'), '../../..');
      const tokenizerRoot = path.resolve(resolve.resolve('@huggingface/tokenizers'), '../..');
      const modules = path.join(buildPath, 'node_modules');
      const onnxDestination = path.join(modules, 'onnxruntime-node');
      const binaries = path.join('bin', 'napi-v6', platform, arch);
      await mkdir(onnxDestination, {recursive: true});
      await Promise.all([
        cp(path.join(onnxRoot, 'package.json'), path.join(onnxDestination, 'package.json')),
        cp(path.join(onnxRoot, 'dist'), path.join(onnxDestination, 'dist'), {recursive: true}),
        cp(path.join(onnxRoot, binaries), path.join(onnxDestination, binaries), {recursive: true}),
        cp(commonRoot, path.join(modules, 'onnxruntime-common'), {recursive: true}),
        cp(tokenizerRoot, path.join(modules, '@huggingface', 'tokenizers'), {recursive: true})
      ]);

      // Copy bundled Apache-2.0 Codex ACP adapter and platform-specific Codex binary.
      const codexAcpRoot = path.dirname(resolve.resolve('@agentclientprotocol/codex-acp/package.json'));
      const codexCliRequire = createRequire(path.join(codexAcpRoot, 'package.json'));
      const codexCliRoot = path.dirname(codexCliRequire.resolve('@openai/codex/package.json'));
      const codexPlatformPkg = `@openai/codex-${platform}-${arch}`;
      const codexCopies: Promise<void>[] = [
        cp(codexAcpRoot, path.join(modules, '@agentclientprotocol', 'codex-acp'), { recursive: true }),
        cp(codexCliRoot, path.join(modules, '@openai', 'codex'), { recursive: true })
      ];
      try {
        const codexPlatformRequire = createRequire(path.join(codexCliRoot, 'package.json'));
        const codexPlatformRoot = path.dirname(codexPlatformRequire.resolve(`${codexPlatformPkg}/package.json`));
        codexCopies.push(
          cp(codexPlatformRoot, path.join(modules, '@openai', `codex-${platform}-${arch}`), { recursive: true })
        );
      } catch {
        // Target platform optional dependency not installed on this build host.
      }
      await Promise.all(codexCopies);
    }
  },
  makers: [
    { name: "@electron-forge/maker-squirrel", config: { name: "easy_latex", setupIcon: `${nativeIcon}.ico` } },
    { name: "@electron-forge/maker-zip", platforms: ["darwin"], config: {} },
    { name: "@electron-forge/maker-deb", config: { options: { icon: path.resolve(__dirname, "src/renderer/assets/easy-latex-icon.svg") } } }
  ],
  plugins: [
    new VitePlugin({
      build: [
        { entry: "src/main/index.ts", config: "vite.main.config.ts", target: "main" },
        { entry: "src/preload/index.ts", config: "vite.preload.config.ts", target: "preload" }
      ],
      renderer: [{ name: "main_window", config: "vite.renderer.config.ts" }]
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true
    })
  ]
};

export default config;
