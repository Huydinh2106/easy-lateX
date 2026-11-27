import { ArrowUpRight, Code2, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export function VisualCodeAction({onClick}: {onClick(): void}) {
  return <button type="button" className="visual-code-action" onClick={onClick}>
    <Code2 aria-hidden="true"/>Code<ArrowUpRight aria-hidden="true"/>
  </button>;
}

export function VisualFallback({icon: Icon, label, detail, unavailable, children}: {
  icon: LucideIcon;
  label: string;
  detail?: string | undefined;
  unavailable?: boolean;
  children?: ReactNode;
}) {
  return <div className="visual-fallback" data-unavailable={unavailable || undefined}>
    <span className="visual-fallback-icon"><Icon aria-hidden="true"/></span>
    <div className="visual-fallback-copy">
      <strong>{label}</strong>
      {detail && <span className="visual-fallback-detail">{detail}</span>}
    </div>
    {children && <div className="visual-fallback-actions">{children}</div>}
  </div>;
}
