import { randomInt } from 'node:crypto';
import { isIP } from 'node:net';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { z } from 'zod';
import { MeResponse, ROLE_HOME } from '@arbio/contracts';
import type { ProfileLoader } from '../db.js';
import { AppError, formatZodIssues } from '../errors.js';
import { hashIdentifier, type Logger } from '../logger.js';
import { OtpLockoutStore, RateLimiter } from '../rate-limit.js';
import { OTP_REQUEST_OUTCOMES, type AuthClient } from './supabase-auth.js';

/**
 * Local auth OTP contracts (proposed for addition to packages/contracts/src/api.ts;
 * packages/contracts is owned by main and not modified by track/backend).
 */
export const OtpEmailSchema = z.string().trim().toLowerCase().email().max(254);

export const OtpRequestBody = z.object({
  email: OtpEmailSchema,
});
export type OtpRequestBody = z.infer<typeof OtpRequestBody>;

export const OtpRequestResponse = z.object({
  ok: z.literal(true),
  messageKey: z.literal('auth.otp.sent_if_registered'),
});
export type OtpRequestResponse = z.infer<typeof OtpRequestResponse>;

export const OtpVerifyBody = z.object({
  email: OtpEmailSchema,
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'code must be a 6-digit code'),
});
export type OtpVerifyBody = z.infer<typeof OtpVerifyBody>;

export const OtpVerifyResponse = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresAt: z.number().int().nullable(),
  expiresIn: z.number().int().positive(),
  tokenType: z.literal('bearer'),
  user: MeResponse,
});
export type OtpVerifyResponse = z.infer<typeof OtpVerifyResponse>;

/** Returns the client IP, or null when none can be resolved (callers must not share a fallback key). */
export type ClientIpResolver = (c: Context) => string | null;

export interface OtpTimingOptions {
  minResponseMs: number;
  jitterMaxMs: number;
}

export interface OtpRoutesDeps {
  authClient: AuthClient;
  loadProfile: ProfileLoader;
  logger: Logger;
  requestIpLimiter?: RateLimiter;
  requestEmailLimiter?: RateLimiter;
  verifyIpLimiter?: RateLimiter;
  lockoutStore?: OtpLockoutStore;
  getClientIp?: ClientIpResolver;
  timing?: OtpTimingOptions;
  sleep?: (ms: number) => Promise<void>;
}

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

const DEFAULT_TIMING: OtpTimingOptions = {
  // ≥ 2.5 s so GoTrue's send latency (registered vs unknown email) is hidden (security review I3).
  minResponseMs: 2500,
  jitterMaxMs: 40,
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolves the client IP (security review I5).
 * - Behind our trusted proxy (`trustProxy`), the proxy APPENDS the peer address to X-Forwarded-For,
 *   so the trustworthy entry is the one `proxyHops` from the right; entries further left are
 *   client-controlled and ignored.
 * - Every candidate must be a syntactically valid IP (net.isIP).
 * - Unresolvable ⇒ null (never a shared 'unknown' bucket).
 */
export function createClientIpResolver(trustProxy: boolean, proxyHops = 1): ClientIpResolver {
  return (c: Context): string | null => {
    if (trustProxy) {
      const forwarded = c.req.header('x-forwarded-for');
      if (forwarded) {
        const entries = forwarded.split(',').map((e) => e.trim()).filter((e) => e.length > 0);
        const candidate = entries[entries.length - proxyHops];
        if (candidate && isIP(candidate) !== 0) return candidate;
      }
    }
    const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
    const remote = env?.incoming?.socket?.remoteAddress;
    return remote && isIP(remote) !== 0 ? remote : null;
  };
}

/** Client IP or a 400: requests without a resolvable address are not rate-limitable. */
export function requireClientIp(getClientIp: ClientIpResolver, c: Context): string {
  const ip = getClientIp(c);
  if (ip === null) {
    throw new AppError({ code: 'invalid', messageKey: 'errors.invalid', detail: 'Client address unavailable' });
  }
  return ip;
}

async function readJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new AppError({
      code: 'invalid',
      messageKey: 'errors.invalid',
      detail: 'Invalid JSON request body',
    });
  }
}

export interface OtpRouteVariables {
  requestId?: string;
}

export function createOtpRoutes(deps: OtpRoutesDeps): Hono<{ Variables: OtpRouteVariables }> {
  const router = new Hono<{ Variables: OtpRouteVariables }>();

  const requestIpLimiter =
    deps.requestIpLimiter ?? new RateLimiter({ maxRequests: 10, windowMs: FIFTEEN_MINUTES_MS });
  const requestEmailLimiter =
    deps.requestEmailLimiter ?? new RateLimiter({ maxRequests: 5, windowMs: FIFTEEN_MINUTES_MS });
  const verifyIpLimiter =
    deps.verifyIpLimiter ?? new RateLimiter({ maxRequests: 20, windowMs: FIFTEEN_MINUTES_MS });
  const lockoutStore = deps.lockoutStore ?? new OtpLockoutStore({ maxFailures: 5, windowMs: FIFTEEN_MINUTES_MS });
  const getClientIp = deps.getClientIp ?? createClientIpResolver(false);
  const timing = deps.timing ?? DEFAULT_TIMING;
  const sleep = deps.sleep ?? defaultSleep;

  async function equalizeTiming(startedAtMs: number): Promise<void> {
    const jitter = timing.jitterMaxMs > 0 ? randomInt(0, timing.jitterMaxMs + 1) : 0;
    const targetMs = timing.minResponseMs + jitter;
    const elapsedMs = performance.now() - startedAtMs;
    const remainingMs = Math.ceil(targetMs - elapsedMs);
    if (remainingMs > 0) {
      await sleep(remainingMs);
    }
  }

  /**
   * POST /api/auth/otp/request
   * Always returns an identical 200 payload with equalized timing regardless of whether the email exists.
   */
  router.post('/request', async (c) => {
    const startedAtMs = performance.now();
    const requestId = c.get('requestId') as string | undefined;
    const ip = requireClientIp(getClientIp, c);

    const ipLimit = requestIpLimiter.consume(`otp_req_ip:${ip}`);
    if (!ipLimit.allowed) {
      throw new AppError({
        code: 'rate_limited',
        messageKey: 'errors.rate_limited',
        headers: { 'Retry-After': String(ipLimit.retryAfterSeconds) },
      });
    }

    const rawBody = await readJsonBody(c);
    const parsed = OtpRequestBody.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError({
        code: 'invalid',
        messageKey: 'errors.invalid',
        detail: formatZodIssues(parsed.error),
      });
    }

    const emailHash = hashIdentifier(parsed.data.email);
    const emailLimit = requestEmailLimiter.consume(`otp_req_email:${emailHash}`);
    if (!emailLimit.allowed) {
      throw new AppError({
        code: 'rate_limited',
        messageKey: 'errors.rate_limited',
        headers: { 'Retry-After': String(emailLimit.retryAfterSeconds) },
      });
    }

    const outcome = await deps.authClient.requestEmailOtp(parsed.data.email);
    if (outcome.kind === OTP_REQUEST_OUTCOMES.UPSTREAM_ERROR) {
      // Error path is timing-equalized too, so it is not a faster oracle (I3).
      await equalizeTiming(startedAtMs);
      deps.logger.error('auth.otp.request_upstream_failed', { emailHash }, requestId);
      throw new AppError({
        code: 'upstream_failed',
        messageKey: 'errors.upstream_failed',
        detail: null,
      });
    }

    await equalizeTiming(startedAtMs);

    // Log without indicating whether the email existed or exposing raw email/code.
    deps.logger.info('auth.otp.request_handled', { emailHash }, requestId);

    const body: OtpRequestResponse = {
      ok: true,
      messageKey: 'auth.otp.sent_if_registered',
    };
    return c.json(body, 200);
  });

  /**
   * POST /api/auth/otp/verify
   * Enforces per-email lockout (5 failures in 15 min) before calling GoTrue and verifies profile existence.
   */
  router.post('/verify', async (c) => {
    const requestId = c.get('requestId') as string | undefined;
    const ip = requireClientIp(getClientIp, c);

    const ipLimit = verifyIpLimiter.consume(`otp_verify_ip:${ip}`);
    if (!ipLimit.allowed) {
      throw new AppError({
        code: 'rate_limited',
        messageKey: 'errors.rate_limited',
        headers: { 'Retry-After': String(ipLimit.retryAfterSeconds) },
      });
    }

    const rawBody = await readJsonBody(c);

    // If an email is present and already locked, reject immediately before touching GoTrue.
    if (typeof rawBody === 'object' && rawBody !== null && 'email' in rawBody) {
      const emailCheck = OtpEmailSchema.safeParse((rawBody as { email?: unknown }).email);
      if (emailCheck.success) {
        const earlyHash = hashIdentifier(emailCheck.data);
        const earlyLock = lockoutStore.check(earlyHash);
        if (earlyLock.locked) {
          deps.logger.warn('auth.otp.verify_locked', { emailHash: earlyHash }, requestId);
          throw new AppError({
            code: 'rate_limited',
            messageKey: 'errors.otp_locked',
            headers: { 'Retry-After': String(earlyLock.retryAfterSeconds) },
          });
        }
      }
    }

    const parsed = OtpVerifyBody.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError({
        code: 'invalid',
        messageKey: 'errors.invalid',
        detail: formatZodIssues(parsed.error),
      });
    }

    const emailHash = hashIdentifier(parsed.data.email);
    const lockState = lockoutStore.check(emailHash);
    if (lockState.locked) {
      deps.logger.warn('auth.otp.verify_locked', { emailHash }, requestId);
      throw new AppError({
        code: 'rate_limited',
        messageKey: 'errors.otp_locked',
        headers: { 'Retry-After': String(lockState.retryAfterSeconds) },
      });
    }

    // Reserve the attempt BEFORE calling GoTrue (security review I4): concurrent guesses each
    // consume a slot synchronously (no await between the lock check above and this line), so no
    // burst can exceed the lockout budget. Cleared on success, released on upstream error.
    const reservation = lockoutStore.recordFailure(emailHash);

    const outcome = await deps.authClient.verifyEmailOtp(parsed.data.email, parsed.data.code);
    if (outcome.kind === 'upstream_error') {
      lockoutStore.releaseFailure(emailHash);
      deps.logger.error('auth.otp.verify_upstream_failed', { emailHash }, requestId);
      throw new AppError({
        code: 'upstream_failed',
        messageKey: 'errors.upstream_failed',
        detail: null,
      });
    }

    if (outcome.kind === 'invalid') {
      // The failure was already recorded by the reservation above.
      const updated = reservation;
      deps.logger.warn(
        'auth.otp.verify_failed',
        { emailHash, failureCount: updated.failureCount, locked: updated.locked },
        requestId,
      );
      throw new AppError({
        code: 'unauthorized',
        messageKey: 'errors.invalid_otp',
        detail: null,
      });
    }

    // Load role and organization exclusively from public.profiles; no profile => 403.
    const profile = await deps.loadProfile(outcome.userId);
    if (!profile) {
      deps.logger.warn('auth.otp.verify_profile_missing', { userId: outcome.userId }, requestId);
      throw new AppError({
        code: 'forbidden',
        messageKey: 'errors.forbidden',
        detail: null,
      });
    }

    lockoutStore.clear(emailHash);

    const user = MeResponse.parse({
      userId: profile.userId,
      organizationId: profile.organizationId,
      role: profile.role,
      displayName: profile.displayName,
      uiLocale: profile.uiLocale,
      home: ROLE_HOME[profile.role],
    });

    deps.logger.info(
      'auth.otp.verify_succeeded',
      { userId: profile.userId, organizationId: profile.organizationId, role: profile.role },
      requestId,
    );

    const response = OtpVerifyResponse.parse({
      accessToken: outcome.accessToken,
      refreshToken: outcome.refreshToken,
      expiresAt: outcome.expiresAt,
      expiresIn: outcome.expiresIn,
      tokenType: 'bearer',
      user,
    });
    return c.json(response, 200);
  });

  return router;
}
