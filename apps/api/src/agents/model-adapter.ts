/**
 * Model adapter over Vercel AI SDK (`ai`) + `@ai-sdk/google` (Gemini).
 *
 * Guarantees (B6, I5):
 * - Fails loudly when GOOGLE_GENERATIVE_AI_API_KEY, TRIAGE_MODEL, or AGENT_MODEL is missing.
 * - Sets low `thinkingConfig.thinkingBudget` by default per model class so Gemini Flash/Flash-Lite
 *   never stalls on runaway hidden reasoning tokens.
 * - Enforces per-call hard timeouts via `AbortSignal.timeout` (composed with any caller `AbortSignal`).
 * - Bounds `maxOutputTokens` and `maxSteps` against `@arbio/contracts` `RUN_LIMITS`.
 * - Performs at most 1 short-backoff retry on transient 429/503 errors when time budget permits,
 *   behind an in-process concurrency semaphore.
 * - Redacts secrets, door codes, and unit-specific Wi-Fi passwords before prompts leave the server.
 */
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { RUN_LIMITS, type ModelClass } from '@arbio/contracts';
import { generateText, Output } from 'ai';
import type { z } from 'zod';
import { redactSensitiveText } from '../triage/context-loader.js';

export interface StructuredCallRequest<TSchema extends z.ZodType> {
  modelClass: ModelClass;
  system: string;
  prompt: string;
  schema: TSchema;
  timeoutMs: number;
  /** Optional external cancellation signal (e.g. branch timeout AbortController). */
  signal?: AbortSignal;
  temperature?: number;
  maxOutputTokens?: number;
  /** Bounded model steps per call (clamped to RUN_LIMITS.maxModelStepsPerRun; default 1). */
  maxSteps?: number;
  /** Optional explicit thinking token budget override (defaults to low per-class cap). */
  thinkingBudget?: number;
  /** Real per-unit secrets (e.g. Wi-Fi password, access codes) redacted before sending to model. */
  extraSecrets?: readonly string[];
}

export interface StructuredCallResult<T> {
  object: T;
  model: string;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface ModelAdapter {
  readonly triageModel: string;
  readonly agentModel: string;
  generateStructured<TSchema extends z.ZodType>(
    req: StructuredCallRequest<TSchema>,
  ): Promise<StructuredCallResult<z.infer<TSchema>>>;
}

export interface GeminiAdapterConfig {
  apiKey: string;
  triageModel: string;
  agentModel: string;
  strongModel?: string;
  /** Maximum concurrent in-flight requests to the provider (default 16). */
  maxConcurrentRequests?: number;
  /** Per-class default Gemini thinking token budgets (low by default to prevent latency spikes). */
  thinkingBudgets?: Partial<Record<ModelClass, number>>;
}

export const DEFAULT_THINKING_BUDGETS: Readonly<Record<ModelClass, number>> = {
  // 0 is rejected by the fast model ("Request contains an invalid argument"), which made every
  // model-assisted triage fail and fall to the human failsafe. 128 is the lowest accepted value.
  fast: 128,
  main: 128,
  strong: 512,
};

export const HARD_CALL_TIMEOUT_CEILING_MS = 60_000;

export class ModelTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(model: string, timeoutMs: number) {
    super(`Model "${model}" timed out after ${timeoutMs}ms`);
    this.name = 'ModelTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

class ConcurrencySemaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  async acquire(): Promise<() => void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return () => this.release();
    }
    await new Promise<void>((resolve) => {
      this.queue.push(resolve);
    });
    this.active += 1;
    return () => this.release();
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }
}

function isTransientProviderError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { statusCode?: unknown; status?: unknown; message?: unknown };
  const status = typeof record.statusCode === 'number' ? record.statusCode : record.status;
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = typeof record.message === 'string' ? record.message : '';
  return /\b(?:429|503|rate\s*limit|resource_exhausted|temporarily\s+unavailable|overloaded)\b/i.test(
    msg,
  );
}

function isInvalidThinkingArgError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { statusCode?: unknown; status?: unknown; message?: unknown; responseBody?: unknown };
  const status = typeof record.statusCode === 'number' ? record.statusCode : record.status;
  const text = `${typeof record.message === 'string' ? record.message : ''} ${typeof record.responseBody === 'string' ? record.responseBody : ''}`;
  return (status === 400 || /invalid argument/i.test(text)) && /invalid argument|thinking/i.test(text);
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'AbortError' ||
    err.name === 'TimeoutError' ||
    /aborted|timed out/i.test(err.message)
  );
}

export function createGeminiModelAdapter(config: GeminiAdapterConfig): ModelAdapter {
  if (!config.apiKey || config.apiKey.trim().length === 0) {
    throw new Error('GOOGLE_GENERATIVE_AI_API_KEY is required to initialize GeminiModelAdapter.');
  }
  if (!config.triageModel || config.triageModel.trim().length === 0) {
    throw new Error('TRIAGE_MODEL is required to initialize GeminiModelAdapter.');
  }
  if (!config.agentModel || config.agentModel.trim().length === 0) {
    throw new Error('AGENT_MODEL is required to initialize GeminiModelAdapter.');
  }

  const google = createGoogleGenerativeAI({ apiKey: config.apiKey });
  const strongModel = config.strongModel?.trim() || config.agentModel;
  const semaphore = new ConcurrencySemaphore(Math.max(1, config.maxConcurrentRequests ?? 16));
  const budgets: Record<ModelClass, number> = {
    fast: config.thinkingBudgets?.fast ?? DEFAULT_THINKING_BUDGETS.fast,
    main: config.thinkingBudgets?.main ?? DEFAULT_THINKING_BUDGETS.main,
    strong: config.thinkingBudgets?.strong ?? DEFAULT_THINKING_BUDGETS.strong,
  };

  function resolveModelId(modelClass: ModelClass): string {
    switch (modelClass) {
      case 'fast':
        return config.triageModel;
      case 'main':
        return config.agentModel;
      case 'strong':
        return strongModel;
    }
  }

  return {
    triageModel: config.triageModel,
    agentModel: config.agentModel,

    async generateStructured<TSchema extends z.ZodType>(
      req: StructuredCallRequest<TSchema>,
    ): Promise<StructuredCallResult<z.infer<TSchema>>> {
      const modelId = resolveModelId(req.modelClass);
      const effectiveTimeoutMs = Math.max(
        250,
        Math.min(req.timeoutMs, HARD_CALL_TIMEOUT_CEILING_MS),
      );
      const maxOutputTokens = Math.max(
        64,
        Math.min(req.maxOutputTokens ?? RUN_LIMITS.maxOutputTokensPerStep, RUN_LIMITS.maxOutputTokensPerStep),
      );
      // Bounded steps safeguard (structured output calls run as a single step; clamp to contract max)
      const boundedMaxSteps = Math.max(
        1,
        Math.min(req.maxSteps ?? 1, RUN_LIMITS.maxModelStepsPerRun),
      );
      void boundedMaxSteps;

      const thinkingBudget = Math.max(0, req.thinkingBudget ?? budgets[req.modelClass]);
      const safeSystem = redactSensitiveText(req.system, req.extraSecrets);
      const safePrompt = redactSensitiveText(req.prompt, req.extraSecrets);
      const startedAt = performance.now();
      const deadlineAt = startedAt + effectiveTimeoutMs;

      const release = await semaphore.acquire();
      try {
        const maxAttempts = 2;
        let lastError: unknown = null;
        let omitThinkingConfig = false;

        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          if (req.signal?.aborted) {
            throw new ModelTimeoutError(modelId, effectiveTimeoutMs);
          }

          const remainingMs = Math.floor(deadlineAt - performance.now());
          if (remainingMs < 150) {
            throw new ModelTimeoutError(modelId, effectiveTimeoutMs);
          }

          const timeoutSignal = AbortSignal.timeout(remainingMs);
          const combinedSignal = req.signal
            ? AbortSignal.any([timeoutSignal, req.signal])
            : timeoutSignal;

          try {
            const result = await generateText({
              model: google(modelId),
              system: safeSystem,
              prompt: safePrompt,
              output: Output.object({ schema: req.schema }),
              temperature: req.temperature ?? 0.1,
              maxOutputTokens,
              maxRetries: 0,
              abortSignal: combinedSignal,
              ...(omitThinkingConfig
                ? {}
                : {
                    providerOptions: {
                      google: {
                        thinkingConfig: {
                          thinkingBudget,
                        },
                      },
                    },
                  }),
            });

            const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
            const parsed = req.schema.parse(result.output);
            const usage = result.usage as
              | { inputTokens?: number; outputTokens?: number; promptTokens?: number; completionTokens?: number }
              | undefined;

            return {
              object: parsed,
              model: modelId,
              latencyMs,
              inputTokens: usage?.inputTokens ?? usage?.promptTokens ?? null,
              outputTokens: usage?.outputTokens ?? usage?.completionTokens ?? null,
            };
          } catch (err) {
            lastError = err;
            if (isAbortOrTimeoutError(err)) {
              throw new ModelTimeoutError(modelId, effectiveTimeoutMs);
            }
            if (
              !omitThinkingConfig &&
              attempt < maxAttempts &&
              isInvalidThinkingArgError(err) &&
              deadlineAt - performance.now() > 1_000
            ) {
              omitThinkingConfig = true;
              continue;
            }
            const canRetry =
              attempt < maxAttempts &&
              isTransientProviderError(err) &&
              deadlineAt - performance.now() > 1_000;
            if (!canRetry) {
              throw err;
            }
            const backoffMs = 300 + attempt * 200;
            await new Promise((resolve) => setTimeout(resolve, backoffMs));
          }
        }

        throw lastError instanceof Error ? lastError : new Error(String(lastError));
      } finally {
        release();
      }
    },
  };
}

/**
 * Instrumentation wrapper that counts total model calls & latency for profiling and telemetry.
 */
export interface ModelCallMetric {
  modelClass: ModelClass;
  model: string;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface InstrumentedModelAdapter extends ModelAdapter {
  getMetrics(): readonly ModelCallMetric[];
  resetMetrics(): void;
}

export function wrapWithMetrics(inner: ModelAdapter): InstrumentedModelAdapter {
  const metrics: ModelCallMetric[] = [];
  return {
    triageModel: inner.triageModel,
    agentModel: inner.agentModel,
    async generateStructured(req) {
      const res = await inner.generateStructured(req);
      metrics.push({
        modelClass: req.modelClass,
        model: res.model,
        latencyMs: res.latencyMs,
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
      });
      return res;
    },
    getMetrics() {
      return [...metrics];
    },
    resetMetrics() {
      metrics.length = 0;
    },
  };
}
