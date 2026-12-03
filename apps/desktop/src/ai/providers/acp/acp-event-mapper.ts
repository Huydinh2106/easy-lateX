import type {
  ContentBlock,
  SessionConfigOption,
  SessionConfigSelectGroup,
  SessionConfigSelectOption,
  SessionNotification,
  ToolCallContent
} from "@agentclientprotocol/sdk";
import type {
  AgentConfigOption,
  AgentConfigSelectOption,
  AgentId,
  AgentModelDiscoveryResult,
  AgentModelOption,
  AgentPlanStep
} from "../../../shared/contracts/ai";
import type {
  AgentEvent,
  AgentToolContentItem,
  AgentToolLocation
} from "../../core/agent-events";

function extractTextFromContentBlock(block: ContentBlock): string | null {
  if (block.type === "text") {
    return block.text;
  }
  return null;
}

function mapToolContent(items: ToolCallContent[] | null | undefined): AgentToolContentItem[] | undefined {
  if (!items || items.length === 0) return undefined;
  const mapped: AgentToolContentItem[] = [];
  for (const item of items) {
    if (item.type === "diff") {
      mapped.push({
        type: "diff",
        path: item.path,
        ...(typeof item.oldText === "string" ? { oldText: item.oldText } : {}),
        newText: item.newText
      });
    } else if (item.type === "content") {
      const text = extractTextFromContentBlock(item.content);
      if (text !== null) {
        mapped.push({ type: "text", text });
      }
    }
  }
  return mapped.length > 0 ? mapped : undefined;
}

function mapLocations(
  locations: Array<{ path: string; line?: number | null }> | null | undefined
): AgentToolLocation[] | undefined {
  if (!locations || locations.length === 0) return undefined;
  return locations.map((loc) => ({
    path: loc.path,
    ...(typeof loc.line === "number" && loc.line > 0 ? { line: loc.line } : {})
  }));
}

function isSelectGroup(
  item: SessionConfigSelectOption | SessionConfigSelectGroup
): item is SessionConfigSelectGroup {
  return "group" in item && Array.isArray(item.options);
}

export function mapSessionConfigOptions(
  rawOptions: SessionConfigOption[] | null | undefined
): AgentConfigOption[] {
  if (!rawOptions || rawOptions.length === 0) return [];
  const mapped: AgentConfigOption[] = [];

  for (const opt of rawOptions) {
    if (opt.type === "boolean") {
      mapped.push({
        id: opt.id,
        name: opt.name,
        ...(opt.description ? { description: opt.description } : {}),
        ...(opt.category ? { category: opt.category } : {}),
        type: "boolean",
        currentValue: opt.currentValue
      });
      continue;
    }

    const flatOptions: AgentConfigSelectOption[] = [];
    for (const entry of opt.options) {
      if (isSelectGroup(entry)) {
        for (const child of entry.options) {
          flatOptions.push({
            value: child.value,
            name: child.name,
            ...(child.description ? { description: child.description } : {}),
            group: entry.name
          });
        }
      } else {
        flatOptions.push({
          value: entry.value,
          name: entry.name,
          ...(entry.description ? { description: entry.description } : {})
        });
      }
    }

    mapped.push({
      id: opt.id,
      name: opt.name,
      ...(opt.description ? { description: opt.description } : {}),
      ...(opt.category ? { category: opt.category } : {}),
      type: "select",
      currentValue: opt.currentValue,
      options: flatOptions
    });
  }

  return mapped;
}

export function extractModelDiscoveryFromConfigOptions(
  agentId: AgentId,
  configOptions: AgentConfigOption[]
): AgentModelDiscoveryResult {
  const modelOption = configOptions.find(
    (opt) => opt.type === "select" && (opt.category === "model" || opt.id.toLowerCase() === "model")
  );
  const thinkingOption = configOptions.find(
    (opt) =>
      opt.type === "select" &&
      (opt.category === "thought_level" || /think|reason|effort/i.test(opt.id))
  );

  const models: AgentModelOption[] = (modelOption?.options ?? []).map((item) => ({
    id: item.value,
    name: item.name,
    ...(item.description ? { description: item.description } : {}),
    ...(item.group ? { group: item.group } : {}),
    isCurrent: item.value === modelOption?.currentValue
  }));

  const thinkingLevels: AgentConfigSelectOption[] = thinkingOption?.options ?? [];

  return {
    agentId,
    supported: Boolean(modelOption || thinkingOption),
    models,
    ...(typeof modelOption?.currentValue === "string" ? { currentModelId: modelOption.currentValue } : {}),
    thinkingLevels,
    ...(typeof thinkingOption?.currentValue === "string"
      ? { currentThinkingLevel: thinkingOption.currentValue }
      : {}),
    configOptions
  };
}

/**
 * Pure normalization from real ACP `session/update` notifications into Easy LaTeX internal `AgentEvent`s.
 * Never fabricates thinking, tool execution, or token usage.
 */
export function mapAcpSessionNotification(notification: SessionNotification): AgentEvent[] {
  const { sessionId, update } = notification;

  switch (update.sessionUpdate) {
    case "agent_message_chunk": {
      const text = extractTextFromContentBlock(update.content);
      if (!text) return [];
      return [
        {
          type: "message.delta",
          sessionId,
          text,
          ...(update.messageId ? { messageId: update.messageId } : {})
        }
      ];
    }

    case "agent_thought_chunk": {
      const text = extractTextFromContentBlock(update.content);
      if (!text) return [];
      return [
        {
          type: "thinking.delta",
          sessionId,
          text,
          ...(update.messageId ? { messageId: update.messageId } : {})
        }
      ];
    }

    case "tool_call": {
      const locations = mapLocations(update.locations);
      const content = mapToolContent(update.content);
      const events: AgentEvent[] = [
        {
          type: "tool.started",
          sessionId,
          toolCallId: update.toolCallId,
          title: update.title,
          ...(update.name ? { name: update.name } : {}),
          ...(update.kind ? { kind: update.kind } : {}),
          ...(locations ? { locations } : {}),
          ...(update.rawInput !== undefined ? { rawInput: update.rawInput } : {})
        }
      ];
      if (update.status === "completed" || update.status === "failed") {
        events.push({
          type: "tool.completed",
          sessionId,
          toolCallId: update.toolCallId,
          status: update.status,
          title: update.title,
          ...(locations ? { locations } : {}),
          ...(content ? { content } : {}),
          ...(update.rawOutput !== undefined ? { rawOutput: update.rawOutput } : {})
        });
      } else if (content) {
        events.push({
          type: "tool.updated",
          sessionId,
          toolCallId: update.toolCallId,
          ...(update.status ? { status: update.status } : {}),
          title: update.title,
          ...(locations ? { locations } : {}),
          content
        });
      }
      return events;
    }

    case "tool_call_update": {
      const locations = mapLocations(update.locations);
      const content = mapToolContent(update.content);
      if (update.status === "completed" || update.status === "failed") {
        return [
          {
            type: "tool.completed",
            sessionId,
            toolCallId: update.toolCallId,
            status: update.status,
            ...(update.title ? { title: update.title } : {}),
            ...(locations ? { locations } : {}),
            ...(content ? { content } : {}),
            ...(update.rawOutput !== undefined ? { rawOutput: update.rawOutput } : {})
          }
        ];
      }
      return [
        {
          type: "tool.updated",
          sessionId,
          toolCallId: update.toolCallId,
          ...(update.status ? { status: update.status } : {}),
          ...(update.title ? { title: update.title } : {}),
          ...(update.name ? { name: update.name } : {}),
          ...(update.kind ? { kind: update.kind } : {}),
          ...(locations ? { locations } : {}),
          ...(content ? { content } : {}),
          ...(update.rawInput !== undefined ? { rawInput: update.rawInput } : {}),
          ...(update.rawOutput !== undefined ? { rawOutput: update.rawOutput } : {})
        }
      ];
    }

    case "plan": {
      const entries: AgentPlanStep[] = update.entries.map((entry) => ({
        content: entry.content,
        status: entry.status,
        priority: entry.priority
      }));
      return [{ type: "plan.updated", sessionId, entries }];
    }

    case "plan_update": {
      if (update.plan.type === "items") {
        const entries: AgentPlanStep[] = update.plan.entries.map((entry) => ({
          content: entry.content,
          status: entry.status,
          priority: entry.priority
        }));
        return [{ type: "plan.updated", sessionId, planId: update.plan.planId, entries }];
      }
      return [];
    }

    case "current_mode_update": {
      return [
        {
          type: "configuration.updated",
          sessionId,
          modeId: update.currentModeId
        }
      ];
    }

    case "config_option_update": {
      return [
        {
          type: "configuration.updated",
          sessionId,
          configOptions: mapSessionConfigOptions(update.configOptions)
        }
      ];
    }

    case "usage_update": {
      return [
        {
          type: "usage.updated",
          sessionId,
          usage: {
            inputTokens: update.used,
            ...(update.cost && update.cost.currency.toUpperCase() === "USD"
              ? { costUsd: update.cost.amount }
              : {})
          }
        }
      ];
    }

    default:
      return [];
  }
}
