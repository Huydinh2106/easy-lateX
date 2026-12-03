import { randomUUID } from "node:crypto";
import type {
  AiErrorCode,
  AiGatewayEvent,
  AiGatewayTurnRequest,
  AiServiceStatus
} from "@easy-latex/shared-types";
import { normalizeApiUrl } from "../../../main/services/account/ApiConfiguration";

export interface BuiltinClientDeps {
  getGatewayApiUrl: () => string;
  getAccessToken?: (() => Promise<string | null>) | undefined;
  getDeviceId?: (() => Promise<string>) | undefined;
  fetchImpl?: typeof fetch | undefined;
}

export class BuiltinTurnError extends Error {
  constructor(
    message: string,
    readonly code: AiErrorCode,
    readonly requiresSignIn = false,
    readonly retryable = false
  ) {
    super(message);
    this.name = "BuiltinTurnError";
  }
}

const TURN_TIMEOUT_MS = 120_000;
const STATUS_TIMEOUT_MS = 8_000;

const VALID_ERROR_CODES = new Set<AiErrorCode>([
  "unconfigured",
  "unauthorized",
  "quota_exceeded",
  "rate_limited",
  "provider_unavailable",
  "invalid_request",
  "network",
  "cancelled",
  "unknown"
]);

function asErrorCode(value: unknown, fallback: AiErrorCode): AiErrorCode {
  return typeof value === "string" && VALID_ERROR_CODES.has(value as AiErrorCode)
    ? (value as AiErrorCode)
    : fallback;
}

function defaultCodeForStatus(status: number): AiErrorCode {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 429) return "rate_limited";
  if (status === 400 || status === 404) return "invalid_request";
  if (status >= 500) return "provider_unavailable";
  return "unknown";
}

function sanitizeGatewayUrl(value: string): string {
  try {
    return normalizeApiUrl(value).replace(/\/+$/, "");
  } catch {
    return "";
  }
}

interface SseFrame {
  data: string;
}

async function* parseSseFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let dataLines: string[] = [];

  const flush = (): SseFrame | null => {
    if (dataLines.length === 0) return null;
    const data = dataLines.join("\n");
    dataLines = [];
    return { data };
  };

  const handleLine = (rawLine: string): SseFrame | null => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") return flush();
    if (line.startsWith(":")) return null;
    if (line.startsWith("data:")) {
      const value = line.slice(5);
      dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
    }
    return null;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex !== -1) {
        const frame = handleLine(buffer.slice(0, newlineIndex));
        buffer = buffer.slice(newlineIndex + 1);
        if (frame) yield frame;
        newlineIndex = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) {
      for (const line of buffer.split("\n")) {
        const frame = handleLine(line);
        if (frame) yield frame;
      }
    }
    const trailing = flush();
    if (trailing) yield trailing;
  } finally {
    reader.releaseLock();
  }
}

export class BuiltinGatewayClient {
  private readonly fetchImpl: typeof fetch;
  private readonly deviceFallbackId = randomUUID().replace(/-/g, "");

  constructor(private readonly deps: BuiltinClientDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  private async buildGatewayHeaders(jsonBody: boolean): Promise<Record<string, string>> {
    const headers: Record<string, string> = {};
    if (jsonBody) headers["Content-Type"] = "application/json";
    const token = await this.deps.getAccessToken?.().catch(() => null);
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    } else {
      const deviceId = (await this.deps.getDeviceId?.().catch(() => null)) ?? this.deviceFallbackId;
      headers["X-Easy-Latex-Device"] = deviceId;
    }
    return headers;
  }

  async status(signal?: AbortSignal): Promise<AiServiceStatus> {
    const apiUrl = sanitizeGatewayUrl(this.deps.getGatewayApiUrl());
    if (!apiUrl) {
      return {
        available: false,
        tier: "unavailable",
        guestAllowed: false,
        configuredProviders: ["Easy LaTeX Free"],
        message: "Easy LaTeX AI gateway URL is not configured. Configure the service URL or select an ACP agent in AI Settings."
      };
    }

    let response: Response;
    try {
      const headers = await this.buildGatewayHeaders(false);
      response = await this.fetchImpl(`${apiUrl}/ai/status`, {
        method: "GET",
        headers,
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(STATUS_TIMEOUT_MS)]) : AbortSignal.timeout(STATUS_TIMEOUT_MS)
      });
    } catch {
      return {
        available: false,
        tier: "unavailable",
        guestAllowed: false,
        configuredProviders: ["Easy LaTeX Free"],
        message: "Could not reach the Easy LaTeX Free AI service. Check your connection and try again."
      };
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return {
        available: false,
        tier: "unavailable",
        guestAllowed: false,
        configuredProviders: ["Easy LaTeX Free"],
        message: response.status === 404
          ? "The configured backend does not expose Easy LaTeX AI yet."
          : "Easy LaTeX Free AI is temporarily unavailable."
      };
    }

    try {
      const data = (await response.json()) as Partial<AiServiceStatus>;
      return {
        available: Boolean(data.available),
        tier: data.tier === "account" || data.tier === "guest" ? data.tier : "unavailable",
        guestAllowed: Boolean(data.guestAllowed),
        configuredProviders: Array.isArray(data.configuredProviders)
          ? data.configuredProviders.filter((item): item is string => typeof item === "string")
          : ["Easy LaTeX Free"],
        ...(typeof data.dailyLimit === "number" ? { dailyLimit: data.dailyLimit } : {}),
        ...(typeof data.dailyUsed === "number" ? { dailyUsed: data.dailyUsed } : {}),
        ...(typeof data.remainingDaily === "number" ? { remainingDaily: data.remainingDaily } : {}),
        ...(typeof data.requiresSignIn === "boolean" ? { requiresSignIn: data.requiresSignIn } : {}),
        ...(typeof data.message === "string" && data.message ? { message: data.message } : {})
      };
    } catch {
      return {
        available: false,
        tier: "unavailable",
        guestAllowed: false,
        configuredProviders: ["Easy LaTeX Free"],
        message: "Received an invalid status response from the Easy LaTeX AI service."
      };
    }
  }

  async *streamTurn(request: AiGatewayTurnRequest, signal: AbortSignal): AsyncGenerator<AiGatewayEvent> {
    const apiUrl = sanitizeGatewayUrl(this.deps.getGatewayApiUrl());
    if (!apiUrl) {
      throw new BuiltinTurnError("AI backend URL is not configured.", "unconfigured");
    }

    const headers = await this.buildGatewayHeaders(true);
    let response: Response;
    try {
      response = await this.fetchImpl(`${apiUrl}/ai/turn`, {
        method: "POST",
        headers,
        body: JSON.stringify(request),
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(TURN_TIMEOUT_MS)])
      });
    } catch {
      if (signal.aborted) throw new BuiltinTurnError("Response stopped.", "cancelled");
      throw new BuiltinTurnError(
        "Could not reach the Easy LaTeX AI service. Check your connection and try again.",
        "network",
        false,
        true
      );
    }

    if (!response.ok) {
      let payload: Record<string, unknown> = {};
      try {
        payload = (await response.json()) as Record<string, unknown>;
      } catch {
        // Ignore non-JSON error bodies.
      }
      const code = asErrorCode(payload.code, defaultCodeForStatus(response.status));
      const message = typeof payload.message === "string" && payload.message.trim()
        ? payload.message
        : "The AI request could not be completed. Please try again.";
      throw new BuiltinTurnError(
        message,
        code,
        payload.requiresSignIn === true,
        payload.retryable === true || response.status >= 500
      );
    }

    if (!response.body) {
      throw new BuiltinTurnError("The AI service returned an empty stream.", "provider_unavailable", false, true);
    }

    for await (const frame of parseSseFrames(response.body)) {
      if (signal.aborted) throw new BuiltinTurnError("Response stopped.", "cancelled");
      const trimmed = frame.data.trim();
      if (!trimmed || trimmed === "[DONE]") continue;
      let event: AiGatewayEvent;
      try {
        event = JSON.parse(trimmed) as AiGatewayEvent;
      } catch {
        continue;
      }
      yield event;
    }
  }
}
