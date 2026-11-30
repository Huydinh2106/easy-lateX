import type { Pool } from 'pg';
import type { AiGatewayConfig } from './types';

export type AiQuotaTier = 'account' | 'guest';

export interface AiQuotaSnapshot {
  dailyLimit: number;
  dailyUsed: number;
  remainingDaily: number;
  rpmLimit: number;
}

export interface AiQuotaConsumeResult extends AiQuotaSnapshot {
  allowed: boolean;
  reason?: 'rate_limited' | 'quota_exceeded';
}

function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function utcMinuteKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 16);
}

export class AiRateLimiter {
  private readonly memoryCounters = new Map<string, number>();
  private readonly now: () => number;
  private useMemoryFallback = false;

  constructor(
    private readonly config: AiGatewayConfig,
    private readonly pool?: Pool,
    now?: () => number
  ) {
    this.now = now ?? (() => Date.now());
  }

  private limitsFor(tier: AiQuotaTier): { dailyLimit: number; rpmLimit: number } {
    return tier === 'account'
      ? { dailyLimit: this.config.userDailyTurns, rpmLimit: this.config.userRpm }
      : { dailyLimit: this.config.guestDailyTurns, rpmLimit: this.config.guestRpm };
  }

  private memoryKey(subject: string, kind: 'minute' | 'day', windowKey: string): string {
    return `${kind}:${windowKey}:${subject}`;
  }

  private pruneMemory(currentDay: string, currentMinute: string): void {
    if (this.memoryCounters.size < 500) return;
    for (const key of this.memoryCounters.keys()) {
      if (key.startsWith('day:') && !key.startsWith(`day:${currentDay}:`)) this.memoryCounters.delete(key);
      if (key.startsWith('minute:') && !key.startsWith(`minute:${currentMinute}:`)) this.memoryCounters.delete(key);
    }
  }

  async inspect(subject: string, tier: AiQuotaTier): Promise<AiQuotaSnapshot> {
    const { dailyLimit, rpmLimit } = this.limitsFor(tier);
    const dayKey = utcDayKey(this.now());

    if (this.pool && !this.useMemoryFallback) {
      try {
        const { rows } = await this.pool.query<{ used: number }>(
          `select used from ai.usage_counters where subject = $1 and window_kind = 'day' and window_key = $2`,
          [subject, dayKey]
        );
        const dailyUsed = rows[0]?.used ?? 0;
        return {
          dailyLimit,
          dailyUsed,
          remainingDaily: Math.max(0, dailyLimit - dailyUsed),
          rpmLimit
        };
      } catch (error) {
        if (isMissingTableOrUnavailable(error)) {
          this.useMemoryFallback = true;
        } else {
          throw error;
        }
      }
    }

    const dailyUsed = this.memoryCounters.get(this.memoryKey(subject, 'day', dayKey)) ?? 0;
    return {
      dailyLimit,
      dailyUsed,
      remainingDaily: Math.max(0, dailyLimit - dailyUsed),
      rpmLimit
    };
  }

  async consume(subject: string, tier: AiQuotaTier): Promise<AiQuotaConsumeResult> {
    const { dailyLimit, rpmLimit } = this.limitsFor(tier);
    const currentMs = this.now();
    const dayKey = utcDayKey(currentMs);
    const minuteKey = utcMinuteKey(currentMs);

    if (this.pool && !this.useMemoryFallback) {
      try {
        return await this.consumePostgres(this.pool, subject, dayKey, minuteKey, dailyLimit, rpmLimit);
      } catch (error) {
        if (isMissingTableOrUnavailable(error)) {
          this.useMemoryFallback = true;
        } else {
          throw error;
        }
      }
    }

    this.pruneMemory(dayKey, minuteKey);
    const minuteCounterKey = this.memoryKey(subject, 'minute', minuteKey);
    const dayCounterKey = this.memoryKey(subject, 'day', dayKey);
    const minuteUsed = this.memoryCounters.get(minuteCounterKey) ?? 0;
    const dailyUsed = this.memoryCounters.get(dayCounterKey) ?? 0;

    if (minuteUsed >= rpmLimit) {
      return {
        allowed: false,
        reason: 'rate_limited',
        dailyLimit,
        dailyUsed,
        remainingDaily: Math.max(0, dailyLimit - dailyUsed),
        rpmLimit
      };
    }
    if (dailyUsed >= dailyLimit) {
      return {
        allowed: false,
        reason: 'quota_exceeded',
        dailyLimit,
        dailyUsed,
        remainingDaily: 0,
        rpmLimit
      };
    }

    this.memoryCounters.set(minuteCounterKey, minuteUsed + 1);
    const nextDaily = dailyUsed + 1;
    this.memoryCounters.set(dayCounterKey, nextDaily);
    return {
      allowed: true,
      dailyLimit,
      dailyUsed: nextDaily,
      remainingDaily: Math.max(0, dailyLimit - nextDaily),
      rpmLimit
    };
  }

  private async consumePostgres(
    pool: Pool,
    subject: string,
    dayKey: string,
    minuteKey: string,
    dailyLimit: number,
    rpmLimit: number
  ): Promise<AiQuotaConsumeResult> {
    const client = await pool.connect();
    try {
      await client.query('begin');
      const minuteResult = await client.query<{ used: number }>(
        `insert into ai.usage_counters (subject, window_kind, window_key, used, updated_at)
         values ($1, 'minute', $2, 1, now())
         on conflict (subject, window_kind, window_key)
         do update set used = ai.usage_counters.used + 1, updated_at = now()
         where ai.usage_counters.used < $3
         returning used`,
        [subject, minuteKey, rpmLimit]
      );
      if (minuteResult.rows.length === 0) {
        const currentDay = await client.query<{ used: number }>(
          `select used from ai.usage_counters where subject = $1 and window_kind = 'day' and window_key = $2`,
          [subject, dayKey]
        );
        await client.query('rollback');
        const dailyUsed = currentDay.rows[0]?.used ?? 0;
        return {
          allowed: false,
          reason: 'rate_limited',
          dailyLimit,
          dailyUsed,
          remainingDaily: Math.max(0, dailyLimit - dailyUsed),
          rpmLimit
        };
      }

      const dayResult = await client.query<{ used: number }>(
        `insert into ai.usage_counters (subject, window_kind, window_key, used, updated_at)
         values ($1, 'day', $2, 1, now())
         on conflict (subject, window_kind, window_key)
         do update set used = ai.usage_counters.used + 1, updated_at = now()
         where ai.usage_counters.used < $3
         returning used`,
        [subject, dayKey, dailyLimit]
      );
      if (dayResult.rows.length === 0) {
        await client.query('rollback');
        return {
          allowed: false,
          reason: 'quota_exceeded',
          dailyLimit,
          dailyUsed: dailyLimit,
          remainingDaily: 0,
          rpmLimit
        };
      }

      await client.query('commit');
      const dailyUsed = dayResult.rows[0]!.used;
      return {
        allowed: true,
        dailyLimit,
        dailyUsed,
        remainingDaily: Math.max(0, dailyLimit - dailyUsed),
        rpmLimit
      };
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

function isMissingTableOrUnavailable(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
  return code === '42P01' || code === '3F000' || code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ETIMEDOUT';
}
