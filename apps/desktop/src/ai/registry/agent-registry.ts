import type { AgentId } from "../../shared/contracts/ai";
import type { AgentDefinition } from "./agent-config";

export class AgentRegistry {
  private readonly definitions = new Map<AgentId, AgentDefinition>();
  private defaultId: AgentId = "codex";

  register(definition: AgentDefinition): void {
    this.definitions.set(definition.id, definition);
  }

  get(agentId: AgentId): AgentDefinition {
    const found = this.definitions.get(agentId);
    if (!found) {
      throw new Error(`Unknown AI agent "${agentId}"`);
    }
    return found;
  }

  has(agentId: AgentId): boolean {
    return this.definitions.has(agentId);
  }

  list(): AgentDefinition[] {
    return [...this.definitions.values()];
  }

  getDefaultAgentId(): AgentId {
    if (this.definitions.has(this.defaultId)) return this.defaultId;
    const first = this.definitions.keys().next().value;
    return first ?? "codex";
  }

  setDefaultAgentId(agentId: AgentId): void {
    if (!this.definitions.has(agentId)) {
      throw new Error(`Cannot set default agent to unregistered id "${agentId}"`);
    }
    this.defaultId = agentId;
  }
}
