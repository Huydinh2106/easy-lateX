import { parseOutline } from '@easy-latex/latex';
import { useMemo, useState } from 'react';
import type { ProjectOutline } from '../features/editor/visual/projectOutline';

export function useDocumentOutline(root: string | undefined, path: string | undefined, source: string) {
  const [project, setProject] = useState<ProjectOutline | null>(null);
  const [visualOffset, setVisualOffset] = useState<number>();
  const projectOutline = project?.activePath === path && project?.root === root ? project : null;
  const fileItems = useMemo(() => path && /\.tex$/i.test(path) ? parseOutline(source, path) : [], [path, source]);
  return {
    items: projectOutline?.items ?? fileItems,
    projectRoot: projectOutline?.root,
    activeVisualOffset: projectOutline ? visualOffset : undefined,
    setProject,
    setVisualOffset
  };
}
