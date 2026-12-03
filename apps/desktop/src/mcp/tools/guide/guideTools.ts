import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getEasyLatexGuide } from "../../../ai/guides/app-guides";

function jsonResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }]
  };
}

export function registerGuideMcpTools(
  server: McpServer,
  deps: {
    hostPlatform?: NodeJS.Platform | undefined;
  } = {}
): void {
  server.registerTool(
    "get_easy_latex_guide",
    {
      title: "Get Easy LaTeX User Guide",
      description:
        "Reads Easy LaTeX's official user guide for how to use the application (menus, shortcuts, switching LaTeX compiler engines, Code/Visual mode, Formula Editor & OCR, PDF preview, SyncTeX, AI settings, permission modes, checkpoints). Two platform-specific guides exist: 'macos' and 'windows-linux'. Omit platform (or pass 'auto') to automatically read the guide for the user's current OS.",
      inputSchema: {
        platform: z
          .enum(["auto", "macos", "windows-linux"])
          .optional()
          .describe("Which OS guide to read: 'auto' (default, matches the user's current OS), 'macos', or 'windows-linux'."),
        section: z
          .string()
          .max(120)
          .optional()
          .describe("Optional section or topic keyword filter (e.g. 'engine', 'shortcuts', 'visual', 'synctex', 'ai'). Omit to read the full guide.")
      }
    },
    ({ platform, section }) => {
      const result = getEasyLatexGuide({
        ...(platform ? { platform } : {}),
        ...(section ? { section } : {}),
        ...(deps.hostPlatform ? { hostPlatform: deps.hostPlatform } : {})
      });
      return jsonResult(result);
    }
  );
}
