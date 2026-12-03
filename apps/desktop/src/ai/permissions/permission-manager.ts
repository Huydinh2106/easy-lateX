import path from "node:path";
import type {
  AgentId,
  AgentPermissionMode,
  AgentPermissionOption
} from "../../shared/contracts/ai";
import { isProtectedRelativePath } from "../../shared/constants/files";
import { isPathInsideRoot } from "../../main/security/workspaceBoundary";
import type { AgentDefinition } from "../registry/agent-config";

export type PermissionEvaluation =
  | { decision: "allow"; optionId: string; reason: string }
  | { decision: "deny"; optionId?: string | undefined; reason: string }
  | { decision: "ask-user"; reason: string };

export interface ToolPermissionContext {
  agentId: AgentId;
  mode: AgentPermissionMode;
  workspaceRoot: string;
  toolName: string;
  toolKind?: string | undefined;
  targetPaths: string[];
  commandText?: string | undefined;
  options: AgentPermissionOption[];
  approvalPolicy: "auto-safe" | "ask-every-edit";
}

const READ_ONLY_TOOL_KINDS = new Set(["read", "search", "think", "list", "glob"]);
const MUTATING_TOOL_KINDS = new Set(["edit", "create", "write", "delete", "move", "execute"]);
const MUTATING_OR_ESCALATING_TOOL_NAME_PATTERN =
  /(?:^|[._:/-])(?:edit|write|patch|apply_patch|create|delete|remove|unlink|move|rename|exec|exec_command|write_stdin|bash|sh|zsh|powershell|cmd|terminal|shell|compile|compile_latex|set_compiler_engine|set_auto_compile|set_project_settings|request_permissions)(?:$|[._:/-])/i;
const READ_ONLY_EASY_LATEX_MCP_TOOL_PATTERN =
  /(?:^|[._:/-])(?:mcp[._:/-]+easy-latex[._:/-]+)?(?:get_easy_latex_guide|get_compile_errors|get_compile_warnings|get_project_settings|get_compiler_configuration|get_active_document|get_selected_text|get_cursor_position|get_open_documents|get_editor_buffer|get_current_pdf_page|get_pdf_page_count|get_pdf_page|get_bibliography_entries|search_academic_references)$/i;
const SAFE_EASY_LATEX_MCP_TOOL_PATTERN =
  /(?:^|[._:/-])(?:mcp[._:/-]+easy-latex[._:/-]+)?(?:compile_latex|set_compiler_engine|set_auto_compile|get_easy_latex_guide|get_compile_errors|get_compile_warnings|get_project_settings|get_compiler_configuration|get_active_document|get_selected_text|get_cursor_position|get_open_documents|get_editor_buffer|get_current_pdf_page|get_pdf_page_count|get_pdf_page|navigate_pdf|get_bibliography_entries|search_academic_references)$/i;
const DESTRUCTIVE_COMMAND_PATTERNS = [
  /\brm\s+-[a-z]*r[a-z]*f/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-z]*f/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /\bchmod\s+-R\s+777\b/i,
  /\bsudo\b/i,
  /--shell-escape\b/i,
  /-shell-escape\b/i
];

function findOptionByKind(
  options: AgentPermissionOption[],
  kinds: Array<AgentPermissionOption["kind"]>
): AgentPermissionOption | undefined {
  for (const kind of kinds) {
    const found = options.find((opt) => opt.kind === kind);
    if (found) return found;
  }
  return undefined;
}

export class PermissionManager {
  private currentMode: AgentPermissionMode = "agent";
  private approvalPolicy: "auto-safe" | "ask-every-edit" = "auto-safe";
  private readonly fullAccessAcknowledgedAgents = new Set<AgentId>();

  getMode(): AgentPermissionMode {
    return this.currentMode;
  }

  getApprovalPolicy(): "auto-safe" | "ask-every-edit" {
    return this.approvalPolicy;
  }

  setApprovalPolicy(policy: "auto-safe" | "ask-every-edit"): void {
    this.approvalPolicy = policy;
  }

  setMode(
    mode: AgentPermissionMode,
    definition?: AgentDefinition,
    options: { fullAccessAcknowledged?: boolean } = {}
  ): AgentPermissionMode {
    if (mode === "full-access") {
      if (definition && !definition.modes.supportsFullAccess) {
        throw new Error(`Agent "${definition.name}" does not support Full Access mode.`);
      }
      if (!options.fullAccessAcknowledged && (!definition || !this.fullAccessAcknowledgedAgents.has(definition.id))) {
        throw new Error(
          "Full Access mode requires explicit confirmation after reviewing the workspace and terminal risks."
        );
      }
      if (definition) {
        this.fullAccessAcknowledgedAgents.add(definition.id);
      }
    }
    this.currentMode = mode;
    return this.currentMode;
  }

  resolveAgentModeId(
    definition: AgentDefinition,
    mode: AgentPermissionMode,
    availableModeIds: string[]
  ): string | null {
    const candidates =
      mode === "ask"
        ? definition.modes.ask
        : mode === "full-access"
          ? definition.modes.fullAccess
          : definition.modes.agent;

    if (availableModeIds.length === 0) {
      return candidates[0] ?? null;
    }

    const availableLower = new Map(availableModeIds.map((id) => [id.toLowerCase(), id]));
    for (const candidate of candidates) {
      const exact = availableLower.get(candidate.toLowerCase());
      if (exact) return exact;
    }
    return null;
  }

  /**
   * Evaluates an inbound agent permission request against workspace boundaries,
   * active permission mode, and destructive-operation safeguards.
   */
  evaluateToolPermission(ctx: ToolPermissionContext): PermissionEvaluation {
    const allowOnce = findOptionByKind(ctx.options, ["allow_once", "allow_always"]);
    const rejectOnce = findOptionByKind(ctx.options, ["reject_once", "reject_always"]);
    const normalizedRoot = path.resolve(ctx.workspaceRoot);

    // 1. Check workspace boundary & protected internal directories (.git, .easy-latex, node_modules).
    for (const rawTarget of ctx.targetPaths) {
      if (!rawTarget) continue;
      const resolved = path.isAbsolute(rawTarget)
        ? path.resolve(rawTarget)
        : path.resolve(normalizedRoot, rawTarget);
      if (!isPathInsideRoot(normalizedRoot, resolved)) {
        if (ctx.mode === "full-access") {
          return {
            decision: "ask-user",
            reason: `Target "${rawTarget}" is outside the active project workspace.`
          };
        }
        return {
          decision: "deny",
          ...(rejectOnce ? { optionId: rejectOnce.optionId } : {}),
          reason: `Blocked access outside project workspace: "${rawTarget}".`
        };
      }
      const relative = path.relative(normalizedRoot, resolved).split(path.sep).join("/");
      if (relative && isProtectedRelativePath(relative) && ctx.toolKind !== "read") {
        return {
          decision: "deny",
          ...(rejectOnce ? { optionId: rejectOnce.optionId } : {}),
          reason: `Protected internal directory "${relative}" cannot be modified.`
        };
      }
    }

    // 2. Ask Mode: strictly read-only! Deny any mutating, deleting, executing, or permission-escalating tool.
    if (ctx.mode === "ask") {
      const hasCommand = Boolean(ctx.commandText && ctx.commandText.trim().length > 0);
      const isMutatingName = MUTATING_OR_ESCALATING_TOOL_NAME_PATTERN.test(ctx.toolName);
      const isReadOnlyMcp = READ_ONLY_EASY_LATEX_MCP_TOOL_PATTERN.test(ctx.toolName.trim());
      if (!hasCommand && !isMutatingName && (isReadOnlyMcp || (ctx.toolKind && READ_ONLY_TOOL_KINDS.has(ctx.toolKind)))) {
        if (allowOnce) {
          return { decision: "allow", optionId: allowOnce.optionId, reason: "Read-only inspection allowed in Ask mode." };
        }
      }
      return {
        decision: "deny",
        ...(rejectOnce ? { optionId: rejectOnce.optionId } : {}),
        reason: "Ask mode is read-only. Switch to Agent mode to allow file edits or command execution."
      };
    }

    // 3. Block known destructive or shell-escape commands unless explicitly approved by user.
    if (ctx.commandText && DESTRUCTIVE_COMMAND_PATTERNS.some((pattern) => pattern.test(ctx.commandText!))) {
      return {
        decision: "ask-user",
        reason: "Command contains potentially destructive flags or shell-escape arguments and requires explicit confirmation."
      };
    }

    // 4. Always ask user for file deletion or terminal execution in Agent mode.
    if (ctx.mode === "agent") {
      if (ctx.toolKind === "delete") {
        return {
          decision: "ask-user",
          reason: "File or directory deletion requires explicit user confirmation."
        };
      }
      if (
        allowOnce &&
        !ctx.commandText &&
        READ_ONLY_EASY_LATEX_MCP_TOOL_PATTERN.test(ctx.toolName.trim())
      ) {
        return {
          decision: "allow",
          optionId: allowOnce.optionId,
          reason: "Read-only Easy LaTeX MCP tool permitted."
        };
      }
      if (
        allowOnce &&
        !ctx.commandText &&
        ctx.approvalPolicy === "auto-safe" &&
        SAFE_EASY_LATEX_MCP_TOOL_PATTERN.test(ctx.toolName.trim())
      ) {
        return {
          decision: "allow",
          optionId: allowOnce.optionId,
          reason: "Sandboxed Easy LaTeX MCP tool permitted under Agent auto-safe policy."
        };
      }
      if (ctx.toolKind === "execute" || ctx.toolKind === "fetch") {
        return {
          decision: "ask-user",
          reason: `Tool "${ctx.toolName}" (${ctx.toolKind}) requires confirmation in Agent mode.`
        };
      }
      if (ctx.approvalPolicy === "ask-every-edit" && ctx.toolKind && MUTATING_TOOL_KINDS.has(ctx.toolKind)) {
        return {
          decision: "ask-user",
          reason: "Approval policy is set to ask before every file edit."
        };
      }
      if (
        allowOnce &&
        ctx.toolKind &&
        (READ_ONLY_TOOL_KINDS.has(ctx.toolKind) ||
          ctx.toolKind === "edit" ||
          ctx.toolKind === "create" ||
          ctx.toolKind === "write" ||
          ctx.toolKind === "move")
      ) {
        return {
          decision: "allow",
          optionId: allowOnce.optionId,
          reason: "Workspace-scoped operation permitted under Agent auto-safe policy."
        };
      }
      return {
        decision: "ask-user",
        reason: `Tool "${ctx.toolName}" requires user confirmation.`
      };
    }

    // 5. Full Access mode (user explicitly opted in): allow workspace operations automatically,
    //    while destructive commands checked above still ask the user.
    if (allowOnce) {
      return {
        decision: "allow",
        optionId: allowOnce.optionId,
        reason: "Allowed under user-authorized Full Access mode."
      };
    }
    return { decision: "ask-user", reason: "No auto-allow option advertised by agent." };
  }
}
