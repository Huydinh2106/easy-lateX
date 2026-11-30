import type { AiGatewayEvent, AiGatewayTurnRequest } from '@easy-latex/shared-types';
import { streamGeminiTurn } from './providers/gemini';
import { streamOpenAiCompatibleTurn } from './providers/openaiCompatible';
import {
  UpstreamProviderError,
  type AiGatewayConfig,
  type UpstreamProviderConfig,
  type UpstreamProviderStream
} from './types';

export interface RouterDependencies {
  fetchImpl?: typeof fetch;
  now?: () => number;
  geminiStream?: UpstreamProviderStream;
  openAiStream?: UpstreamProviderStream;
}

function requestNeedsVision(request: AiGatewayTurnRequest): boolean {
  if (request.requireVision) return true;
  return request.messages.some(message => message.blocks.some(block => block.type === 'image'));
}

function requestNeedsTools(request: AiGatewayTurnRequest): boolean {
  return Boolean(request.tools && request.tools.length > 0);
}

export class FreeTierRouter {
  private readonly cooldownUntil = new Map<string, number>();
  private readonly now: () => number;
  private readonly fetchImpl?: typeof fetch;
  private readonly geminiStream: UpstreamProviderStream;
  private readonly openAiStream: UpstreamProviderStream;

  constructor(private readonly config: AiGatewayConfig, deps: RouterDependencies = {}) {
    this.now = deps.now ?? (() => Date.now());
    if (deps.fetchImpl) this.fetchImpl = deps.fetchImpl;
    this.geminiStream = deps.geminiStream ?? streamGeminiTurn;
    this.openAiStream = deps.openAiStream ?? streamOpenAiCompatibleTurn;
  }

  configuredLabels(): string[] {
    return this.config.providers.map(provider => provider.label);
  }

  hasProviders(): boolean {
    return this.config.providers.length > 0;
  }

  selectCandidates(request: AiGatewayTurnRequest): UpstreamProviderConfig[] {
    const needsVision = requestNeedsVision(request);
    const needsTools = requestNeedsTools(request);
    const eligible = this.config.providers.filter(provider => {
      if (needsVision && !provider.supportsVision) return false;
      if (needsTools && !provider.supportsTools) return false;
      return true;
    });
    const currentTime = this.now();
    const ready: UpstreamProviderConfig[] = [];
    const cooling: UpstreamProviderConfig[] = [];
    for (const provider of eligible) {
      const until = this.cooldownUntil.get(provider.id) ?? 0;
      if (until > currentTime) cooling.push(provider);
      else ready.push(provider);
    }
    return [...ready, ...cooling];
  }

  async *streamTurn(
    request: AiGatewayTurnRequest,
    signal: AbortSignal,
    remainingDaily?: number
  ): AsyncGenerator<AiGatewayEvent> {
    if (this.config.providers.length === 0) {
      throw new UpstreamProviderError(
        'The AI service is not configured on the server yet.',
        'unconfigured',
        503,
        false,
        'none'
      );
    }

    const candidates = this.selectCandidates(request);
    if (candidates.length === 0) {
      throw new UpstreamProviderError(
        requestNeedsVision(request)
          ? 'No configured free AI provider currently supports image input.'
          : 'No compatible AI provider is available for this request.',
        'provider_unavailable',
        503,
        false,
        'none'
      );
    }

    let lastError: UpstreamProviderError | undefined;
    for (let index = 0; index < candidates.length; index++) {
      if (signal.aborted) {
        throw new UpstreamProviderError('Request cancelled.', 'cancelled', 499, false, 'cancelled');
      }
      const candidate = candidates[index]!;
      const streamFn = candidate.kind === 'gemini' ? this.geminiStream : this.openAiStream;
      let emittedAny = false;
      try {
        const upstream = streamFn(candidate, request, {
          ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
          signal,
          timeoutMs: this.config.upstreamTimeoutMs
        });
        for await (const event of upstream) {
          if (!emittedAny) {
            emittedAny = true;
            this.cooldownUntil.delete(candidate.id);
            yield {
              type: 'meta',
              provider: candidate.label,
              model: candidate.model,
              fallbackUsed: index > 0,
              ...(remainingDaily !== undefined ? { remainingDaily } : {})
            };
          }
          yield event;
        }
        return;
      } catch (caught) {
        if (signal.aborted) {
          throw new UpstreamProviderError('Request cancelled.', 'cancelled', 499, false, candidate.id);
        }
        const error = caught instanceof UpstreamProviderError
          ? caught
          : new UpstreamProviderError('The AI provider is temporarily unavailable.', 'provider_unavailable', 503, true, candidate.id);
        lastError = error;
        if (emittedAny) throw error;
        if (error.retryable) {
          this.cooldownUntil.set(candidate.id, this.now() + this.config.providerCooldownMs);
          continue;
        }
        if (error.code === 'unauthorized') {
          // A misconfigured single provider key should not block healthy fallback providers.
          this.cooldownUntil.set(candidate.id, this.now() + this.config.providerCooldownMs * 5);
          continue;
        }
        throw error;
      }
    }

    throw lastError ?? new UpstreamProviderError(
      'All free AI providers are temporarily busy. Please try again in a moment.',
      'provider_unavailable',
      503,
      true,
      'none'
    );
  }
}
