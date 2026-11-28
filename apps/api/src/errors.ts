import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ZodError } from 'zod';
import { ApiError, type API_ERROR_CODES } from '@arbio/contracts';
import { errorLogFields, type Logger } from './logger.js';

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const API_ERROR_HTTP_STATUS: Readonly<Record<ApiErrorCode, ContentfulStatusCode>> = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  invalid: 400,
  rate_limited: 429,
  otp_invalid: 401,
  otp_locked: 429,
  config_missing: 500,
  upstream_failed: 502,
  internal: 500,
} as const;

export interface AppErrorOptions {
  code: ApiErrorCode;
  messageKey?: string;
  detail?: string | null;
  status?: ContentfulStatusCode;
  currentVersion?: number | null;
  retryAfterSeconds?: number | null;
  headers?: Record<string, string>;
}

/**
 * Controlled application error mapped directly to the shared ApiError contract.
 * Never carries stack traces or internal SQL/provider details in HTTP responses.
 */
export class AppError extends Error {
  readonly code: ApiErrorCode;
  readonly status: ContentfulStatusCode;
  readonly messageKey: string;
  readonly detail: string | null;
  readonly currentVersion: number | null | undefined;
  readonly retryAfterSeconds: number | null | undefined;
  readonly headers: Record<string, string> | undefined;

  constructor(options: AppErrorOptions) {
    super(options.messageKey ?? `errors.${options.code}`);
    this.name = 'AppError';
    this.code = options.code;
    this.status = options.status ?? API_ERROR_HTTP_STATUS[options.code];
    this.messageKey = options.messageKey ?? `errors.${options.code}`;
    this.detail = options.detail ?? null;
    this.currentVersion = options.currentVersion;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.headers = options.headers;
  }

  toBody(): ApiError {
    return ApiError.parse({
      error: {
        code: this.code,
        messageKey: this.messageKey,
        detail: this.detail,
        ...(this.currentVersion !== undefined ? { currentVersion: this.currentVersion } : {}),
        ...(this.retryAfterSeconds !== undefined
          ? { retryAfterSeconds: this.retryAfterSeconds }
          : {}),
      },
    });
  }
}

export function formatZodIssues(err: ZodError): string {
  return err.issues
    .slice(0, 5)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : 'input';
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}

export function sendAppError(c: Context, err: AppError): Response {
  if (err.headers) {
    for (const [key, value] of Object.entries(err.headers)) {
      c.header(key, value);
    }
  }
  return c.json(err.toBody(), err.status);
}

export function handleError(err: unknown, c: Context, logger: Logger): Response {
  const requestId = c.get('requestId') as string | undefined;

  if (err instanceof AppError) {
    return sendAppError(c, err);
  }

  if (err instanceof ZodError) {
    const appErr = new AppError({
      code: 'invalid',
      messageKey: 'errors.invalid',
      detail: formatZodIssues(err),
    });
    return sendAppError(c, appErr);
  }

  if (err instanceof SyntaxError) {
    const appErr = new AppError({
      code: 'invalid',
      messageKey: 'errors.invalid',
      detail: 'Invalid JSON request body',
    });
    return sendAppError(c, appErr);
  }

  logger.error(
    'http.unhandled_error',
    {
      path: c.req.path,
      method: c.req.method,
      ...errorLogFields(err),
    },
    requestId,
  );

  const internalErr = new AppError({
    code: 'internal',
    messageKey: 'errors.internal',
    detail: null,
  });
  return sendAppError(c, internalErr);
}

export function handleNotFound(c: Context): Response {
  const err = new AppError({
    code: 'not_found',
    messageKey: 'errors.not_found',
    detail: null,
  });
  return sendAppError(c, err);
}
