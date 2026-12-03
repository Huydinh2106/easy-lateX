import type {
  AgentConfigOption,
  AgentPermissionOption,
  AgentPlanStep,
  AgentUsageMetrics
} from "../../shared/contracts/ai";
import type { AgentErrorCode } from "./agent-errors";

export interface AgentToolLocation {
  path: string;
  line?: number | undefined;
}

export interface AgentToolDiffContent {
  type: "diff";
  path: string;
  oldText?: string | undefined;
  newText: string;
}

export interface AgentToolTextContent {
  type: "text";
  text: string;
}

export type AgentToolContentItem = AgentToolDiffContent | AgentToolTextContent;

export type AgentStopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled";

export type AgentEvent =
  | {
      type: "message.delta";
      sessionId: string;
      text: string;
      messageId?: string | undefined;
    }
  | {
      type: "message.completed";
      sessionId: string;
      text: string;
      stopReason: AgentStopReason;
    }
  | {
      type: "thinking.delta";
      sessionId: string;
      text: string;
      messageId?: string | undefined;
    }
  | {
      type: "plan.updated";
      sessionId: string;
      planId?: string | undefined;
      entries: AgentPlanStep[];
    }
  | {
      type: "tool.started";
      sessionId: string;
      toolCallId: string;
      name?: string | undefined;
      title: string;
      kind?: string | undefined;
      locations?: AgentToolLocation[] | undefined;
      rawInput?: unknown;
    }
  | {
      type: "tool.updated";
      sessionId: string;
      toolCallId: string;
      status?: "pending" | "in_progress" | "completed" | "failed" | undefined;
      title?: string | undefined;
      name?: string | undefined;
      kind?: string | undefined;
      locations?: AgentToolLocation[] | undefined;
      content?: AgentToolContentItem[] | undefined;
      rawInput?: unknown;
      rawOutput?: unknown;
    }
  | {
      type: "tool.completed";
      sessionId: string;
      toolCallId: string;
      status: "completed" | "failed";
      title?: string | undefined;
      locations?: AgentToolLocation[] | undefined;
      content?: AgentToolContentItem[] | undefined;
      rawOutput?: unknown;
    }
  | {
      type: "permission.requested";
      sessionId: string;
      requestId: string;
      toolCallId: string;
      toolName: string;
      toolKind?: string | undefined;
      title: string;
      description: string;
      targetPath?: string | undefined;
      options: AgentPermissionOption[];
    }
  | {
      type: "configuration.updated";
      sessionId: string;
      modeId?: string | undefined;
      configOptions?: AgentConfigOption[] | undefined;
    }
  | {
      type: "usage.updated";
      sessionId: string;
      usage: AgentUsageMetrics;
    }
  | {
      type: "meta.updated";
      sessionId: string;
      providerLabel?: string | undefined;
      remainingDaily?: number | undefined;
    }
  | {
      type: "session.completed";
      sessionId: string;
      stopReason: AgentStopReason;
    }
  | {
      type: "error";
      sessionId?: string | undefined;
      code: AgentErrorCode;
      message: string;
      retryable?: boolean | undefined;
      requiresSignIn?: boolean | undefined;
    };
