import { AGENT_IDS } from '@arbio/contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@arbio/contracts';
import { createApp } from './app.js';
import type { AuthClient } from './auth/supabase-auth.js';
import type { ProfileLoader } from './db.js';
import { loadEnv } from './env.js';
import { createLogger, type LogEntry } from './logger.js';

const TEST_ORIGIN = 'http://localhost:5173';

function createStubAuthClient(): AuthClient {
  return {
    async verifyToken() {
      return null;
    },
    async requestEmailOtp() {
      return { kind: 'ok' };
    },
    async verifyEmailOtp() {
      return { kind: 'invalid' };
    },
  };
}

const emptyProfileLoader: ProfileLoader = async () => null;

describe('api core, config, CORS, error handling, and log redaction', () => {
  it('serves /health with the four agents and security headers', async () => {
    const logs: LogEntry[] = [];
    const app = createApp({
      webOrigin: TEST_ORIGIN,
      getClientIp: () => '203.0.113.7',
      authClient: createStubAuthClient(),
      loadProfile: emptyProfileLoader,
      logger: createLogger((entry) => logs.push(entry)),
    });

    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      agents: [...AGENT_IDS],
    });
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });

  it('fails loudly when required configuration is missing', () => {
    expect(() => loadEnv({})).toThrow(/Missing or invalid server configuration/);
    expect(() =>
      loadEnv({
        WEB_ORIGIN: 'http://localhost:5173',
        SUPABASE_URL: 'http://127.0.0.1:56321',
      }),
    ).toThrow(/SUPABASE_ANON_KEY/);
  });

  it('allows CORS strictly for WEB_ORIGIN and rejects other origins', async () => {
    const app = createApp({
      webOrigin: TEST_ORIGIN,
      getClientIp: () => '203.0.113.7',
      authClient: createStubAuthClient(),
      loadProfile: emptyProfileLoader,
      logger: createLogger(() => undefined),
    });

    const allowed = await app.request('/health', {
      headers: { Origin: TEST_ORIGIN },
    });
    expect(allowed.headers.get('access-control-allow-origin')).toBe(TEST_ORIGIN);

    const disallowed = await app.request('/health', {
      headers: { Origin: 'https://evil.example' },
    });
    const allowOrigin = disallowed.headers.get('access-control-allow-origin');
    expect(allowOrigin === null || allowOrigin === '').toBe(true);
    expect(allowOrigin).not.toBe('*');
    expect(allowOrigin).not.toBe('https://evil.example');
  });

  it('returns uniform ApiError on 404 and never leaks stack traces on 500', async () => {
    const logs: LogEntry[] = [];
    const app = createApp({
      webOrigin: TEST_ORIGIN,
      getClientIp: () => '203.0.113.7',
      authClient: {
        ...createStubAuthClient(),
        async verifyToken() {
          throw new Error('pg error: password=supersecret at /internal/path.ts:42');
        },
      },
      loadProfile: emptyProfileLoader,
      logger: createLogger((entry) => logs.push(entry)),
    });

    const notFoundRes = await app.request('/api/does-not-exist');
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.headers.get('cache-control')).toBe('no-store');
    const notFoundJson = ApiError.parse(await notFoundRes.json());
    expect(notFoundJson.error.code).toBe('not_found');

    const crashRes = await app.request('/api/me', {
      headers: { Authorization: 'Bearer some-token' },
    });
    expect(crashRes.status).toBe(500);
    const crashBody = await crashRes.text();
    expect(crashBody).not.toContain('supersecret');
    expect(crashBody).not.toContain('/internal/path.ts');
    expect(crashBody).not.toContain('Error:');
    const parsedCrash = ApiError.parse(JSON.parse(crashBody));
    expect(parsedCrash.error).toEqual({
      code: 'internal',
      messageKey: 'errors.internal',
      detail: null,
    });
  });

  it('redacts secrets, tokens, emails, and lock codes from structured logs', () => {
    const entries: LogEntry[] = [];
    const logger = createLogger((entry) => entries.push(entry));

    logger.info('test.redaction', {
      authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.signature1234',
      otp: '123456',
      lock_code: '9876#',
      wifiPassword: 'guest-wifi-secret',
      email: 'guest.dev@example.com',
      note: 'User guest.dev@example.com sent Bearer abcdef123456 and code=654321',
      safeField: 'ARB-1001',
    });

    const serialized = JSON.stringify(entries[0]);
    expect(serialized).not.toContain('eyJhbGci');
    expect(serialized).not.toContain('123456');
    expect(serialized).not.toContain('9876#');
    expect(serialized).not.toContain('guest-wifi-secret');
    expect(serialized).not.toContain('guest.dev@example.com');
    expect(serialized).not.toContain('abcdef123456');
    expect(serialized).not.toContain('654321');
    expect(serialized).toContain('ARB-1001');
  });

  it('caps loopback (127.0.0.1) at 300/min by default and enables 5000/min only when opted in', async () => {
    const baseEnv = {
      WEB_ORIGIN: 'http://localhost:5173',
      SUPABASE_URL: 'http://127.0.0.1:56321',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'service-key',
      DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:56322/postgres',
      GOOGLE_GENERATIVE_AI_API_KEY: 'test-key',
      AGENT_MODEL: 'gemini-3.8-flash',
      TRIAGE_MODEL: 'gemini-3.5-flash-lite',
      GRADIUM_API_KEY: 'gradium-key',
    };

    // Unset and empty env values keep the loopback tier disabled
    expect(loadEnv(baseEnv).ALLOW_LOOPBACK_RATE_LIMIT_TIER).toBe(false);
    expect(
      loadEnv({ ...baseEnv, ALLOW_LOOPBACK_RATE_LIMIT_TIER: '' }).ALLOW_LOOPBACK_RATE_LIMIT_TIER,
    ).toBe(false);
    expect(
      loadEnv({ ...baseEnv, ALLOW_LOOPBACK_RATE_LIMIT_TIER: 'true' }).ALLOW_LOOPBACK_RATE_LIMIT_TIER,
    ).toBe(true);

    // Default app: 127.0.0.1 hits 429 on request #301 (not 5001)
    const defaultApp = createApp({
      webOrigin: TEST_ORIGIN,
      getClientIp: () => '127.0.0.1',
      authClient: createStubAuthClient(),
      loadProfile: emptyProfileLoader,
      logger: createLogger(() => undefined),
    });

    for (let i = 0; i < 300; i += 1) {
      const res = await defaultApp.request('/api/me');
      expect(res.status).toBe(401);
    }
    const blockedRes = await defaultApp.request('/api/me');
    expect(blockedRes.status).toBe(429);
    const blockedJson = ApiError.parse(await blockedRes.json());
    expect(blockedJson.error.code).toBe('rate_limited');

    // Opt-in app: 127.0.0.1 gets the elevated tier (exceeds 300/min)
    const optedInApp = createApp({
      webOrigin: TEST_ORIGIN,
      getClientIp: () => '127.0.0.1',
      authClient: createStubAuthClient(),
      loadProfile: emptyProfileLoader,
      logger: createLogger(() => undefined),
      allowLoopbackRateLimitTier: true,
    });

    for (let i = 0; i < 305; i += 1) {
      const res = await optedInApp.request('/api/me');
      expect(res.status).toBe(401);
    }
  });
});
