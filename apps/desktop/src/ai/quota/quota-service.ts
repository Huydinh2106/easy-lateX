import { spawn } from "node:child_process";
import type { AiServiceStatus } from "@easy-latex/shared-types";
import type {
  AgentAuthStatus,
  AgentId,
  AgentQuotaItem,
  AgentQuotaSummary,
  AgentRuntimeInfo
} from "../../shared/contracts/ai";
import { terminateProcessTree, type RuntimeManager } from "../runtime/runtime-manager";

const QUOTA_CACHE_TTL_MS = 30_000;
const CODEX_PROBE_TIMEOUT_MS = 8_000;
const ANTIGRAVITY_PROBE_TIMEOUT_MS = 10_000;

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function formatPlanName(prefix: string, rawPlan: string): string {
  const trimmed = rawPlan.trim();
  if (!trimmed) return prefix;
  if (trimmed.toLowerCase().startsWith(prefix.toLowerCase())) return trimmed;
  const titled = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return `${prefix} ${titled}`;
}

function formatCodexWindowLabel(windowDurationMins?: unknown): string {
  if (typeof windowDurationMins !== "number" || !Number.isFinite(windowDurationMins) || windowDurationMins <= 0) {
    return "Usage limit";
  }
  if (windowDurationMins === 300) return "5-hour limit";
  if (windowDurationMins === 10_080) return "Weekly limit";
  if (windowDurationMins === 1_440) return "Daily limit";
  if (windowDurationMins >= 1_440 && windowDurationMins % 1_440 === 0) {
    return `${String(windowDurationMins / 1_440)}-day limit`;
  }
  if (windowDurationMins >= 60 && windowDurationMins % 60 === 0) {
    return `${String(windowDurationMins / 60)}-hour limit`;
  }
  return `${String(Math.round(windowDurationMins))}-min limit`;
}

function toFutureIsoFromEpochSeconds(seconds: unknown, nowMs = Date.now()): string | undefined {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const ms = seconds > 1e12 ? seconds : seconds * 1000;
  if (ms <= nowMs) return undefined;
  return new Date(ms).toISOString();
}

function toFutureIsoFromString(raw: unknown, nowMs = Date.now()): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return undefined;
  // Ignore epoch zero / sentinel reset dates (e.g. 1970-01-01T00:00:00Z when bucket is 100% unused).
  if (ms < Date.UTC(2000, 0, 1) || ms <= nowMs) return undefined;
  return new Date(ms).toISOString();
}

export function buildBuiltinQuotaSummary(
  status: AiServiceStatus,
  fetchedAt = new Date().toISOString()
): AgentQuotaSummary {
  const planLabel =
    status.tier === "account"
      ? "Free · Account"
      : status.tier === "guest"
        ? "Free · Guest"
        : "Unavailable";

  const items: AgentQuotaItem[] = [];
  if (typeof status.dailyLimit === "number" && status.dailyLimit > 0) {
    const remaining =
      typeof status.remainingDaily === "number"
        ? Math.max(0, status.remainingDaily)
        : Math.max(0, status.dailyLimit - (status.dailyUsed ?? 0));
    const used =
      typeof status.dailyUsed === "number"
        ? Math.max(0, status.dailyUsed)
        : Math.max(0, status.dailyLimit - remaining);
    items.push({
      id: "daily-requests",
      label: "Daily requests",
      used,
      limit: status.dailyLimit,
      remaining,
      remainingPercent: clampPercent((remaining / status.dailyLimit) * 100)
    });
  }

  let note: string | undefined;
  if (!status.available) {
    note = status.message ?? "Easy LaTeX Free Gateway is currently unreachable.";
  } else if (items[0]?.remaining === 0 && status.tier === "guest") {
    note = "Daily guest limit reached. Sign in for a higher daily allowance.";
  } else if (status.configuredProviders.length > 0 && items.length === 0) {
    note = status.configuredProviders.join(" · ");
  }

  return {
    agentId: "builtin",
    planLabel,
    items,
    fetchedAt,
    ...(note ? { note } : {})
  };
}

interface CodexRateLimitWindowWire {
  usedPercent?: unknown;
  windowDurationMins?: unknown;
  resetsAt?: unknown;
}

interface CodexRateLimitSnapshotWire {
  limitId?: unknown;
  limitName?: unknown;
  primary?: CodexRateLimitWindowWire | null | undefined;
  secondary?: CodexRateLimitWindowWire | null | undefined;
  credits?: {
    hasCredits?: unknown;
    unlimited?: unknown;
    balance?: unknown;
  } | null | undefined;
  planType?: unknown;
}

export function parseCodexRateLimitsPayload(
  accountPayload: unknown,
  rateLimitsPayload: unknown,
  options: { nowMs?: number | undefined; fetchedAt?: string | undefined } = {}
): AgentQuotaSummary | null {
  const nowMs = options.nowMs ?? Date.now();
  const fetchedAt = options.fetchedAt ?? new Date(nowMs).toISOString();

  const accRoot = accountPayload && typeof accountPayload === "object"
    ? (accountPayload as Record<string, unknown>)
    : null;
  const account = accRoot && accRoot.account && typeof accRoot.account === "object"
    ? (accRoot.account as Record<string, unknown>)
    : null;

  if (accRoot && accRoot.account === null) {
    return null;
  }

  if (account?.type === "apiKey") {
    return {
      agentId: "codex",
      planLabel: "API key",
      items: [],
      fetchedAt,
      note: "Pay-as-you-go · OpenAI API billing"
    };
  }

  const email = typeof account?.email === "string" && account.email.trim() ? account.email.trim() : undefined;
  let planRaw = typeof account?.planType === "string" && account.planType.trim() ? account.planType.trim() : undefined;

  const rlRoot = rateLimitsPayload && typeof rateLimitsPayload === "object"
    ? (rateLimitsPayload as Record<string, unknown>)
    : null;

  const snapshots: Array<{ id: string; name?: string | undefined; data: CodexRateLimitSnapshotWire }> = [];
  const byId = rlRoot?.rateLimitsByLimitId;
  if (byId && typeof byId === "object" && !Array.isArray(byId)) {
    for (const [key, value] of Object.entries(byId as Record<string, unknown>)) {
      if (value && typeof value === "object") {
        const snap = value as CodexRateLimitSnapshotWire;
        const limitId = typeof snap.limitId === "string" && snap.limitId.trim() ? snap.limitId.trim() : key;
        const limitName = typeof snap.limitName === "string" && snap.limitName.trim() ? snap.limitName.trim() : undefined;
        snapshots.push({ id: limitId, name: limitName, data: snap });
      }
    }
  }
  if (snapshots.length === 0 && rlRoot?.rateLimits && typeof rlRoot.rateLimits === "object") {
    const snap = rlRoot.rateLimits as CodexRateLimitSnapshotWire;
    const limitId = typeof snap.limitId === "string" && snap.limitId.trim() ? snap.limitId.trim() : "codex";
    const limitName = typeof snap.limitName === "string" && snap.limitName.trim() ? snap.limitName.trim() : undefined;
    snapshots.push({ id: limitId, name: limitName, data: snap });
  }

  const items: AgentQuotaItem[] = [];
  const multiGroup = snapshots.length > 1;
  let creditsItem: AgentQuotaItem | undefined;

  for (const entry of snapshots) {
    const snap = entry.data;
    if (!planRaw && typeof snap.planType === "string" && snap.planType.trim()) {
      planRaw = snap.planType.trim();
    }
    const group = multiGroup ? (entry.name ?? (entry.id === "codex" ? "Codex" : entry.id)) : undefined;

    if (snap.primary && typeof snap.primary === "object" && typeof snap.primary.usedPercent === "number") {
      const resetsAt = toFutureIsoFromEpochSeconds(snap.primary.resetsAt, nowMs);
      items.push({
        id: `${entry.id}-primary`,
        label: formatCodexWindowLabel(snap.primary.windowDurationMins),
        ...(group ? { group } : {}),
        remainingPercent: clampPercent(100 - snap.primary.usedPercent),
        ...(resetsAt ? { resetsAt } : {})
      });
    }

    if (snap.secondary && typeof snap.secondary === "object" && typeof snap.secondary.usedPercent === "number") {
      const resetsAt = toFutureIsoFromEpochSeconds(snap.secondary.resetsAt, nowMs);
      items.push({
        id: `${entry.id}-secondary`,
        label: formatCodexWindowLabel(snap.secondary.windowDurationMins),
        ...(group ? { group } : {}),
        remainingPercent: clampPercent(100 - snap.secondary.usedPercent),
        ...(resetsAt ? { resetsAt } : {})
      });
    }

    if (!creditsItem && snap.credits && typeof snap.credits === "object" && snap.credits.hasCredits === true) {
      const balanceText =
        snap.credits.unlimited === true
          ? "Unlimited"
          : typeof snap.credits.balance === "number" || typeof snap.credits.balance === "string"
            ? String(snap.credits.balance)
            : "Available";
      creditsItem = {
        id: "codex-credits",
        label: "Extra credits",
        valueText: balanceText
      };
    }
  }

  if (creditsItem) {
    items.push(creditsItem);
  }

  if (items.length === 0 && !email && !planRaw) {
    return null;
  }

  return {
    agentId: "codex",
    ...(planRaw ? { planLabel: formatPlanName("ChatGPT", planRaw) } : {}),
    ...(email ? { accountLabel: email } : {}),
    items,
    fetchedAt
  };
}

export function parseAntigravityUsagePayload(
  rawStdout: string,
  options: { nowMs?: number | undefined; fetchedAt?: string | undefined; planLabel?: string | undefined } = {}
): AgentQuotaSummary | null {
  const nowMs = options.nowMs ?? Date.now();
  const fetchedAt = options.fetchedAt ?? new Date(nowMs).toISOString();

  const jsonStart = rawStdout.indexOf("{");
  if (jsonStart === -1) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawStdout.slice(jsonStart));
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object") return null;
  const root = parsed as Record<string, unknown>;
  const cmd = root.command && typeof root.command === "object" ? (root.command as Record<string, unknown>) : null;
  const data = cmd?.data && typeof cmd.data === "object" ? (cmd.data as Record<string, unknown>) : null;
  const groups = Array.isArray(data?.groups) ? data.groups : [];

  const items: AgentQuotaItem[] = [];
  for (const rawGroup of groups) {
    if (!rawGroup || typeof rawGroup !== "object") continue;
    const groupObj = rawGroup as Record<string, unknown>;
    const groupName = typeof groupObj.name === "string" && groupObj.name.trim() ? groupObj.name.trim() : undefined;
    const rawBuckets: unknown[] = Array.isArray(groupObj.buckets) ? groupObj.buckets : [];
    const buckets = rawBuckets.filter(
      (item): item is Record<string, unknown> => Boolean(item && typeof item === "object")
    );

    // Order 5-hour limit before weekly limit within each group for immediate scannability.
    const sortedBuckets = [...buckets].sort((a, b) => {
      const aw = typeof a.window === "string" ? a.window : "";
      const bw = typeof b.window === "string" ? b.window : "";
      const rank = (w: string) => (w === "5h" ? 0 : w === "weekly" ? 1 : 2);
      return rank(aw) - rank(bw);
    });

    for (const bucket of sortedBuckets) {
      const fraction = bucket.remaining_fraction;
      if (typeof fraction !== "number" || !Number.isFinite(fraction)) continue;
      const id = typeof bucket.id === "string" && bucket.id.trim() ? bucket.id.trim() : `${groupName ?? "quota"}-${items.length}`;
      const win = typeof bucket.window === "string" ? bucket.window.trim().toLowerCase() : "";
      const rawName = typeof bucket.name === "string" ? bucket.name.trim() : "";
      const label =
        win === "5h"
          ? "5-hour limit"
          : win === "weekly"
            ? "Weekly limit"
            : rawName.replace(/\s*Remaining$/i, "").trim() || id;
      const resetsAt = toFutureIsoFromString(bucket.reset_time, nowMs);

      items.push({
        id,
        label,
        ...(groupName ? { group: groupName } : {}),
        remainingPercent: clampPercent(fraction * 100),
        ...(resetsAt ? { resetsAt } : {})
      });
    }
  }

  if (items.length === 0) return null;

  return {
    agentId: "antigravity",
    ...(options.planLabel ? { planLabel: options.planLabel } : {}),
    items,
    fetchedAt
  };
}

async function probeCodexAppServer(
  codexBinaryPath: string,
  isolatedHomeDir: string
): Promise<{ account: unknown; rateLimits: unknown } | null> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: isolatedHomeDir };
    delete env.CODEX_API_KEY;
    delete env.OPENAI_API_KEY;

    const child = spawn(codexBinaryPath, ["app-server"], {
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "ignore"]
    });

    let settled = false;
    let stdoutBuf = "";
    let accountReceived = false;
    let rateLimitsReceived = false;
    let accountResult: unknown = undefined;
    let rateLimitsResult: unknown = undefined;

    const finish = (value: { account: unknown; rateLimits: unknown } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void terminateProcessTree(child);
      resolve(value);
    };

    const send = (payload: Record<string, unknown>) => {
      if (!child.stdin || child.stdin.destroyed) return;
      try {
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      } catch {
        finish(null);
      }
    };

    const timer = setTimeout(() => {
      if (accountReceived || rateLimitsReceived) {
        finish({ account: accountResult, rateLimits: rateLimitsResult });
      } else {
        finish(null);
      }
    }, CODEX_PROBE_TIMEOUT_MS);

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split("\n");
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (msg.id === 1) {
          send({ jsonrpc: "2.0", method: "initialized", params: {} });
          send({ jsonrpc: "2.0", id: 2, method: "account/read", params: { refreshToken: false } });
          send({ jsonrpc: "2.0", id: 3, method: "account/rateLimits/read", params: {} });
        } else if (msg.id === 2) {
          accountReceived = true;
          accountResult = msg.result ?? null;
          if (rateLimitsReceived) {
            finish({ account: accountResult, rateLimits: rateLimitsResult });
          }
        } else if (msg.id === 3) {
          rateLimitsReceived = true;
          rateLimitsResult = msg.result ?? null;
          if (accountReceived) {
            finish({ account: accountResult, rateLimits: rateLimitsResult });
          }
        }
      }
    });

    child.once("error", () => finish(null));
    child.once("close", () => {
      if (accountReceived || rateLimitsReceived) {
        finish({ account: accountResult, rateLimits: rateLimitsResult });
      } else {
        finish(null);
      }
    });

    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "easy-latex", version: "0.1.0" }, capabilities: {} }
    });
  });
}

async function probeAntigravityUsageCli(agyBinaryPath: string): Promise<string | null> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.GEMINI_API_KEY;
    delete env.GOOGLE_API_KEY;

    const child = spawn(agyBinaryPath, ["usage", "--json"], {
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "ignore"]
    });

    let settled = false;
    let stdout = "";

    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    const timer = setTimeout(() => {
      void terminateProcessTree(child);
      finish(null);
    }, ANTIGRAVITY_PROBE_TIMEOUT_MS);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 128 * 1024) {
        stdout += chunk.toString("utf8");
      }
    });
    child.once("error", () => finish(null));
    child.once("close", (code) => {
      finish(code === 0 && stdout.trim() ? stdout : null);
    });
  });
}

export interface AgentQuotaProbeInput {
  agentId: AgentId;
  runtime: AgentRuntimeInfo;
  auth: AgentAuthStatus;
  getBuiltinStatus?: (() => Promise<AiServiceStatus>) | undefined;
}

export interface QuotaServiceDeps {
  runtimeManager: RuntimeManager;
  probeCodex?: ((codexBin: string, isolatedHomeDir: string) => Promise<{ account: unknown; rateLimits: unknown } | null>) | undefined;
  probeAntigravity?: ((agyBin: string) => Promise<string | null>) | undefined;
}

/**
 * Fetches live account quota and billing-tier summaries across all supported AI providers
 * strictly through official CLI / JSON-RPC interfaces (never scraping OAuth tokens).
 */
export class QuotaService {
  private readonly cache = new Map<AgentId, { summary: AgentQuotaSummary; expiresAt: number }>();
  private readonly inFlight = new Map<AgentId, Promise<AgentQuotaSummary | null>>();
  private readonly probeCodex: (codexBin: string, isolatedHomeDir: string) => Promise<{ account: unknown; rateLimits: unknown } | null>;
  private readonly probeAntigravity: (agyBin: string) => Promise<string | null>;

  constructor(private readonly deps: QuotaServiceDeps) {
    this.probeCodex = deps.probeCodex ?? probeCodexAppServer;
    this.probeAntigravity = deps.probeAntigravity ?? probeAntigravityUsageCli;
  }

  invalidate(agentId?: AgentId): void {
    if (!agentId) {
      this.cache.clear();
      return;
    }
    this.cache.delete(agentId);
  }

  getCached(agentId: AgentId): AgentQuotaSummary | null {
    const entry = this.cache.get(agentId);
    if (!entry) return null;
    return entry.summary;
  }

  async getQuota(input: AgentQuotaProbeInput, options: { force?: boolean | undefined } = {}): Promise<AgentQuotaSummary | null> {
    const { agentId } = input;
    const now = Date.now();

    if (!options.force) {
      const cached = this.cache.get(agentId);
      if (cached && cached.expiresAt > now) {
        return cached.summary;
      }
    }

    const pending = this.inFlight.get(agentId);
    if (pending) return pending;

    const task = this.fetchFreshQuota(input)
      .then((summary) => {
        if (summary) {
          this.cache.set(agentId, { summary, expiresAt: Date.now() + QUOTA_CACHE_TTL_MS });
        } else {
          this.cache.delete(agentId);
        }
        return summary;
      })
      .catch(() => null)
      .finally(() => {
        if (this.inFlight.get(agentId) === task) {
          this.inFlight.delete(agentId);
        }
      });

    this.inFlight.set(agentId, task);
    return task;
  }

  private async fetchFreshQuota(input: AgentQuotaProbeInput): Promise<AgentQuotaSummary | null> {
    const { agentId, runtime, auth } = input;
    const fetchedAt = new Date().toISOString();

    if (agentId === "builtin") {
      if (!input.getBuiltinStatus) return null;
      const status = await input.getBuiltinStatus().catch(() => null);
      return status ? buildBuiltinQuotaSummary(status, fetchedAt) : null;
    }

    if (!runtime.installed) {
      return null;
    }

    if (auth.hasApiKey && (auth.method === "api-key" || auth.state === "authenticated")) {
      const billingNote =
        agentId === "codex"
          ? "Pay-as-you-go · OpenAI API billing"
          : agentId === "claude"
            ? "Pay-as-you-go · Anthropic API billing"
            : "Pay-as-you-go · Google AI Studio";
      return {
        agentId,
        planLabel: agentId === "antigravity" ? "Gemini API key" : "API key",
        items: [],
        fetchedAt,
        note: billingNote
      };
    }

    if (auth.state === "unauthenticated" || auth.state === "expired") {
      return null;
    }

    if (agentId === "codex") {
      if (!runtime.executablePath) return null;
      const codexBin =
        this.deps.runtimeManager.resolveNativeCodexBinary(runtime.executablePath) ??
        (!/\.(?:c|m)?js$/i.test(runtime.executablePath) ? runtime.executablePath : null);
      if (!codexBin) return null;

      const isolatedHomeDir = await this.deps.runtimeManager.ensureIsolatedHomeDir("codex");
      const probed = await this.probeCodex(codexBin, isolatedHomeDir);
      if (!probed) return null;
      return parseCodexRateLimitsPayload(probed.account, probed.rateLimits, { fetchedAt });
    }

    if (agentId === "antigravity") {
      if (!runtime.executablePath) return null;
      const raw = await this.probeAntigravity(runtime.executablePath);
      if (!raw) return null;
      return parseAntigravityUsagePayload(raw, {
        fetchedAt,
        ...(auth.planLabel ? { planLabel: auth.planLabel } : {})
      });
    }

    if (agentId === "claude") {
      if (auth.state !== "authenticated") return null;
      return {
        agentId: "claude",
        planLabel: auth.planLabel ?? "Claude subscription",
        ...(auth.accountLabel ? { accountLabel: auth.accountLabel } : {}),
        items: [],
        fetchedAt,
        note: "Usage limits are managed in your Claude account."
      };
    }

    return null;
  }
}
