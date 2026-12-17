import type { AiAgentQuotaItem, AiAgentQuotaSummary, AiServiceStatus } from "@easy-latex/shared-types";

export function deriveBuiltinFallbackQuota(serviceStatus?: AiServiceStatus): AiAgentQuotaSummary | undefined {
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

export function formatResetCountdown(iso?: string): string | null {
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

export function getQuotaTone(percent: number): "ok" | "warn" | "danger" {
  if (percent <= 10) return "danger";
  if (percent <= 30) return "warn";
  return "ok";
}

type MeasuredLimit = AiAgentQuotaItem & { remainingPercent: number };

export function getQuotaWindows(quota?: AiAgentQuotaSummary) {
  const limits = quota?.items.filter((item): item is MeasuredLimit => Number.isFinite(item.remainingPercent)) ?? [];
  // Providers can report several model groups. Compare only limits in the same window.
  const hourly = limits.filter(item => /-hour limit$/i.test(item.label));
  const weekly = limits.filter(item => item.label === "Weekly limit");
  const other = limits.filter(item => !hourly.includes(item) && !weekly.includes(item));
  const lowest = (items: MeasuredLimit[]) =>
    items.length ? Math.min(...items.map(item => item.remainingPercent)) : null;

  return {
    limits: [...hourly, ...weekly, ...other],
    hourly: lowest(hourly),
    weekly: lowest(weekly),
    other: lowest(other)
  };
}
