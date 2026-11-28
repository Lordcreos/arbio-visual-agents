/**
 * Startup & runtime health monitor for the configured triage LLM provider.
 *
 * Guarantees:
 * - On server startup, `probeTriageModelOnStartup` makes ONE minimal real structured call to
 *   `TRIAGE_MODEL` (`modelClass: 'fast'`) and fails loudly (logs at `error` level and marks
 *   `/health` as degraded HTTP 503) if the provider rejects the request (e.g. invalid thinking
 *   budget, invalid API key, unknown model, or 4xx/5xx error).
 * - Runtime provider/configuration rejections during triage ALSO log at `error` and flip
 *   model health to `degraded` so misconfigurations never hide silently behind `timeout_failsafe`.
 */
import { z } from 'zod';
import type { Logger } from '../logger.js';
import type { ModelAdapter } from './model-adapter.js';

export type ModelProbeStatus = 'unchecked' | 'ok' | 'degraded';

export interface TriageModelHealthSnapshot {
  model: string;
  status: ModelProbeStatus;
  checkedAt: string | null;
  latencyMs: number | null;
  error: string | null;
}

export interface ModelHealthSnapshot {
  status: ModelProbeStatus;
  triage: TriageModelHealthSnapshot;
}

export interface ModelHealthMonitor {
  getSnapshot(): ModelHealthSnapshot;
  recordTriageSuccess(latencyMs: number): void;
  recordTriageFailure(error: unknown): void;
}

const StartupProbeSchema = z.object({
  ok: z.boolean(),
});

/**
 * Classifies whether an error thrown by the LLM provider indicates a configuration or request
 * rejection (400 invalid argument, 401/403 auth, 404 bad model) rather than a transient timeout.
 */
export function isProviderConfigOrRejectionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (err instanceof Error && err.name === 'ModelTimeoutError') return false;
  const record = err as {
    statusCode?: unknown;
    status?: unknown;
    message?: unknown;
    responseBody?: unknown;
  };
  const status = typeof record.statusCode === 'number' ? record.statusCode : record.status;
  if (typeof status === 'number' && status >= 400 && status < 500 && status !== 429) {
    return true;
  }
  const text = `${typeof record.message === 'string' ? record.message : ''} ${typeof record.responseBody === 'string' ? record.responseBody : ''}`;
  return /invalid\s+argument|api[\s_-]?key|permission[\s_-]?denied|unauthenticated|model.*not\s+found|not[\s_-]?found|bad\s+request|thinking/i.test(
    text,
  );
}

function summarizeError(err: unknown): string {
  if (err instanceof Error) return err.message.slice(0, 300);
  return String(err).slice(0, 300);
}

export function createModelHealthMonitor(triageModel: string): ModelHealthMonitor {
  let state: TriageModelHealthSnapshot = {
    model: triageModel,
    status: 'unchecked',
    checkedAt: null,
    latencyMs: null,
    error: null,
  };

  return {
    getSnapshot(): ModelHealthSnapshot {
      return {
        status: state.status,
        triage: { ...state },
      };
    },

    recordTriageSuccess(latencyMs: number): void {
      state = {
        model: triageModel,
        status: 'ok',
        checkedAt: new Date().toISOString(),
        latencyMs: Math.max(0, Math.round(latencyMs)),
        error: null,
      };
    },

    recordTriageFailure(error: unknown): void {
      state = {
        model: triageModel,
        status: 'degraded',
        checkedAt: new Date().toISOString(),
        latencyMs: null,
        error: summarizeError(error),
      };
    },
  };
}

export interface TriageStartupProbeResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  error: string | null;
}

/**
 * Makes ONE real minimal structured call to `TRIAGE_MODEL` (`modelClass: 'fast'`) on startup.
 * Never throws (so caller decides whether to abort or serve degraded `/health`), but ALWAYS
 * logs loudly at `logger.error` and marks `monitor` degraded if the provider rejects the request.
 */
export async function probeTriageModelOnStartup(params: {
  modelAdapter: ModelAdapter;
  monitor: ModelHealthMonitor;
  logger: Logger;
  timeoutMs?: number;
}): Promise<TriageStartupProbeResult> {
  const { modelAdapter, monitor, logger } = params;
  const timeoutMs = params.timeoutMs ?? 8_000;
  const startedAt = performance.now();

  try {
    const res = await modelAdapter.generateStructured({
      modelClass: 'fast',
      system: 'Startup health check. Respond strictly with {"ok": true}.',
      prompt: 'ping',
      schema: StartupProbeSchema,
      timeoutMs,
      temperature: 0,
      maxOutputTokens: 64,
    });
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
    monitor.recordTriageSuccess(latencyMs);
    logger.info('startup.triage_model_probe_ok', {
      model: res.model,
      latencyMs,
    });
    return { ok: true, model: res.model, latencyMs, error: null };
  } catch (err) {
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
    const message = summarizeError(err);
    monitor.recordTriageFailure(err);
    logger.error('startup.triage_model_probe_failed', {
      model: modelAdapter.triageModel,
      latencyMs,
      providerRejected: isProviderConfigOrRejectionError(err),
      error: message,
    });
    return { ok: false, model: modelAdapter.triageModel, latencyMs, error: message };
  }
}
