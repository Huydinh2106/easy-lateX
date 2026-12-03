import type { DesktopApi } from "@easy-latex/shared-types";
import { aiBridge } from "./aiBridge";
import { compilerBridge } from "./compilerBridge";
import { editorBridge } from "./editorBridge";
import { fileBridge } from "./fileBridge";
import { projectBridge } from "./projectBridge";
import {
  authBridge,
  formulaBridge,
  gitBridge,
  settingsBridge,
  synctexBridge,
  visualBridge
} from "./workspaceExtrasBridge";

export const desktopApi: DesktopApi = {
  auth: authBridge,
  project: projectBridge,
  file: fileBridge,
  compiler: compilerBridge,
  formula: formulaBridge,
  visual: visualBridge,
  synctex: synctexBridge,
  git: gitBridge,
  ai: aiBridge,
  editor: editorBridge,
  settings: settingsBridge
};
