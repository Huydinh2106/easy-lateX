import { CircleAlert, LoaderCircle, Save } from "lucide-react";

export type SaveState = "saved" | "modified" | "saving" | "conflict" | "failed";

interface SaveStatusProps {
  saveState: SaveState;
  message?: string | undefined;
  title?: string;
}

const saveLabels = {
  modified: "Modified",
  saving: "Saving…",
  conflict: "Changed on disk",
  failed: "Save failed"
};

export function SaveStatus({ saveState, message, title }: SaveStatusProps) {
  const label = message ?? (saveState === "saved" ? undefined : saveLabels[saveState]);
  if (!label) return null;
  return (
    <span className={`save-status save-${saveState}`} role="status" title={title ?? label}>
      {saveState === "saving" ? <LoaderCircle className="spin" aria-hidden="true" /> : saveState === "modified" ? <Save aria-hidden="true" /> :
        (saveState === "conflict" || saveState === "failed") && <CircleAlert aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}
