import { createHash } from 'node:crypto';
import type { AuthClient, VerifiedTokenUser } from './supabase-auth.js';

export interface TokenCacheOptions {
  /** Positive results are reused for at most this long (default 15 s). */
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

/**
 * Short-TTL cache of successful JWT verifications (security review I7): avoids one GoTrue
 * round-trip per API call. Keys are SHA-256 of the token (raw tokens are never held as keys);
 * only positive results are cached, so an invalid token is re-checked on every call and a
 * signed-out token stays usable for at most `ttlMs`.
 */
export function withTokenCache(client: AuthClient, options: TokenCacheOptions = {}): AuthClient {
  const ttlMs = options.ttlMs ?? 15_000;
  const maxEntries = options.maxEntries ?? 5_000;
  const now = options.now ?? (() => Date.now());
  const cache = new Map<string, { user: VerifiedTokenUser; expiresAt: number }>();

  return {
    ...client,
    async verifyToken(jwt: string): Promise<VerifiedTokenUser | null> {
      const key = createHash('sha256').update(jwt).digest('hex');
      const current = now();
      const hit = cache.get(key);
      if (hit && hit.expiresAt > current) return hit.user;
      if (hit) cache.delete(key);

      const user = await client.verifyToken(jwt);
      if (user) {
        if (cache.size >= maxEntries) {
          for (const [k, v] of cache) {
            if (v.expiresAt <= current) cache.delete(k);
          }
          while (cache.size >= maxEntries) {
            const first = cache.keys().next().value;
            if (first === undefined) break;
            cache.delete(first);
          }
        }
        cache.set(key, { user, expiresAt: current + ttlMs });
      }
      return user;
    },
  };
}
