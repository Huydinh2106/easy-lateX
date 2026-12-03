import { Check, ChevronDown, Square } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { CompileEvent } from "@easy-latex/shared-types";

export interface CompileControls {
  event: CompileEvent;
  hasRoot: boolean;
  autoCompile: boolean;
  onCompile(): void;
  onCancel(): void;
  onSetAutoCompile(enabled: boolean): void;
}

export function getCompileAction({ event, hasRoot, onCompile, onCancel }: CompileControls) {
  const cancelling = event.phase === "cancelling";
  const compiling = event.phase === "starting" || event.phase === "running" || cancelling;
  const label = compiling ? (cancelling ? "Cancelling…" : "Cancel") : "Recompile";
  return {
    compiling,
    label,
    disabled: compiling ? cancelling : !hasRoot,
    run: compiling ? onCancel : onCompile
  } as const;
}

export function PreviewCompileControls(props: CompileControls) {
  const action = getCompileAction(props);
  const [menuOpen, setMenuOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const groupLabelId = useId();

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const selected = containerRef.current?.querySelector<HTMLButtonElement>(
      '.pdf-compile-menu [role="menuitemradio"][aria-checked="true"]:enabled'
    );
    const first = containerRef.current?.querySelector<HTMLButtonElement>(
      ".pdf-compile-menu button:enabled"
    );
    (selected ?? first)?.focus();
  }, [menuOpen]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setMenuOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (event.key === "Tab") {
      setMenuOpen(false);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = {
      ArrowDown: (current + 1) % items.length,
      ArrowUp: (current + items.length - 1) % items.length,
      Home: 0,
      End: items.length - 1
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[next]?.focus();
  };

  const selectAutoCompile = (enabled: boolean) => {
    setMenuOpen(false);
    triggerRef.current?.focus();
    if (enabled !== props.autoCompile) {
      props.onSetAutoCompile(enabled);
    }
  };

  return <>
    <div
      ref={containerRef}
      className="pdf-compile-control"
      data-auto-compile={props.autoCompile ? "true" : "false"}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setMenuOpen(false);
        }
      }}
    >
      <div className={`pdf-compile-split${action.compiling ? " is-compiling" : ""}`}>
        <button
          className="pdf-compile-button"
          type="button"
          onClick={() => {
            setMenuOpen(false);
            action.run();
          }}
          disabled={action.disabled}
          title={!props.hasRoot && !action.compiling
            ? "Right-click a .tex file in the project tree and select Set as Main Document."
            : props.event.message}
        >
          {action.compiling ? <Square aria-hidden="true" /> : null}
          <span>{action.label}</span>
        </button>
        <button
          ref={triggerRef}
          className="pdf-compile-menu-trigger"
          type="button"
          aria-label="Compile options"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? menuId : undefined}
          title={`Auto Compile: ${props.autoCompile ? "On" : "Off"}`}
          onClick={() => setMenuOpen((open) => !open)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && menuOpen) {
              event.stopPropagation();
              setMenuOpen(false);
              return;
            }
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setMenuOpen(true);
            }
          }}
        >
          <ChevronDown aria-hidden="true" />
        </button>
      </div>
      {menuOpen ? (
        <div
          id={menuId}
          className="pdf-compile-menu"
          role="menu"
          aria-labelledby={groupLabelId}
          onKeyDown={handleMenuKeyDown}
        >
          <span id={groupLabelId} className="pdf-compile-menu-header">Auto Compile</span>
          <button
            type="button"
            className="pdf-compile-menu-item"
            role="menuitemradio"
            aria-checked={props.autoCompile}
            tabIndex={-1}
            onClick={() => selectAutoCompile(true)}
          >
            <span>On</span>
            {props.autoCompile ? <Check aria-hidden="true" /> : null}
          </button>
          <button
            type="button"
            className="pdf-compile-menu-item"
            role="menuitemradio"
            aria-checked={!props.autoCompile}
            tabIndex={-1}
            onClick={() => selectAutoCompile(false)}
          >
            <span>Off</span>
            {!props.autoCompile ? <Check aria-hidden="true" /> : null}
          </button>
          <span className="pdf-compile-menu-hint">Automatically recompile after changes</span>
        </div>
      ) : null}
    </div>
    {action.compiling && props.event.detail ? (
      <small className="pdf-result-badge pdf-compile-status" title={props.event.message}>{props.event.detail}</small>
    ) : null}
    <span className={`compile-strip compile-${props.event.phase}`} aria-hidden="true" />
  </>;
}
