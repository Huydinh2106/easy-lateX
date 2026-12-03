import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type {
  AiChatMessage,
  AiSession,
  AiSessionSummary
} from "@easy-latex/shared-types";
import type { AgentId } from "../../shared/contracts/ai";
import type {
  DatabaseService,
  StoredMessageRow,
  StoredProviderSessionRow
} from "../../main/services/database/DatabaseService";

const DEFAULT_TITLE = "Cuộc trò chuyện mới";
const MAX_MESSAGES_PER_CONVERSATION = 150;

export interface UnifiedConversation extends AiSession {
  workspaceScope: string;
  activeAgentId?: AgentId | undefined;
  activeModelId?: string | undefined;
}

export interface ProviderSessionBinding {
  conversationId: string;
  agentId: AgentId;
  providerSessionId: string;
  cwd: string;
  modelId?: string | undefined;
  modeId?: string | undefined;
  updatedAt: string;
}

function summarizeConversationTitle(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, " ").trim();
  if (!singleLine) return DEFAULT_TITLE;
  return singleLine.length > 56 ? `${singleLine.slice(0, 55).trimEnd()}…` : singleLine;
}

function deserializeMessage(row: StoredMessageRow): AiChatMessage {
  let extras: Partial<AiChatMessage> = {};
  if (row.payloadJson) {
    try {
      extras = JSON.parse(row.payloadJson) as Partial<AiChatMessage>;
    } catch {
      extras = {};
    }
  }
  const rawStatus = row.status as AiChatMessage["status"] | undefined;
  // Any message that was streaming before an unexpected restart restores cleanly as cancelled.
  const status = rawStatus === "streaming" ? "cancelled" : rawStatus;

  return {
    ...extras,
    id: row.id,
    role: row.role,
    content: row.content,
    createdAt: row.createdAt,
    ...(status ? { status } : {})
  };
}

function serializeMessage(conversationId: string, seq: number, message: AiChatMessage, agentId?: AgentId, modelId?: string): StoredMessageRow {
  const { id, role, content, createdAt, status, ...rest } = message;
  const hasExtras = Object.keys(rest).length > 0;
  return {
    id,
    conversationId,
    seq,
    role,
    content,
    ...(status ? { status } : {}),
    ...(agentId ? { agentId } : {}),
    ...(modelId ? { modelId } : {}),
    ...(hasExtras ? { payloadJson: JSON.stringify(rest) } : {}),
    createdAt
  };
}

/**
 * Separates Easy LaTeX `UnifiedConversation` records from per-agent `ProviderSession` bindings.
 *
 * Switching from Codex -> Claude -> Antigravity never reuses another provider's session ID:
 * each provider gets its own `provider_sessions` row keyed by `(conversation_id, agent_id)`.
 */
export class SessionManager {
  private readonly migratedScopes = new Set<string>();

  constructor(private readonly database: DatabaseService) {}

  /**
   * Non-destructively imports legacy JSON conversations from `.easy-latex/agent/sessions/`
   * into SQLite the first time a workspace is opened after upgrade.
   */
  async migrateLegacyWorkspaceSessions(workspaceScope: string): Promise<number> {
    if (this.migratedScopes.has(workspaceScope)) return 0;
    this.migratedScopes.add(workspaceScope);

    const legacyDir = path.join(workspaceScope, ".easy-latex", "agent", "sessions");
    let entries: string[];
    try {
      entries = (await readdir(legacyDir)).filter((name) => name.endsWith(".json"));
    } catch {
      return 0;
    }

    let imported = 0;
    for (const filename of entries) {
      try {
        const raw = await readFile(path.join(legacyDir, filename), "utf8");
        const parsed = JSON.parse(raw) as Partial<AiSession>;
        if (!parsed.id || !Array.isArray(parsed.messages)) continue;
        if (this.database.getConversation(parsed.id)) continue;

        const now = new Date().toISOString();
        const conv: UnifiedConversation = {
          id: parsed.id,
          workspaceScope,
          title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title : DEFAULT_TITLE,
          createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : now,
          updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : now,
          messages: parsed.messages
        };
        this.saveConversation(conv);
        imported += 1;
      } catch {
        // Ignore malformed legacy files without losing other sessions.
      }
    }
    return imported;
  }

  listConversations(workspaceScope: string): AiSessionSummary[] {
    return this.database.listConversations(workspaceScope).map((row) => ({
      id: row.id,
      title: row.title,
      updatedAt: row.updatedAt,
      messageCount: row.messageCount
    }));
  }

  getConversation(conversationId: string): UnifiedConversation | null {
    const row = this.database.getConversation(conversationId);
    if (!row) return null;
    const messages = this.database.listMessages(conversationId).map(deserializeMessage);
    return {
      id: row.id,
      workspaceScope: row.workspaceScope,
      title: row.title,
      ...(row.activeAgentId ? { activeAgentId: row.activeAgentId as AgentId } : {}),
      ...(row.activeModelId ? { activeModelId: row.activeModelId } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      messages
    };
  }

  createConversation(workspaceScope: string, activeAgentId?: AgentId, title = DEFAULT_TITLE): UnifiedConversation {
    const now = new Date().toISOString();
    const conv: UnifiedConversation = {
      id: randomUUID(),
      workspaceScope,
      title,
      ...(activeAgentId ? { activeAgentId } : {}),
      createdAt: now,
      updatedAt: now,
      messages: []
    };
    this.saveConversation(conv);
    return conv;
  }

  saveConversation(conversation: UnifiedConversation): void {
    const bounded = conversation.messages.slice(-MAX_MESSAGES_PER_CONVERSATION);
    this.database.upsertConversation({
      id: conversation.id,
      workspaceScope: conversation.workspaceScope,
      title: conversation.title,
      ...(conversation.activeAgentId ? { activeAgentId: conversation.activeAgentId } : {}),
      ...(conversation.activeModelId ? { activeModelId: conversation.activeModelId } : {}),
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt
    });
    this.database.replaceMessages(
      conversation.id,
      bounded.map((msg, idx) =>
        serializeMessage(conversation.id, idx, msg, conversation.activeAgentId, conversation.activeModelId)
      )
    );
  }

  deleteConversation(conversationId: string): void {
    this.database.deleteConversation(conversationId);
  }

  deriveTitleIfNeeded(conversation: UnifiedConversation, firstPrompt: string): string {
    const hasPriorUser = conversation.messages.some((m) => m.role === "user");
    if (!hasPriorUser || conversation.title === DEFAULT_TITLE) {
      return summarizeConversationTitle(firstPrompt);
    }
    return conversation.title;
  }

  getProviderSession(conversationId: string, agentId: AgentId): ProviderSessionBinding | null {
    const row = this.database.getProviderSession(conversationId, agentId);
    if (!row) return null;
    return {
      conversationId: row.conversationId,
      agentId: row.agentId as AgentId,
      providerSessionId: row.providerSessionId,
      cwd: row.cwd,
      ...(row.modelId ? { modelId: row.modelId } : {}),
      ...(row.modeId ? { modeId: row.modeId } : {}),
      updatedAt: row.updatedAt
    };
  }

  saveProviderSession(binding: ProviderSessionBinding): void {
    const row: StoredProviderSessionRow = {
      conversationId: binding.conversationId,
      agentId: binding.agentId,
      providerSessionId: binding.providerSessionId,
      cwd: binding.cwd,
      ...(binding.modelId ? { modelId: binding.modelId } : {}),
      ...(binding.modeId ? { modeId: binding.modeId } : {}),
      updatedAt: binding.updatedAt
    };
    this.database.upsertProviderSession(row);
  }

  clearProviderSession(conversationId: string, agentId: AgentId): void {
    this.database.deleteProviderSession(conversationId, agentId);
  }
}
