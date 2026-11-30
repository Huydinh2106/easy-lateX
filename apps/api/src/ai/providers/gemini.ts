import type {
  AiContentBlock,
  AiGatewayEvent,
  AiGatewayStopReason,
  AiGatewayTurnRequest,
  AiGatewayUsage,
  AiLlmMessage
} from '@easy-latex/shared-types';
import { parseSseStream } from '../sse';
import { UpstreamProviderError, type UpstreamProviderConfig, type UpstreamStreamOptions } from '../types';

interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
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

function sanitizeGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === '$schema' || key === 'additionalProperties' || key === '$defs' || key === 'definitions') continue;
    result[key] = sanitizeGeminiSchema(value);
  }
  return result;
}

function toGeminiParts(blocks: AiContentBlock[]): GeminiPart[] {
  const parts: GeminiPart[] = [];
  for (const block of blocks) {
    if (block.type === 'text') {
      if (block.text.length > 0) parts.push({ text: block.text });
    } else if (block.type === 'image') {
      parts.push({ inlineData: { mimeType: block.mimeType, data: block.dataBase64 } });
    } else if (block.type === 'tool-call') {
      parts.push({
        functionCall: { name: block.name, args: block.arguments },
        ...(block.thoughtSignature ? { thoughtSignature: block.thoughtSignature } : {})
      });
    } else if (block.type === 'tool-result') {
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

function toGeminiContents(messages: AiLlmMessage[]): GeminiContent[] {
  const contents: GeminiContent[] = [];
  for (const message of messages) {
    const role: 'user' | 'model' = message.role === 'assistant' ? 'model' : 'user';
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

function classifyGeminiStatus(status: number, providerId: string): UpstreamProviderError {
  if (status === 429) {
    return new UpstreamProviderError('The AI provider is temporarily rate limited.', 'rate_limited', status, true, providerId);
  }
  if (status === 401 || status === 403) {
    return new UpstreamProviderError('The AI provider credentials could not be verified.', 'unauthorized', status, false, providerId);
  }
  if (status === 400 || status === 404) {
    return new UpstreamProviderError('The AI request could not be processed by this model.', 'invalid_request', status, status === 404, providerId);
  }
  return new UpstreamProviderError('The AI provider is temporarily unavailable.', 'provider_unavailable', status, status >= 500 || status === 408, providerId);
}

export async function* streamGeminiTurn(
  config: UpstreamProviderConfig,
  request: AiGatewayTurnRequest,
  options: UpstreamStreamOptions
): AsyncGenerator<AiGatewayEvent> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = `${config.baseUrl}/models/${encodeURIComponent(config.model)}:streamGenerateContent?alt=sse`;
  const generationConfig: Record<string, unknown> = {};
  if (typeof request.temperature === 'number') generationConfig.temperature = request.temperature;
  if (typeof request.maxOutputTokens === 'number') generationConfig.maxOutputTokens = request.maxOutputTokens;

  const payload: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: request.systemPrompt }] },
    contents: toGeminiContents(request.messages),
    ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {})
  };
  if (request.tools && request.tools.length > 0) {
    payload.tools = [
      {
        functionDeclarations: request.tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          parameters: sanitizeGeminiSchema(tool.parameters)
        }))
      }
    ];
  }

  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': config.apiKey,
        ...(config.extraHeaders ?? {})
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)])
    });
  } catch {
    if (options.signal.aborted) {
      throw new UpstreamProviderError('Request cancelled.', 'cancelled', 499, false, config.id);
    }
    throw new UpstreamProviderError('Could not reach the AI provider.', 'provider_unavailable', 503, true, config.id);
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw classifyGeminiStatus(response.status, config.id);
  }
  if (!response.body) {
    throw new UpstreamProviderError('The AI provider returned an empty stream.', 'provider_unavailable', 502, true, config.id);
  }

  let emittedToolCall = false;
  let lastFinishReason: string | undefined;
  let lastUsage: AiGatewayUsage | undefined;

  for await (const frame of parseSseStream(response.body)) {
    const trimmed = frame.data.trim();
    if (!trimmed || trimmed === '[DONE]') continue;
    let parsed: GeminiChunk;
    try {
      parsed = JSON.parse(trimmed) as GeminiChunk;
    } catch {
      continue;
    }

    if (parsed.usageMetadata) {
      lastUsage = {
        ...(typeof parsed.usageMetadata.promptTokenCount === 'number' ? { inputTokens: parsed.usageMetadata.promptTokenCount } : {}),
        ...(typeof parsed.usageMetadata.candidatesTokenCount === 'number' ? { outputTokens: parsed.usageMetadata.candidatesTokenCount } : {}),
        ...(typeof parsed.usageMetadata.cachedContentTokenCount === 'number' ? { cachedTokens: parsed.usageMetadata.cachedContentTokenCount } : {})
      };
    }

    const candidate = parsed.candidates?.[0];
    if (!candidate) continue;
    if (candidate.finishReason) lastFinishReason = candidate.finishReason;

    for (const part of candidate.content?.parts ?? []) {
      if (typeof part.text === 'string' && part.text.length > 0) {
        yield part.thought ? { type: 'thinking-delta', text: part.text } : { type: 'text-delta', text: part.text };
      }
      if (part.functionCall?.name) {
        emittedToolCall = true;
        const args = part.functionCall.args && typeof part.functionCall.args === 'object' && !Array.isArray(part.functionCall.args)
          ? part.functionCall.args
          : {};
        yield {
          type: 'tool-call',
          call: {
            id: `call_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
            name: part.functionCall.name,
            arguments: args,
            ...(typeof part.thoughtSignature === 'string' && part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {})
          }
        };
      }
    }
  }

  if (lastUsage) yield { type: 'usage', usage: lastUsage };

  const stopReason: AiGatewayStopReason = emittedToolCall
    ? 'tool_use'
    : lastFinishReason === 'MAX_TOKENS'
      ? 'max_tokens'
      : 'end_turn';
  yield { type: 'done', stopReason };
}
