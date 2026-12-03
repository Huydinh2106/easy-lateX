import type { AgentDefinition } from "../agent-config";

/**
 * Built-in LaTeX agent backed by the Easy LaTeX Free Gateway.
 */
export const builtinAgentDefinition: AgentDefinition = {
  id: "builtin",
  name: "Easy LaTeX AI",
  vendor: "Easy LaTeX",
  protocol: "native",
  description:
    "Built-in LaTeX agent powered by Easy LaTeX Free Gateway. No API key required.",
  runtime: {
    pinnedVersion: "1.0.0",
    commandNames: [],
    acpArgs: [],
    versionArgs: [],
    redistributionAllowed: true,
    installableViaNpm: false,
    license: "Built-in (MIT)"
  },
  auth: {
    supportedMethods: ["native"],
    policyNote: "Ready out of the box with Easy LaTeX Free."
  },
  modes: {
    ask: ["ask"],
    agent: ["agent"],
    fullAccess: [],
    enforcesAskReadOnly: true,
    supportsFullAccess: false
  }
};
