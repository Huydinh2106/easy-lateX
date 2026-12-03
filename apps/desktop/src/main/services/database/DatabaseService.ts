import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface StoredProjectRow {
  workspacePath: string;
  name: string;
  rootDocument?: string | undefined;
  lastOpenedAt: string;
  metadataJson?: string | undefined;
}

export interface StoredConversationRow {
  id: string;
  workspaceScope: string;
  title: string;
  activeAgentId?: string | undefined;
  activeModelId?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface StoredMessageRow {
  id: string;
  conversationId: string;
  seq: number;
  role: "user" | "assistant";
  content: string;
  status?: string | undefined;
  agentId?: string | undefined;
  modelId?: string | undefined;
  payloadJson?: string | undefined;
  createdAt: string;
}

export interface StoredProviderSessionRow {
  conversationId: string;
  agentId: string;
  providerSessionId: string;
  cwd: string;
  modelId?: string | undefined;
  modeId?: string | undefined;
  configJson?: string | undefined;
  updatedAt: string;
}

export interface StoredModelPreferenceRow {
  agentId: string;
  modelId?: string | undefined;
  thinkingLevel?: string | undefined;
  configJson?: string | undefined;
  cachedModelsJson?: string | undefined;
  updatedAt: string;
}

export interface StoredRuntimeMetadataRow {
  agentId: string;
  version: string;
  executablePath: string;
  source: string;
  integritySha256?: string | undefined;
  checkedAt: string;
}

export interface StoredCheckpointRow {
  turnId: string;
  workspaceScope: string;
  conversationId?: string | undefined;
  messageId?: string | undefined;
  agentId?: string | undefined;
  status: "active" | "accepted" | "reverted";
  summaryJson: string;
  snapshotDir: string;
  createdAt: string;
  acceptedAt?: string | undefined;
  revertedAt?: string | undefined;
}

export class DatabaseService {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(private readonly dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  get path(): string {
    return this.dbPath;
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    const row = this.db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number | null } | undefined;
    const current = row?.version ?? 0;

    if (current < 1) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS projects (
          workspace_path TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          root_document TEXT,
          last_opened_at TEXT NOT NULL,
          metadata_json TEXT
        );

        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY,
          workspace_scope TEXT NOT NULL,
          title TEXT NOT NULL,
          active_agent_id TEXT,
          active_model_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_conversations_scope_updated
          ON conversations (workspace_scope, updated_at DESC);

        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
          content TEXT NOT NULL,
          status TEXT,
          agent_id TEXT,
          model_id TEXT,
          payload_json TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_conversation_seq
          ON messages (conversation_id, seq ASC);

        CREATE TABLE IF NOT EXISTS provider_sessions (
          conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          agent_id TEXT NOT NULL,
          provider_session_id TEXT NOT NULL,
          cwd TEXT NOT NULL,
          model_id TEXT,
          mode_id TEXT,
          config_json TEXT,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (conversation_id, agent_id)
        );

        CREATE TABLE IF NOT EXISTS model_preferences (
          agent_id TEXT PRIMARY KEY,
          model_id TEXT,
          thinking_level TEXT,
          config_json TEXT,
          cached_models_json TEXT,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS runtime_metadata (
          agent_id TEXT PRIMARY KEY,
          version TEXT NOT NULL,
          executable_path TEXT NOT NULL,
          source TEXT NOT NULL,
          integrity_sha256 TEXT,
          checked_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS checkpoints (
          turn_id TEXT PRIMARY KEY,
          workspace_scope TEXT NOT NULL,
          conversation_id TEXT,
          message_id TEXT,
          agent_id TEXT,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'accepted', 'reverted')),
          summary_json TEXT NOT NULL,
          snapshot_dir TEXT NOT NULL,
          created_at TEXT NOT NULL,
          accepted_at TEXT,
          reverted_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_checkpoints_scope_created
          ON checkpoints (workspace_scope, created_at DESC);
      `);
      this.db.prepare("INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (1, ?)")
        .run(new Date().toISOString());
    }

    if (current < 2) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const applied = this.db.prepare("INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (2, ?)")
          .run(new Date().toISOString());
        if (applied.changes) {
          this.db.exec(`
            UPDATE app_settings
            SET value_json = json_remove(
              value_json, '$.builtinSource', '$.ollamaBaseUrl', '$.ollamaModel', '$.byokBaseUrl', '$.byokModel'
            )
            WHERE key = 'ai.preferences' AND json_valid(value_json);

            DELETE FROM model_preferences WHERE agent_id = 'builtin';
            DELETE FROM provider_sessions WHERE agent_id = 'builtin';

            UPDATE conversations
            SET active_model_id = 'gateway'
            WHERE active_agent_id = 'builtin'
              AND active_model_id IN ('ollama', 'byok-gemini', 'byok-openai');
          `);
        }
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    }
  }

  // --- Projects ---

  upsertProject(project: StoredProjectRow): void {
    this.db.prepare(`
      INSERT INTO projects (workspace_path, name, root_document, last_opened_at, metadata_json)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(workspace_path) DO UPDATE SET
        name = excluded.name,
        root_document = excluded.root_document,
        last_opened_at = excluded.last_opened_at,
        metadata_json = excluded.metadata_json
    `).run(
      project.workspacePath,
      project.name,
      project.rootDocument ?? null,
      project.lastOpenedAt,
      project.metadataJson ?? null
    );
  }

  listProjects(limit = 20): StoredProjectRow[] {
    const rows = this.db.prepare(`
      SELECT workspace_path, name, root_document, last_opened_at, metadata_json
      FROM projects
      ORDER BY last_opened_at DESC
      LIMIT ?
    `).all(limit) as Array<{
      workspace_path: string;
      name: string;
      root_document: string | null;
      last_opened_at: string;
      metadata_json: string | null;
    }>;
    return rows.map((row) => ({
      workspacePath: row.workspace_path,
      name: row.name,
      ...(row.root_document ? { rootDocument: row.root_document } : {}),
      lastOpenedAt: row.last_opened_at,
      ...(row.metadata_json ? { metadataJson: row.metadata_json } : {})
    }));
  }

  // --- Conversations & Messages ---

  upsertConversation(conv: StoredConversationRow): void {
    this.db.prepare(`
      INSERT INTO conversations (id, workspace_scope, title, active_agent_id, active_model_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        active_agent_id = excluded.active_agent_id,
        active_model_id = excluded.active_model_id,
        updated_at = excluded.updated_at
    `).run(
      conv.id,
      conv.workspaceScope,
      conv.title,
      conv.activeAgentId ?? null,
      conv.activeModelId ?? null,
      conv.createdAt,
      conv.updatedAt
    );
  }

  getConversation(id: string): StoredConversationRow | null {
    const row = this.db.prepare(`
      SELECT id, workspace_scope, title, active_agent_id, active_model_id, created_at, updated_at
      FROM conversations WHERE id = ?
    `).get(id) as {
      id: string;
      workspace_scope: string;
      title: string;
      active_agent_id: string | null;
      active_model_id: string | null;
      created_at: string;
      updated_at: string;
    } | undefined;
    if (!row) return null;
    return {
      id: row.id,
      workspaceScope: row.workspace_scope,
      title: row.title,
      ...(row.active_agent_id ? { activeAgentId: row.active_agent_id } : {}),
      ...(row.active_model_id ? { activeModelId: row.active_model_id } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  listConversations(workspaceScope: string, limit = 50): Array<StoredConversationRow & { messageCount: number }> {
    const rows = this.db.prepare(`
      SELECT c.id, c.workspace_scope, c.title, c.active_agent_id, c.active_model_id, c.created_at, c.updated_at,
             COUNT(m.id) AS message_count
      FROM conversations c
      LEFT JOIN messages m ON m.conversation_id = c.id
      WHERE c.workspace_scope = ?
      GROUP BY c.id
      ORDER BY c.updated_at DESC
      LIMIT ?
    `).all(workspaceScope, limit) as Array<{
      id: string;
      workspace_scope: string;
      title: string;
      active_agent_id: string | null;
      active_model_id: string | null;
      created_at: string;
      updated_at: string;
      message_count: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      workspaceScope: row.workspace_scope,
      title: row.title,
      ...(row.active_agent_id ? { activeAgentId: row.active_agent_id } : {}),
      ...(row.active_model_id ? { activeModelId: row.active_model_id } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: Number(row.message_count ?? 0)
    }));
  }

  deleteConversation(id: string): void {
    this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
  }

  replaceMessages(conversationId: string, messages: StoredMessageRow[]): void {
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM messages WHERE conversation_id = ?").run(conversationId);
      const insert = this.db.prepare(`
        INSERT INTO messages (id, conversation_id, seq, role, content, status, agent_id, model_id, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (let i = 0; i < messages.length; i += 1) {
        const msg = messages[i]!;
        insert.run(
          msg.id,
          conversationId,
          i,
          msg.role,
          msg.content,
          msg.status ?? null,
          msg.agentId ?? null,
          msg.modelId ?? null,
          msg.payloadJson ?? null,
          msg.createdAt
        );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  listMessages(conversationId: string): StoredMessageRow[] {
    const rows = this.db.prepare(`
      SELECT id, conversation_id, seq, role, content, status, agent_id, model_id, payload_json, created_at
      FROM messages
      WHERE conversation_id = ?
      ORDER BY seq ASC
    `).all(conversationId) as Array<{
      id: string;
      conversation_id: string;
      seq: number;
      role: "user" | "assistant";
      content: string;
      status: string | null;
      agent_id: string | null;
      model_id: string | null;
      payload_json: string | null;
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      conversationId: row.conversation_id,
      seq: row.seq,
      role: row.role,
      content: row.content,
      ...(row.status ? { status: row.status } : {}),
      ...(row.agent_id ? { agentId: row.agent_id } : {}),
      ...(row.model_id ? { modelId: row.model_id } : {}),
      ...(row.payload_json ? { payloadJson: row.payload_json } : {}),
      createdAt: row.created_at
    }));
  }

  // --- Provider Sessions ---

  upsertProviderSession(session: StoredProviderSessionRow): void {
    this.db.prepare(`
      INSERT INTO provider_sessions (conversation_id, agent_id, provider_session_id, cwd, model_id, mode_id, config_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id, agent_id) DO UPDATE SET
        provider_session_id = excluded.provider_session_id,
        cwd = excluded.cwd,
        model_id = excluded.model_id,
        mode_id = excluded.mode_id,
        config_json = excluded.config_json,
        updated_at = excluded.updated_at
    `).run(
      session.conversationId,
      session.agentId,
      session.providerSessionId,
      session.cwd,
      session.modelId ?? null,
      session.modeId ?? null,
      session.configJson ?? null,
      session.updatedAt
    );
  }

  getProviderSession(conversationId: string, agentId: string): StoredProviderSessionRow | null {
    const row = this.db.prepare(`
      SELECT conversation_id, agent_id, provider_session_id, cwd, model_id, mode_id, config_json, updated_at
      FROM provider_sessions
      WHERE conversation_id = ? AND agent_id = ?
    `).get(conversationId, agentId) as {
      conversation_id: string;
      agent_id: string;
      provider_session_id: string;
      cwd: string;
      model_id: string | null;
      mode_id: string | null;
      config_json: string | null;
      updated_at: string;
    } | undefined;
    if (!row) return null;
    return {
      conversationId: row.conversation_id,
      agentId: row.agent_id,
      providerSessionId: row.provider_session_id,
      cwd: row.cwd,
      ...(row.model_id ? { modelId: row.model_id } : {}),
      ...(row.mode_id ? { modeId: row.mode_id } : {}),
      ...(row.config_json ? { configJson: row.config_json } : {}),
      updatedAt: row.updated_at
    };
  }

  deleteProviderSession(conversationId: string, agentId: string): void {
    this.db.prepare("DELETE FROM provider_sessions WHERE conversation_id = ? AND agent_id = ?").run(conversationId, agentId);
  }

  // --- Model Preferences ---

  upsertModelPreference(pref: StoredModelPreferenceRow): void {
    this.db.prepare(`
      INSERT INTO model_preferences (agent_id, model_id, thinking_level, config_json, cached_models_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(agent_id) DO UPDATE SET
        model_id = excluded.model_id,
        thinking_level = excluded.thinking_level,
        config_json = excluded.config_json,
        cached_models_json = excluded.cached_models_json,
        updated_at = excluded.updated_at
    `).run(
      pref.agentId,
      pref.modelId ?? null,
      pref.thinkingLevel ?? null,
      pref.configJson ?? null,
      pref.cachedModelsJson ?? null,
      pref.updatedAt
    );
  }

  getModelPreference(agentId: string): StoredModelPreferenceRow | null {
    const row = this.db.prepare(`
      SELECT agent_id, model_id, thinking_level, config_json, cached_models_json, updated_at
      FROM model_preferences WHERE agent_id = ?
    `).get(agentId) as {
      agent_id: string;
      model_id: string | null;
      thinking_level: string | null;
      config_json: string | null;
      cached_models_json: string | null;
      updated_at: string;
    } | undefined;
    if (!row) return null;
    return {
      agentId: row.agent_id,
      ...(row.model_id ? { modelId: row.model_id } : {}),
      ...(row.thinking_level ? { thinkingLevel: row.thinking_level } : {}),
      ...(row.config_json ? { configJson: row.config_json } : {}),
      ...(row.cached_models_json ? { cachedModelsJson: row.cached_models_json } : {}),
      updatedAt: row.updated_at
    };
  }

  // --- Runtime Metadata ---

  upsertRuntimeMetadata(meta: StoredRuntimeMetadataRow): void {
    this.db.prepare(`
      INSERT INTO runtime_metadata (agent_id, version, executable_path, source, integrity_sha256, checked_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(agent_id) DO UPDATE SET
        version = excluded.version,
        executable_path = excluded.executable_path,
        source = excluded.source,
        integrity_sha256 = excluded.integrity_sha256,
        checked_at = excluded.checked_at
    `).run(
      meta.agentId,
      meta.version,
      meta.executablePath,
      meta.source,
      meta.integritySha256 ?? null,
      meta.checkedAt
    );
  }

  getRuntimeMetadata(agentId: string): StoredRuntimeMetadataRow | null {
    const row = this.db.prepare(`
      SELECT agent_id, version, executable_path, source, integrity_sha256, checked_at
      FROM runtime_metadata WHERE agent_id = ?
    `).get(agentId) as {
      agent_id: string;
      version: string;
      executable_path: string;
      source: string;
      integrity_sha256: string | null;
      checked_at: string;
    } | undefined;
    if (!row) return null;
    return {
      agentId: row.agent_id,
      version: row.version,
      executablePath: row.executable_path,
      source: row.source,
      ...(row.integrity_sha256 ? { integritySha256: row.integrity_sha256 } : {}),
      checkedAt: row.checked_at
    };
  }

  // --- App Settings KV ---

  getSetting<T>(key: string): T | null {
    const row = this.db.prepare("SELECT value_json FROM app_settings WHERE key = ?").get(key) as { value_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  }

  setSetting(key: string, value: unknown): void {
    this.db.prepare(`
      INSERT INTO app_settings (key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_at = excluded.updated_at
    `).run(key, JSON.stringify(value), new Date().toISOString());
  }

  // --- Checkpoints ---

  upsertCheckpoint(checkpoint: StoredCheckpointRow): void {
    this.db.prepare(`
      INSERT INTO checkpoints (turn_id, workspace_scope, conversation_id, message_id, agent_id, status, summary_json, snapshot_dir, created_at, accepted_at, reverted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(turn_id) DO UPDATE SET
        status = excluded.status,
        summary_json = excluded.summary_json,
        accepted_at = excluded.accepted_at,
        reverted_at = excluded.reverted_at
    `).run(
      checkpoint.turnId,
      checkpoint.workspaceScope,
      checkpoint.conversationId ?? null,
      checkpoint.messageId ?? null,
      checkpoint.agentId ?? null,
      checkpoint.status,
      checkpoint.summaryJson,
      checkpoint.snapshotDir,
      checkpoint.createdAt,
      checkpoint.acceptedAt ?? null,
      checkpoint.revertedAt ?? null
    );
  }

  getCheckpoint(turnId: string): StoredCheckpointRow | null {
    const row = this.db.prepare(`
      SELECT turn_id, workspace_scope, conversation_id, message_id, agent_id, status, summary_json, snapshot_dir, created_at, accepted_at, reverted_at
      FROM checkpoints WHERE turn_id = ?
    `).get(turnId) as {
      turn_id: string;
      workspace_scope: string;
      conversation_id: string | null;
      message_id: string | null;
      agent_id: string | null;
      status: "active" | "accepted" | "reverted";
      summary_json: string;
      snapshot_dir: string;
      created_at: string;
      accepted_at: string | null;
      reverted_at: string | null;
    } | undefined;
    if (!row) return null;
    return {
      turnId: row.turn_id,
      workspaceScope: row.workspace_scope,
      ...(row.conversation_id ? { conversationId: row.conversation_id } : {}),
      ...(row.message_id ? { messageId: row.message_id } : {}),
      ...(row.agent_id ? { agentId: row.agent_id } : {}),
      status: row.status,
      summaryJson: row.summary_json,
      snapshotDir: row.snapshot_dir,
      createdAt: row.created_at,
      ...(row.accepted_at ? { acceptedAt: row.accepted_at } : {}),
      ...(row.reverted_at ? { revertedAt: row.reverted_at } : {})
    };
  }

  listCheckpoints(workspaceScope: string, limit = 30): StoredCheckpointRow[] {
    const rows = this.db.prepare(`
      SELECT turn_id, workspace_scope, conversation_id, message_id, agent_id, status, summary_json, snapshot_dir, created_at, accepted_at, reverted_at
      FROM checkpoints
      WHERE workspace_scope = ?
      ORDER BY created_at DESC
      LIMIT ?
    `).all(workspaceScope, limit) as Array<{
      turn_id: string;
      workspace_scope: string;
      conversation_id: string | null;
      message_id: string | null;
      agent_id: string | null;
      status: "active" | "accepted" | "reverted";
      summary_json: string;
      snapshot_dir: string;
      created_at: string;
      accepted_at: string | null;
      reverted_at: string | null;
    }>;
    return rows.map((row) => ({
      turnId: row.turn_id,
      workspaceScope: row.workspace_scope,
      ...(row.conversation_id ? { conversationId: row.conversation_id } : {}),
      ...(row.message_id ? { messageId: row.message_id } : {}),
      ...(row.agent_id ? { agentId: row.agent_id } : {}),
      status: row.status,
      summaryJson: row.summary_json,
      snapshotDir: row.snapshot_dir,
      createdAt: row.created_at,
      ...(row.accepted_at ? { acceptedAt: row.accepted_at } : {}),
      ...(row.reverted_at ? { revertedAt: row.reverted_at } : {})
    }));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
