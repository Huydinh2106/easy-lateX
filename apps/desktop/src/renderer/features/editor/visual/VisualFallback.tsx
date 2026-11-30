import { Code2, type LucideIcon } from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';

export function VisualCodeAction({onClick}: {onClick(): void}) {
  return <button type="button" className="visual-tool visual-open-code" aria-label="Code" title="Open in Code" onClick={onClick}>
    <Code2 aria-hidden="true"/>
  </button>;
}

export function VisualFallback({icon: Icon, label, detail, unavailable, onClick, title, children}: {
  icon: LucideIcon;
  label: string;
  detail?: string | undefined;
  unavailable?: boolean;
  onClick?: (() => void) | undefined;
  title?: string | undefined;
  children?: ReactNode;
}) {
  const handleClick = onClick ? (event: MouseEvent<HTMLDivElement>) => {
    if (event.altKey) return;
    if (event.target instanceof Element && event.target.closest('button, a, input, select, textarea')) return;
    if (event.currentTarget.previousElementSibling?.matches('.visual-display-math:not([hidden])')) return;
    onClick();
  } : undefined;

  return <div
    className="visual-fallback"
    data-unavailable={unavailable || undefined}
    data-clickable={onClick ? true : undefined}
    title={title ?? (onClick ? 'Open in Code' : undefined)}
    onClick={handleClick}
  >
    <span className="visual-fallback-icon"><Icon aria-hidden="true"/></span>
    <div className="visual-fallback-copy">
      <strong>{label}</strong>
      {detail && <span className="visual-fallback-detail">{detail}</span>}
    </div>
    {children && <div className="visual-fallback-actions">{children}</div>}
  </div>;
}
