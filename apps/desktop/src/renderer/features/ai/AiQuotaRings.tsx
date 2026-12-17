import { useId, useState } from "react";
import type { AiAgentId, AiAgentQuotaSummary, AiAgentSummary, AiServiceStatus } from "@easy-latex/shared-types";
import antigravity from "@lobehub/icons-static-svg/icons/antigravity-color.svg";
import claude from "@lobehub/icons-static-svg/icons/claude-color.svg";
import codex from "@lobehub/icons-static-svg/icons/codex-color.svg";
import builtin from "../../assets/easy-latex-logo.svg";
import { deriveBuiltinFallbackQuota, formatResetCountdown, getQuotaTone, getQuotaWindows } from "./aiQuotaPresentation";

const logos = { builtin, codex, claude, antigravity };

// Both arcs fill from left to right, with a gap on either side of the logo.
const paths = {
  hourly: "M5.28 7 A14 14 0 0 1 26.72 7",
  weekly: "M2.21 13.57 A14 14 0 1 0 29.79 13.57",
  full: "M16 2 A14 14 0 1 1 16 30 A14 14 0 1 1 16 2"
};

function QuotaArc({ window, percent }: { window: keyof typeof paths; percent: number | null }) {
  const tone = percent === null ? "unknown" : getQuotaTone(percent);
  return (
    <g className={`ai-quota-window is-${tone}`} data-window={window}>
      <path className="ai-quota-track" d={paths[window]} />
      {percent !== null && percent > 0 && (
        <path className="ai-quota-arc" d={paths[window]} pathLength="100" strokeDasharray="100" strokeDashoffset={100 - percent} />
      )}
    </g>
  );
}

interface Props {
  agents: AiAgentSummary[];
  quotas: Partial<Record<AiAgentId, AiAgentQuotaSummary>>;
  status: AiServiceStatus;
  loading: boolean;
  streaming: boolean;
  onOpenSettings(): void;
}

function unavailableReason(agent: AiAgentSummary, quota: AiAgentQuotaSummary | undefined, loading: boolean) {
  if (quota?.note) return quota.note;
  if (agent.id !== "builtin") {
    if (agent.auth.state === "unauthenticated") return "Not signed in";
    if (agent.auth.state === "expired") return "Session expired";
  }
  return loading ? "Checking quota…" : "Quota unavailable";
}

export function AiQuotaRings({ agents, quotas, status, loading, streaming, onOpenSettings }: Props) {
  const [preview, setPreview] = useState<AiAgentId | null>(null);
  const tooltipId = useId();
  const installed = agents.filter(agent => agent.runtime.installed);
  if (!installed.length) return null;

  return (
    <div className="ai-quota-rings" role="group" aria-label="Remaining AI quota">
      {installed.map(agent => {
        const quota = quotas[agent.id] ?? (agent.id === "builtin" ? deriveBuiltinFallbackQuota(status) : undefined);
        const { limits, hourly, weekly, other } = getQuotaWindows(quota);
        const split = hourly !== null || weekly !== null || (!limits.length && agent.id !== "builtin");
        const summary = limits.length
          ? limits.map(item => `${item.group ?? ""} ${item.label} ${item.remainingPercent}% left`.trim()).join(", ")
          : unavailableReason(agent, quota, loading);
        return (
          <button
            key={agent.id}
            type="button"
            className={`ai-quota-ring${limits.length ? "" : " is-unknown"}`}
            data-agent={agent.id}
            aria-label={`${agent.name} quota, ${summary}`}
            aria-describedby={preview === agent.id ? tooltipId : undefined}
            aria-haspopup="dialog"
            aria-disabled={streaming}
            onMouseEnter={() => setPreview(agent.id)}
            onMouseLeave={() => setPreview(null)}
            onFocus={() => setPreview(agent.id)}
            onBlur={() => setPreview(null)}
            onKeyDown={event => {
              if (event.key === "Escape" && preview) {
                event.stopPropagation();
                setPreview(null);
              }
            }}
            onClick={() => {
              if (streaming) return;
              setPreview(null);
              onOpenSettings();
            }}
          >
            <svg viewBox="0 0 32 32" aria-hidden="true">
              {split ? (
                <>
                  <QuotaArc window="hourly" percent={hourly} />
                  <QuotaArc window="weekly" percent={weekly} />
                </>
              ) : <QuotaArc window="full" percent={other} />}
            </svg>
            <img src={logos[agent.id]} alt="" draggable={false} />
            {preview === agent.id ? (
              <span className="ai-quota-tooltip" id={tooltipId} role="tooltip">
                <strong>{agent.name}</strong>
                {!limits.length ? <span>{summary}</span> : null}
                {limits.map(item => (
                  <span key={item.id} className="ai-quota-tooltip-limit">
                    <span>{[item.group, item.label].filter(Boolean).join(" · ")}</span>
                    <span className={`ai-quota-value is-${getQuotaTone(item.remainingPercent)}`}>
                      {item.remainingPercent}% left
                    </span>
                    {item.remaining !== undefined && item.limit !== undefined ? (
                      <small>{item.remaining} / {item.limit} left</small>
                    ) : null}
                    {item.resetsAt ? <small>{formatResetCountdown(item.resetsAt)}</small> : null}
                  </span>
                ))}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
