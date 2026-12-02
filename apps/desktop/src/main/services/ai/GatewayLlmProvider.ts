import type {
  AiErrorCode,
  AiGatewayEvent,
  AiGatewayTurnRequest,
  AiServiceStatus
} from "@easy-latex/shared-types";
import { normalizeApiUrl } from "../account/ApiConfiguration";

export interface AuthTokenProvider {
  getAccessToken(): Promise<string | null>;
}

export interface DeviceIdProvider {
  getId(): Promise<string>;
}

export class GatewayTurnError extends Error {
  constructor(
    message: string,
    readonly code: AiErrorCode,
    readonly requiresSignIn = false,
    readonly retryable = false
  ) {
    super(message);
    this.name = "GatewayTurnError";
  }
}

interface ErrorPayload {
  code?: unknown;
  message?: unknown;
  requiresSignIn?: unknown;
  retryable?: unknown;
}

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
  if (status === 400) return "invalid_request";
  if (status === 503) return "provider_unavailable";
  return "unknown";
}

async function* parseSseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<AiGatewayEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let dataLines: string[] = [];

  const flush = (): AiGatewayEvent | null => {
    if (dataLines.length === 0) return null;
    const raw = dataLines.join("\n").trim();
    dataLines = [];
    if (!raw || raw === "[DONE]") return null;
    try {
      return JSON.parse(raw) as AiGatewayEvent;
    } catch {
      return null;
    }
  };

  const handleLine = (rawLine: string): AiGatewayEvent | null => {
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
        const event = handleLine(buffer.slice(0, newlineIndex));
        buffer = buffer.slice(newlineIndex + 1);
        if (event) yield event;
        newlineIndex = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) {
      for (const line of buffer.split("\n")) {
        const event = handleLine(line);
        if (event) yield event;
      }
    }
    const trailing = flush();
    if (trailing) yield trailing;
  } finally {
    reader.releaseLock();
  }
}

export interface LlmTurnProvider {
  status(signal?: AbortSignal): Promise<AiServiceStatus>;
  streamTurn(request: AiGatewayTurnRequest, signal: AbortSignal): AsyncGenerator<AiGatewayEvent>;
}

export class GatewayLlmProvider implements LlmTurnProvider {
  private apiUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(
    apiUrl: string,
    private readonly auth: AuthTokenProvider,
    private readonly device: DeviceIdProvider,
    fetchImpl?: typeof fetch
  ) {
    this.apiUrl = this.sanitizeUrl(apiUrl);
    this.fetchImpl = fetchImpl ?? fetch;
  }

  configure(apiUrl: string): void {
    this.apiUrl = this.sanitizeUrl(apiUrl);
  }

  private sanitizeUrl(value: string): string {
    try {
      return normalizeApiUrl(value).replace(/\/+$/, "");
    } catch {
      return "";
    }
  }

  private async buildHeaders(jsonBody: boolean): Promise<Record<string, string>> {
    const headers: Record<string, string> = {};
    if (jsonBody) headers["Content-Type"] = "application/json";
    const token = await this.auth.getAccessToken().catch(() => null);
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    } else {
      headers["X-Easy-Latex-Device"] = await this.device.getId();
    }
    return headers;
  }

  async status(signal?: AbortSignal): Promise<AiServiceStatus> {
    if (!this.apiUrl) {
      return {
        available: false,
        tier: "unavailable",
        guestAllowed: false,
        configuredProviders: [],
        message: "AI backend URL is not configured."
      };
    }

    let response: Response;
    try {
      const headers = await this.buildHeaders(false);
      response = await this.fetchImpl(`${this.apiUrl}/ai/status`, {
        method: "GET",
        headers,
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000)
      });
    } catch {
      return {
        available: false,
        tier: "unavailable",
        guestAllowed: false,
        configuredProviders: [],
        message: "Could not reach the Easy LaTeX AI service. Check your internet connection and retry."
      };
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return {
        available: false,
        tier: "unavailable",
        guestAllowed: false,
        configuredProviders: [],
        message: response.status === 404
          ? "The connected backend does not support Easy LaTeX AI yet."
          : "Easy LaTeX AI is temporarily unavailable."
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
          : [],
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
        configuredProviders: [],
        message: "Received an invalid status response from the AI service."
      };
    }
  }

  async *streamTurn(request: AiGatewayTurnRequest, signal: AbortSignal): AsyncGenerator<AiGatewayEvent> {
    if (!this.apiUrl) {
      throw new GatewayTurnError("AI backend URL is not configured.", "unconfigured");
    }

    const headers = await this.buildHeaders(true);
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.apiUrl}/ai/turn`, {
        method: "POST",
        headers,
        body: JSON.stringify(request),
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)])
      });
    } catch {
      if (signal.aborted) {
        throw new GatewayTurnError("Response stopped.", "cancelled");
      }
      throw new GatewayTurnError(
        "Could not reach the Easy LaTeX AI service. Check your connection and try again.",
        "network",
        false,
        true
      );
    }

    if (!response.ok) {
      let payload: ErrorPayload = {};
      try {
        payload = (await response.json()) as ErrorPayload;
      } catch {
        // Ignore non-JSON error payloads.
      }
      const code = asErrorCode(payload.code, defaultCodeForStatus(response.status));
      const message = typeof payload.message === "string" && payload.message.trim()
        ? payload.message
        : "The AI request could not be completed. Please try again.";
      throw new GatewayTurnError(
        message,
        code,
        payload.requiresSignIn === true,
        payload.retryable === true || response.status >= 500
      );
    }

    if (!response.body) {
      throw new GatewayTurnError("The AI service returned an empty stream.", "provider_unavailable", false, true);
    }

    for await (const event of parseSseEvents(response.body)) {
      if (signal.aborted) {
        throw new GatewayTurnError("Response stopped.", "cancelled");
      }
      yield event;
    }
  }
}
