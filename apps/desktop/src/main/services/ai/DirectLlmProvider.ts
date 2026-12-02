import { randomUUID } from "node:crypto";
import type {
  AiContentBlock,
  AiErrorCode,
  AiGatewayEvent,
  AiGatewayStopReason,
  AiGatewayTurnRequest,
  AiGatewayUsage,
  AiLlmMessage,
  AiServiceStatus
} from "@easy-latex/shared-types";
import type { AiConfigService } from "./AiConfigService";
import { GatewayTurnError, type LlmTurnProvider } from "./GatewayLlmProvider";

const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const TURN_TIMEOUT_MS = 120_000;
const STATUS_TIMEOUT_MS = 4_000;

interface SseFrame {
  event?: string;
  data: string;
}

async function* parseSseFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let eventName: string | undefined;
  let dataLines: string[] = [];

  const flush = (): SseFrame | null => {
    if (dataLines.length === 0) {
      eventName = undefined;
      return null;
    }
    const frame: SseFrame = {
      ...(eventName ? { event: eventName } : {}),
      data: dataLines.join("\n")
    };
    eventName = undefined;
    dataLines = [];
    return frame;
  };

  const handleLine = (rawLine: string): SseFrame | null => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") return flush();
    if (line.startsWith(":")) return null;
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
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

function classifyHttpError(status: number, providerName: string): GatewayTurnError {
  if (status === 401 || status === 403) {
    return new GatewayTurnError(
      `${providerName} rejected the API key (HTTP ${status}). Check your key in AI Settings.`,
      "unauthorized"
    );
  }
  if (status === 429) {
    return new GatewayTurnError(
      `${providerName} is rate limited (HTTP 429). Wait a moment and try again.`,
      "rate_limited",
      false,
      true
    );
  }
  if (status === 400 || status === 404) {
    return new GatewayTurnError(
      `${providerName} could not process the request or model was not found (HTTP ${status}).`,
      "invalid_request"
    );
  }
  const code: AiErrorCode = status >= 500 ? "provider_unavailable" : "unknown";
  return new GatewayTurnError(
    `${providerName} returned an error (HTTP ${status}).`,
    code,
    false,
    status >= 500
  );
}

function normalizeOpenAiBaseUrl(baseUrl: string, appendV1IfRoot: boolean): string {
  const cleaned = baseUrl.replace(/\/+$/, "");
  if (!appendV1IfRoot) return cleaned;
  try {
    const parsed = new URL(cleaned);
    if (parsed.pathname === "" || parsed.pathname === "/") {
      return `${cleaned}/v1`;
    }
  } catch {
    // Keep cleaned value.
  }
  return cleaned;
}

function parseJsonObject(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function toOpenAiMessages(systemPrompt: string, messages: AiLlmMessage[]): Array<Record<string, unknown>> {
  const result: Array<Record<string, unknown>> = [{ role: "system", content: systemPrompt }];
  for (const message of messages) {
    if (message.role === "tool") {
      for (const block of message.blocks) {
        if (block.type === "tool-result") {
          result.push({
            role: "tool",
            tool_call_id: block.callId,
            name: block.name,
            content: block.content
          });
        }
      }
      continue;
    }

    if (message.role === "assistant") {
      const text = message.blocks
        .filter((block): block is { type: "text"; text: string } => block.type === "text")
        .map(block => block.text)
        .join("");
      const toolCalls = message.blocks
        .filter((block): block is { type: "tool-call"; id: string; name: string; arguments: Record<string, unknown> } => block.type === "tool-call")
        .map(block => ({
          id: block.id,
          type: "function",
          function: { name: block.name, arguments: JSON.stringify(block.arguments) }
        }));
      result.push({
        role: "assistant",
        content: text || (toolCalls.length > 0 ? null : ""),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
      });
      continue;
    }

    const hasImage = message.blocks.some(block => block.type === "image");
    if (!hasImage) {
      const text = message.blocks
        .filter((block): block is { type: "text"; text: string } => block.type === "text")
        .map(block => block.text)
        .join("\n");
      result.push({ role: "user", content: text });
    } else {
      const parts: Array<Record<string, unknown>> = [];
      for (const block of message.blocks) {
        if (block.type === "text" && block.text.length > 0) {
          parts.push({ type: "text", text: block.text });
        } else if (block.type === "image") {
          parts.push({
            type: "image_url",
            image_url: { url: `data:${block.mimeType};base64,${block.dataBase64}` }
          });
        }
      }
      result.push({ role: "user", content: parts });
    }
  }
  return result;
}

interface OpenAiToolCallDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface OpenAiChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: OpenAiToolCallDelta[];
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

function sanitizeGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);
  if (!schema || typeof schema !== "object") return schema;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === "$schema" || key === "additionalProperties" || key === "$defs" || key === "definitions") continue;
    result[key] = sanitizeGeminiSchema(value);
  }
  return result;
}

interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

interface GeminiChunk {
  candidates?: Array<{
    content?: { parts?: GeminiPart[] };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    cachedContentTokenCount?: number;
  };
}

function toGeminiParts(blocks: AiContentBlock[]): GeminiPart[] {
  const parts: GeminiPart[] = [];
  for (const block of blocks) {
    if (block.type === "text") {
      if (block.text.length > 0) parts.push({ text: block.text });
    } else if (block.type === "image") {
      parts.push({ inlineData: { mimeType: block.mimeType, data: block.dataBase64 } });
    } else if (block.type === "tool-call") {
      parts.push({
        functionCall: { name: block.name, args: block.arguments },
        ...(block.thoughtSignature ? { thoughtSignature: block.thoughtSignature } : {})
      });
    } else if (block.type === "tool-result") {
      parts.push({
        functionResponse: {
          name: block.name,
          response: block.isError ? { error: block.content } : { result: block.content }
        }
      });
    }
  }
  return parts;
}

function toGeminiContents(messages: AiLlmMessage[]): Array<{ role: "user" | "model"; parts: GeminiPart[] }> {
  const contents: Array<{ role: "user" | "model"; parts: GeminiPart[] }> = [];
  for (const message of messages) {
    const role: "user" | "model" = message.role === "assistant" ? "model" : "user";
    const parts = toGeminiParts(message.blocks);
    if (parts.length === 0) continue;
    const previous = contents[contents.length - 1];
    if (previous && previous.role === role) {
      previous.parts.push(...parts);
    } else {
      contents.push({ role, parts });
    }
  }
  return contents;
}

export class DirectLlmProvider implements LlmTurnProvider {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly config: AiConfigService,
    fetchImpl?: typeof fetch
  ) {
    this.fetchImpl = fetchImpl ?? fetch;
  }

  async status(signal?: AbortSignal): Promise<AiServiceStatus> {
    const settings = await this.config.getSettings();

    if (settings.providerSource === "ollama") {
      const base = normalizeOpenAiBaseUrl(settings.ollamaBaseUrl, true);
      const label = `Ollama (${settings.ollamaModel})`;
      try {
        const response = await this.fetchImpl(`${base}/models`, {
          method: "GET",
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(STATUS_TIMEOUT_MS)])
            : AbortSignal.timeout(STATUS_TIMEOUT_MS)
        });
        await response.body?.cancel().catch(() => undefined);
        if (!response.ok) {
          return {
            available: false,
            tier: "unavailable",
            guestAllowed: true,
            configuredProviders: [label],
            message: `Ollama at ${base} returned HTTP ${response.status}. Verify Ollama is running.`
          };
        }
        return {
          available: true,
          tier: "account",
          guestAllowed: true,
          configuredProviders: [label]
        };
      } catch {
        return {
          available: false,
          tier: "unavailable",
          guestAllowed: true,
          configuredProviders: [label],
          message: `Could not reach Ollama at ${base}. Start Ollama locally or switch back to Free AI in AI Settings.`
        };
      }
    }

    if (settings.providerSource === "byok-gemini") {
      const label = `Gemini BYOK (${settings.byokModel})`;
      if (!settings.hasByokApiKey) {
        return {
          available: false,
          tier: "unavailable",
          guestAllowed: true,
          configuredProviders: [label],
          message: "Enter your Gemini API key in AI Settings or switch back to Easy LaTeX Free AI."
        };
      }
      return {
        available: true,
        tier: "account",
        guestAllowed: true,
        configuredProviders: [label]
      };
    }

    if (settings.providerSource === "byok-openai") {
      const label = `BYOK (${settings.byokModel})`;
      if (!settings.hasByokApiKey) {
        return {
          available: false,
          tier: "unavailable",
          guestAllowed: true,
          configuredProviders: [label],
          message: "Enter your API key in AI Settings or switch back to Easy LaTeX Free AI."
        };
      }
      return {
        available: true,
        tier: "account",
        guestAllowed: true,
        configuredProviders: [label]
      };
    }

    return {
      available: false,
      tier: "unavailable",
      guestAllowed: false,
      configuredProviders: [],
      message: "Direct provider is not active."
    };
  }

  async *streamTurn(request: AiGatewayTurnRequest, signal: AbortSignal): AsyncGenerator<AiGatewayEvent> {
    const settings = await this.config.getSettings();

    if (settings.providerSource === "ollama") {
      const base = normalizeOpenAiBaseUrl(settings.ollamaBaseUrl, true);
      yield* this.streamOpenAiCompatible({
        providerLabel: `Ollama (${settings.ollamaModel})`,
        baseUrl: base,
        model: settings.ollamaModel,
        request,
        signal
      });
      return;
    }

    const apiKey = await this.config.getByokApiKey();
    if (!apiKey) {
      throw new GatewayTurnError(
        "No API key is saved for the selected BYOK provider. Add a key in AI Settings or switch to Free AI.",
        "unconfigured"
      );
    }

    if (settings.providerSource === "byok-gemini") {
      yield* this.streamGemini({
        providerLabel: `Gemini BYOK (${settings.byokModel})`,
        apiKey,
        model: settings.byokModel,
        request,
        signal
      });
      return;
    }

    if (settings.providerSource === "byok-openai") {
      const base = normalizeOpenAiBaseUrl(settings.byokBaseUrl, false);
      yield* this.streamOpenAiCompatible({
        providerLabel: `BYOK (${settings.byokModel})`,
        baseUrl: base,
        model: settings.byokModel,
        apiKey,
        request,
        signal
      });
      return;
    }

    throw new GatewayTurnError("Direct AI provider is not configured.", "unconfigured");
  }

  private async *streamOpenAiCompatible(options: {
    providerLabel: string;
    baseUrl: string;
    model: string;
    apiKey?: string;
    request: AiGatewayTurnRequest;
    signal: AbortSignal;
  }): AsyncGenerator<AiGatewayEvent> {
    const payload: Record<string, unknown> = {
      model: options.model,
      stream: true,
      messages: toOpenAiMessages(options.request.systemPrompt, options.request.messages),
      ...(typeof options.request.temperature === "number" ? { temperature: options.request.temperature } : {}),
      ...(typeof options.request.maxOutputTokens === "number" ? { max_tokens: options.request.maxOutputTokens } : {})
    };
    if (options.request.tools && options.request.tools.length > 0) {
      payload.tools = options.request.tools.map(tool => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters
        }
      }));
    }

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;

    let response: Response;
    try {
      response = await this.fetchImpl(`${options.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(TURN_TIMEOUT_MS)])
      });
    } catch {
      if (options.signal.aborted) {
        throw new GatewayTurnError("Response stopped.", "cancelled");
      }
      throw new GatewayTurnError(
        `Could not connect to ${options.providerLabel} at ${options.baseUrl}.`,
        "network",
        false,
        true
      );
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw classifyHttpError(response.status, options.providerLabel);
    }
    if (!response.body) {
      throw new GatewayTurnError(`${options.providerLabel} returned an empty response stream.`, "provider_unavailable", false, true);
    }

    yield { type: "meta", provider: options.providerLabel, model: options.model, fallbackUsed: false };

    const pendingCalls = new Map<number, { id: string; name: string; args: string }>();
    let finishReason: string | undefined;
    let lastUsage: AiGatewayUsage | undefined;

    for await (const frame of parseSseFrames(response.body)) {
      if (options.signal.aborted) {
        throw new GatewayTurnError("Response stopped.", "cancelled");
      }
      const trimmed = frame.data.trim();
      if (!trimmed) continue;
      if (trimmed === "[DONE]") break;

      let parsed: OpenAiChunk;
      try {
        parsed = JSON.parse(trimmed) as OpenAiChunk;
      } catch {
        continue;
      }

      if (parsed.usage) {
        lastUsage = {
          ...(typeof parsed.usage.prompt_tokens === "number" ? { inputTokens: parsed.usage.prompt_tokens } : {}),
          ...(typeof parsed.usage.completion_tokens === "number" ? { outputTokens: parsed.usage.completion_tokens } : {})
        };
      }

      const choice = parsed.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta;
      if (!delta) continue;

      const reasoning = typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0
        ? delta.reasoning_content
        : typeof delta.reasoning === "string" && delta.reasoning.length > 0
          ? delta.reasoning
          : "";
      if (reasoning) yield { type: "thinking-delta", text: reasoning };
      if (typeof delta.content === "string" && delta.content.length > 0) {
        yield { type: "text-delta", text: delta.content };
      }

      for (const toolDelta of delta.tool_calls ?? []) {
        const index = toolDelta.index ?? 0;
        const existing = pendingCalls.get(index) ?? {
          id: `call_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          name: "",
          args: ""
        };
        if (toolDelta.id) existing.id = toolDelta.id;
        if (toolDelta.function?.name) existing.name += toolDelta.function.name;
        if (toolDelta.function?.arguments) existing.args += toolDelta.function.arguments;
        pendingCalls.set(index, existing);
      }
    }

    const orderedCalls = [...pendingCalls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, call]) => call)
      .filter(call => call.name.length > 0);

    for (const call of orderedCalls) {
      yield {
        type: "tool-call",
        call: {
          id: call.id,
          name: call.name,
          arguments: parseJsonObject(call.args)
        }
      };
    }

    if (lastUsage) yield { type: "usage", usage: lastUsage };

    const stopReason: AiGatewayStopReason = orderedCalls.length > 0 || finishReason === "tool_calls"
      ? "tool_use"
      : finishReason === "length"
        ? "max_tokens"
        : "end_turn";
    yield { type: "done", stopReason };
  }

  private async *streamGemini(options: {
    providerLabel: string;
    apiKey: string;
    model: string;
    request: AiGatewayTurnRequest;
    signal: AbortSignal;
  }): AsyncGenerator<AiGatewayEvent> {
    const endpoint = `${GEMINI_BASE_URL}/models/${encodeURIComponent(options.model)}:streamGenerateContent?alt=sse`;
    const generationConfig: Record<string, unknown> = {};
    if (typeof options.request.temperature === "number") generationConfig.temperature = options.request.temperature;
    if (typeof options.request.maxOutputTokens === "number") generationConfig.maxOutputTokens = options.request.maxOutputTokens;

    const payload: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: options.request.systemPrompt }] },
      contents: toGeminiContents(options.request.messages),
      ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {})
    };
    if (options.request.tools && options.request.tools.length > 0) {
      payload.tools = [
        {
          functionDeclarations: options.request.tools.map(tool => ({
            name: tool.name,
            description: tool.description,
            parameters: sanitizeGeminiSchema(tool.parameters)
          }))
        }
      ];
    }

    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": options.apiKey
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(TURN_TIMEOUT_MS)])
      });
    } catch {
      if (options.signal.aborted) {
        throw new GatewayTurnError("Response stopped.", "cancelled");
      }
      throw new GatewayTurnError("Could not reach the Gemini API.", "network", false, true);
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw classifyHttpError(response.status, options.providerLabel);
    }
    if (!response.body) {
      throw new GatewayTurnError(`${options.providerLabel} returned an empty stream.`, "provider_unavailable", false, true);
    }

    yield { type: "meta", provider: options.providerLabel, model: options.model, fallbackUsed: false };

    let emittedToolCall = false;
    let lastFinishReason: string | undefined;
    let lastUsage: AiGatewayUsage | undefined;

    for await (const frame of parseSseFrames(response.body)) {
      if (options.signal.aborted) {
        throw new GatewayTurnError("Response stopped.", "cancelled");
      }
      const trimmed = frame.data.trim();
      if (!trimmed || trimmed === "[DONE]") continue;
      let parsed: GeminiChunk;
      try {
        parsed = JSON.parse(trimmed) as GeminiChunk;
      } catch {
        continue;
      }

      if (parsed.usageMetadata) {
        lastUsage = {
          ...(typeof parsed.usageMetadata.promptTokenCount === "number" ? { inputTokens: parsed.usageMetadata.promptTokenCount } : {}),
          ...(typeof parsed.usageMetadata.candidatesTokenCount === "number" ? { outputTokens: parsed.usageMetadata.candidatesTokenCount } : {}),
          ...(typeof parsed.usageMetadata.cachedContentTokenCount === "number" ? { cachedTokens: parsed.usageMetadata.cachedContentTokenCount } : {})
        };
      }

      const candidate = parsed.candidates?.[0];
      if (!candidate) continue;
      if (candidate.finishReason) lastFinishReason = candidate.finishReason;

      for (const part of candidate.content?.parts ?? []) {
        if (typeof part.text === "string" && part.text.length > 0) {
          yield part.thought ? { type: "thinking-delta", text: part.text } : { type: "text-delta", text: part.text };
        }
        if (part.functionCall?.name) {
          emittedToolCall = true;
          const args = part.functionCall.args && typeof part.functionCall.args === "object" && !Array.isArray(part.functionCall.args)
            ? part.functionCall.args
            : {};
          yield {
            type: "tool-call",
            call: {
              id: `call_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
              name: part.functionCall.name,
              arguments: args,
              ...(typeof part.thoughtSignature === "string" && part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {})
            }
          };
        }
      }
    }

    if (lastUsage) yield { type: "usage", usage: lastUsage };

    const stopReason: AiGatewayStopReason = emittedToolCall
      ? "tool_use"
      : lastFinishReason === "MAX_TOKENS"
        ? "max_tokens"
        : "end_turn";
    yield { type: "done", stopReason };
  }
}
