import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check } from "lucide-react";

interface MenuAction {
  label: string;
  run(): void;
  disabled?: boolean;
  checked?: boolean;
  role?: "menuitem" | "menuitemradio" | "menuitemcheckbox";
}

interface WorkspaceMenu {
  label: string;
  trigger?: ReactNode;
  actions: MenuAction[];
  choiceGroup?: { label: string; actions: (MenuAction & { checked: boolean })[] };
}

export function WorkspaceMenus({ menus }: { menus: WorkspaceMenu[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const nav = useRef<HTMLElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !nav.current?.contains(event.target)) setOpen(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (open) nav.current?.querySelector<HTMLButtonElement>(".workspace-menu-popup button:enabled")?.focus();
  }, [open]);

  const navigate = (event: KeyboardEvent<HTMLDivElement>, triggerId: string) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(null);
      document.getElementById(triggerId)?.focus();
      return;
    }
    if (event.key === "Tab") {
      document.getElementById(triggerId)?.focus();
      setOpen(null);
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

  const renderAction = (action: MenuAction, triggerId: string) => (
    <button key={action.label} type="button" role={action.role ?? (action.checked === undefined ? "menuitem" : "menuitemradio")}
      aria-checked={action.checked} tabIndex={-1} disabled={action.disabled} onClick={() => {
        document.getElementById(triggerId)?.focus();
        setOpen(null);
        action.run();
      }}>
      {action.label}{action.checked ? <Check aria-hidden="true" /> : null}
    </button>
  );

  return <nav ref={nav} className="workspace-menus" aria-label="Workspace commands" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(null);
  }}>
    {menus.map(({ label, trigger, actions, choiceGroup }, index) => {
      const triggerId = `${id}-trigger-${index}`;
      const menuId = `${id}-menu-${index}`;
      const expanded = open === label;
      return <div className="workspace-menu" key={label}>
        <button className="workspace-menu-trigger" type="button" id={triggerId} title={trigger ? label : undefined} aria-haspopup="menu" aria-expanded={expanded}
          aria-controls={expanded ? menuId : undefined} onClick={() => setOpen(expanded ? null : label)}
          onKeyDown={event => {
            if (event.key === "Escape" && expanded) {
              event.stopPropagation();
              setOpen(null);
              return;
            }
            if (event.key !== "ArrowDown") return;
            event.preventDefault();
            if (expanded) nav.current?.querySelector<HTMLButtonElement>(".workspace-menu-popup button:enabled")?.focus();
            else setOpen(label);
          }}>{trigger ?? label}</button>
        {expanded && <div className="workspace-menu-popup" role="menu" id={menuId} aria-labelledby={triggerId} onKeyDown={event => navigate(event, triggerId)}>
          {actions.map(action => renderAction(action, triggerId))}
          {choiceGroup && <div className="workspace-menu-choices" role="group" aria-label={choiceGroup.label}>
            <span className="workspace-menu-group-label" aria-hidden="true">{choiceGroup.label}</span>
            {choiceGroup.actions.map(action => renderAction(action, triggerId))}
          </div>}
        </div>}
      </div>;
    })}
  </nav>;
}
