import type { AgentDefinition } from "../agent-config";

/**
 * OpenAI Codex ACP definition (`@agentclientprotocol/codex-acp` v2.12.1).
 *
 * Verified against installed `@agentclientprotocol/codex-acp@2.12.1`:
 * - License: Apache-2.0 (`@openai/codex@0.172.0` is also Apache-2.0 -> safe to bundle).
 * - ACP modes:
 *   - `read-only` -> sandboxPolicy `{ type: "readOnly", networkAccess: false }`, approvalPolicy `"on-request"`
 *   - `workspace-write` -> sandboxPolicy `{ type: "workspaceWrite", networkAccess: false }`, approvalPolicy `"on-request"`
 *   - `agent` -> sandboxPolicy `{ type: "workspaceWrite", networkAccess: false }`, approvalPolicy `"on-request"` (auto review)
 *   - `agent-full-access` -> sandboxPolicy `{ type: "dangerFullAccess" }`, approvalPolicy `"never"`
 * - Authentication: official ChatGPT browser OAuth flow via ACP `authenticate` + URL elicitation,
 *   or `CODEX_API_KEY` / `OPENAI_API_KEY` environment variable.
 * - Native workspace access: runs Codex native read/search/patch/terminal/git tools directly against `cwd`.
 */
export const codexAgentDefinition: AgentDefinition = {
  id: "codex",
  name: "Codex (OpenAI)",
  vendor: "OpenAI",
  protocol: "acp",
  description: "OpenAI GPT & Codex coding agent via official Codex ACP server with native workspace tools.",
  runtime: {
    npmPackage: "@agentclientprotocol/codex-acp",
    pinnedVersion: "2.12.1",
    commandNames: ["codex-acp"],
    packageBinRelativePath: "dist/index.js",
    acpArgs: [],
    versionArgs: ["--version"],
    redistributionAllowed: true,
    installableViaNpm: true,
    license: "Apache-2.0 (includes @openai/codex Apache-2.0)",
    wellKnownPaths: {
      darwin: ["/opt/homebrew/bin/codex-acp", "/usr/local/bin/codex-acp", "~/.local/bin/codex-acp"],
      win32: [],
      linux: ["/usr/local/bin/codex-acp", "~/.local/bin/codex-acp"]
    }
  },
  auth: {
    supportedMethods: ["browser", "api-key"],
    apiKeyEnvVar: "CODEX_API_KEY",
    fallbackApiKeyEnvVar: "OPENAI_API_KEY",
    isolatedHomeEnvVar: "CODEX_HOME",
    isolateApiKeyEnv: true,
    preferredBrowserMethodId: "chat-gpt",
    preferredApiKeyMethodId: "api-key",
    docsUrl: "https://platform.openai.com/api-keys",
    policyNote: "Sign in with your ChatGPT account in the browser or supply an OpenAI API key. Stored isolated inside Easy LaTeX without affecting system Codex CLI or ChatGPT app."
  },
  modes: {
    ask: ["read-only"],
    agent: ["agent", "workspace-write"],
    fullAccess: ["agent-full-access"],
    enforcesAskReadOnly: true,
    supportsFullAccess: true
  },
  buildModeEnv: (mode) => {
    if (mode === "ask") return { INITIAL_AGENT_MODE: "read-only" };
    if (mode === "full-access") return { INITIAL_AGENT_MODE: "agent-full-access" };
    return { INITIAL_AGENT_MODE: "agent" };
  }
};
