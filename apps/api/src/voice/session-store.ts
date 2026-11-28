/**
 * Short-lived, single-use opaque ticket store for authenticating browser WebSocket upgrades.
 *
 * Security properties:
 * - Provider API keys and Supabase JWTs NEVER appear in WebSocket URLs.
 * - Each ticket is 32 random bytes (base64url), valid for `ttlMs` (default 120 s), and
 *   deleted atomically on first `consume()` (single-use; replay rejected).
 */
import { randomBytes } from 'node:crypto';

export interface VoiceSessionTicket {
  token: string;
  callSessionId: string;
  conversationId: string;
  organizationId: string;
  userId: string;
  language: string;
  provider: string;
  expiresAt: string;
  expiresAtMs: number;
}

export interface IssueTicketInput {
  callSessionId: string;
  conversationId: string;
  organizationId: string;
  userId: string;
  language: string;
  provider: string;
}

export interface VoiceSessionStore {
  issue(input: IssueTicketInput): VoiceSessionTicket;
  consume(token: string): VoiceSessionTicket | null;
  revoke(token: string): void;
  size(): number;
  clear(): void;
}

export function createVoiceSessionStore(options?: {
  ttlMs?: number;
  now?: () => number;
}): VoiceSessionStore {
  const ttlMs = options?.ttlMs ?? 120_000;
  const now = options?.now ?? (() => Date.now());
  const tickets = new Map<string, VoiceSessionTicket>();

  function prune(): void {
    const t = now();
    for (const [key, item] of tickets) {
      if (item.expiresAtMs <= t) {
        tickets.delete(key);
      }
    }
  }

  return {
    issue(input: IssueTicketInput): VoiceSessionTicket {
      prune();
      const token = randomBytes(32).toString('base64url');
      const expiresAtMs = now() + ttlMs;
      const ticket: VoiceSessionTicket = {
        token,
        callSessionId: input.callSessionId,
        conversationId: input.conversationId,
        organizationId: input.organizationId,
        userId: input.userId,
        language: input.language,
        provider: input.provider,
        expiresAt: new Date(expiresAtMs).toISOString(),
        expiresAtMs,
      };
      tickets.set(token, ticket);
      return ticket;
    },

    consume(token: string): VoiceSessionTicket | null {
      prune();
      if (!token || token.length < 16) return null;
      const ticket = tickets.get(token);
      if (!ticket) return null;
      // Single-use: delete immediately on consume
      tickets.delete(token);
      if (ticket.expiresAtMs <= now()) return null;
      return ticket;
    },

    revoke(token: string): void {
      tickets.delete(token);
    },

    size(): number {
      prune();
      return tickets.size;
    },

    clear(): void {
      tickets.clear();
    },
  };
}
