import type { AiContextSnapshot } from "@easy-latex/shared-types";
import { AgentOrchestrator, type AgentOrchestratorDeps } from "./AgentOrchestrator";
import { buildAgentSystemPrompt } from "./ContextBuilder";
import type { GatewayLlmProvider } from "./GatewayLlmProvider";
import type { SessionStore } from "./SessionStore";

export function buildStage1SystemPrompt(context?: AiContextSnapshot): string {
  return buildAgentSystemPrompt(context, { toolsEnabled: false });
}

/**
 * Facade kept compatible with Stage 1 tests (`new AiChatService(gateway, sessions)`)
 * while running on the full Phase 2 `AgentOrchestrator`.
 */
export class AiChatService extends AgentOrchestrator {
  constructor(
    gateway: GatewayLlmProvider,
    sessions: SessionStore,
    extra: Omit<AgentOrchestratorDeps, "gateway" | "sessions"> = {}
  ) {
    super({ gateway, sessions, ...extra });
  }
}
