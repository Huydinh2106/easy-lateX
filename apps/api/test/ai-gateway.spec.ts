import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Account, AiGatewayEvent, AiGatewayTurnRequest } from '@easy-latex/shared-types';
import { createAiGateway } from '../src/ai/aiRoutes';
import { FreeTierRouter } from '../src/ai/router';
import { parseSseStream } from '../src/ai/sse';
import { loadAiGatewayConfig } from '../src/ai/types';
import { ApiError } from '../src/store';

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    }
  });
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' }
  });
}

async function collectGatewayEvents(response: Response): Promise<AiGatewayEvent[]> {
  const events: AiGatewayEvent[] = [];
  for await (const frame of parseSseStream(response.body!)) {
    events.push(JSON.parse(frame.data) as AiGatewayEvent);
  }
  return events;
}

const sampleRequest: AiGatewayTurnRequest = {
  systemPrompt: 'You are Easy LaTeX AI.',
  messages: [{ role: 'user', blocks: [{ type: 'text', text: 'Xin chào LaTeX' }] }]
};

const account: Account = { id: randomUUID(), email: 'writer@example.test', displayName: 'Writer' };

describe('Free-Tier AI Gateway & Router', () => {
  it('streams Gemini SSE responses with header auth, Vietnamese UTF-8 text, and tool calls', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      sseResponse([
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Xin chào ' }] } }] })}\n\n`,
        `data: ${JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: 'bạn!' },
                  { functionCall: { name: 'read_file', args: { path: 'main.tex' } } }
                ]
              },
              finishReason: 'STOP'
            }
          ],
          usageMetadata: { promptTokenCount: 42, candidatesTokenCount: 15 }
        })}\n\n`
      ])
    );

    const config = loadAiGatewayConfig({
      GEMINI_API_KEY: 'secret-gemini-key',
      AI_PROVIDER_ORDER: 'gemini_primary'
    });
    const router = new FreeTierRouter(config, { fetchImpl: fetchMock });

    const events: AiGatewayEvent[] = [];
    for await (const event of router.streamTurn(
      {
        ...sampleRequest,
        tools: [{ name: 'read_file', description: 'Read file', parameters: { type: 'object', additionalProperties: false, properties: { path: { type: 'string' } } } }]
      },
      new AbortController().signal,
      14
    )) {
      events.push(event);
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    const urlText = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
    expect(urlText).not.toContain('secret-gemini-key');
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('secret-gemini-key');
    const sentBody = JSON.parse(typeof init?.body === 'string' ? init.body : '') as { tools: Array<{ functionDeclarations: Array<{ parameters: Record<string, unknown> }> }> };
    expect(sentBody.tools[0]!.functionDeclarations[0]!.parameters).not.toHaveProperty('additionalProperties');

    expect(events[0]).toEqual({
      type: 'meta',
      provider: 'Gemini',
      model: 'gemini-flash-latest',
      fallbackUsed: false,
      remainingDaily: 14
    });
    expect(events.filter(event => event.type === 'text-delta')).toEqual([
      { type: 'text-delta', text: 'Xin chào ' },
      { type: 'text-delta', text: 'bạn!' }
    ]);
    const toolEvent = events.find(event => event.type === 'tool-call');
    expect(toolEvent).toMatchObject({
      type: 'tool-call',
      call: { name: 'read_file', arguments: { path: 'main.tex' } }
    });
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'tool_use' });
  });

  it('automatically fails over from Gemini 429 to Groq (OpenAI-compatible), assembles tool calls, and cools down primary', async () => {
    let clock = 1_000_000;
    const fetchMock = vi.fn<typeof fetch>()
      // Call 1: Gemini returns 429 rate limited
      .mockResolvedValueOnce(Response.json({ error: { message: 'quota exceeded secret-detail' } }, { status: 429 }))
      // Call 2: Groq succeeds and streams text + chunked tool call
      .mockResolvedValueOnce(
        sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Đã chuyển ' } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'sang Groq.' } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'list_files', arguments: '{"dir":' } }] } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"."}' } }] }, finish_reason: 'tool_calls' }] })}\n\n`,
          'data: [DONE]\n\n'
        ])
      )
      // Call 3: Next turn within cooldown goes directly to Groq first!
      .mockResolvedValueOnce(
        sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Trực tiếp Groq' }, finish_reason: 'stop' }] })}\n\n`,
          'data: [DONE]\n\n'
        ])
      );

    const config = loadAiGatewayConfig({
      AI_PROVIDER_ORDER: 'gemini_primary,groq',
      GEMINI_API_KEY: 'gem-key',
      GROQ_API_KEY: 'groq-key',
      AI_PROVIDER_COOLDOWN_MS: '60000'
    });
    const router = new FreeTierRouter(config, { fetchImpl: fetchMock, now: () => clock });

    const firstEvents: AiGatewayEvent[] = [];
    for await (const event of router.streamTurn(sampleRequest, new AbortController().signal)) {
      firstEvents.push(event);
    }

    expect(firstEvents[0]).toMatchObject({ type: 'meta', provider: 'Groq', fallbackUsed: true });
    expect(firstEvents.find(event => event.type === 'tool-call')).toEqual({
      type: 'tool-call',
      call: { id: 'call_1', name: 'list_files', arguments: { dir: '.' } }
    });

    clock += 10_000;
    const secondEvents: AiGatewayEvent[] = [];
    for await (const event of router.streamTurn(sampleRequest, new AbortController().signal)) {
      secondEvents.push(event);
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const thirdUrl = fetchMock.mock.calls[2]![0];
    expect(typeof thirdUrl === 'string' ? thirdUrl : thirdUrl instanceof URL ? thirdUrl.toString() : thirdUrl.url).toContain('api.groq.com');
    expect(secondEvents[0]).toMatchObject({ type: 'meta', provider: 'Groq', fallbackUsed: false });
  });

  it('routes vision requests only to vision-capable providers', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      sseResponse([
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Đọc được công thức.' }] }, finishReason: 'STOP' }] })}\n\n`
      ])
    );

    const config = loadAiGatewayConfig({
      AI_PROVIDER_ORDER: 'groq,gemini_primary',
      GROQ_API_KEY: 'groq-key',
      GEMINI_API_KEY: 'gem-key'
    });
    const router = new FreeTierRouter(config, { fetchImpl: fetchMock });

    const visionRequest: AiGatewayTurnRequest = {
      systemPrompt: 'Read math.',
      messages: [
        {
          role: 'user',
          blocks: [
            { type: 'text', text: 'Chuyển ảnh sang LaTeX' },
            { type: 'image', mimeType: 'image/png', dataBase64: 'AQID' }
          ]
        }
      ]
    };
    const events: AiGatewayEvent[] = [];
    for await (const event of router.streamTurn(visionRequest, new AbortController().signal)) {
      events.push(event);
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const visionUrl = fetchMock.mock.calls[0]![0];
    expect(typeof visionUrl === 'string' ? visionUrl : visionUrl instanceof URL ? visionUrl.toString() : visionUrl.url).toContain('generativelanguage.googleapis.com');
    expect(events[0]).toMatchObject({ type: 'meta', provider: 'Gemini', fallbackUsed: false });
  });

  it('enforces guest and account quotas cleanly without exposing secrets or downgrading invalid tokens', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() =>
      Promise.resolve(
        sseResponse([
          `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] }, finishReason: 'STOP' }] })}\n\n`
        ])
      )
    );
    const verify = vi.fn<(token: string) => Promise<Account>>(token => {
      if (token === 'valid-jwt') return Promise.resolve(account);
      return Promise.reject(new ApiError(401, 'Invalid token'));
    });

    const gateway = createAiGateway(
      {
        AI_PROVIDER_ORDER: 'gemini_primary',
        GEMINI_API_KEY: 'secret-free-key',
        AI_ALLOW_GUEST: 'true',
        AI_GUEST_DAILY_TURNS: '2',
        AI_USER_DAILY_TURNS: '5'
      },
      verify,
      { routerDeps: { fetchImpl: fetchMock } }
    );

    const guestHeaders = { 'X-Easy-Latex-Device': 'device-1234567890abcdef' };
    const statusBefore = await gateway.status(new Request('https://example.test/ai/status', { headers: guestHeaders }));
    expect(statusBefore).toMatchObject({ available: true, tier: 'guest', dailyLimit: 2, remainingDaily: 2 });

    // 2 guest turns succeed
    for (let index = 0; index < 2; index++) {
      const response = await gateway.turn(
        new Request('https://example.test/ai/turn', { method: 'POST', headers: guestHeaders }),
        sampleRequest
      );
      expect(response.status).toBe(200);
      const events = await collectGatewayEvents(response);
      expect(events.some(event => event.type === 'text-delta' && event.text === 'OK')).toBe(true);
    }

    // 3rd guest turn hits quota_exceeded with requiresSignIn: true
    const blocked = await gateway.turn(
      new Request('https://example.test/ai/turn', { method: 'POST', headers: guestHeaders }),
      sampleRequest
    );
    expect(blocked.status).toBe(429);
    const blockedBody = (await blocked.json()) as { code: string; requiresSignIn?: boolean };
    expect(blockedBody.code).toBe('quota_exceeded');
    expect(blockedBody.requiresSignIn).toBe(true);

    // Invalid Bearer token must NOT fall back to guest
    const rejected = await gateway.turn(
      new Request('https://example.test/ai/turn', {
        method: 'POST',
        headers: { ...guestHeaders, Authorization: 'Bearer expired-jwt' }
      }),
      sampleRequest
    );
    expect(rejected.status).toBe(401);

    // Valid signed-in account gets its own higher quota
    const authed = await gateway.turn(
      new Request('https://example.test/ai/turn', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-jwt' }
      }),
      sampleRequest
    );
    expect(authed.status).toBe(200);
    const authedEvents = await collectGatewayEvents(authed);
    expect(authedEvents[0]).toMatchObject({ type: 'meta', remainingDaily: 4 });
  });
});
