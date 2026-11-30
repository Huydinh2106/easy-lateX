import type { AiErrorCode, AiGatewayEvent, AiGatewayTurnRequest, AiProviderKind } from '@easy-latex/shared-types';
import type { EdgeEnvironment } from '../edge-runtime';

export interface UpstreamProviderConfig {
  id: string;
  label: string;
  kind: AiProviderKind;
  apiKey: string;
  baseUrl: string;
  model: string;
  supportsVision: boolean;
  supportsTools: boolean;
  extraHeaders?: Record<string, string>;
}

export interface AiGatewayConfig {
  providers: UpstreamProviderConfig[];
  allowGuest: boolean;
  guestDailyTurns: number;
  userDailyTurns: number;
  guestRpm: number;
  userRpm: number;
  providerCooldownMs: number;
  upstreamTimeoutMs: number;
}

export interface UpstreamStreamOptions {
  fetchImpl?: typeof fetch;
  signal: AbortSignal;
  timeoutMs: number;
}

export type UpstreamProviderStream = (
  config: UpstreamProviderConfig,
  request: AiGatewayTurnRequest,
  options: UpstreamStreamOptions
) => AsyncGenerator<AiGatewayEvent>;

export class UpstreamProviderError extends Error {
  constructor(
    message: string,
    readonly code: AiErrorCode,
    readonly status: number,
    readonly retryable: boolean,
    readonly providerId: string
  ) {
    super(message);
    this.name = 'UpstreamProviderError';
  }
}

const DEFAULT_PROVIDER_ORDER = ['gemini_primary', 'gemini_lite', 'groq', 'groq_fallback', 'openrouter', 'cerebras', 'mistral'];

function positiveInt(value: string | undefined, fallback: number, min: number, max: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.min(max, parsed);
}

function cleanUrl(value: string | undefined, fallback: string): string {
  const raw = (value?.trim() || fallback).replace(/\/+$/, '');
  const parsed = new URL(raw);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported AI provider URL protocol: ${parsed.protocol}`);
  }
  return raw;
}

function buildProvider(id: string, env: EdgeEnvironment): UpstreamProviderConfig | null {
  switch (id) {
    case 'gemini_primary':
    case 'gemini': {
      const apiKey = env.GEMINI_API_KEY?.trim();
      if (!apiKey) return null;
      return {
        id: 'gemini_primary',
        label: 'Gemini',
        kind: 'gemini',
        apiKey,
        baseUrl: cleanUrl(env.GEMINI_BASE_URL, 'https://generativelanguage.googleapis.com/v1beta'),
        model: env.GEMINI_PRIMARY_MODEL?.trim() || 'gemini-flash-latest',
        supportsVision: true,
        supportsTools: true
      };
    }
    case 'gemini_lite': {
      const apiKey = env.GEMINI_API_KEY?.trim();
      if (!apiKey) return null;
      return {
        id: 'gemini_lite',
        label: 'Gemini Lite',
        kind: 'gemini',
        apiKey,
        baseUrl: cleanUrl(env.GEMINI_BASE_URL, 'https://generativelanguage.googleapis.com/v1beta'),
        model: env.GEMINI_LITE_MODEL?.trim() || 'gemini-flash-lite-latest',
        supportsVision: true,
        supportsTools: true
      };
    }
    case 'groq': {
      const apiKey = env.GROQ_API_KEY?.trim();
      if (!apiKey) return null;
      return {
        id: 'groq',
        label: 'Groq',
        kind: 'openai-compatible',
        apiKey,
        baseUrl: cleanUrl(env.GROQ_BASE_URL, 'https://api.groq.com/openai/v1'),
        model: env.GROQ_MODEL?.trim() || 'qwen/qwen3.8-27b',
        supportsVision: env.GROQ_SUPPORTS_VISION === 'true',
        supportsTools: true
      };
    }
    case 'groq_fallback': {
      const apiKey = env.GROQ_API_KEY?.trim();
      if (!apiKey) return null;
      return {
        id: 'groq_fallback',
        label: 'Groq Fallback',
        kind: 'openai-compatible',
        apiKey,
        baseUrl: cleanUrl(env.GROQ_BASE_URL, 'https://api.groq.com/openai/v1'),
        model: env.GROQ_FALLBACK_MODEL?.trim() || 'openai/gpt-oss-120b',
        supportsVision: false,
        supportsTools: true
      };
    }
    case 'openrouter': {
      const apiKey = env.OPENROUTER_API_KEY?.trim();
      if (!apiKey) return null;
      return {
        id: 'openrouter',
        label: 'OpenRouter',
        kind: 'openai-compatible',
        apiKey,
        baseUrl: cleanUrl(env.OPENROUTER_BASE_URL, 'https://openrouter.ai/api/v1'),
        model: env.OPENROUTER_MODEL?.trim() || 'qwen/qwen3-coder:free',
        supportsVision: env.OPENROUTER_SUPPORTS_VISION === 'true',
        supportsTools: true,
        extraHeaders: {
          'HTTP-Referer': env.OPENROUTER_SITE_URL?.trim() || 'https://easy-latex.app',
          'X-Title': 'Easy LaTeX'
        }
      };
    }
    case 'cerebras': {
      const apiKey = env.CEREBRAS_API_KEY?.trim();
      if (!apiKey) return null;
      return {
        id: 'cerebras',
        label: 'Cerebras',
        kind: 'openai-compatible',
        apiKey,
        baseUrl: cleanUrl(env.CEREBRAS_BASE_URL, 'https://api.cerebras.ai/v1'),
        model: env.CEREBRAS_MODEL?.trim() || 'llama-3.3-70b',
        supportsVision: false,
        supportsTools: true
      };
    }
    case 'mistral': {
      const apiKey = env.MISTRAL_API_KEY?.trim();
      if (!apiKey) return null;
      return {
        id: 'mistral',
        label: 'Mistral',
        kind: 'openai-compatible',
        apiKey,
        baseUrl: cleanUrl(env.MISTRAL_BASE_URL, 'https://api.mistral.ai/v1'),
        model: env.MISTRAL_MODEL?.trim() || 'mistral-small-latest',
        supportsVision: env.MISTRAL_SUPPORTS_VISION === 'true',
        supportsTools: true
      };
    }
    default:
      return null;
  }
}

export function loadAiGatewayConfig(env: EdgeEnvironment): AiGatewayConfig {
  const rawOrder = env.AI_PROVIDER_ORDER?.split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
  const order = rawOrder && rawOrder.length > 0 ? rawOrder : DEFAULT_PROVIDER_ORDER;
  const seen = new Set<string>();
  const providers: UpstreamProviderConfig[] = [];

  for (const id of order) {
    const provider = buildProvider(id, env);
    if (provider && !seen.has(provider.id)) {
      seen.add(provider.id);
      providers.push(provider);
    }
  }

  return {
    providers,
    allowGuest: env.AI_ALLOW_GUEST?.trim().toLowerCase() !== 'false',
    guestDailyTurns: positiveInt(env.AI_GUEST_DAILY_TURNS, 15, 1, 1000),
    userDailyTurns: positiveInt(env.AI_USER_DAILY_TURNS, 100, 1, 10_000),
    guestRpm: positiveInt(env.AI_GUEST_RPM, 5, 1, 120),
    userRpm: positiveInt(env.AI_USER_RPM, 15, 1, 240),
    providerCooldownMs: positiveInt(env.AI_PROVIDER_COOLDOWN_MS, 60_000, 1_000, 600_000),
    upstreamTimeoutMs: positiveInt(env.AI_UPSTREAM_TIMEOUT_MS, 45_000, 5_000, 100_000)
  };
}
