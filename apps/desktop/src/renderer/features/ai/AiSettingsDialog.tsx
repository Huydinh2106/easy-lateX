import {
  AlertTriangle,
  Check,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  Trash2
} from "lucide-react";
import { useEffect, useState } from "react";
import type {
  AiAgentId,
  AiAgentQuotaItem,
  AiAgentQuotaSummary,
  AiAgentSummary,
  AiServiceStatus
} from "@easy-latex/shared-types";
import { Dialog } from "../../components/Dialog";

interface Props {
  agents?: AiAgentSummary[] | undefined;
  serviceStatus?: AiServiceStatus | undefined;
  quotas?: Partial<Record<AiAgentId, AiAgentQuotaSummary>> | undefined;
  quotasLoading?: boolean | undefined;
  installingAgentId?: AiAgentId | null | undefined;
  authenticatingAgentId?: AiAgentId | null | undefined;
  externalError?: string | null | undefined;
  onRefreshQuotas?: ((force: boolean) => void) | undefined;
  onInstallRuntime?: ((agentId: AiAgentId) => Promise<void>) | undefined;
  onLoginAgent?: ((agentId: AiAgentId, methodId?: string) => Promise<void>) | undefined;
  onSetAgentApiKey?: ((agentId: AiAgentId, apiKey: string | null) => Promise<void>) | undefined;
  onLogoutAgent?: ((agentId: AiAgentId) => Promise<void>) | undefined;
  onClose(): void;
}

function formatVersionBadge(agent: AiAgentSummary): string | null {
  const version = agent.runtime.detectedVersion ?? agent.pinnedVersion;
  const cleanVersion = version
    ? version.startsWith("v") || !/^\d/.test(version)
      ? version
      : `v${version}`
    : null;
  if (!agent.runtime.installed) {
    return cleanVersion ? `${cleanVersion} · Not installed` : "Not installed";
  }
  const sourceLabel =
    agent.id === "builtin"
      ? "Built-in"
      : agent.runtime.source === "bundled" || agent.runtime.bundled
        ? "Bundled"
        : agent.runtime.source === "managed"
          ? "Managed"
          : agent.runtime.source === "system"
            ? "System CLI"
            : null;
  return [cleanVersion, sourceLabel].filter(Boolean).join(" · ") || null;
}

function deriveBuiltinFallbackQuota(serviceStatus?: AiServiceStatus): AiAgentQuotaSummary | undefined {
  if (!serviceStatus) return undefined;
  const isBuiltinContext =
    serviceStatus.activeAgentId === undefined ||
    serviceStatus.activeAgentId === "builtin" ||
    typeof serviceStatus.dailyLimit === "number";
  if (!isBuiltinContext) return undefined;

  const planLabel =
    serviceStatus.tier === "account"
      ? "Account"
      : serviceStatus.tier === "guest"
        ? "Guest"
        : "Unavailable";

  const items: AiAgentQuotaItem[] = [];
  if (typeof serviceStatus.dailyLimit === "number" && serviceStatus.dailyLimit > 0) {
    const remaining =
      typeof serviceStatus.remainingDaily === "number"
        ? Math.max(0, serviceStatus.remainingDaily)
        : Math.max(0, serviceStatus.dailyLimit - (serviceStatus.dailyUsed ?? 0));
    const used =
      typeof serviceStatus.dailyUsed === "number"
        ? Math.max(0, serviceStatus.dailyUsed)
        : Math.max(0, serviceStatus.dailyLimit - remaining);
    items.push({
      id: "daily-requests",
      label: "Daily requests",
      used,
      limit: serviceStatus.dailyLimit,
      remaining,
      remainingPercent: Math.max(0, Math.min(100, Math.round((remaining / serviceStatus.dailyLimit) * 100)))
    });
  }

  const note = !serviceStatus.available
    ? serviceStatus.message ?? "Free Gateway unreachable"
    : items[0]?.remaining === 0 && serviceStatus.tier === "guest"
      ? "Daily guest limit reached. Sign in for more daily requests."
      : undefined;

  if (items.length === 0 && !note && serviceStatus.tier === "unavailable") return undefined;

  return {
    agentId: "builtin",
    planLabel,
    items,
    fetchedAt: "",
    ...(note ? { note } : {})
  };
}

function formatResetCountdown(iso?: string): string | null {
  if (!iso) return null;
  const targetMs = Date.parse(iso);
  if (!Number.isFinite(targetMs)) return null;
  const diffMs = targetMs - Date.now();
  if (diffMs <= 60_000) return "Resets soon";

  const totalMins = Math.round(diffMs / 60_000);
  if (totalMins < 60) {
    return `Resets in ${String(totalMins)}m`;
  }
  const totalHours = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  if (totalHours < 24) {
    return remMins > 0 ? `Resets in ${String(totalHours)}h ${String(remMins)}m` : `Resets in ${String(totalHours)}h`;
  }

  const formattedDate = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric"
  }).format(new Date(targetMs));
  return `Resets ${formattedDate}`;
}

function getQuotaBarTone(percent: number): "ok" | "warn" | "danger" {
  if (percent <= 10) return "danger";
  if (percent <= 30) return "warn";
  return "ok";
}

function groupQuotaItems(items: AiAgentQuotaItem[]): Array<{ group?: string | undefined; items: AiAgentQuotaItem[] }> {
  const groups: Array<{ group?: string | undefined; items: AiAgentQuotaItem[] }> = [];
  for (const item of items) {
    const existing = groups.find(entry => entry.group === item.group);
    if (existing) {
      existing.items.push(item);
    } else {
      groups.push({ ...(item.group ? { group: item.group } : {}), items: [item] });
    }
  }
  return groups;
}

function getProviderStatus(
  agent: AiAgentSummary,
  quota: AiAgentQuotaSummary | undefined,
  isInstalling: boolean,
  serviceStatus?: AiServiceStatus
): { text: string; tone: "ok" | "warn" | "neutral" } {
  if (agent.id === "builtin") {
    const isOffline =
      quota?.planLabel === "Unavailable" ||
      (serviceStatus &&
        (serviceStatus.activeAgentId === undefined || serviceStatus.activeAgentId === "builtin") &&
        !serviceStatus.available);
    if (isOffline) {
      return { text: "Offline", tone: "warn" };
    }
    const providerHint =
      serviceStatus &&
      (serviceStatus.activeAgentId === undefined || serviceStatus.activeAgentId === "builtin") &&
      serviceStatus.configuredProviders.length > 0
        ? serviceStatus.configuredProviders.join(", ")
        : null;
    return {
      text: providerHint ? `Free Gateway · ${providerHint}` : "Free Gateway",
      tone: "ok"
    };
  }

  if (isInstalling || agent.runtime.state === "installing") {
    return { text: "Installing…", tone: "neutral" };
  }
  if (!agent.runtime.installed) {
    return { text: "Not installed", tone: "neutral" };
  }

  const accountLabel = agent.auth.accountLabel ?? quota?.accountLabel;
  const effectiveAuthenticated =
    agent.auth.state === "authenticated" || Boolean(quota && quota.items.length > 0);

  if (effectiveAuthenticated) {
    if (agent.auth.hasApiKey && agent.auth.method === "api-key") {
      return { text: "API key", tone: "ok" };
    }
    if (accountLabel) {
      return { text: accountLabel, tone: "ok" };
    }
    if (agent.auth.hasApiKey) {
      return { text: "API key", tone: "ok" };
    }
    return { text: "Signed in", tone: "ok" };
  }
  if (agent.auth.state === "expired") {
    return { text: "Session expired", tone: "warn" };
  }
  if (agent.auth.state === "error") {
    return { text: "Sign-in error", tone: "warn" };
  }
  if (agent.auth.state === "unauthenticated") {
    return { text: "Not signed in", tone: "warn" };
  }
  return { text: "Ready to sign in", tone: "neutral" };
}

export function AiSettingsDialog({
  agents = [],
  serviceStatus,
  quotas = {},
  quotasLoading = false,
  installingAgentId = null,
  authenticatingAgentId = null,
  externalError = null,
  onRefreshQuotas,
  onInstallRuntime,
  onLoginAgent,
  onSetAgentApiKey,
  onLogoutAgent,
  onClose
}: Props) {
  const [expandedKeyAgentId, setExpandedKeyAgentId] = useState<AiAgentId | null>(null);
  const [keyDrafts, setKeyDrafts] = useState<Partial<Record<AiAgentId, string>>>({});
  const [showKeyText, setShowKeyText] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2400);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  return (
    <Dialog title="AI Settings" onClose={onClose}>
      <div className="ai-settings-minimal">
        {agents.length > 0 ? (
          <>
            <div className="ai-settings-toolbar">
              <span className="ai-settings-toolbar-label">Providers &amp; Quota</span>
              {onRefreshQuotas ? (
                <button
                  type="button"
                  className="ai-settings-refresh-btn"
                  disabled={quotasLoading}
                  aria-label="Refresh quota and status"
                  onClick={() => onRefreshQuotas(true)}
                >
                  <RefreshCw className={quotasLoading ? "spin" : undefined} aria-hidden="true" />
                  <span>{quotasLoading ? "Refreshing…" : "Refresh"}</span>
                </button>
              ) : null}
            </div>

            <div className="ai-provider-list" role="list" aria-label="AI providers">
              {agents.map(agent => {
                const isBuiltin = agent.id === "builtin";
                const isInstalling = installingAgentId === agent.id || agent.runtime.state === "installing";
                const isAuthenticating = authenticatingAgentId === agent.id;
                const quota =
                  quotas[agent.id] ?? (isBuiltin ? deriveBuiltinFallbackQuota(serviceStatus) : undefined);
                const isAuthenticated =
                  agent.auth.state === "authenticated" || (!isBuiltin && Boolean(quota && quota.items.length > 0));
                const status = getProviderStatus(agent, quota, isInstalling, serviceStatus);
                const versionBadge = formatVersionBadge(agent);
                const planLabel = isBuiltin
                  ? quota?.planLabel
                  : isAuthenticated
                    ? (agent.auth.planLabel ?? quota?.planLabel)
                    : undefined;
                const canInstall = !agent.runtime.installed && agent.runtime.installable && Boolean(onInstallRuntime);
                const canBrowserSignIn =
                  !isBuiltin && agent.runtime.installed && agent.capabilities.supportsBrowserAuth && Boolean(onLoginAgent);
                const canSignOut =
                  !isBuiltin && agent.runtime.installed && isAuthenticated && Boolean(onLogoutAgent);
                const canUseApiKey =
                  !isBuiltin && agent.runtime.installed && agent.capabilities.supportsApiKeyAuth && Boolean(onSetAgentApiKey);
                const keyOpen = canUseApiKey && expandedKeyAgentId === agent.id;
                const keyDraft = keyDrafts[agent.id] ?? "";
                const quotaGroups = quota ? groupQuotaItems(quota.items) : [];
                const showQuotaLoading =
                  !quota &&
                  quotasLoading &&
                  (isBuiltin || (agent.runtime.installed && agent.auth.state !== "unauthenticated"));
                const hasQuotaSection =
                  Boolean(quota && (quota.items.length > 0 || quota.note)) || showQuotaLoading;

                return (
                  <section key={agent.id} className="ai-provider-card" role="listitem" aria-label={agent.name}>
                    <div className="ai-provider-row">
                      <div className="ai-provider-info">
                        <div className="ai-provider-title-row">
                          <span className="ai-provider-name">{agent.name}</span>
                          {planLabel ? (
                            <span
                              className={`ai-provider-plan-badge${planLabel === "Unavailable" ? " is-warn" : ""}`}
                            >
                              {planLabel}
                            </span>
                          ) : null}
                        </div>
                        <div className="ai-provider-meta-row">
                          <span className={`ai-provider-status is-${status.tone}`}>
                            <span className="ai-provider-dot" aria-hidden="true" />
                            <span>{status.text}</span>
                          </span>
                          {versionBadge && agent.runtime.installed ? (
                            <span className="ai-provider-runtime-tag">{versionBadge}</span>
                          ) : null}
                        </div>
                      </div>

                      <div className="ai-provider-actions">
                        {isBuiltin ? (
                          <span className={`ai-agent-status-badge ${status.tone === "warn" ? "is-warn" : "is-ok"}`}>
                            {status.tone === "warn"
                              ? "Unavailable"
                              : agent.auth.accountLabel === "Free Gateway"
                                ? "Ready · Free"
                                : "Ready"}
                          </span>
                        ) : !agent.runtime.installed ? (
                          canInstall ? (
                            <button
                              type="button"
                              className="button button-primary ai-provider-btn"
                              disabled={isInstalling}
                              onClick={() => void onInstallRuntime?.(agent.id)}
                            >
                              {isInstalling ? (
                                <Loader2 className="spin" aria-hidden="true" />
                              ) : (
                                <Download aria-hidden="true" />
                              )}
                              <span>{isInstalling ? "Installing…" : "Install"}</span>
                            </button>
                          ) : (
                            <span className="ai-agent-status-badge">Not installed</span>
                          )
                        ) : (
                          <>
                            {canSignOut ? (
                              <button
                                type="button"
                                className="button button-secondary ai-provider-btn"
                                disabled={isAuthenticating}
                                onClick={() => void onLogoutAgent?.(agent.id)}
                              >
                                <LogOut aria-hidden="true" />
                                <span>Sign out</span>
                              </button>
                            ) : canBrowserSignIn ? (
                              <button
                                type="button"
                                className="button button-primary ai-provider-btn"
                                disabled={isAuthenticating}
                                onClick={() => void onLoginAgent?.(agent.id)}
                              >
                                {isAuthenticating ? (
                                  <Loader2 className="spin" aria-hidden="true" />
                                ) : (
                                  <LogIn aria-hidden="true" />
                                )}
                                <span>{isAuthenticating ? "Signing in…" : "Sign in"}</span>
                              </button>
                            ) : null}

                            {canUseApiKey ? (
                              <button
                                type="button"
                                className={`ai-provider-key-toggle${keyOpen ? " is-open" : ""}${agent.auth.hasApiKey ? " has-key" : ""}`}
                                aria-expanded={keyOpen}
                                aria-label={`${agent.name} API key`}
                                title="API key"
                                disabled={isAuthenticating}
                                onClick={() => {
                                  setShowKeyText(false);
                                  setExpandedKeyAgentId(prev => (prev === agent.id ? null : agent.id));
                                }}
                              >
                                <KeyRound aria-hidden="true" />
                                <span>API key</span>
                              </button>
                            ) : null}
                          </>
                        )}
                      </div>
                    </div>

                    {keyOpen ? (
                      <div className="ai-provider-key-drawer">
                        <div className="ai-agent-key-row">
                          <div className="ai-key-input-wrap">
                            <input
                              type={showKeyText ? "text" : "password"}
                              autoComplete="off"
                              className="ai-settings-input"
                              aria-label={`${agent.name} API Key`}
                              value={keyDraft}
                              disabled={isAuthenticating}
                              placeholder={agent.auth.hasApiKey ? "Enter new API key…" : "Paste API key…"}
                              onChange={event =>
                                setKeyDrafts(prev => ({ ...prev, [agent.id]: event.target.value }))
                              }
                            />
                            <button
                              type="button"
                              className="ai-key-visibility-btn"
                              aria-label={showKeyText ? "Hide API key" : "Show API key"}
                              onClick={() => setShowKeyText(prev => !prev)}
                            >
                              {showKeyText ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                            </button>
                          </div>
                          <button
                            type="button"
                            className="button button-secondary ai-provider-btn"
                            disabled={isAuthenticating || !keyDraft.trim()}
                            onClick={() => {
                              const value = keyDraft.trim();
                              if (!value || !onSetAgentApiKey) return;
                              setKeyDrafts(prev => ({ ...prev, [agent.id]: "" }));
                              void onSetAgentApiKey(agent.id, value).then(() => {
                                setExpandedKeyAgentId(null);
                                setFeedback("API key saved");
                              });
                            }}
                          >
                            <span>Save</span>
                          </button>
                          {agent.auth.hasApiKey ? (
                            <button
                              type="button"
                              className="ai-settings-link-danger"
                              disabled={isAuthenticating}
                              onClick={() =>
                                void onSetAgentApiKey?.(agent.id, null).then(() => {
                                  setExpandedKeyAgentId(null);
                                  setFeedback("API key removed");
                                })
                              }
                            >
                              <Trash2 aria-hidden="true" />
                              <span>Remove</span>
                            </button>
                          ) : null}
                        </div>
                        {!agent.auth.secureStorageAvailable ? (
                          <p className="ai-settings-warning">
                            <AlertTriangle aria-hidden="true" />
                            <span>Keychain unavailable — kept in session memory only.</span>
                          </p>
                        ) : null}
                      </div>
                    ) : null}

                    {hasQuotaSection ? (
                      <div className="ai-provider-quota-section">
                        {showQuotaLoading ? (
                          <div className="ai-quota-loading">
                            <Loader2 className="spin" aria-hidden="true" />
                            <span>Checking quota…</span>
                          </div>
                        ) : null}

                        {quotaGroups.map((groupBlock, groupIndex) => (
                          <div
                            key={groupBlock.group ?? `group-${String(groupIndex)}`}
                            className="ai-quota-group"
                          >
                            {groupBlock.group ? (
                              <span className="ai-quota-group-title">{groupBlock.group}</span>
                            ) : null}
                            <div
                              className={`ai-quota-grid${groupBlock.items.length === 1 ? " is-single" : ""}`}
                            >
                              {groupBlock.items.map(item => {
                                const hasPercent = typeof item.remainingPercent === "number";
                                const tone = hasPercent ? getQuotaBarTone(item.remainingPercent!) : "ok";
                                const valueLabel =
                                  item.valueText ??
                                  (typeof item.remaining === "number" && typeof item.limit === "number"
                                    ? `${String(item.remaining)} / ${String(item.limit)} left`
                                    : hasPercent
                                      ? `${String(item.remainingPercent)}% left`
                                      : "—");
                                const resetText =
                                  formatResetCountdown(item.resetsAt) ??
                                  (item.id === "daily-requests" ? "Resets daily" : null);

                                return (
                                  <div key={item.id} className="ai-quota-item">
                                    <div className="ai-quota-item-head">
                                      <span className="ai-quota-label">{item.label}</span>
                                      <span className={`ai-quota-value is-${tone}`}>{valueLabel}</span>
                                    </div>
                                    {hasPercent ? (
                                      <div
                                        className="ai-quota-bar"
                                        role="progressbar"
                                        aria-label={
                                          item.group ? `${item.group} ${item.label}` : item.label
                                        }
                                        aria-valuenow={item.remainingPercent}
                                        aria-valuemin={0}
                                        aria-valuemax={100}
                                      >
                                        <div
                                          className={`ai-quota-bar-fill is-${tone}`}
                                          style={{ width: `${String(item.remainingPercent)}%` }}
                                        />
                                      </div>
                                    ) : null}
                                    {resetText ? <span className="ai-quota-reset">{resetText}</span> : null}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ))}

                        {quota?.note ? <p className="ai-quota-note">{quota.note}</p> : null}
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>
          </>
        ) : (
          <p className="ai-provider-empty">No AI providers available.</p>
        )}

        {externalError ? (
          <div className="ai-inline-alert" role="alert">
            <AlertTriangle aria-hidden="true" />
            <span>{externalError}</span>
          </div>
        ) : null}

        {feedback ? (
          <div className="ai-provider-feedback" role="status">
            <Check aria-hidden="true" />
            <span>{feedback}</span>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
