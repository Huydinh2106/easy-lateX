import { AgentRegistry } from "./agent-registry";
import { antigravityAgentDefinition } from "./definitions/antigravity";
import { builtinAgentDefinition } from "./definitions/builtin";
import { claudeAgentDefinition } from "./definitions/claude";
import { codexAgentDefinition } from "./definitions/codex";

export function createDefaultAgentRegistry(): AgentRegistry {
  const registry = new AgentRegistry();
  registry.register(builtinAgentDefinition);
  registry.register(codexAgentDefinition);
  registry.register(claudeAgentDefinition);
  registry.register(antigravityAgentDefinition);
  registry.setDefaultAgentId("builtin");
  return registry;
}
