import { Check, ChevronDown, ChevronRight, Settings } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type {
  AiAgentId,
  AiAgentModelDiscovery,
  AiAgentModelOption,
  AiAgentSummary
} from "@easy-latex/shared-types";
import { canDiscoverAgentModels } from "./aiAgentAvailability";

interface Props {
  agents: AiAgentSummary[];
  activeAgentId?: AiAgentId | undefined;
  modelDiscoveries?: Partial<Record<AiAgentId, AiAgentModelDiscovery>> | undefined;
  loading?: boolean | undefined;
  selecting?: boolean | undefined;
  disabled?: boolean | undefined;
  onSelectModel?: ((agentId: AiAgentId, modelId: string, thinkingLevel?: string) => void) | undefined;
  onSetConfigOption?: ((agentId: AiAgentId, configId: string, value: string | boolean) => void) | undefined;
  onManageAgents?: (() => void) | undefined;
  onOpen?: (() => void) | undefined;
}

const agentModelFamilies = {
  codex: "ChatGPT",
  claude: "Claude",
  antigravity: "Gemini"
};

const modelFamilies = new Map([
  ["chatgpt", agentModelFamilies.codex],
  ["gpt", agentModelFamilies.codex],
  ["claude", agentModelFamilies.claude],
  ["gemini", agentModelFamilies.antigravity]
]);

function getModelDisplayName(agentId: AiAgentId, model: AiAgentModelOption): string {
  if (agentId === "builtin" || /^(?:ChatGPT|GPT|Claude|Gemini)\b/i.test(model.name)) return model.name;

  const familyId = model.id.match(/(?:^|\/)(chatgpt|gpt|claude|gemini)(?=$|[-_./])/i)?.[1]?.toLowerCase();
  const family = modelFamilies.get(familyId ?? "") ?? agentModelFamilies[agentId];
  return `${family} ${model.name}`;
}

interface ModelDetails {
  key: string;
  row: HTMLDivElement;
  openedByClick: boolean;
}

function positionModelDetails(panel: HTMLDivElement, menu: HTMLDivElement, row: HTMLDivElement): void {
  const margin = 8;
  const { width, height } = panel.getBoundingClientRect();
  const menuBounds = menu.getBoundingClientRect();
  const rowBounds = row.getBoundingClientRect();
  const fitsRight = menuBounds.right + width + margin <= window.innerWidth;
  const fitsLeft = menuBounds.left - width >= margin;
  const left = fitsRight ? menuBounds.right : fitsLeft ? menuBounds.left - width : rowBounds.left;
  const top = fitsRight || fitsLeft ? rowBounds.top : rowBounds.bottom;
  panel.style.left = `${Math.max(margin, Math.min(left, window.innerWidth - width - margin))}px`;
  panel.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - height - margin))}px`;
}

export function AiAgentModelPopover({
  agents,
  activeAgentId,
  modelDiscoveries,
  loading = false,
  selecting = false,
  disabled = false,
  onSelectModel,
  onSetConfigOption,
  onManageAgents,
  onOpen
}: Props) {
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState<ModelDetails | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const detailsTriggerRef = useRef<HTMLButtonElement>(null);
  const detailsPanelRef = useRef<HTMLDivElement>(null);
  const detailsCloseTimer = useRef<number | undefined>(undefined);
  const popoverId = useId();
  const detailsPanelId = useId();

  const currentAgent = agents.find(agent => agent.id === activeAgentId) ?? agents[0];
  const discovery = currentAgent && canDiscoverAgentModels(currentAgent) ? modelDiscoveries?.[currentAgent.id] : undefined;
  const currentModel = discovery?.models.find(model => model.id === discovery.currentModelId)
    ?? discovery?.models.find(model => model.isCurrent)
    ?? discovery?.models[0];
  const discoveredThinking = discovery?.thinkingLevels ?? [];
  const currentThinkingLevel = discovery?.currentThinkingLevel ?? discoveredThinking[0]?.value;
  const currentThinking = discoveredThinking.find(level => level.value === currentThinkingLevel);
  const modelRows = agents.filter(canDiscoverAgentModels).flatMap(agent => {
    const catalog = modelDiscoveries?.[agent.id];
    if (!catalog?.supported) return [];
    const thinkingLevel = catalog.currentThinkingLevel ?? catalog.thinkingLevels[0]?.value;
    const thinkingName = catalog.thinkingLevels.find(level => level.value === thinkingLevel)?.name;
    const options = catalog.configOptions.filter(option =>
      option.category !== "model"
      && option.category !== "thought_level"
      && option.category !== "mode"
      && option.category !== "collaboration_mode"
      && (
        option.type !== "select"
        || (
          option.id.toLowerCase() !== "model"
          && option.id.toLowerCase() !== "mode"
          && option.id.toLowerCase() !== "collaboration_mode"
          && !/think|reason|effort/i.test(option.id)
        )
      )
    );
    return catalog.models.map(model => ({
      key: `${agent.id}:${model.id}`,
      agent,
      model,
      name: getModelDisplayName(agent.id, model),
      thinkingLevel,
      thinkingName,
      thinkingLevels: catalog.thinkingLevels,
      options
    }));
  });
  const preview = open ? modelRows.find(row => row.key === details?.key) : undefined;
  const detailsOpen = Boolean(preview && (preview.thinkingLevels.length || preview.options.length && onSetConfigOption));
  const modelNameCounts = new Map<string, number>();
  for (const { name } of modelRows) {
    modelNameCounts.set(name, (modelNameCounts.get(name) ?? 0) + 1);
  }

  const closePopover = useCallback(() => {
    window.clearTimeout(detailsCloseTimer.current);
    setDetails(null);
    setOpen(false);
  }, []);

  useEffect(() => {
    if (disabled && open) closePopover();
  }, [closePopover, disabled, open]);

  useEffect(() => () => window.clearTimeout(detailsCloseTimer.current), []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchorRef.current?.contains(event.target) && !detailsPanelRef.current?.contains(event.target)) {
        closePopover();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [closePopover, open]);

  useEffect(() => {
    if (!open) return;
    popoverRef.current?.focus({ preventScroll: true });
  }, [open]);

  useLayoutEffect(() => {
    const panel = detailsPanelRef.current;
    const menu = popoverRef.current;
    if (!detailsOpen || !details || !panel || !menu) return;

    const position = () => positionModelDetails(panel, menu, details.row);
    position();
    if (details.openedByClick) panel.focus({ preventScroll: true });

    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(position);
    observer?.observe(panel);
    observer?.observe(menu);
    menu.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      observer?.disconnect();
      menu.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [details, detailsOpen]);

  const closeAndFocusTrigger = () => {
    closePopover();
    triggerRef.current?.focus();
  };

  const closeDetails = (restoreFocus: boolean) => {
    window.clearTimeout(detailsCloseTimer.current);
    if (restoreFocus) detailsTriggerRef.current?.focus({ preventScroll: true });
    setDetails(null);
  };

  const showDetails = (key: string, row: HTMLDivElement, openedByClick: boolean) => {
    window.clearTimeout(detailsCloseTimer.current);
    setDetails({ key, row, openedByClick });
  };

  const scheduleDetailsClose = () => {
    window.clearTimeout(detailsCloseTimer.current);
    detailsCloseTimer.current = window.setTimeout(() => {
      if (!detailsPanelRef.current?.contains(document.activeElement)) {
        setDetails(current => current?.openedByClick ? current : null);
      }
    }, 160);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (detailsOpen) closeDetails(Boolean(detailsPanelRef.current?.contains(document.activeElement)));
      else closeAndFocusTrigger();
    }
  };

  if (!currentAgent) return null;

  const warnAboutAuth = currentAgent.runtime.installed && !canDiscoverAgentModels(currentAgent);
  const currentModelName = currentModel ? getModelDisplayName(currentAgent.id, currentModel) : undefined;

  return (
    <div
      ref={anchorRef}
      className="ai-popover-anchor ai-popover-anchor-agent"
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && !detailsPanelRef.current?.contains(event.relatedTarget)) {
          closePopover();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`ai-pill-trigger${warnAboutAuth ? " ai-pill-trigger-warn" : ""}`}
        aria-label="AI Agent and Model"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        disabled={disabled}
        title={[
          currentAgent.name,
          currentModelName,
          currentThinking?.name ? `Reasoning: ${currentThinking.name}` : undefined
        ].filter(Boolean).join(" · ")}
        onClick={() => {
          if (open) closePopover();
          else {
            onOpen?.();
            setOpen(true);
          }
        }}
      >
        <span className="ai-pill-label">
          {currentModelName ?? "Choose model"}
          {currentModel && currentThinking ? (
            <span className="ai-trigger-secondary"> · {currentThinking.name}</span>
          ) : null}
        </span>
        <ChevronDown className="ai-pill-chevron" aria-hidden="true" />
      </button>

      {open ? (
        <div
          ref={popoverRef}
          id={popoverId}
          role="dialog"
          aria-label="Agent and model selector"
          aria-owns={detailsOpen ? detailsPanelId : undefined}
          tabIndex={-1}
          className="ai-floating-popover ai-floating-popover-agent"
          onKeyDown={handleKeyDown}
        >
          <div className="ai-popover-section">
            <div className="ai-popover-section-head">
              <span>Model</span>
            </div>
            {modelRows.length > 0 && onSelectModel ? (
              <div className="ai-popover-list" role="radiogroup" aria-label="AI Model">
                {modelRows.map(({ key, agent, model, name, thinkingLevel, thinkingName, thinkingLevels, options }) => {
                  const selected = agent.id === currentAgent.id && model.id === currentModel?.id;
                  const expanded = detailsOpen && details?.key === key;
                  const hasDetails = Boolean(thinkingLevels.length || options.length && onSetConfigOption);
                  return (
                    <div
                      key={key}
                      className="ai-model-option"
                      onPointerEnter={event => {
                        if (event.pointerType === "touch") return;
                        if (expanded) window.clearTimeout(detailsCloseTimer.current);
                        else if (thinkingLevels.length > 0) showDetails(key, event.currentTarget, false);
                        else closeDetails(false);
                      }}
                      onPointerLeave={scheduleDetailsClose}
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className="ai-popover-item"
                        disabled={selecting}
                        title={model.description ? `${agent.name} · ${model.description}` : agent.name}
                        onClick={() => {
                          onSelectModel(agent.id, model.id, thinkingLevel);
                          closeAndFocusTrigger();
                        }}
                      >
                        <span className="ai-popover-item-text">
                          <span className="ai-popover-item-title">{name}</span>
                          {(modelNameCounts.get(name) ?? 0) > 1 ? (
                            <span className="ai-popover-item-desc">{agent.name}</span>
                          ) : null}
                        </span>
                        {selected ? <Check className="ai-popover-item-check" aria-hidden="true" /> : null}
                      </button>
                      {hasDetails ? (
                        <button
                          ref={expanded ? detailsTriggerRef : undefined}
                          type="button"
                          className="ai-effort-trigger"
                          aria-label={`Options for ${name}`}
                          aria-expanded={expanded}
                          aria-controls={expanded ? detailsPanelId : undefined}
                          disabled={selecting}
                          onClick={event => {
                            const row = event.currentTarget.parentElement;
                            if (!(row instanceof HTMLDivElement)) return;
                            if (expanded && details?.openedByClick) closeDetails(true);
                            else showDetails(key, row, true);
                          }}
                        >
                          {thinkingName ? <span>{thinkingName}</span> : null}
                          <ChevronRight aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
            {loading || modelRows.length === 0 ? (
              <p className="ai-popover-empty" role="status">
                {loading ? "Loading models…" : "No models available."}
              </p>
            ) : null}
          </div>

          {onManageAgents ? (
            <div className="ai-popover-section">
              <button
                type="button"
                className="ai-popover-item ai-popover-manage"
                onClick={() => {
                  closeAndFocusTrigger();
                  onManageAgents();
                }}
              >
                <Settings aria-hidden="true" />
                <span className="ai-popover-item-text">Manage agents</span>
                <ChevronRight aria-hidden="true" />
              </button>
            </div>
          ) : null}
          {detailsOpen && preview && onSelectModel ? createPortal(
            <div
              ref={detailsPanelRef}
              id={detailsPanelId}
              role="group"
              aria-label={`Options for ${preview.name}`}
              tabIndex={-1}
              className="ai-model-details-popover"
              onPointerEnter={() => window.clearTimeout(detailsCloseTimer.current)}
              onPointerLeave={scheduleDetailsClose}
            >
              {preview.thinkingLevels.length ? (
                <div className="ai-popover-section" role="group" aria-label="Thinking effort">
                  <div className="ai-popover-section-head">Thinking effort</div>
                  <div className="ai-popover-list">
                    {preview.thinkingLevels.map(level => {
                      const active = level.value === preview.thinkingLevel;
                      return (
                        <button
                          key={level.value}
                          type="button"
                          className="ai-popover-item"
                          aria-pressed={active}
                          disabled={selecting}
                          title={level.description ?? level.name}
                          onClick={() => {
                            onSelectModel(preview.agent.id, preview.model.id, level.value);
                            closeDetails(true);
                          }}
                        >
                          <span className="ai-popover-item-text">{level.name}</span>
                          {active ? <Check className="ai-popover-item-check" aria-hidden="true" /> : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
              {preview.options.length && onSetConfigOption ? (
                <div className="ai-popover-section" role="group" aria-label="Options">
                  <div className="ai-popover-section-head">Options</div>
                  {preview.options.map(option => (
                    <label key={option.id} className="ai-config-option-row" title={option.description}>
                      <span>{option.name}</span>
                      {option.type === "boolean" ? (
                        <input
                          type="checkbox"
                          checked={Boolean(option.currentValue)}
                          disabled={selecting}
                          onChange={event => onSetConfigOption(preview.agent.id, option.id, event.target.checked)}
                        />
                      ) : (
                        <select
                          className="ai-config-option-select"
                          value={String(option.currentValue)}
                          disabled={selecting}
                          onChange={event => onSetConfigOption(preview.agent.id, option.id, event.target.value)}
                        >
                          {(option.options ?? []).map(choice => (
                            <option key={choice.value} value={choice.value}>
                              {choice.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </label>
                  ))}
                </div>
              ) : null}
            </div>,
            document.body
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
