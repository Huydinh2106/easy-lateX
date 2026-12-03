import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Image, Waypoints } from 'lucide-react';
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

function useNearby(host: React.RefObject<HTMLDivElement | null>, enabled: boolean): boolean {
  const [nearby, setNearby] = useState(false);
  useEffect(() => {
    const element = host.current;
    if (!enabled || !element) return;
    if (typeof IntersectionObserver === 'undefined') {setNearby(true); return;}
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {setNearby(true); observer.disconnect();}
    }, {rootMargin: '250px'});
    observer.observe(element);
    return () => observer.disconnect();
  }, [host, enabled]);
  return nearby;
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
  const nearby = useNearby(host, enabled);
  const [preview, setPreview] = useState<string | null>();
  const source = graphic.path;
  const label = source.split('/').at(-1)!;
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

/**
 * Displays an image wrapped inside a `.tex` figure file (e.g. `\Hinh{cau7}` -> `hinh/cau7.tex`
 * containing `\includegraphics{...}`), while keeping pure TikZ `.tex` files as static cards.
 */
export function VisualTexFigurePreview({
  texPath,
  width,
  caption,
  context,
  sourcePath,
  enabled,
  onOpenCode,
  onOpenFile
}: PreviewProps & {
  texPath: string;
  width?: string | undefined;
  caption?: string | undefined;
  onOpenFile?(path: string): void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const nearby = useNearby(host, enabled);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !nearby || !context.texImage) return;
    let current = true;
    void context.texImage(texPath, sourcePath).then(
      url => {if (current) setPreview(url ?? null);},
      () => {if (current) setPreview(null);}
    );
    return () => {current = false;};
  }, [context, enabled, nearby, sourcePath, texPath]);

  return <div ref={host} className="visual-media-preview">
    {preview ? (
      <figure className="visual-exam-figure">
        <img
          src={preview}
          alt={texPath}
          draggable={false}
          style={width ? {width: visualGraphicWidth(width)} : undefined}
          onError={() => setPreview(null)}
        />
        {caption ? <figcaption>{caption}</figcaption> : null}
        <div className="visual-exam-figure-bar">
          <span className="visual-exam-figure-name">{texPath}</span>
          {onOpenFile ? (
            <button type="button" className="visual-code-action" onClick={() => onOpenFile(texPath)}>
              Open file<ArrowUpRight aria-hidden="true"/>
            </button>
          ) : null}
          {onOpenCode ? <VisualCodeAction onClick={onOpenCode}/> : null}
        </div>
      </figure>
    ) : (
      <VisualFallback
        icon={Waypoints}
        label={texPath}
        detail={caption}
        onClick={onOpenCode}
      >
        {onOpenFile ? (
          <button type="button" className="visual-code-action" onClick={() => onOpenFile(texPath)}>
            Open file<ArrowUpRight aria-hidden="true"/>
          </button>
        ) : null}
        {onOpenCode ? <VisualCodeAction onClick={onOpenCode}/> : null}
      </VisualFallback>
    )}
  </div>;
}
