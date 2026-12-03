import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CompileResult, LatexEngine } from "@easy-latex/shared-types";
import { extractCompileErrorLogExcerpt, hasCompileErrors } from "../../../ai/core/compile-repair";
import { engineLabels } from "../../../latexEngines";
import type { AgentPermissionMode } from "../../../shared/contracts/ai";
import type { CompileManager } from "../../../main/services/compiler/CompileManager";
import type { ProjectService } from "../../../main/services/project/ProjectService";
import type { SettingsManager } from "../../../main/services/settings/SettingsManager";

function jsonResult(data: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {})
  };
}

export function registerCompilerMcpTools(
  server: McpServer,
  deps: {
    project: ProjectService;
    settings: SettingsManager;
    compiler: CompileManager;
    permissionMode: AgentPermissionMode;
    onCompiled?: ((result: CompileResult) => Promise<void> | void) | undefined;
    onCompilerEngineChanged?: ((change: { previousEngine: LatexEngine; engine: LatexEngine; reason?: string | undefined }) => Promise<void> | void) | undefined;
    onAutoCompileChanged?: ((change: { previousAutoCompile: boolean; autoCompile: boolean; reason?: string | undefined }) => Promise<void> | void) | undefined;
  }
): void {
  server.registerTool(
    "get_project_settings",
    {
      title: "Get Project Settings",
      description: "Returns the active Easy LaTeX project metadata, root TeX document, root candidates, compiler engine, and Auto Compile state."
    },
    async () => {
      const current = deps.project.current();
      const [compilerEngine, autoCompile] = await Promise.all([
        deps.settings.get("compilerEngine"),
        deps.settings.get("autoCompile")
      ]);
      if (!current) {
        return jsonResult({ error: "No project is currently open." }, true);
      }
      return jsonResult({
        name: current.project.name,
        workspacePath: current.project.workspacePath,
        rootDocument: current.project.rootDocument ?? null,
        rootCandidates: current.rootCandidates,
        compilerEngine,
        autoCompile
      });
    }
  );

  server.registerTool(
    "get_compiler_configuration",
    {
      title: "Get Compiler Configuration",
      description:
        "Returns the active LaTeX compiler configuration including engine, Auto Compile state, root document, app-managed local TeX Live runtime status (offline readiness, installed packages, automatic missing-package downloads), and security policy (shell-escape disabled)."
    },
    async () => {
      const current = deps.project.current();
      const [compilerEngine, autoCompile, runtimeStatus] = await Promise.all([
        deps.settings.get("compilerEngine"),
        deps.settings.get("autoCompile"),
        deps.compiler.getRuntimeStatus().catch(() => null)
      ]);
      return jsonResult({
        engine: compilerEngine,
        autoCompile,
        rootDocument: current?.project.rootDocument ?? null,
        runtime: runtimeStatus?.runtime ?? "managed-texlive",
        ...(runtimeStatus
          ? {
              texLiveYear: runtimeStatus.texLiveYear,
              runtimeInstalled: runtimeStatus.installed,
              offlineReady: runtimeStatus.offlineReady,
              installedPackageCount: runtimeStatus.installedPackageCount,
              engines: runtimeStatus.engines
            }
          : {}),
        autoInstallMissingPackages: true,
        shellEscapeEnabled: false,
        openoutParanoid: true
      });
    }
  );

  server.registerTool(
    "set_compiler_engine",
    {
      title: "Set LaTeX Compiler Engine",
      description:
        "Switches Easy LaTeX's active LaTeX compiler engine ('pdflatex', 'xelatex', or 'lualatex'), persists it in settings, and updates the UI menu immediately. Use when the user asks to change the compiler engine OR when the document type requires a specific engine (e.g. 'xelatex' for fontspec / system Unicode fonts / Times New Roman / polyglossia / xeCJK; 'lualatex' for luacode / Lua packages / TikZ graph drawing / advanced microtype; 'pdflatex' for standard IEEE/ACM/arXiv templates or T5 Vietnamese babel). Disabled in Ask Mode (read-only).",
      inputSchema: {
        engine: z.enum(["pdflatex", "xelatex", "lualatex"]).describe("Target LaTeX compiler engine to activate."),
        reason: z
          .string()
          .max(300)
          .optional()
          .describe("Optional short reason for switching the engine (e.g. 'Document uses fontspec with Unicode fonts').")
      }
    },
    async ({ engine, reason }) => {
      if (deps.permissionMode === "ask") {
        return jsonResult(
          {
            error:
              "set_compiler_engine is disabled in Ask Mode (read-only). Switch to Agent Mode to change the compiler engine, or guide the user using get_easy_latex_guide."
          },
          true
        );
      }
      const previousEngine = await deps.settings.get("compilerEngine");
      const updated = await deps.settings.set("compilerEngine", engine);
      const changed = previousEngine !== updated.compilerEngine;
      if (changed) {
        await deps.onCompilerEngineChanged?.({
          previousEngine,
          engine: updated.compilerEngine,
          ...(reason ? { reason } : {})
        });
      }
      return jsonResult({
        success: true,
        previousEngine,
        engine: updated.compilerEngine,
        engineLabel: engineLabels[updated.compilerEngine],
        changed,
        ...(reason ? { reason } : {}),
        message: changed
          ? `Compiler engine switched from ${engineLabels[previousEngine]} to ${engineLabels[updated.compilerEngine]}. Subsequent compiles (both compile_latex and the Recompile button) will use ${engineLabels[updated.compilerEngine]}.`
          : `Compiler engine is already set to ${engineLabels[updated.compilerEngine]}.`
      });
    }
  );

  server.registerTool(
    "set_auto_compile",
    {
      title: "Set Auto Compile",
      description:
        "Turns Easy LaTeX's Auto Compile feature on or off, persists it in settings, and updates the Recompile dropdown and File menu immediately. When enabled, Easy LaTeX automatically recompiles the PDF after edits or saves. Disabled in Ask Mode (read-only).",
      inputSchema: {
        enabled: z.boolean().describe("Set to true to turn Auto Compile On, or false to turn Auto Compile Off."),
        reason: z
          .string()
          .max(300)
          .optional()
          .describe("Optional short reason for changing Auto Compile.")
      }
    },
    async ({ enabled, reason }) => {
      if (deps.permissionMode === "ask") {
        return jsonResult(
          {
            error:
              "set_auto_compile is disabled in Ask Mode (read-only). Switch to Agent Mode to toggle Auto Compile, or guide the user using get_easy_latex_guide."
          },
          true
        );
      }
      const previousAutoCompile = await deps.settings.get("autoCompile");
      const updated = await deps.settings.set("autoCompile", enabled);
      const changed = previousAutoCompile !== updated.autoCompile;
      if (changed) {
        await deps.onAutoCompileChanged?.({
          previousAutoCompile,
          autoCompile: updated.autoCompile,
          ...(reason ? { reason } : {})
        });
      }
      return jsonResult({
        success: true,
        previousAutoCompile,
        autoCompile: updated.autoCompile,
        changed,
        ...(reason ? { reason } : {}),
        message: changed
          ? `Auto Compile turned ${updated.autoCompile ? "On" : "Off"}.`
          : `Auto Compile is already ${updated.autoCompile ? "On" : "Off"}.`
      });
    }
  );

  server.registerTool(
    "compile_latex",
    {
      title: "Compile LaTeX Project",
      description:
        "Compiles the active LaTeX project using Easy LaTeX's app-managed local TeX Live compiler (pdfLaTeX, XeLaTeX, LuaLaTeX, BibTeX, Biber, SyncTeX; shell-escape disabled; automatically downloads missing TeX Live packages into the shared cache and recompiles) and returns structured diagnostics.",
      inputSchema: {
        engine: z
          .enum(["pdflatex", "xelatex", "lualatex"])
          .optional()
          .describe("Optional one-off compiler engine override for this build only. Call set_compiler_engine to persist an engine change in Easy LaTeX settings and UI."),
        rootDocument: z.string().min(1).max(1024).optional().describe("Optional project-relative root .tex file override.")
      }
    },
    async ({ engine, rootDocument }) => {
      if (deps.permissionMode === "ask") {
        return jsonResult(
          { error: "compile_latex is disabled in Ask Mode (read-only). Switch to Agent Mode to compile." },
          true
        );
      }
      const result = await deps.compiler.build({
        ...(engine ? { engine } : {}),
        ...(rootDocument ? { rootDocument } : {})
      });
      await deps.onCompiled?.(result);
      const hasErrors = hasCompileErrors(result);
      const logExcerpt = hasErrors && !result.offlineRequired ? extractCompileErrorLogExcerpt(result.log, 2_000) : "";
      return jsonResult({
        success: !hasErrors && !result.cancelled,
        cancelled: result.cancelled,
        engine: result.engine,
        rootDocument: result.rootDocument,
        durationMs: result.duration,
        errorCount: result.errors.length,
        warningCount: result.warnings.length,
        errors: result.errors.slice(0, 30),
        warnings: result.warnings.slice(0, 30),
        hasPdf: Boolean(result.pdfUrl),
        ...(result.installedPackages && result.installedPackages.length > 0
          ? { installedPackages: result.installedPackages }
          : {}),
        ...(result.offlineRequired ? { offlineRequired: true } : {}),
        ...(result.missingPackages && result.missingPackages.length > 0
          ? { missingPackages: result.missingPackages }
          : {}),
        ...(logExcerpt ? { logExcerpt } : {}),
        ...(result.offlineRequired
          ? {
              note:
                "Compilation could not download missing TeX Live packages because the machine is offline. Inform the user that an internet connection is required to download those packages and that their latest PDF preview was kept."
            }
          : hasErrors
            ? {
                actionRequired: `Compilation still has ${String(result.errors.length || 1)} compile ${
                  result.errors.length === 1 ? "error" : "errors"
                }. Do NOT stop yet — fix ALL remaining errors in the workspace files and re-run compile_latex until success is true and errorCount is 0.`
              }
            : {})
      });
    }
  );
}
