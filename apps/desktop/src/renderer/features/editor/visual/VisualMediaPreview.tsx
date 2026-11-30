import { useEffect, useRef, useState } from 'react';
import { Image, Waypoints } from 'lucide-react';
import type { VisualGraphic, VisualMedia } from '@easy-latex/latex';
import { visualGraphicWidth, type VisualMediaContext } from './visualMedia';
import { VisualCodeAction, VisualFallback } from './VisualFallback';

interface PreviewProps {
  context: VisualMediaContext;
  sourcePath: string;
  enabled: boolean;
  onOpenCode?: (() => void) | undefined;
  onActivate?: (() => void) | undefined;
}

export function VisualMediaPreview({item, ...props}: PreviewProps & {item: VisualMedia}) {
  if (item.kind === 'image') return <VisualImagePreview graphic={item.graphic} {...props}/>;

  return <div className="visual-media-preview">
    <VisualFallback icon={Waypoints} label="TikZ diagram" onClick={props.onOpenCode ?? props.onActivate}>
      {props.onOpenCode && <VisualCodeAction onClick={props.onOpenCode}/>}
    </VisualFallback>
  </div>;
}

function VisualImagePreview({graphic, context, sourcePath, enabled, onOpenCode, onActivate}: PreviewProps & {graphic: VisualGraphic}) {
  const host = useRef<HTMLDivElement>(null);
  const [nearby, setNearby] = useState(false);
  const [preview, setPreview] = useState<string | null>();
  const source = graphic.path;
  const label = source.split('/').at(-1)!;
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
    const request = context.image(source, sourcePath);
    void request.then(url => {if (current) setPreview(url ?? null);}, () => {if (current) setPreview(null);});
    return () => {current = false;};
  }, [context, enabled, nearby, source, sourcePath]);
  return <div ref={host} className="visual-media-preview">
    {preview ? <img src={preview} alt={label} draggable={false}
      style={{width: visualGraphicWidth(graphic.width)}}
      onError={() => setPreview(null)}/>
      : <VisualFallback icon={Image} label={label} unavailable={preview === null}
          detail={preview === null ? 'Preview unavailable' : enabled && nearby ? 'Loading preview…' : undefined}
          onClick={onOpenCode ?? onActivate}>
          {onOpenCode && <VisualCodeAction onClick={onOpenCode}/>}
        </VisualFallback>}
  </div>;
}
