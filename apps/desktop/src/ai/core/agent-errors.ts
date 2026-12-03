import type { AgentId } from "../../shared/contracts/ai";
import { redactSensitiveText } from "../../main/services/credentials/CredentialService";

export type AgentErrorCode =
  | "not_installed"
  | "incompatible_runtime"
  | "auth_required"
  | "auth_failed"
  | "quota_exceeded"
  | "unsupported_capability"
  | "process_crashed"
  | "timeout"
  | "cancelled"
  | "permission_denied"
  | "protocol_error"
  | "session_not_found"
  | "invalid_input"
  | "unknown";

export class AgentError extends Error {
  readonly code: AgentErrorCode;
  readonly agentId?: AgentId | undefined;
  readonly retryable: boolean;

  constructor(
    code: AgentErrorCode,
    message: string,
    options: {
      agentId?: AgentId | undefined;
      retryable?: boolean | undefined;
      cause?: unknown;
    } = {}
  ) {
    super(redactSensitiveText(message), options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AgentError";
    this.code = code;
    this.agentId = options.agentId;
    this.retryable = Boolean(options.retryable);
  }
}

export class AgentNotInstalledError extends AgentError {
  constructor(agentId: AgentId, message?: string) {
    super(
      "not_installed",
      message ?? `Agent runtime "${agentId}" is not installed on this machine.`,
      { agentId, retryable: false }
    );
    this.name = "AgentNotInstalledError";
  }
}

export class AgentAuthRequiredError extends AgentError {
  constructor(agentId: AgentId, message?: string) {
    super(
      "auth_required",
      message ?? `Sign in to "${agentId}" before starting a session.`,
      { agentId, retryable: false }
    );
    this.name = "AgentAuthRequiredError";
  }
}

export class AgentUnsupportedCapabilityError extends AgentError {
  constructor(agentId: AgentId, capability: string) {
    super(
      "unsupported_capability",
      `Agent "${agentId}" does not support "${capability}".`,
      { agentId, retryable: false }
    );
    this.name = "AgentUnsupportedCapabilityError";
  }
}

export class AgentProcessCrashedError extends AgentError {
  constructor(agentId: AgentId, message: string, cause?: unknown) {
    super("process_crashed", message, { agentId, retryable: true, cause });
    this.name = "AgentProcessCrashedError";
  }
}

export class AgentTimeoutError extends AgentError {
  constructor(agentId: AgentId, operation: string, timeoutMs: number) {
    super(
      "timeout",
      `Agent "${agentId}" timed out during ${operation} after ${Math.round(timeoutMs / 1000)}s.`,
      { agentId, retryable: true }
    );
    this.name = "AgentTimeoutError";
  }
}

export class AgentCancelledError extends AgentError {
  constructor(agentId?: AgentId) {
    super("cancelled", "The agent task was cancelled.", { agentId, retryable: false });
    this.name = "AgentCancelledError";
  }
}

export function normalizeAgentError(error: unknown, agentId?: AgentId): AgentError {
  if (error instanceof AgentError) return error;

  let rawMessage: string | undefined;
  let numericCode: number | undefined;
  let errorName: string | undefined;

  if (error instanceof Error) {
    rawMessage = error.message;
    errorName = error.name;
    const maybeCode = (error as { code?: unknown }).code;
    if (typeof maybeCode === "number") numericCode = maybeCode;
  } else if (error && typeof error === "object") {
    const rec = error as Record<string, unknown>;
    if (typeof rec.message === "string" && rec.message.trim()) {
      rawMessage = rec.message;
    }
    if (typeof rec.code === "number") {
      numericCode = rec.code;
    }
    if (typeof rec.name === "string") {
      errorName = rec.name;
    }
  }

  if (rawMessage || numericCode !== undefined) {
    const msg = redactSensitiveText(rawMessage ?? `Agent request failed (code ${String(numericCode)}).`);
    // ACP JSON-RPC -32000 is the standard `auth_required` error code (e.g. `agy acp` / `codex-acp`).
    if (numericCode === -32000 || /auth|unauthenticated|unauthorized|login required|sign[- ]?in/i.test(msg)) {
      return new AgentAuthRequiredError(agentId ?? "codex", msg);
    }
    if (/abort|cancel/i.test(msg) || errorName === "AbortError") {
      return new AgentCancelledError(agentId);
    }
    if (/timeout|timed out/i.test(msg)) {
      return new AgentError("timeout", msg, { agentId, retryable: true, cause: error });
    }
    return new AgentError("unknown", msg, { agentId, retryable: false, cause: error });
  }

  return new AgentError("unknown", "An unexpected agent error occurred.", { agentId, cause: error });
}
