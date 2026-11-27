import { useEffect, useMemo, useState } from 'react';
import type { FileEntry } from '@easy-latex/shared-types';
import { parseVisualDocument } from '@easy-latex/latex';
import { resolveVisualInclude } from './projectDocument';

export function useProjectSources(root: string | undefined, workspace: string | undefined, files: readonly FileEntry[]) {
  const included = useMemo(() => files.filter(file => file.kind === 'file' && /\.tex$/i.test(file.path)), [files]);
  const [loaded, setLoaded] = useState<{root: string; workspace: string; sources: ReadonlyMap<string, string>} | null>(null);
  useEffect(() => {
    if (!workspace || !root) return;
    const known = new Map(included.map(file => [file.path, file]));
    if (!known.has(root)) return;
    let cancelled = false;
    const sources = new Map<string, string>();
    const queue = [root];
    const visited = new Set(queue);
    let remaining = 768_000;
    const read = async () => {
      while (queue.length && !cancelled) {
        const path = queue.shift()!;
        const entry = known.get(path);
        if (!entry || (entry.size ?? 0) > remaining * 4) continue;
        try {
          const file = await window.desktop.file.read(path);
          if (cancelled) return;
          if (file.content.length > remaining) continue;
          sources.set(path, file.content);
          remaining -= file.content.length;
          for (const block of parseVisualDocument(file.content).blocks) {
            if (!block.includedPath || block.container || visited.size >= 128) continue;
            const includedPath = resolveVisualInclude(block.includedPath, path, candidate => known.has(candidate));
            if (!includedPath || visited.has(includedPath)) continue;
            visited.add(includedPath);
            queue.push(includedPath);
          }
        } catch { /* The existing include link stays visible if the file cannot be read. */ }
      }
      if (!cancelled) setLoaded({root, workspace, sources});
    };
    void read();
    return () => {cancelled = true;};
  }, [root, workspace, included]);
  return loaded?.root === root && loaded?.workspace === workspace ? loaded?.sources : undefined;
}
