import { Play, Square } from "lucide-react";
import type { CompileEvent } from "@easy-latex/shared-types";

export interface CompileControls {
  event: CompileEvent;
  hasRoot: boolean;
  onCompile(): void;
  onCancel(): void;
}

export function getCompileAction({ event, hasRoot, onCompile, onCancel }: CompileControls) {
  const cancelling = event.phase === "cancelling";
  const compiling = event.phase === "starting" || event.phase === "running" || cancelling;
  const label = compiling ? (cancelling ? "Cancelling…" : "Cancel") : "Compile";
  return {
    compiling,
    label,
    disabled: compiling ? cancelling : !hasRoot,
    run: compiling ? onCancel : onCompile
  } as const;
}

export function PreviewCompileControls(props: CompileControls) {
  const action = getCompileAction(props);
  const Icon = action.compiling ? Square : Play;
  return <>
    <button className={`button pdf-compile-button ${action.compiling ? "button-secondary" : "button-primary"}`}
      type="button" onClick={action.run} disabled={action.disabled}
      title={!props.hasRoot && !action.compiling ? "Right-click a .tex file in the project tree and select Set as Main Document." : props.event.message}>
      <Icon aria-hidden="true" /> {action.label}
    </button>
    <span className={`compile-strip compile-${props.event.phase}`} aria-hidden="true" />
  </>;
}
