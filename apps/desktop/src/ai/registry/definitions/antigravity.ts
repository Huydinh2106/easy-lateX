import path from "node:path";
import type { AgentDefinition } from "../agent-config";

/**
 * Google Antigravity ACP definition (`agy acp`).
 *
 * Licensing & Auth compliance:
 * - Google Antigravity CLI (`agy`) includes a native ACP server (`agy acp`) officially
 *   permitted for third-party editor integration under Google's Antigravity ToS.
 * - Proprietary binary (`redistributionAllowed: false`, `installableViaNpm: false`):
 *   Easy LaTeX never bundles `agy`; it auto-detects an existing installation or downloads
 *   the official standalone binary directly from Google's release manifest with SHA-512
 *   verification ONLY after explicit user consent.
 * - CLI settings, conversations, logs, and cache are isolated under Easy LaTeX's
 *   `userData/agent-homes/antigravity/.gemini` via `--gemini-dir`.
 * - Authentication supports Gemini API key (`GEMINI_API_KEY` + ACP `gemini-api-key`,
 *   stored isolated in Easy LaTeX Keychain and activated automatically on launch) or
 *   Antigravity's official Google account browser sign-in (`oauth-personal`, which uses
 *   Google Antigravity's unified OS keyring layer).
 * - `supportsFullAccess: false`: Antigravity ACP exposes `default`, `accept-edits`, and `plan`
 *   session modes; Easy LaTeX does not advertise an unsupported unrestricted mode.
 */
export const antigravityAgentDefinition: AgentDefinition = {
  id: "antigravity",
  name: "Gemini (Antigravity)",
  vendor: "Google",
  protocol: "acp",
  description: "Google Gemini agent via official Antigravity CLI built-in ACP server (`agy acp`).",
  runtime: {
    pinnedVersion: "1.5.22",
    commandNames: ["agy", "antigravity"],
    acpArgs: ["acp", "--process-per-session"],
    versionArgs: ["--version"],
    redistributionAllowed: false,
    installableViaNpm: false,
    manifestStandaloneRelease: {
      manifestBaseUrl: "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests",
      allowedDownloadHosts: ["storage.googleapis.com", "antigravity.google"],
      executableName: { posix: "agy", win32: "agy.exe" },
      archiveBinaryNames: ["antigravity", "agy"],
      platformManifestNames: {
        "darwin-arm64": "darwin_arm64",
        "darwin-x64": "darwin_amd64",
        "win32-x64": "windows_amd64",
        "win32-arm64": "windows_arm64",
        "linux-x64": "linux_amd64",
        "linux-x64-musl": "linux_amd64_musl",
        "linux-arm64": "linux_arm64",
        "linux-arm64-musl": "linux_arm64_musl"
      }
    },
    license: "Google Antigravity Terms of Service (external user installation)",
    wellKnownPaths: {
      darwin: [
        "/Applications/Antigravity.app/Contents/Resources/app/bin/agy",
        "/opt/homebrew/bin/agy",
        "/usr/local/bin/agy",
        "~/.local/bin/agy",
        "~/.antigravity/bin/agy"
      ],
      win32: [
        `${process.env.LOCALAPPDATA ?? ""}\\agy\\bin\\agy.exe`,
        `${process.env.LOCALAPPDATA ?? ""}\\Programs\\Antigravity\\bin\\agy.exe`,
        `${process.env.LOCALAPPDATA ?? ""}\\Antigravity\\bin\\agy.exe`
      ],
      linux: ["/usr/local/bin/agy", "/usr/bin/agy", "~/.local/bin/agy"]
    }
  },
  auth: {
    supportedMethods: ["browser", "api-key"],
    apiKeyEnvVar: "GEMINI_API_KEY",
    fallbackApiKeyEnvVar: "GOOGLE_API_KEY",
    buildIsolatedHomeArgs: (isolatedHomeDir) => ["--gemini-dir", path.join(isolatedHomeDir, ".gemini")],
    isolateApiKeyEnv: true,
    authenticateApiKeyOnStart: true,
    preserveExternalKeyringOnApiKeyLogout: true,
    preferredBrowserMethodId: "oauth-personal",
    preferredApiKeyMethodId: "gemini-api-key",
    docsUrl: "https://aistudio.google.com/app/api-keys",
    policyNote: "Use a Google AI Studio Gemini API key (isolated inside Easy LaTeX) or sign in with your Google account via Antigravity."
  },
  modes: {
    ask: ["plan", "default"],
    agent: ["accept-edits", "default"],
    fullAccess: [],
    enforcesAskReadOnly: true,
    supportsFullAccess: false
  }
};
