import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  AiApprovalRequest,
  AiChatMessage,
  AiSession,
  AiSessionSummary,
  AiToolCallRecord,
  AiTurnCheckpoint
} from "@easy-latex/shared-types";
import type { FileManager } from "../filesystem/FileManager";

const SESSION_ID_PATTERN = /^[a-f0-9-]{8,64}$/i;
const MAX_SESSIONS_PER_SCOPE = 30;
const MAX_MESSAGES_PER_SESSION = 120;

export class SessionStore {
  private readonly writeQueues = new Map<string, Promise<void>>();

  constructor(
    private readonly fallbackRoot: string,
    private readonly files?: Pick<FileManager, "getWorkspaceRoot" | "ensureInternalDirectory">
  ) {}

  private normalizeScope(scope: string): string {
    const trimmed = scope.trim();
    if (!trimmed || trimmed.length > 2048 || trimmed.includes("\0")) {
      throw new Error("Invalid AI session scope");
    }
    return trimmed;
  }

  private assertSessionId(sessionId: string): string {
    if (!SESSION_ID_PATTERN.test(sessionId)) {
      throw new Error("Invalid AI session identifier");
    }
    return sessionId;
  }

  private async resolveSessionsDirectory(scope: string, create: boolean): Promise<string> {
    const normalized = this.normalizeScope(scope);
    if (this.files) {
      try {
        const workspaceRoot = this.files.getWorkspaceRoot();
        const sameWorkspace = process.platform === "win32"
          ? workspaceRoot.toLowerCase() === path.resolve(normalized).toLowerCase()
          : workspaceRoot === path.resolve(normalized);
        if (sameWorkspace) {
          if (create) {
            return await this.files.ensureInternalDirectory(".easy-latex/agent/sessions");
          }
          return path.join(workspaceRoot, ".easy-latex", "agent", "sessions");
        }
      } catch {
        // No local workspace open (for example, shared project or dashboard scope).
      }
    }

    const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 24);
    const directory = path.join(this.fallbackRoot, digest);
    if (create) await mkdir(directory, { recursive: true });
    return directory;
  }

  private enqueue(key: string, work: () => Promise<void>): Promise<void> {
    const previous = this.writeQueues.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    this.writeQueues.set(key, next);
    void next.finally(() => {
      if (this.writeQueues.get(key) === next) this.writeQueues.delete(key);
    });
    return next;
  }

  private parseSession(raw: string): AiSession | null {
    try {
      const parsed = JSON.parse(raw) as Partial<AiSession>;
      if (
        typeof parsed.id !== "string" ||
        !SESSION_ID_PATTERN.test(parsed.id) ||
        typeof parsed.title !== "string" ||
        typeof parsed.createdAt !== "string" ||
        typeof parsed.updatedAt !== "string" ||
        !Array.isArray(parsed.messages)
      ) {
        return null;
      }
      const messages: AiChatMessage[] = parsed.messages
        .filter((item): item is AiChatMessage =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof item.id === "string" &&
          (item.role === "user" || item.role === "assistant") &&
          typeof item.content === "string" &&
          typeof item.createdAt === "string"
        )
        .slice(-MAX_MESSAGES_PER_SESSION)
        .map(item => {
          const toolCalls = Array.isArray(item.toolCalls)
            ? item.toolCalls
                .filter((tc): tc is AiToolCallRecord =>
                  Boolean(tc) && typeof tc === "object" && typeof tc.id === "string" && typeof tc.name === "string" && typeof tc.summary === "string"
                )
                .map(tc => ({
                  ...tc,
                  status: tc.status === "running" || tc.status === "awaiting-approval" ? "error" as const : tc.status
                }))
            : undefined;
          const approvals = Array.isArray(item.approvals)
            ? item.approvals
                .filter((ap): ap is AiApprovalRequest =>
                  Boolean(ap) && typeof ap === "object" && typeof ap.id === "string" && typeof ap.targetPath === "string"
                )
                .map(ap => ({
                  ...ap,
                  status: ap.status === "pending" ? "rejected" as const : ap.status
                }))
            : undefined;
          const checkpoint: AiTurnCheckpoint | undefined =
            item.checkpoint && typeof item.checkpoint === "object" && typeof item.checkpoint.turnId === "string" && Array.isArray(item.checkpoint.changes)
              ? item.checkpoint
              : undefined;
          return {
            id: item.id,
            role: item.role,
            content: item.content,
            createdAt: item.createdAt,
            // Any previously interrupted streaming message reloads cleanly as cancelled.
            ...(item.status ? { status: item.status === "streaming" ? "cancelled" : item.status } : {}),
            ...(typeof item.providerLabel === "string" ? { providerLabel: item.providerLabel } : {}),
            ...(item.errorCode ? { errorCode: item.errorCode } : {}),
            ...(typeof item.errorMessage === "string" ? { errorMessage: item.errorMessage } : {}),
            ...(typeof item.requiresSignIn === "boolean" ? { requiresSignIn: item.requiresSignIn } : {}),
            ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
            ...(approvals && approvals.length > 0 ? { approvals } : {}),
            ...(checkpoint ? { checkpoint } : {})
          };
        });
      return {
        id: parsed.id,
        title: parsed.title,
        createdAt: parsed.createdAt,
        updatedAt: parsed.updatedAt,
        messages
      };
    } catch {
      return null;
    }
  }

  async list(scope: string): Promise<AiSessionSummary[]> {
    const directory = await this.resolveSessionsDirectory(scope, false);
    let filenames: string[];
    try {
      filenames = await readdir(directory);
    } catch {
      return [];
    }

    const sessions: AiSessionSummary[] = [];
    for (const filename of filenames) {
      if (!filename.endsWith(".json")) continue;
      try {
        const raw = await readFile(path.join(directory, filename), "utf8");
        const parsed = this.parseSession(raw);
        if (parsed) {
          sessions.push({
            id: parsed.id,
            title: parsed.title,
            updatedAt: parsed.updatedAt,
            messageCount: parsed.messages.length
          });
        }
      } catch {
        // Skip corrupted session files.
      }
    }

    sessions.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    return sessions;
  }

  async get(scope: string, sessionId: string): Promise<AiSession | null> {
    const safeId = this.assertSessionId(sessionId);
    const directory = await this.resolveSessionsDirectory(scope, false);
    try {
      const raw = await readFile(path.join(directory, `${safeId}.json`), "utf8");
      return this.parseSession(raw);
    } catch {
      return null;
    }
  }

  async create(scope: string, title = "Cuộc trò chuyện mới"): Promise<AiSession> {
    const now = new Date().toISOString();
    const session: AiSession = {
      id: randomUUID(),
      title,
      createdAt: now,
      updatedAt: now,
      messages: []
    };
    await this.save(scope, session);
    return session;
  }

  async save(scope: string, session: AiSession): Promise<void> {
    const safeId = this.assertSessionId(session.id);
    const directory = await this.resolveSessionsDirectory(scope, true);
    const targetPath = path.join(directory, `${safeId}.json`);
    const bounded: AiSession = {
      ...session,
      messages: session.messages.slice(-MAX_MESSAGES_PER_SESSION)
    };
    await this.enqueue(targetPath, async () => {
      const temporary = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(temporary, `${JSON.stringify(bounded, null, 2)}\n`, "utf8");
      await rename(temporary, targetPath);
    });
    await this.prune(directory);
  }

  async delete(scope: string, sessionId: string): Promise<void> {
    const safeId = this.assertSessionId(sessionId);
    const directory = await this.resolveSessionsDirectory(scope, false);
    const targetPath = path.join(directory, `${safeId}.json`);
    await this.enqueue(targetPath, async () => {
      await rm(targetPath, { force: true });
    });
  }

  private async prune(directory: string): Promise<void> {
    let filenames: string[];
    try {
      filenames = (await readdir(directory)).filter(name => name.endsWith(".json"));
    } catch {
      return;
    }
    if (filenames.length <= MAX_SESSIONS_PER_SCOPE) return;

    const entries: Array<{ name: string; updatedAt: string }> = [];
    for (const name of filenames) {
      try {
        const parsed = this.parseSession(await readFile(path.join(directory, name), "utf8"));
        entries.push({ name, updatedAt: parsed?.updatedAt ?? "" });
      } catch {
        entries.push({ name, updatedAt: "" });
      }
    }
    entries.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    for (const stale of entries.slice(MAX_SESSIONS_PER_SCOPE)) {
      await rm(path.join(directory, stale.name), { force: true }).catch(() => undefined);
    }
  }
}
