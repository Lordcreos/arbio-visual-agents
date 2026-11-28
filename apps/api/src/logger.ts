import { createHash } from 'node:crypto';

export const LOG_LEVELS = {
  INFO: 'info',
  WARN: 'warn',
  ERROR: 'error',
} as const;
export type LogLevel = (typeof LOG_LEVELS)[keyof typeof LOG_LEVELS];

export interface LogEntry {
  level: LogLevel;
  time: string;
  event: string;
  requestId?: string;
  data?: Record<string, unknown>;
}

export interface Logger {
  info(event: string, data?: Record<string, unknown>, requestId?: string): void;
  warn(event: string, data?: Record<string, unknown>, requestId?: string): void;
  error(event: string, data?: Record<string, unknown>, requestId?: string): void;
}

export type LogSink = (entry: LogEntry) => void;

const SENSITIVE_KEY_PATTERN =
  /(authorization|cookie|token|secret|password|apikey|api_key|service_role|database_url|otp|lock_code|access_code|door_code|passcode|pin|wifi|email|phone|bearer)/i;

const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const LOCK_OR_OTP_CODE_PATTERN = /\b(?:otp|code|pin|passcode)\s*[:=]\s*['"]?[A-Za-z0-9-]{4,12}['"]?/gi;

export function hashIdentifier(value: string): string {
  return createHash('sha256').update(value.trim().toLowerCase()).digest('hex').slice(0, 16);
}

function sanitizeString(value: string): string {
  return value
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(JWT_PATTERN, '[REDACTED_JWT]')
    .replace(EMAIL_PATTERN, '[REDACTED_EMAIL]')
    .replace(LOCK_OR_OTP_CODE_PATTERN, '[REDACTED_CODE]');
}

export function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeString(value.message),
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key) && !key.endsWith('Hash')) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeLogValue(raw, depth + 1);
      }
    }
    return out;
  }
  return '[UNSERIALIZABLE]';
}

function defaultSink(entry: LogEntry): void {
  const line = `${JSON.stringify(entry)}\n`;
  if (entry.level === LOG_LEVELS.ERROR) {
    process.stderr.write(line);
  } else {
    process.stdout.write(line);
  }
}

export function createLogger(sink: LogSink = defaultSink): Logger {
  function emit(level: LogLevel, event: string, data?: Record<string, unknown>, requestId?: string): void {
    const sanitized = data ? (sanitizeLogValue(data) as Record<string, unknown>) : undefined;
    const entry: LogEntry = {
      level,
      time: new Date().toISOString(),
      event,
      ...(requestId ? { requestId } : {}),
      ...(sanitized ? { data: sanitized } : {}),
    };
    sink(entry);
  }

  return {
    info: (event, data, requestId) => emit(LOG_LEVELS.INFO, event, data, requestId),
    warn: (event, data, requestId) => emit(LOG_LEVELS.WARN, event, data, requestId),
    error: (event, data, requestId) => emit(LOG_LEVELS.ERROR, event, data, requestId),
  };
}

/**
 * Safe error fields for logs: name + driver code/constraint, never the raw message (which can
 * echo user input or row values).
 */
export function errorLogFields(err: unknown): Record<string, string> {
  const fields: Record<string, string> = {
    errorName: err instanceof Error ? err.name : typeof err,
  };
  if (typeof err === 'object' && err !== null) {
    const rec = err as Record<string, unknown>;
    if (typeof rec.code === 'string') fields.errorCode = rec.code;
    if (typeof rec.constraint_name === 'string') fields.constraint = rec.constraint_name;
  }
  return fields;
}
