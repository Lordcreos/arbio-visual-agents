/** Unit tests for the security-review hardening in auth (I4, I5, I7). */
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { OtpLockoutStore } from '../rate-limit.js';
import { createClientIpResolver } from './otp-routes.js';
import type { AuthClient } from './supabase-auth.js';
import { withTokenCache } from './token-cache.js';

async function resolveWith(trustProxy: boolean, headers: Record<string, string>, remote?: string) {
  const app = new Hono();
  const resolver = createClientIpResolver(trustProxy);
  app.get('/', (c) => c.json({ ip: resolver(c) }));
  const env = remote ? { incoming: { socket: { remoteAddress: remote } } } : undefined;
  const res = await app.request('/', { headers }, env);
  return ((await res.json()) as { ip: string | null }).ip;
}

describe('client IP resolver (I5)', () => {
  it('ignores X-Forwarded-For unless behind a trusted proxy', async () => {
    expect(await resolveWith(false, { 'x-forwarded-for': '1.2.3.4' }, '10.0.0.5')).toBe('10.0.0.5');
  });

  it('uses the proxy-appended (rightmost) entry, never the client-supplied leftmost one', async () => {
    expect(await resolveWith(true, { 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }, '10.0.0.5')).toBe('203.0.113.9');
  });

  it('rejects non-IP values and returns null instead of a shared "unknown" key', async () => {
    expect(await resolveWith(true, { 'x-forwarded-for': 'evil' }, 'not-an-ip')).toBeNull();
    expect(await resolveWith(false, {})).toBeNull();
  });
});

describe('OTP lockout store (I4)', () => {
  it('releases a reserved attempt and never evicts a locked entry under pressure', () => {
    const store = new OtpLockoutStore({ maxFailures: 2, windowMs: 60_000, maxEntries: 3, now: () => 1_000 });
    store.recordFailure('locked');
    store.recordFailure('locked');
    expect(store.check('locked').locked).toBe(true);

    store.recordFailure('reserved');
    store.releaseFailure('reserved');
    expect(store.check('reserved').failureCount).toBe(0);

    for (let i = 0; i < 10; i += 1) store.recordFailure(`flood-${i}`);
    expect(store.check('locked').locked).toBe(true);
  });
});

describe('token verification cache (I7)', () => {
  it('caches positive results for the TTL only and never caches rejections', async () => {
    let now = 0;
    const verifyToken = vi.fn(async (jwt: string) => (jwt === 'good' ? { userId: 'u1' } : null));
    const client = withTokenCache({ verifyToken } as unknown as AuthClient, { ttlMs: 1_000, now: () => now });

    expect(await client.verifyToken('good')).toEqual({ userId: 'u1' });
    expect(await client.verifyToken('good')).toEqual({ userId: 'u1' });
    expect(verifyToken).toHaveBeenCalledTimes(1);

    now = 1_500;
    await client.verifyToken('good');
    expect(verifyToken).toHaveBeenCalledTimes(2);

    expect(await client.verifyToken('bad')).toBeNull();
    expect(await client.verifyToken('bad')).toBeNull();
    expect(verifyToken).toHaveBeenCalledTimes(4);
  });
});
