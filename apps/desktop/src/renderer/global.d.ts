import type { DesktopApi } from "@easy-latex/shared-types";
import type { MacMenuApi } from "../macMenu";

declare global {
  interface Window {
    desktop: DesktopApi;
    macMenu?: MacMenuApi;
  }
}

export {};
