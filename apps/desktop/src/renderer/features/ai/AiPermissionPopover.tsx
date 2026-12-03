import { Check, ChevronDown, Eye, ShieldAlert, ShieldCheck } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { AiPermissionMode } from "@easy-latex/shared-types";

const permissionModes = {
  ask: { label: "Read-only", description: "Inspect files and answer questions.", icon: Eye },
  agent: { label: "Agent", description: "Allow edits within the workspace.", icon: ShieldCheck },
  "full-access": { label: "Full Access", description: "Run commands without per-step confirmation.", icon: ShieldAlert }
} satisfies Record<AiPermissionMode, { label: string; description: string; icon: typeof Eye }>;

interface Props {
  mode: AiPermissionMode;
  supportsFullAccess: boolean;
  disabled: boolean;
  onSelect(mode: AiPermissionMode, fullAccessAcknowledged?: boolean): void;
}

export function AiPermissionPopover({ mode, supportsFullAccess, disabled, onSelect }: Props) {
  const [view, setView] = useState<"closed" | "options" | "confirm">("closed");
  const open = view !== "closed";
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const popupId = useId();
  const current = permissionModes[mode];
  const Icon = current.icon;

  useEffect(() => {
    if (disabled) setView("closed");
  }, [disabled]);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchor.current?.contains(event.target)) setView("closed");
    };
    window.addEventListener("pointerdown", dismissOutside, true);
    return () => window.removeEventListener("pointerdown", dismissOutside, true);
  }, [open]);

  useEffect(() => {
    if (view === "options") popup.current?.focus({ preventScroll: true });
    if (view === "confirm") backButton.current?.focus({ preventScroll: true });
  }, [view]);

  const closeAndFocus = () => {
    setView("closed");
    trigger.current?.focus();
  };

  return (
    <div
      ref={anchor}
      className="ai-popover-anchor ai-popover-anchor-permission"
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setView("closed");
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={`ai-pill-trigger${mode === "full-access" ? " ai-pill-trigger-warn" : ""}`}
        aria-label={`Permissions: ${current.label}`}
        aria-haspopup="dialog"
        aria-controls={open ? popupId : undefined}
        aria-expanded={open}
        title={`Permissions: ${current.label}`}
        disabled={disabled}
        onClick={() => setView(open ? "closed" : "options")}
      >
        <Icon aria-hidden="true" />
        <span>{current.label}</span>
        <ChevronDown className="ai-pill-chevron" aria-hidden="true" />
      </button>

      {open ? (
        <div
          ref={popup}
          id={popupId}
          role="dialog"
          aria-label={view === "confirm" ? "Confirm Full Access" : "AI permissions"}
          tabIndex={-1}
          className="ai-floating-popover ai-floating-popover-narrow ai-permission-popover"
          onKeyDown={event => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            if (view === "confirm") setView("options");
            else closeAndFocus();
          }}
        >
          {view === "confirm" ? (
            <div className="ai-popover-section ai-permission-confirm">
              <div className="ai-popover-section-head">Full Access</div>
              <p>Full Access allows the agent to run commands without asking for confirmation at each step.</p>
              <div className="ai-permission-confirm-actions">
                <button ref={backButton} type="button" className="button button-secondary" onClick={() => setView("options")}>Back</button>
                <button
                  type="button"
                  className="button button-danger"
                  disabled={!supportsFullAccess || disabled}
                  onClick={() => {
                    closeAndFocus();
                    onSelect("full-access", true);
                  }}
                >
                  Enable Full Access
                </button>
              </div>
            </div>
          ) : (
            <div className="ai-popover-section">
              <div className="ai-popover-section-head">Permissions</div>
              <div className="ai-popover-list" role="radiogroup" aria-label="Permission mode">
                {Object.entries(permissionModes).map(([key, option]) => {
                  const nextMode = key as AiPermissionMode;
                  const selected = mode === nextMode;
                  const unsupported = nextMode === "full-access" && !supportsFullAccess;
                  return (
                    <button
                      key={nextMode}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className="ai-popover-item"
                      disabled={unsupported}
                      onClick={() => {
                        if (nextMode === "full-access" && !selected) setView("confirm");
                        else {
                          closeAndFocus();
                          if (!selected) onSelect(nextMode);
                        }
                      }}
                    >
                      <span className="ai-popover-item-icon"><option.icon aria-hidden="true" /></span>
                      <span className="ai-popover-item-text">
                        <span className="ai-popover-item-title">{option.label}</span>
                        <span className="ai-popover-item-desc">{unsupported ? "Unsupported by this agent" : option.description}</span>
                      </span>
                      {selected ? <Check className="ai-popover-item-check" aria-hidden="true" /> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
