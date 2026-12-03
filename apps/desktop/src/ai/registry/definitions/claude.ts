import type { AgentDefinition } from "../agent-config";

/**
 * Anthropic Claude Agent ACP definition (`@agentclientprotocol/claude-agent-acp` v0.114.0).
 *
 * Licensing & Auth compliance:
 * - Adapter `@agentclientprotocol/claude-agent-acp` is Apache-2.0, while its runtime dependency
 *   `@anthropic-ai/claude-agent-sdk` is governed by Anthropic's commercial SDK terms.
 * - Therefore Easy LaTeX does NOT bundle `@anthropic-ai/claude-agent-sdk` binaries inside its
 *   installer (`redistributionAllowed: false`); instead `RuntimeManager` detects an existing
 *   installation or installs the exact pinned version locally ONLY after explicit user consent.
 * - Authentication supports official ACP `terminal` auth (`--cli auth login --claudeai`,
 *   which opens the Claude sign-in page in the user's browser via the official CLI) as well as
 *   official Anthropic API keys (`ANTHROPIC_API_KEY`) stored in OS Keychain.
 *   Easy LaTeX NEVER extracts, scrapes, or forwards private Claude Code OAuth tokens.
 */
export const claudeAgentDefinition: AgentDefinition = {
  id: "claude",
  name: "Claude (Anthropic)",
  vendor: "Anthropic",
  protocol: "acp",
  description: "Anthropic Claude coding agent powered by Claude Agent SDK over official ACP adapter.",
  runtime: {
    npmPackage: "@agentclientprotocol/claude-agent-acp",
    pinnedVersion: "0.114.0",
    commandNames: ["claude-agent-acp"],
    packageBinRelativePath: "dist/index.js",
    standaloneReleases: {
      "darwin-arm64": {
        url: "https://github.com/agentclientprotocol/claude-agent-acp/releases/download/v0.114.0/claude-agent-acp-darwin-arm64.zip",
        sha256: "d4067e15c865a7a1fdd0025bfd1623201378b7eae678402e2393c5a6a11aa508",
        archiveType: "zip",
        executableName: "claude-agent-acp",
        companionExecutableName: "claude"
      },
      "darwin-x64": {
        url: "https://github.com/agentclientprotocol/claude-agent-acp/releases/download/v0.114.0/claude-agent-acp-darwin-x64.zip",
        sha256: "8c31a27c7f9a1784b557dbee3bccdd5c38727c58e94cebe95bda0b5b195c61b9",
        archiveType: "zip",
        executableName: "claude-agent-acp",
        companionExecutableName: "claude"
      },
      "win32-x64": {
        url: "https://github.com/agentclientprotocol/claude-agent-acp/releases/download/v0.114.0/claude-agent-acp-windows-x64.zip",
        sha256: "153aeaa2e63288eb9241fe76c99723f25e9d50559a852bc1f589a3c0396bc1b4",
        archiveType: "zip",
        executableName: "claude-agent-acp.exe",
        companionExecutableName: "claude.exe"
      },
      "win32-arm64": {
        url: "https://github.com/agentclientprotocol/claude-agent-acp/releases/download/v0.114.0/claude-agent-acp-windows-arm64.zip",
        sha256: "936546505cc67d15a15374af328a230a43ae211f6ed7a461fb5d6d41eb8ee516",
        archiveType: "zip",
        executableName: "claude-agent-acp.exe",
        companionExecutableName: "claude.exe"
      },
      "linux-x64": {
        url: "https://github.com/agentclientprotocol/claude-agent-acp/releases/download/v0.114.0/claude-agent-acp-linux-x64.tar.gz",
        sha256: "330fdfdccb85218f0d301589cb0743a40685578092b7fc67e21601bc6a017ad1",
        archiveType: "tar.gz",
        executableName: "claude-agent-acp",
        companionExecutableName: "claude"
      },
      "linux-x64-musl": {
        url: "https://github.com/agentclientprotocol/claude-agent-acp/releases/download/v0.114.0/claude-agent-acp-linux-x64-musl.tar.gz",
        sha256: "05c2258785f93ae65b7b7f24a7a6ff3d93ac8049c1cc62f3021c2ad06614f045",
        archiveType: "tar.gz",
        executableName: "claude-agent-acp",
        companionExecutableName: "claude"
      },
      "linux-arm64": {
        url: "https://github.com/agentclientprotocol/claude-agent-acp/releases/download/v0.114.0/claude-agent-acp-linux-arm64.tar.gz",
        sha256: "bca4bd38c506ee625bb9b596c97cd943618ea242df36bd8d4a781b9c610379a0",
        archiveType: "tar.gz",
        executableName: "claude-agent-acp",
        companionExecutableName: "claude"
      },
      "linux-arm64-musl": {
        url: "https://github.com/agentclientprotocol/claude-agent-acp/releases/download/v0.114.0/claude-agent-acp-linux-arm64-musl.tar.gz",
        sha256: "301ee7421c0a87f5936549f4f8ca08326ba3739fdcb12339ff235a7efbd72ac5",
        archiveType: "tar.gz",
        executableName: "claude-agent-acp",
        companionExecutableName: "claude"
      }
    },
    acpArgs: [],
    versionArgs: ["--version"],
    redistributionAllowed: false,
    installableViaNpm: true,
    license: "Apache-2.0 adapter + Anthropic Agent SDK terms (user-installed)",
    wellKnownPaths: {
      darwin: [
        "/opt/homebrew/bin/claude-agent-acp",
        "/usr/local/bin/claude-agent-acp",
        "~/.local/bin/claude-agent-acp"
      ],
      win32: [],
      linux: ["/usr/local/bin/claude-agent-acp", "~/.local/bin/claude-agent-acp"]
    }
  },
  auth: {
    supportedMethods: ["terminal", "api-key"],
    apiKeyEnvVar: "ANTHROPIC_API_KEY",
    isolatedHomeEnvVar: "CLAUDE_CONFIG_DIR",
    isolateApiKeyEnv: true,
    preferredBrowserMethodId: "claude-ai-login",
    preferredApiKeyMethodId: "anthropic-api-key",
    docsUrl: "https://console.anthropic.com/settings/keys",
    policyNote: "Sign in with your Claude account in the browser or supply an official Anthropic API key. Stored isolated inside Easy LaTeX without affecting system Claude CLI."
  },
  modes: {
    ask: ["plan", "read-only", "default"],
    agent: ["acceptEdits", "accept-edits", "default"],
    fullAccess: ["bypassPermissions"],
    enforcesAskReadOnly: true,
    supportsFullAccess: true
  }
};
