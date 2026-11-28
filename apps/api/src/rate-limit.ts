import type { MiddlewareHandler } from 'hono';
import { AppError } from './errors.js';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimiterOptions {
  maxRequests: number;
  windowMs: number;
  maxEntries?: number;
  now?: () => number;
}

interface WindowBucket {
  timestamps: number[];
}

const DEFAULT_MAX_ENTRIES = 10_000;

/**
 * In-memory sliding-window rate limiter with bounded memory and injectable clock.
 */
export class RateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, WindowBucket>();

  constructor(options: RateLimiterOptions) {
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.now = options.now ?? (() => Date.now());
  }

  consume(key: string): RateLimitResult {
    const current = this.now();
    const cutoff = current - this.windowMs;
    this.pruneIfNeeded(cutoff);

    const existing = this.buckets.get(key);
    const active = existing ? existing.timestamps.filter((ts) => ts > cutoff) : [];

    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? current;
      const retryAfterMs = Math.max(1, oldest + this.windowMs - current);
      this.buckets.set(key, { timestamps: active });
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    active.push(current);
    this.buckets.set(key, { timestamps: active });
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterSeconds: 0,
    };
  }

  reset(key?: string): void {
    if (key === undefined) {
      this.buckets.clear();
      return;
    }
    this.buckets.delete(key);
  }

  private pruneIfNeeded(cutoff: number): void {
    if (this.buckets.size < this.maxEntries) return;
    for (const [key, bucket] of this.buckets) {
      const active = bucket.timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else {
        bucket.timestamps = active;
      }
    }
    while (this.buckets.size >= this.maxEntries) {
      const firstKey = this.buckets.keys().next().value;
      if (firstKey === undefined) break;
      this.buckets.delete(firstKey);
    }
  }
}

export interface LockoutStatus {
  locked: boolean;
  failureCount: number;
  retryAfterSeconds: number;
}

export interface OtpLockoutOptions {
  maxFailures?: number;
  windowMs?: number;
  maxEntries?: number;
  now?: () => number;
}

/**
 * Tracks failed OTP verification attempts per email hash.
 * Locks verification for the remainder of the 15-minute window once 5 failures occur.
 */
export class OtpLockoutStore {
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly failures = new Map<string, number[]>();

  constructor(options: OtpLockoutOptions = {}) {
    this.maxFailures = options.maxFailures ?? 5;
    this.windowMs = options.windowMs ?? 15 * 60 * 1000;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.now = options.now ?? (() => Date.now());
  }

  check(emailHash: string): LockoutStatus {
    const current = this.now();
    const cutoff = current - this.windowMs;
    const recent = this.getRecent(emailHash, cutoff);

    if (recent.length >= this.maxFailures) {
      const oldest = recent[0] ?? current;
      const retryAfterMs = Math.max(1, oldest + this.windowMs - current);
      return {
        locked: true,
        failureCount: recent.length,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    return {
      locked: false,
      failureCount: recent.length,
      retryAfterSeconds: 0,
    };
  }

  recordFailure(emailHash: string): LockoutStatus {
    const current = this.now();
    const cutoff = current - this.windowMs;
    this.pruneIfNeeded(cutoff);

    const recent = this.getRecent(emailHash, cutoff);
    recent.push(current);
    this.failures.set(emailHash, recent);

    if (recent.length >= this.maxFailures) {
      const oldest = recent[0] ?? current;
      const retryAfterMs = Math.max(1, oldest + this.windowMs - current);
      return {
        locked: true,
        failureCount: recent.length,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    return {
      locked: false,
      failureCount: recent.length,
      retryAfterSeconds: 0,
    };
  }

  clear(emailHash: string): void {
    this.failures.delete(emailHash);
  }

  /** Gives back the most recent reserved attempt (e.g. upstream error: the code was never checked). */
  releaseFailure(emailHash: string): void {
    const existing = this.failures.get(emailHash);
    if (!existing || existing.length === 0) return;
    existing.pop();
    if (existing.length === 0) this.failures.delete(emailHash);
  }

  private getRecent(emailHash: string, cutoff: number): number[] {
    const existing = this.failures.get(emailHash);
    if (!existing) return [];
    const active = existing.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.failures.delete(emailHash);
    } else if (active.length !== existing.length) {
      this.failures.set(emailHash, active);
    }
    return active;
  }

  private pruneIfNeeded(cutoff: number): void {
    if (this.failures.size < this.maxEntries) return;
    for (const [key, timestamps] of this.failures) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.failures.delete(key);
      } else {
        this.failures.set(key, active);
      }
    }
    // Evict only entries that are NOT locked, oldest first (security review I4): an attacker
    // flooding the store must not be able to free a locked email. Locked entries expire with the
    // window; a hard cap of 2x maxEntries bounds memory in the worst case.
    for (const [key, timestamps] of this.failures) {
      if (this.failures.size < this.maxEntries) break;
      if (timestamps.length < this.maxFailures) this.failures.delete(key);
    }
    while (this.failures.size >= this.maxEntries * 2) {
      const firstKey = this.failures.keys().next().value;
      if (firstKey === undefined) break;
      this.failures.delete(firstKey);
    }
  }

}

export interface AuthenticatedRateLimitOptions {
  limiter: RateLimiter;
  keyPrefix: string;
}

/**
 * Per-user rate limit middleware (e.g. 30 req/min on message submission).
 * Must run after requireAuth so auth.session.userId is populated.
 */
export function rateLimitByUser(options: AuthenticatedRateLimitOptions): MiddlewareHandler {
  return async (c, next) => {
    const auth = c.get('auth') as { session: { userId: string } } | undefined;
    if (!auth) {
      throw new AppError({ code: 'unauthorized', messageKey: 'errors.unauthorized' });
    }
    const result = options.limiter.consume(`${options.keyPrefix}:${auth.session.userId}`);
    if (!result.allowed) {
      throw new AppError({
        code: 'rate_limited',
        messageKey: 'errors.rate_limited',
        retryAfterSeconds: result.retryAfterSeconds,
        headers: { 'Retry-After': String(result.retryAfterSeconds) },
      });
    }
    await next();
  };
}
