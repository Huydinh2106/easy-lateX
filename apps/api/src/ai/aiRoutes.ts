import { z } from 'zod';
import type { Pool } from 'pg';
import type { AiErrorCode, AiGatewayEvent, AiGatewayTurnRequest, AiServiceStatus } from '@easy-latex/shared-types';
import type { VerifyAccount } from '../server';
import { ApiError } from '../store';
import type { EdgeEnvironment } from '../edge-runtime';
import { AiRateLimiter, type AiQuotaTier } from './rateLimit';
import { FreeTierRouter, type RouterDependencies } from './router';
import { formatSseEvent } from './sse';
import { loadAiGatewayConfig, UpstreamProviderError, type AiGatewayConfig } from './types';

const contentBlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().max(250_000) }),
  z.object({
    type: z.literal('image'),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
    dataBase64: z.string().min(1).max(14 * 1024 * 1024)
  }),
  z.object({
    type: z.literal('tool-call'),
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
    arguments: z.record(z.string(), z.unknown()),
    thoughtSignature: z.string().max(16_384).optional()
  }),
  z.object({
    type: z.literal('tool-result'),
    callId: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
    content: z.string().max(250_000),
    isError: z.boolean().optional()
  })
]);

const llmMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'tool']),
  blocks: z.array(contentBlockSchema).min(1).max(32)
});

const toolDefinitionSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().min(1).max(2048),
  parameters: z.record(z.string(), z.unknown())
});

export const aiTurnRequestSchema = z.object({
  systemPrompt: z.string().min(1).max(80_000),
  messages: z.array(llmMessageSchema).min(1).max(80),
  tools: z.array(toolDefinitionSchema).max(40).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxOutputTokens: z.number().int().min(1).max(32_768).optional(),
  requireVision: z.boolean().optional()
});

interface CallerIdentity {
  subject: string;
  tier: AiQuotaTier;
}

export interface AiGatewayService {
  status(request: Request): Promise<AiServiceStatus>;
  turn(request: Request, body: unknown): Promise<Response>;
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const realIp = request.headers.get('x-real-ip')?.trim();
  return forwarded || realIp || 'local';
}

function deviceToken(request: Request): string {
  const raw = request.headers.get('x-easy-latex-device')?.trim() ?? '';
  return /^[a-zA-Z0-9_-]{12,128}$/.test(raw) ? raw : '';
}

function errorJson(
  status: number,
  code: AiErrorCode,
  message: string,
  extra: { requiresSignIn?: boolean; retryable?: boolean } = {}
): Response {
  return Response.json(
    {
      code,
      message,
      ...(extra.requiresSignIn ? { requiresSignIn: true } : {}),
      ...(extra.retryable ? { retryable: true } : {})
    },
    { status, headers: { 'Cache-Control': 'no-store' } }
  );
}

function isAiGatewayConfig(value: EdgeEnvironment | AiGatewayConfig): value is AiGatewayConfig {
  return Array.isArray((value as Partial<AiGatewayConfig>).providers);
}

export function createAiGateway(
  envOrConfig: EdgeEnvironment | AiGatewayConfig,
  verify: VerifyAccount,
  options: { pool?: Pool; routerDeps?: RouterDependencies; now?: () => number } = {}
): AiGatewayService {
  const config: AiGatewayConfig = isAiGatewayConfig(envOrConfig)
    ? envOrConfig
    : loadAiGatewayConfig(envOrConfig);
  const router = new FreeTierRouter(config, options.routerDeps);
  const limiter = new AiRateLimiter(config, options.pool, options.now);

  async function resolveCaller(request: Request): Promise<CallerIdentity | null> {
    const authorization = request.headers.get('authorization');
    if (authorization) {
      if (!authorization.startsWith('Bearer ') || authorization.length > 8192) {
        throw new ApiError(401, 'Please sign in again to continue using Easy LaTeX AI.');
      }
      const account = await verify(authorization.slice(7));
      return { subject: `user:${account.id}`, tier: 'account' };
    }
    if (!config.allowGuest) return null;
    const token = deviceToken(request);
    const fingerprint = await sha256Hex(`${token || 'anon'}|${clientIp(request)}`);
    return { subject: `guest:${fingerprint.slice(0, 32)}`, tier: 'guest' };
  }

  return {
    async status(request: Request): Promise<AiServiceStatus> {
      const providers = router.configuredLabels();
      if (!router.hasProviders()) {
        return {
          available: false,
          tier: 'unavailable',
          guestAllowed: config.allowGuest,
          configuredProviders: [],
          message: 'AI service is not configured on the backend yet.'
        };
      }

      let caller: CallerIdentity | null;
      try {
        caller = await resolveCaller(request);
      } catch {
        return {
          available: false,
          tier: 'unavailable',
          guestAllowed: config.allowGuest,
          configuredProviders: providers,
          requiresSignIn: true,
          message: 'Your session expired. Sign in again to use Easy LaTeX AI.'
        };
      }

      if (!caller) {
        return {
          available: false,
          tier: 'unavailable',
          guestAllowed: false,
          configuredProviders: providers,
          requiresSignIn: true,
          message: 'Sign in with a free Easy LaTeX account to use AI.'
        };
      }

      const quota = await limiter.inspect(caller.subject, caller.tier);
      const exhausted = quota.remainingDaily <= 0;
      return {
        available: !exhausted,
        tier: caller.tier,
        guestAllowed: config.allowGuest,
        configuredProviders: providers,
        dailyLimit: quota.dailyLimit,
        dailyUsed: quota.dailyUsed,
        remainingDaily: quota.remainingDaily,
        ...(exhausted && caller.tier === 'guest' ? { requiresSignIn: true } : {}),
        ...(exhausted
          ? {
              message: caller.tier === 'guest'
                ? 'You have used all free guest AI messages for today. Sign in with a free Easy LaTeX account for a higher daily limit.'
                : 'You have reached today’s free AI message limit. Your quota resets at 00:00 UTC.'
            }
          : {})
      };
    },

    async turn(request: Request, rawBody: unknown): Promise<Response> {
      if (!router.hasProviders()) {
        return errorJson(503, 'unconfigured', 'AI service is not configured on the server yet.');
      }

      let caller: CallerIdentity | null;
      try {
        caller = await resolveCaller(request);
      } catch (error) {
        const message = error instanceof ApiError ? error.message : 'Please sign in to continue using Easy LaTeX AI.';
        return errorJson(401, 'unauthorized', message, { requiresSignIn: true });
      }
      if (!caller) {
        return errorJson(401, 'unauthorized', 'Sign in with a free Easy LaTeX account to use AI.', { requiresSignIn: true });
      }

      const parsed = aiTurnRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        return errorJson(400, 'invalid_request', 'Invalid AI turn request.');
      }
      const turnRequest: AiGatewayTurnRequest = parsed.data;

      const quota = await limiter.consume(caller.subject, caller.tier);
      if (!quota.allowed) {
        if (quota.reason === 'rate_limited') {
          return errorJson(
            429,
            'rate_limited',
            'You are sending messages too quickly. Please wait a few seconds and try again.',
            { retryable: true }
          );
        }
        return errorJson(
          429,
          'quota_exceeded',
          caller.tier === 'guest'
            ? 'You have used all free guest AI messages for today. Sign in with a free Easy LaTeX account to continue.'
            : 'You have reached today’s free AI message limit. Your quota resets at 00:00 UTC.',
          { requiresSignIn: caller.tier === 'guest' }
        );
      }

      const encoder = new TextEncoder();
      const abort = new AbortController();
      const onRequestAbort = () => abort.abort();
      request.signal.addEventListener('abort', onRequestAbort, { once: true });

      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          let closed = false;
          const send = (event: AiGatewayEvent) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(formatSseEvent(event)));
            } catch {
              closed = true;
              abort.abort();
            }
          };

          try {
            for await (const event of router.streamTurn(turnRequest, abort.signal, quota.remainingDaily)) {
              send(event);
            }
          } catch (caught) {
            if (!abort.signal.aborted) {
              const err = caught instanceof UpstreamProviderError
                ? caught
                : new UpstreamProviderError('The AI request could not be completed. Please try again.', 'unknown', 500, false, 'none');
              send({
                type: 'error',
                code: err.code,
                message: err.message,
                retryable: err.retryable
              });
            }
          } finally {
            request.signal.removeEventListener('abort', onRequestAbort);
            if (!closed) {
              closed = true;
              try { controller.close(); } catch { /* Stream already closed. */ }
            }
          }
        },
        cancel() {
          request.signal.removeEventListener('abort', onRequestAbort);
          abort.abort();
        }
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no'
        }
      });
    }
  };
}

/** Lightweight local dev runtime serving /health, /ai/status, and /ai/turn without requiring local PostgreSQL/Supabase. */
export function createStandaloneAiRuntime(env: EdgeEnvironment) {
  const gateway = createAiGateway(env, () => Promise.reject(new ApiError(401, 'Sign-in verification requires Supabase Auth configuration.')));
  const prefixes = ['/functions/v1/easy-latex-api', '/easy-latex-api'];

  return {
    async fetch(request: Request): Promise<Response> {
      let pathname = new URL(request.url).pathname;
      for (const prefix of prefixes) {
        if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
          pathname = pathname.slice(prefix.length) || '/';
          break;
        }
      }
      if (request.method === 'GET' && pathname === '/health') {
        return Response.json({ status: 'ok', runtime: 'local-ai-gateway' }, { headers: { 'Cache-Control': 'no-store' } });
      }
      if (request.method === 'GET' && pathname === '/ai/status') {
        return Response.json(await gateway.status(request), { headers: { 'Cache-Control': 'no-store' } });
      }
      if (request.method === 'POST' && pathname === '/ai/turn') {
        let parsedBody: unknown;
        try {
          parsedBody = await request.json();
        } catch {
          return errorJson(400, 'invalid_request', 'Invalid JSON body.');
        }
        return gateway.turn(request, parsedBody);
      }
      return Response.json({ message: 'Route not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    },
    close(): Promise<void> {
      return Promise.resolve();
    }
  };
}

