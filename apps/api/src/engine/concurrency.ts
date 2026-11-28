/**
 * Engine concurrency & cancellation primitives (ARCH_VALIDATION B5 & B6):
 * - Bounded async semaphore for LLM calls so 50 concurrent cases never stampede provider quotas.
 * - Transient retry (1 retry with jitter backoff on HTTP 429/503) bounded by AbortSignal.
 * - Real AbortController per branch/node so timed-out branches abort in-flight work and
 *   cannot commit late mutations.
 */
export interface Semaphore {
  acquire(signal?: AbortSignal): Promise<() => void>;
  run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  readonly inFlight: number;
}

export function createSemaphore(maxConcurrent: number): Semaphore {
  const limit = Math.max(1, Math.floor(maxConcurrent));
  let active = 0;
  const waiters: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];

  function release(): void {
    active = Math.max(0, active - 1);
    const next = waiters.shift();
    if (next) {
      active += 1;
      next.resolve();
    }
  }

  async function acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw new AbortError('Operation aborted before acquiring semaphore');
    }
    if (active < limit) {
      active += 1;
      return release;
    }

    await new Promise<void>((resolve, reject) => {
      const waiter = { resolve, reject };
      waiters.push(waiter);

      if (signal) {
        const onAbort = () => {
          const idx = waiters.indexOf(waiter);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new AbortError('Operation aborted while waiting for semaphore'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        const origResolve = waiter.resolve;
        waiter.resolve = () => {
          signal.removeEventListener('abort', onAbort);
          origResolve();
        };
      }
    });

    return release;
  }

  return {
    get inFlight(): number {
      return active;
    },
    acquire,
    async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      const done = await acquire(signal);
      try {
        if (signal?.aborted) {
          throw new AbortError('Operation aborted after acquiring semaphore');
        }
        return await fn();
      } finally {
        done();
      }
    },
  };
}

export class AbortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AbortError';
  }
}

export function throwIfAborted(signal?: AbortSignal, context?: string): void {
  if (signal?.aborted) {
    throw new AbortError(context ? `Aborted: ${context}` : 'Aborted');
  }
}

function isTransientProviderError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message;
  const status = (err as { statusCode?: number; status?: number }).statusCode ??
    (err as { status?: number }).status;
  return (
    status === 429 ||
    status === 503 ||
    status === 502 ||
    /\b(429|503|rate[\s_-]*limit|resource_exhausted|overloaded|temporarily unavailable)\b/i.test(msg)
  );
}

/**
 * Executes an LLM call through a concurrency semaphore with 1 transient retry (backoff 350-750ms)
 * on 429/503, respecting an AbortSignal at every point.
 */
export async function withModelConcurrencyAndRetry<T>(params: {
  semaphore: Semaphore;
  signal?: AbortSignal;
  fn: () => Promise<T>;
  maxRetries?: number;
  baseBackoffMs?: number;
}): Promise<T> {
  const maxRetries = params.maxRetries ?? 1;
  const baseBackoffMs = params.baseBackoffMs ?? 400;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    throwIfAborted(params.signal, 'before model call');
    try {
      return await params.semaphore.run(params.fn, params.signal);
    } catch (err) {
      lastErr = err;
      if (params.signal?.aborted || err instanceof AbortError) throw err;
      if (attempt < maxRetries && isTransientProviderError(err)) {
        const delayMs = baseBackoffMs + Math.floor(Math.random() * 250);
        await sleepWithAbort(delayMs, params.signal);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new AbortError('Aborted during sleep'));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();

    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortError('Aborted during sleep'));
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Runs an async operation with a real AbortController timeout.
 * When `timeoutMs` fires, `controller.abort()` is invoked so the callee can cancel in-flight
 * model calls and skip late DB mutations.
 */
export async function runWithAbortTimeout<T>(params: {
  name: string;
  timeoutMs: number;
  parentSignal?: AbortSignal;
  fn: (signal: AbortSignal) => Promise<T>;
}): Promise<{ status: 'ok'; value: T; latencyMs: number } | { status: 'timed_out' | 'failed'; error: string; latencyMs: number }> {
  const started = performance.now();
  const controller = new AbortController();

  const onParentAbort = () => controller.abort(new AbortError(`Parent aborted ${params.name}`));
  if (params.parentSignal) {
    if (params.parentSignal.aborted) {
      return { status: 'timed_out', error: `Parent already aborted ${params.name}`, latencyMs: 0 };
    }
    params.parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new AbortError(`TIMEOUT:${params.name}:${params.timeoutMs}ms`));
  }, params.timeoutMs);
  timer.unref?.();

  try {
    const value = await Promise.race<T>([
      params.fn(controller.signal),
      new Promise<never>((_, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => reject(new AbortError(`TIMEOUT:${params.name}:${params.timeoutMs}ms`)),
          { once: true },
        );
      }),
    ]);
    return {
      status: 'ok',
      value,
      latencyMs: Math.max(0, Math.round(performance.now() - started)),
    };
  } catch (err) {
    const latencyMs = Math.max(0, Math.round(performance.now() - started));
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: timedOut ? 'timed_out' : 'failed',
      error: msg,
      latencyMs,
    };
  } finally {
    clearTimeout(timer);
    if (params.parentSignal) {
      params.parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}

/** Shared default model concurrency semaphore (configurable via LLM_MAX_CONCURRENCY, default 18). */
const defaultConcurrency = Number.parseInt(process.env['LLM_MAX_CONCURRENCY'] ?? '18', 10);
export const sharedModelSemaphore: Semaphore = createSemaphore(
  Number.isFinite(defaultConcurrency) && defaultConcurrency >= 1 ? defaultConcurrency : 18,
);
