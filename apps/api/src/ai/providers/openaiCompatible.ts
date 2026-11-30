import type {
  AiGatewayEvent,
  AiGatewayStopReason,
  AiGatewayTurnRequest,
  AiGatewayUsage,
  AiLlmMessage
} from '@easy-latex/shared-types';
import { parseSseStream } from '../sse';
import { UpstreamProviderError, type UpstreamProviderConfig, type UpstreamStreamOptions } from '../types';

interface OpenAiToolCallDelta {
  index?: number;
  id?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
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

function toOpenAiMessages(systemPrompt: string, messages: AiLlmMessage[]): Array<Record<string, unknown>> {
  const result: Array<Record<string, unknown>> = [{ role: 'system', content: systemPrompt }];
  for (const message of messages) {
    if (message.role === 'tool') {
      for (const block of message.blocks) {
        if (block.type === 'tool-result') {
          result.push({
            role: 'tool',
            tool_call_id: block.callId,
            name: block.name,
            content: block.content
          });
        }
      }
      continue;
    }

    if (message.role === 'assistant') {
      const text = message.blocks
        .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
        .map(block => block.text)
        .join('');
      const toolCalls = message.blocks
        .filter((block): block is { type: 'tool-call'; id: string; name: string; arguments: Record<string, unknown> } => block.type === 'tool-call')
        .map(block => ({
          id: block.id,
          type: 'function',
          function: { name: block.name, arguments: JSON.stringify(block.arguments) }
        }));
      result.push({
        role: 'assistant',
        content: text || (toolCalls.length > 0 ? null : ''),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
      });
      continue;
    }

    const hasImage = message.blocks.some(block => block.type === 'image');
    if (!hasImage) {
      const text = message.blocks
        .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
        .map(block => block.text)
        .join('\n');
      result.push({ role: 'user', content: text });
    } else {
      const parts: Array<Record<string, unknown>> = [];
      for (const block of message.blocks) {
        if (block.type === 'text' && block.text.length > 0) {
          parts.push({ type: 'text', text: block.text });
        } else if (block.type === 'image') {
          parts.push({
            type: 'image_url',
            image_url: { url: `data:${block.mimeType};base64,${block.dataBase64}` }
          });
        }
      }
      result.push({ role: 'user', content: parts });
    }
  }
  return result;
}

function classifyOpenAiStatus(status: number, providerId: string): UpstreamProviderError {
  if (status === 429) {
    return new UpstreamProviderError('The AI provider is temporarily rate limited.', 'rate_limited', status, true, providerId);
  }
  if (status === 401 || status === 403) {
    return new UpstreamProviderError('The AI provider credentials could not be verified.', 'unauthorized', status, false, providerId);
  }
  if (status === 402) {
    return new UpstreamProviderError('The AI provider quota is temporarily exhausted.', 'quota_exceeded', status, true, providerId);
  }
  if (status === 400 || status === 404) {
    return new UpstreamProviderError('The AI request could not be processed by this model.', 'invalid_request', status, status === 404, providerId);
  }
  return new UpstreamProviderError('The AI provider is temporarily unavailable.', 'provider_unavailable', status, status >= 500 || status === 408, providerId);
}

function parseArgumentsObject(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function* streamOpenAiCompatibleTurn(
  config: UpstreamProviderConfig,
  request: AiGatewayTurnRequest,
  options: UpstreamStreamOptions
): AsyncGenerator<AiGatewayEvent> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = `${config.baseUrl}/chat/completions`;
  const payload: Record<string, unknown> = {
    model: config.model,
    stream: true,
    messages: toOpenAiMessages(request.systemPrompt, request.messages),
    ...(typeof request.temperature === 'number' ? { temperature: request.temperature } : {}),
    ...(typeof request.maxOutputTokens === 'number' ? { max_tokens: request.maxOutputTokens } : {})
  };
  if (request.tools && request.tools.length > 0) {
    payload.tools = request.tools.map(tool => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters
      }
    }));
  }

  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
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
    throw classifyOpenAiStatus(response.status, config.id);
  }
  if (!response.body) {
    throw new UpstreamProviderError('The AI provider returned an empty stream.', 'provider_unavailable', 502, true, config.id);
  }

  const pendingCalls = new Map<number, { id: string; name: string; args: string }>();
  let finishReason: string | undefined;
  let lastUsage: AiGatewayUsage | undefined;

  for await (const frame of parseSseStream(response.body)) {
    const trimmed = frame.data.trim();
    if (!trimmed) continue;
    if (trimmed === '[DONE]') break;

    let parsed: OpenAiChunk;
    try {
      parsed = JSON.parse(trimmed) as OpenAiChunk;
    } catch {
      continue;
    }

    if (parsed.usage) {
      lastUsage = {
        ...(typeof parsed.usage.prompt_tokens === 'number' ? { inputTokens: parsed.usage.prompt_tokens } : {}),
        ...(typeof parsed.usage.completion_tokens === 'number' ? { outputTokens: parsed.usage.completion_tokens } : {})
      };
    }

    const choice = parsed.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;

    const delta = choice.delta;
    if (!delta) continue;
    const reasoning = typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0
      ? delta.reasoning_content
      : typeof delta.reasoning === 'string' && delta.reasoning.length > 0
        ? delta.reasoning
        : '';
    if (reasoning) {
      yield { type: 'thinking-delta', text: reasoning };
    }
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      yield { type: 'text-delta', text: delta.content };
    }
    for (const toolDelta of delta.tool_calls ?? []) {
      const index = toolDelta.index ?? 0;
      const existing = pendingCalls.get(index) ?? {
        id: `call_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        name: '',
        args: ''
      };
      if (toolDelta.id) existing.id = toolDelta.id;
      if (toolDelta.function?.name) existing.name += toolDelta.function.name;
      if (toolDelta.function?.arguments) existing.args += toolDelta.function.arguments;
      pendingCalls.set(index, existing);
    }
  }

  const orderedCalls = [...pendingCalls.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, value]) => value)
    .filter(value => value.name.length > 0);

  for (const call of orderedCalls) {
    yield {
      type: 'tool-call',
      call: {
        id: call.id,
        name: call.name,
        arguments: parseArgumentsObject(call.args)
      }
    };
  }

  if (lastUsage) yield { type: 'usage', usage: lastUsage };

  const stopReason: AiGatewayStopReason = orderedCalls.length > 0 || finishReason === 'tool_calls'
    ? 'tool_use'
    : finishReason === 'length'
      ? 'max_tokens'
      : 'end_turn';
  yield { type: 'done', stopReason };
}
