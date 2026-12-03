import { randomUUID } from "node:crypto";
import type {
  RequestPermissionRequest,
  RequestPermissionResponse
} from "@agentclientprotocol/sdk";
import type { AgentId, AgentPermissionOption } from "../../../shared/contracts/ai";
import type { AgentEvent } from "../../core/agent-events";
import type { PermissionResolution } from "../../core/agent-provider";
import type { PermissionManager } from "../../permissions/permission-manager";

interface PendingPermission {
  resolve: (response: RequestPermissionResponse) => void;
  sessionId: string;
}

function extractCommandText(rawInput: unknown): string | undefined {
  if (!rawInput || typeof rawInput !== "object") return undefined;
  const record = rawInput as Record<string, unknown>;
  for (const key of ["command", "cmd", "script", "args"]) {
    const val = record[key];
    if (typeof val === "string" && val.trim()) return val;
    if (Array.isArray(val) && val.every((item) => typeof item === "string")) {
      return val.join(" ");
    }
  }
  return undefined;
}

function extractTargetPaths(request: RequestPermissionRequest): string[] {
  const paths: string[] = [];
  for (const loc of request.toolCall.locations ?? []) {
    if (loc.path) paths.push(loc.path);
  }
  const rawInput = request.toolCall.rawInput;
  if (rawInput && typeof rawInput === "object") {
    const record = rawInput as Record<string, unknown>;
    for (const key of [
      "path",
      "file_path",
      "filePath",
      "target",
      "targetPath",
      "cwd",
      "directory",
      "dir",
      "folder",
      "old_path",
      "new_path",
      "oldPath",
      "newPath",
      "destination",
      "dest"
    ]) {
      const value = record[key];
      if (typeof value === "string" && value.trim() && !paths.includes(value)) {
        paths.push(value);
      }
    }
  }
  return paths;
}

export class AcpPermissionBridge {
  private readonly pending = new Map<string, PendingPermission>();

  constructor(
    private readonly agentId: AgentId,
    private readonly permissions: PermissionManager,
    private readonly getWorkspaceRoot: (sessionId: string) => string,
    private readonly emitEvent: (event: AgentEvent) => void
  ) {}

  handlePermissionRequest(
    request: RequestPermissionRequest,
    signal: AbortSignal
  ): Promise<RequestPermissionResponse> {
    const options: AgentPermissionOption[] = request.options.map((opt) => ({
      optionId: opt.optionId,
      name: opt.name,
      kind: opt.kind
    }));

    const targetPaths = extractTargetPaths(request);
    const toolName = request.toolCall.name || request.toolCall.title || "tool";
    const toolKind = request.toolCall.kind ?? undefined;
    const commandText = extractCommandText(request.toolCall.rawInput);
    const workspaceRoot = this.getWorkspaceRoot(request.sessionId);

    const evaluation = this.permissions.evaluateToolPermission({
      agentId: this.agentId,
      mode: this.permissions.getMode(),
      workspaceRoot,
      toolName,
      toolKind,
      targetPaths,
      commandText,
      options,
      approvalPolicy: this.permissions.getApprovalPolicy()
    });

    if (evaluation.decision === "allow") {
      return Promise.resolve({
        outcome: { outcome: "selected", optionId: evaluation.optionId }
      });
    }

    if (evaluation.decision === "deny") {
      return Promise.resolve(
        evaluation.optionId
          ? { outcome: { outcome: "selected", optionId: evaluation.optionId } }
          : { outcome: { outcome: "cancelled" } }
      );
    }

    if (signal.aborted) {
      return Promise.resolve({ outcome: { outcome: "cancelled" } });
    }

    const requestId = randomUUID();
    const title = request.toolCall.title || `Allow ${toolName}`;

    this.emitEvent({
      type: "permission.requested",
      sessionId: request.sessionId,
      requestId,
      toolCallId: request.toolCall.toolCallId,
      toolName,
      ...(toolKind ? { toolKind } : {}),
      title,
      description: evaluation.reason,
      ...(targetPaths[0] ? { targetPath: targetPaths[0] } : {}),
      options
    });

    return new Promise<RequestPermissionResponse>((resolve) => {
      const onAbort = () => {
        if (!this.pending.delete(requestId)) return;
        resolve({ outcome: { outcome: "cancelled" } });
      };

      signal.addEventListener("abort", onAbort, { once: true });
      this.pending.set(requestId, {
        sessionId: request.sessionId,
        resolve: (response) => {
          signal.removeEventListener("abort", onAbort);
          resolve(response);
        }
      });
    });
  }

  resolvePending(requestId: string, resolution: PermissionResolution): boolean {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    this.pending.delete(requestId);
    if (resolution.outcome === "selected" && resolution.optionId) {
      entry.resolve({ outcome: { outcome: "selected", optionId: resolution.optionId } });
    } else {
      entry.resolve({ outcome: { outcome: "cancelled" } });
    }
    return true;
  }

  cancelSessionPermissions(sessionId: string): void {
    for (const [id, entry] of this.pending.entries()) {
      if (entry.sessionId === sessionId) {
        this.pending.delete(id);
        entry.resolve({ outcome: { outcome: "cancelled" } });
      }
    }
  }

  cancelAll(): void {
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      entry.resolve({ outcome: { outcome: "cancelled" } });
    }
  }
}
