import { useEffect, useRef, useState } from 'react';
import { Image, Waypoints } from 'lucide-react';
import type { VisualMedia } from '@easy-latex/latex';
import { isTikzPageOverlay } from '../../../../visualImages';
import { visualGraphicWidth, type VisualMediaContext } from './visualMedia';
import { VisualCodeAction, VisualFallback } from './VisualFallback';

export function VisualMediaPreview({item, context, sourcePath, enabled, onOpenCode}: {
  item: VisualMedia;
  context: VisualMediaContext;
  sourcePath: string;
  enabled: boolean;
  onOpenCode?: (() => void) | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [nearby, setNearby] = useState(false);
  const [preview, setPreview] = useState<string | null>();
  const source = item.kind === 'tikz' ? item.source : item.graphic.path;
  const label = item.kind === 'tikz' ? 'TikZ diagram' : item.graphic.path.split('/').at(-1)!;
  const pageOverlay = item.kind === 'tikz' && isTikzPageOverlay(source);
  useEffect(() => {
    const element = host.current;
    if (!enabled || !element) return;
    if (typeof IntersectionObserver === 'undefined') {setNearby(true); return;}
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {setNearby(true); observer.disconnect();}
    }, {rootMargin: '200px'});
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled]);
  useEffect(() => {
    if (!enabled || !nearby) return;
    let current = true;
    setPreview(undefined);
    const request = item.kind === 'tikz' ? context.diagram(source) : context.image(source, sourcePath);
    void request.then(url => {if (current) setPreview(url ?? null);}, () => {if (current) setPreview(null);});
    return () => {current = false;};
  }, [context, enabled, item.kind, nearby, source, sourcePath]);
  return <div ref={host} className="visual-media-preview" data-page-overlay={pageOverlay || undefined}>
    {preview ? <img src={preview} alt={label} draggable={false}
      style={item.kind === 'image' ? {width: visualGraphicWidth(item.graphic.width)} : undefined}
      onError={() => setPreview(null)}/>
      : <VisualFallback icon={item.kind === 'tikz' ? Waypoints : Image} label={label} unavailable={preview === null}
          detail={preview === null ? 'Preview unavailable' : enabled && nearby ? 'Loading preview…' : undefined}>
          {onOpenCode && <VisualCodeAction onClick={onOpenCode}/>}
        </VisualFallback>}
  </div>;
}
