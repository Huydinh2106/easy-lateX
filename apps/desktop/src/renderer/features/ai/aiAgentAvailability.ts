import type { AiAgentSummary } from "@easy-latex/shared-types";

export function canDiscoverAgentModels(agent: AiAgentSummary): boolean {
  // Installed CLIs can have a valid native login before ACP has checked it.
  return agent.runtime.installed && (agent.auth.state === "authenticated" || agent.auth.state === "unknown");
}
