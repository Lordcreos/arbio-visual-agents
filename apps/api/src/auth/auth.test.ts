import { describe, expect, it, vi } from 'vitest';
import { ApiError, MeResponse, OtpRequestResponse, OtpVerifyResponse } from '@arbio/contracts';
import { Hono } from 'hono';
import { createApp } from '../app.js';
import type { ProfileRecord } from '../db.js';
import { handleError } from '../errors.js';
import { createLogger, type LogEntry } from '../logger.js';
import { OtpLockoutStore, RateLimiter, rateLimitByUser } from '../rate-limit.js';
import { requireAuth } from './middleware.js';
import { OTP_REQUEST_OUTCOMES, type AuthClient } from './supabase-auth.js';

const ORG_ID = '00000000-0000-4000-a000-000000000001';
const GUEST_ID = '00000000-0000-4000-b000-000000000001';
const AUDITOR_ID = '00000000-0000-4000-b000-000000000002';
const ORPHAN_USER_ID = '00000000-0000-4000-b000-000000000099';
const WEB_ORIGIN = 'http://localhost:5173';

const PROFILES = new Map<string, ProfileRecord>([
  [
    GUEST_ID,
    {
      userId: GUEST_ID,
      organizationId: ORG_ID,
      role: 'guest',
      displayName: 'Dev Guest',
      uiLocale: 'en',
    },
  ],
  [
    AUDITOR_ID,
    {
      userId: AUDITOR_ID,
      organizationId: ORG_ID,
      role: 'auditor',
      displayName: 'Dev Auditor',
      uiLocale: 'de',
    },
  ],
]);

function makeTestApp(overrides: {
  authClient?: Partial<AuthClient>;
  profiles?: Map<string, ProfileRecord>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  logs?: LogEntry[];
  requestIpLimiter?: RateLimiter;
  requestEmailLimiter?: RateLimiter;
  lockoutStore?: OtpLockoutStore;
} = {}) {
  const logs = overrides.logs ?? [];
  const profileMap = overrides.profiles ?? PROFILES;
  const authClient: AuthClient = {
    async verifyToken(jwt) {
      if (jwt === 'guest-jwt') return { userId: GUEST_ID };
      if (jwt === 'auditor-jwt') return { userId: AUDITOR_ID };
      if (jwt === 'orphan-jwt') return { userId: ORPHAN_USER_ID };
      return null;
    },
    async requestEmailOtp(email) {
      if (email === 'guest.dev@example.com') {
        return { kind: OTP_REQUEST_OUTCOMES.OK };
      }
      return { kind: OTP_REQUEST_OUTCOMES.SWALLOWED };
    },
    async verifyEmailOtp(email, code) {
      if (email === 'guest.dev@example.com' && code === '654321') {
        return {
          kind: 'ok',
          userId: GUEST_ID,
          accessToken: 'real-access-token',
          refreshToken: 'real-refresh-token',
          expiresAt: 1_900_000_000,
          expiresIn: 3600,
        };
      }
      if (email === 'orphan@example.com' && code === '111111') {
        return {
          kind: 'ok',
          userId: ORPHAN_USER_ID,
          accessToken: 'orphan-access-token',
          refreshToken: 'orphan-refresh-token',
          expiresAt: 1_900_000_000,
          expiresIn: 3600,
        };
      }
      return { kind: 'invalid' };
    },
    ...overrides.authClient,
  };

  const app = createApp({
    webOrigin: WEB_ORIGIN,
    authClient,
    loadProfile: async (userId) => profileMap.get(userId) ?? null,
    logger: createLogger((entry) => logs.push(entry)),
    getClientIp: () => '198.51.100.10',
    otpTiming: { minResponseMs: 50, jitterMaxMs: 0 },
    otpSleep: overrides.sleep ?? (async () => undefined),
    ...(overrides.now ? { otpNow: overrides.now } : {}),
    ...(overrides.requestIpLimiter ? { otpRequestIpLimiter: overrides.requestIpLimiter } : {}),
    ...(overrides.requestEmailLimiter ? { otpRequestEmailLimiter: overrides.requestEmailLimiter } : {}),
    ...(overrides.lockoutStore ? { otpLockoutStore: overrides.lockoutStore } : {}),
  });

  return { app, logs };
}

describe('auth middleware and /api/me', () => {
  it('rejects missing or invalid bearer tokens with 401', async () => {
    const { app } = makeTestApp();

    const noHeader = await app.request('/api/me');
    expect(noHeader.status).toBe(401);
    expect(ApiError.parse(await noHeader.json()).error.code).toBe('unauthorized');

    const badScheme = await app.request('/api/me', {
      headers: { Authorization: 'Basic dXNlcjpwYXNz' },
    });
    expect(badScheme.status).toBe(401);

    const invalidJwt = await app.request('/api/me', {
      headers: { Authorization: 'Bearer forged-token' },
    });
    expect(invalidJwt.status).toBe(401);
  });

  it('returns 403 when a verified JWT has no public.profiles row (never defaults to guest)', async () => {
    const { app } = makeTestApp();

    const res = await app.request('/api/me', {
      headers: { Authorization: 'Bearer orphan-jwt' },
    });
    expect(res.status).toBe(403);
    const body = ApiError.parse(await res.json());
    expect(body.error.code).toBe('forbidden');
  });

  it('loads role and organization strictly from public.profiles for GET /api/me', async () => {
    const { app } = makeTestApp();

    const guestRes = await app.request('/api/me', {
      headers: { Authorization: 'Bearer guest-jwt' },
    });
    expect(guestRes.status).toBe(200);
    expect(MeResponse.parse(await guestRes.json())).toEqual({
      userId: GUEST_ID,
      organizationId: ORG_ID,
      role: 'guest',
      displayName: 'Dev Guest',
      uiLocale: 'en',
      home: '/guest',
    });

    const auditorRes = await app.request('/api/me', {
      headers: { Authorization: 'Bearer auditor-jwt' },
    });
    expect(auditorRes.status).toBe(200);
    expect(MeResponse.parse(await auditorRes.json())).toEqual({
      userId: AUDITOR_ID,
      organizationId: ORG_ID,
      role: 'auditor',
      displayName: 'Dev Auditor',
      uiLocale: 'de',
      home: '/audit',
    });
  });

  it('enforces role boundaries on /api/audit/* and /api/guest/*', async () => {
    const { app } = makeTestApp();

    // Guest token on auditor route => 403
    const guestOnAudit = await app.request('/api/audit/board', {
      headers: { Authorization: 'Bearer guest-jwt' },
    });
    expect(guestOnAudit.status).toBe(403);
    expect(ApiError.parse(await guestOnAudit.json()).error.code).toBe('forbidden');

    // Auditor token on guest route => 403
    const auditorOnGuest = await app.request('/api/guest/reservations', {
      headers: { Authorization: 'Bearer auditor-jwt' },
    });
    expect(auditorOnGuest.status).toBe(403);

    // Unauthenticated on auditor route => 401
    const anonOnAudit = await app.request('/api/audit/board');
    expect(anonOnAudit.status).toBe(401);
  });
});

describe('OTP auth proxy routes', () => {
  it('returns identical 200 body and equalized timing whether email exists or not', async () => {
    const sleepCalls: number[] = [];
    const logs: LogEntry[] = [];
    const { app } = makeTestApp({
      logs,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    const existingRes = await app.request('/api/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'guest.dev@example.com' }),
    });
    const missingRes = await app.request('/api/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nobody.here@example.com' }),
    });

    expect(existingRes.status).toBe(200);
    expect(missingRes.status).toBe(200);

    const existingBody = OtpRequestResponse.parse(await existingRes.json());
    const missingBody = OtpRequestResponse.parse(await missingRes.json());
    expect(existingBody).toEqual(missingBody);

    // Timing equalizer padded both responses to the same floor
    expect(sleepCalls).toHaveLength(2);
    expect(sleepCalls[0]).toBeGreaterThan(0);
    expect(sleepCalls[1]).toBeGreaterThan(0);

    // Raw email addresses never appear in logs
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain('guest.dev@example.com');
    expect(serializedLogs).not.toContain('nobody.here@example.com');
  });

  it('returns uniform 200 with retryAfterSeconds on repeat OTP requests within 60s without resending email or enumerating accounts', async () => {
    let clock = 1_700_000_000_000;
    const sendSpy = vi.fn<AuthClient['requestEmailOtp']>(async (email) =>
      email === 'guest.dev@example.com'
        ? { kind: OTP_REQUEST_OUTCOMES.OK }
        : { kind: OTP_REQUEST_OUTCOMES.SWALLOWED },
    );
    const { app } = makeTestApp({
      authClient: { requestEmailOtp: sendSpy },
      now: () => clock,
    });

    const firstKnown = await app.request('/api/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'guest.dev@example.com' }),
    });
    const firstUnknown = await app.request('/api/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'missing@example.com' }),
    });

    expect(firstKnown.status).toBe(200);
    expect(firstUnknown.status).toBe(200);
    const bodyKnown1 = (await firstKnown.json()) as Record<string, unknown>;
    const bodyUnknown1 = (await firstUnknown.json()) as Record<string, unknown>;
    expect(OtpRequestResponse.parse(bodyKnown1)).toEqual({ ok: true, messageKey: 'auth.otp.sent_if_registered' });
    expect(bodyKnown1).toEqual(bodyUnknown1);
    expect(bodyKnown1['retryAfterSeconds']).toBe(60);
    expect(firstKnown.headers.get('retry-after')).toBe('60');
    expect(sendSpy).toHaveBeenCalledTimes(2);

    // 15 seconds later: repeat requests return 200 with identical retryAfterSeconds=45 and do NOT resend
    clock += 15_000;
    const repeatKnown = await app.request('/api/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'guest.dev@example.com' }),
    });
    const repeatUnknown = await app.request('/api/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'missing@example.com' }),
    });

    expect(repeatKnown.status).toBe(200);
    expect(repeatUnknown.status).toBe(200);
    const bodyKnown2 = (await repeatKnown.json()) as Record<string, unknown>;
    const bodyUnknown2 = (await repeatUnknown.json()) as Record<string, unknown>;
    expect(bodyKnown2).toEqual(bodyUnknown2);
    expect(bodyKnown2['retryAfterSeconds']).toBe(45);
    expect(repeatKnown.headers.get('retry-after')).toBe('45');
    // GoTrue was NOT called again during the 60 s cooldown
    expect(sendSpy).toHaveBeenCalledTimes(2);

    // After 60 s passes, a new request triggers a fresh OTP send
    clock += 46_000;
    const afterCooldown = await app.request('/api/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'guest.dev@example.com' }),
    });
    expect(afterCooldown.status).toBe(200);
    expect(((await afterCooldown.json()) as Record<string, unknown>)['retryAfterSeconds']).toBe(60);
    expect(sendSpy).toHaveBeenCalledTimes(3);
  });

  it('rate-limits OTP requests per email hash and per IP', async () => {
    const emailLimiter = new RateLimiter({ maxRequests: 2, windowMs: 60_000 });
    const ipLimiter = new RateLimiter({ maxRequests: 3, windowMs: 60_000 });
    const { app } = makeTestApp({
      requestEmailLimiter: emailLimiter,
      requestIpLimiter: ipLimiter,
    });

    // Two requests for email A succeed; third hits per-email limit
    for (let i = 0; i < 2; i += 1) {
      const r = await app.request('/api/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'guest.dev@example.com' }),
      });
      expect(r.status).toBe(200);
    }

    const emailLimited = await app.request('/api/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'guest.dev@example.com' }),
    });
    expect(emailLimited.status).toBe(429);
    expect(emailLimited.headers.get('retry-after')).toBeTruthy();

    // Another email from the same IP hits the IP limit after the 3rd total request
    const ipLimited = await app.request('/api/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'other@example.com' }),
    });
    expect(ipLimited.status).toBe(429);
  });

  it('locks OTP verification after 5 failures in 15 min without calling GoTrue, and unlocks after window', async () => {
    let currentTime = 1_700_000_000_000;
    const verifySpy = vi.fn<AuthClient['verifyEmailOtp']>(async (email, code) => {
      if (email === 'guest.dev@example.com' && code === '654321') {
        return {
          kind: 'ok',
          userId: GUEST_ID,
          accessToken: 'valid-access',
          refreshToken: 'valid-refresh',
          expiresAt: 1_900_000_000,
          expiresIn: 3600,
        };
      }
      return { kind: 'invalid' };
    });

    const lockoutStore = new OtpLockoutStore({
      maxFailures: 5,
      windowMs: 15 * 60 * 1000,
      now: () => currentTime,
    });
    const logs: LogEntry[] = [];
    const { app } = makeTestApp({
      authClient: { verifyEmailOtp: verifySpy },
      lockoutStore,
      logs,
    });

    // 5 failed attempts => 401 otp_invalid each
    for (let i = 0; i < 5; i += 1) {
      const res = await app.request('/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'guest.dev@example.com', code: '998877' }),
      });
      expect(res.status).toBe(401);
      const errBody = ApiError.parse(await res.json());
      expect(errBody.error.code).toBe('otp_invalid');
      expect(errBody.error.messageKey).toBe('errors.otp_invalid');
    }
    expect(verifySpy).toHaveBeenCalledTimes(5);

    // 6th attempt — even with mixed-case email and the VALID code — is locked out (429 otp_locked) without invoking GoTrue
    const lockedRes = await app.request('/api/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'Guest.Dev@Example.COM', code: '654321' }),
    });
    expect(lockedRes.status).toBe(429);
    expect(lockedRes.headers.get('retry-after')).toBeTruthy();
    const lockedErr = ApiError.parse(await lockedRes.json());
    expect(lockedErr.error.code).toBe('otp_locked');
    expect(lockedErr.error.messageKey).toBe('errors.otp_locked');
    expect(lockedErr.error.retryAfterSeconds).toBeGreaterThan(0);
    expect(verifySpy).toHaveBeenCalledTimes(5);

    // Advance clock past 15-minute window => valid code now succeeds
    currentTime += 15 * 60 * 1000 + 1;
    const okRes = await app.request('/api/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'guest.dev@example.com', code: '654321' }),
    });
    expect(okRes.status).toBe(200);
    const verified = OtpVerifyResponse.parse(await okRes.json());
    expect(verified.accessToken).toBe('valid-access');
    expect(verified.user.role).toBe('guest');
    expect(verified.user.home).toBe('/guest');

    // Never log codes, tokens, or raw email
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain('654321');
    expect(serialized).not.toContain('998877');
    expect(serialized).not.toContain('valid-access');
    expect(serialized).not.toContain('valid-refresh');
    expect(serialized).not.toContain('guest.dev@example.com');
  });

  it('rejects OTP verify with 403 if the authenticated user has no public.profiles row', async () => {
    const { app } = makeTestApp();

    const res = await app.request('/api/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'orphan@example.com', code: '111111' }),
    });
    expect(res.status).toBe(403);
    expect(ApiError.parse(await res.json()).error.code).toBe('forbidden');
  });

  it('enforces per-user rate limiting via rateLimitByUser middleware', async () => {
    const app = new Hono();
    const limiter = new RateLimiter({ maxRequests: 2, windowMs: 60_000 });
    const logger = createLogger(() => undefined);
    app.onError((err, c) => handleError(err, c, logger));

    app.post(
      '/messages',
      requireAuth({
        authClient: {
          verifyToken: async () => ({ userId: GUEST_ID }),
          requestEmailOtp: async () => ({ kind: 'ok' }),
          verifyEmailOtp: async () => ({ kind: 'invalid' }),
        },
        loadProfile: async (id) => PROFILES.get(id) ?? null,
        logger,
      }),
      rateLimitByUser({ limiter, keyPrefix: 'guest_msg' }),
      (c) => c.json({ ok: true }),
    );

    const r1 = await app.request('/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer guest-jwt' },
    });
    const r2 = await app.request('/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer guest-jwt' },
    });
    const r3 = await app.request('/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer guest-jwt' },
    });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
  });
});
