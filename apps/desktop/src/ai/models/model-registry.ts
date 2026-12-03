import type {
  AgentConfigOption,
  AgentId,
  AgentModelDiscoveryResult
} from "../../shared/contracts/ai";
import type { DatabaseService } from "../../main/services/database/DatabaseService";
import type { AgentProvider } from "../core/agent-provider";
import { extractModelDiscoveryFromConfigOptions } from "../providers/acp/acp-event-mapper";

export interface ModelPreference {
  agentId: AgentId;
  modelId?: string | undefined;
  thinkingLevel?: string | undefined;
}

/**
 * Discovers, caches, and persists model & thinking-level preferences per agent.
 * Never hardcodes static fake model catalogs in the frontend.
 */
export class ModelRegistry {
  private readonly memoryCache = new Map<AgentId, AgentModelDiscoveryResult>();

  constructor(private readonly database?: DatabaseService) {}

  getPreference(agentId: AgentId): ModelPreference {
    const stored = this.database?.getModelPreference(agentId);
    return {
      agentId,
      ...(stored?.modelId ? { modelId: stored.modelId } : {}),
      ...(stored?.thinkingLevel ? { thinkingLevel: stored.thinkingLevel } : {})
    };
  }

  setPreference(agentId: AgentId, patch: { modelId?: string | undefined; thinkingLevel?: string | undefined }): ModelPreference {
    const existing = this.database?.getModelPreference(agentId);
    const nextModelId = patch.modelId !== undefined ? patch.modelId : existing?.modelId;
    const nextThinking = patch.thinkingLevel !== undefined ? patch.thinkingLevel : existing?.thinkingLevel;

    this.database?.upsertModelPreference({
      agentId,
      ...(nextModelId ? { modelId: nextModelId } : {}),
      ...(nextThinking ? { thinkingLevel: nextThinking } : {}),
      ...(existing?.configJson ? { configJson: existing.configJson } : {}),
      ...(existing?.cachedModelsJson ? { cachedModelsJson: existing.cachedModelsJson } : {}),
      updatedAt: new Date().toISOString()
    });

    const cached = this.memoryCache.get(agentId);
    if (cached) {
      this.memoryCache.set(agentId, {
        ...cached,
        ...(nextModelId ? { currentModelId: nextModelId } : {}),
        ...(nextThinking ? { currentThinkingLevel: nextThinking } : {}),
        models: cached.models.map((m) => ({ ...m, isCurrent: m.id === nextModelId }))
      });
    }

    return {
      agentId,
      ...(nextModelId ? { modelId: nextModelId } : {}),
      ...(nextThinking ? { thinkingLevel: nextThinking } : {})
    };
  }

  recordDiscoveredConfigOptions(agentId: AgentId, configOptions: AgentConfigOption[]): AgentModelDiscoveryResult {
    const discovered = extractModelDiscoveryFromConfigOptions(agentId, configOptions);
    this.memoryCache.set(agentId, discovered);

    const existing = this.database?.getModelPreference(agentId);
    // Validate previously saved modelId is still available; clear if unavailable.
    let resolvedModelId = existing?.modelId;
    if (resolvedModelId && discovered.models.length > 0 && !discovered.models.some((m) => m.id === resolvedModelId)) {
      resolvedModelId = discovered.currentModelId;
    }
    const resolvedThinking = existing?.thinkingLevel ?? discovered.currentThinkingLevel;

    this.database?.upsertModelPreference({
      agentId,
      ...(resolvedModelId ?? discovered.currentModelId ? { modelId: resolvedModelId ?? discovered.currentModelId } : {}),
      ...(resolvedThinking ? { thinkingLevel: resolvedThinking } : {}),
      cachedModelsJson: JSON.stringify(discovered),
      updatedAt: new Date().toISOString()
    });

    return discovered;
  }

  clearCache(agentId: AgentId): void {
    this.memoryCache.delete(agentId);
  }

  getCachedDiscovery(agentId: AgentId): AgentModelDiscoveryResult | null {
    const mem = this.memoryCache.get(agentId);
    if (mem) return mem;

    const stored = this.database?.getModelPreference(agentId);
    if (!stored?.cachedModelsJson) return null;
    try {
      const parsed = JSON.parse(stored.cachedModelsJson) as AgentModelDiscoveryResult;
      if (parsed && parsed.agentId === agentId && Array.isArray(parsed.models)) {
        this.memoryCache.set(agentId, parsed);
        return parsed;
      }
    } catch {
      // Ignore corrupt cache.
    }
    return null;
  }

  async discoverModels(
    agentId: AgentId,
    provider: AgentProvider,
    sessionId?: string
  ): Promise<AgentModelDiscoveryResult> {
    const live = await provider.listModels(sessionId);
    if (live.supported || live.configOptions.length > 0) {
      const discovered = this.recordDiscoveredConfigOptions(agentId, live.configOptions);
      const preference = this.getPreference(agentId);
      // A probe session can still report provider defaults before the next chat applies saved preferences.
      const preferredModel = discovered.models.find(model => model.id === preference.modelId);
      const preferredThinking = discovered.thinkingLevels.find(level => level.value === preference.thinkingLevel);
      return {
        ...discovered,
        ...(preferredModel ? {
          currentModelId: preferredModel.id,
          models: discovered.models.map(model => ({ ...model, isCurrent: model.id === preferredModel.id }))
        } : {}),
        ...(preferredThinking ? { currentThinkingLevel: preferredThinking.value } : {})
      };
    }
    const cached = this.getCachedDiscovery(agentId);
    if (cached && cached.models.length > 0) {
      return cached;
    }
    return live;
  }
}
