import type { AgentAuthMethodSummary, AgentCapabilitiesSummary, AgentId } from "../../shared/contracts/ai";
import { AgentUnsupportedCapabilityError } from "./agent-errors";

export interface AgentCapabilities extends AgentCapabilitiesSummary {
  agentInfo?: {
    name: string;
    version: string;
    title?: string | undefined;
  } | undefined;
  authMethods: AgentAuthMethodSummary[];
}

export const DEFAULT_UNINITIALIZED_CAPABILITIES: AgentCapabilities = {
  supportsStreaming: true,
  supportsNativeWorkspace: true,
  supportsMcpHttp: false,
  supportsMcpStdio: true,
  supportsSessionLoad: false,
  supportsSessionResume: false,
  supportsSessionList: false,
  supportsModelSelection: false,
  supportsThinkingLevel: false,
  supportsModes: false,
  supportsPlanUpdates: false,
  supportsSystemPrompt: false,
  supportsFullAccessMode: false,
  supportsBrowserAuth: false,
  supportsApiKeyAuth: false,
  authMethods: []
};

export function assertAgentCapability(
  agentId: AgentId,
  capabilities: AgentCapabilities,
  key: keyof AgentCapabilitiesSummary,
  label: string
): void {
  if (!capabilities[key]) {
    throw new AgentUnsupportedCapabilityError(agentId, label);
  }
}
