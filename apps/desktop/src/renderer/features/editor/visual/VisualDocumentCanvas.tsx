import type { CSSProperties, ReactNode } from 'react';
import type { ArticleLayout } from './articleLayout';

interface Props {
  label: string;
  layout: ArticleLayout | null;
  children: ReactNode;
  trailing?: ReactNode;
}

export function VisualDocumentCanvas({label, layout, children, trailing}: Props) {
  const style: (CSSProperties & Record<`--${string}`, string>) | undefined = layout ? {
    '--visual-margin-right': `${layout.right}px`,
    '--visual-margin-left': `${layout.left}px`,
    '--visual-article-font': `${layout.font}px`,
    '--visual-article-baseline': `${layout.baseline}px`,
    '--visual-article-indent': `${layout.indent}px`,
    '--visual-article-parskip': `${layout.paragraphGap}px`
  } : undefined;

  return <article className={`visual-paper${layout ? ' visual-article' : ''}`} style={style} aria-label={label}>
    {children}
    {trailing}
  </article>;
}
