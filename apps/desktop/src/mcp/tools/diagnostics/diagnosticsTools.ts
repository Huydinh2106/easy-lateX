import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CompileManager } from "../../../main/services/compiler/CompileManager";

function jsonResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }]
  };
}

export function registerDiagnosticsMcpTools(
  server: McpServer,
  deps: { compiler: CompileManager }
): void {
  server.registerTool(
    "get_compile_errors",
    {
      title: "Get Compile Errors",
      description: "Returns structured LaTeX compilation errors from the most recent Easy LaTeX build."
    },
    () => {
      const last = deps.compiler.getLastResult();
      if (!last) return jsonResult({ hasBuild: false, errors: [] });
      return jsonResult({
        hasBuild: true,
        success: last.success,
        engine: last.engine,
        rootDocument: last.rootDocument,
        errors: last.errors
      });
    }
  );

  server.registerTool(
    "get_compile_warnings",
    {
      title: "Get Compile Warnings",
      description: "Returns structured LaTeX compilation warnings from the most recent Easy LaTeX build."
    },
    () => {
      const last = deps.compiler.getLastResult();
      if (!last) return jsonResult({ hasBuild: false, warnings: [] });
      return jsonResult({
        hasBuild: true,
        engine: last.engine,
        rootDocument: last.rootDocument,
        warnings: last.warnings
      });
    }
  );
}
