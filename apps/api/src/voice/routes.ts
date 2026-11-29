/**
 * Voice session HTTP routes (WP-B9, AC14, AC23).
 *
 * Mounted under `/api/guest` behind `requireAuth` + `requireRole('guest')`:
 * - `POST /conversations/:conversationId/voice-session` (contract `API_ROUTES.voiceSession`)
 * - `POST /reservations/:reservationId/voice-session` (creates/reuses conversation from reservation + starts session)
 *
 * Security invariants:
 * - Identity and organization come strictly from `c.get('auth')`.
 * - Ownership checked on every query; foreign or malformed UUIDs return `404` (never `403`).
 * - Provider secrets stay strictly server-side; response returns a short-lived opaque WS URL.
 */
import { Uuid, VoiceSessionResponse } from '@arbio/contracts';
import { Hono, type Context } from 'hono';
import type postgres from 'postgres';
import type { AppVariables } from '../app.js';
import type { DatabaseSql } from '../db.js';
import { AppError } from '../errors.js';
import { RateLimiter, rateLimitByUser } from '../rate-limit.js';
import type { VoiceSessionStore } from './session-store.js';
import type { VoiceProvider } from './types.js';

export interface VoiceRouteDeps {
  sql: DatabaseSql;
  sessionStore: VoiceSessionStore;
  /** Configured voice provider (when null/undefined, route fails loudly with 503 config_missing). */
  provider: VoiceProvider | null;
  /** Optional public base URL override for WS URL construction (e.g. `https://api.example.com`). */
  apiPublicUrl?: string;
  /** Per-user limit on voice session creation (default 15/min). */
  sessionLimiter?: RateLimiter;
}

type GuestContext = Context<{ Variables: AppVariables }>;

const notFound = (): AppError =>
  new AppError({ code: 'not_found', messageKey: 'errors.not_found' });

function pathUuid(c: GuestContext, name: string): string {
  const parsed = Uuid.safeParse(c.req.param(name));
  if (!parsed.success) throw notFound();
  return parsed.data;
}

function buildWebsocketUrl(c: GuestContext, token: string, apiPublicUrl?: string): string {
  const baseUrl = new URL(apiPublicUrl ?? c.req.url);
  const wsProtocol = baseUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProtocol}//${baseUrl.host}/api/voice/ws?token=${encodeURIComponent(token)}`;
}

async function inTx<T>(
  sql: DatabaseSql,
  fn: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  const result = await sql.begin(async (tx) => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    return fn(tx);
  });
  return result as T;
}

export function createVoiceRoutes(deps: VoiceRouteDeps): Hono<{ Variables: AppVariables }> {
  const { sql, sessionStore } = deps;
  const routes = new Hono<{ Variables: AppVariables }>();

  const sessionLimit = rateLimitByUser({
    limiter: deps.sessionLimiter ?? new RateLimiter({ maxRequests: 15, windowMs: 60_000 }),
    keyPrefix: 'guest-voice-session',
  });

  function requireProvider(): VoiceProvider {
    if (!deps.provider) {
      throw new AppError({
        code: 'config_missing',
        messageKey: 'errors.voice_not_configured',
        status: 503,
        detail: 'Voice provider is not configured on this server (missing GRADIUM_API_KEY).',
      });
    }
    return deps.provider;
  }

  async function issueSessionForConversation(
    c: GuestContext,
    conversationId: string,
    language: string,
    provider: VoiceProvider,
  ) {
    const { session } = c.get('auth');
    const inserted = await sql<{ id: string }[]>`
      insert into public.call_sessions (
        organization_id, conversation_id, status, provider
      )
      values (
        ${session.organizationId}::uuid,
        ${conversationId}::uuid,
        'connecting',
        ${provider.name}
      )
      returning id
    `;
    const callSessionId = inserted[0]?.id;
    if (!callSessionId) {
      throw new AppError({ code: 'internal', messageKey: 'errors.internal' });
    }

    const ticket = sessionStore.issue({
      callSessionId,
      conversationId,
      organizationId: session.organizationId,
      userId: session.userId,
      language: language || 'en',
      provider: provider.name,
    });

    const websocketUrl = buildWebsocketUrl(c, ticket.token, deps.apiPublicUrl);
    return VoiceSessionResponse.parse({
      callSessionId,
      provider: provider.name,
      websocketUrl,
      expiresAt: ticket.expiresAt,
    });
  }

  // Contract route: POST /api/guest/conversations/:conversationId/voice-session
  routes.post('/conversations/:conversationId/voice-session', sessionLimit, async (c) => {
    const provider = requireProvider();
    const { session } = c.get('auth');
    const conversationId = pathUuid(c, 'conversationId');

    const rows = await sql<{ id: string; language: string }[]>`
      select id, coalesce(language, 'en') as language
      from public.conversations
      where id = ${conversationId}::uuid
        and organization_id = ${session.organizationId}::uuid
        and customer_user_id = ${session.userId}::uuid
      limit 1
    `;
    const conv = rows[0];
    if (!conv) throw notFound();

    const body = await issueSessionForConversation(c, conv.id, conv.language, provider);
    return c.json(body, 201);
  });

  // Additive route: start or reuse a conversation from a reservation and open a voice session (AC14/AC23)
  routes.post('/reservations/:reservationId/voice-session', sessionLimit, async (c) => {
    const provider = requireProvider();
    const { session } = c.get('auth');
    const reservationId = pathUuid(c, 'reservationId');

    const conv = await inTx(sql, async (tx) => {
      const rsvRows = await tx<
        { id: string; guest: { preferredLanguage?: unknown } | null }[]
      >`
        select id, guest
        from public.reservations
        where id = ${reservationId}::uuid
          and organization_id = ${session.organizationId}::uuid
          and customer_user_id = ${session.userId}::uuid
        limit 1
      `;
      const rsv = rsvRows[0];
      if (!rsv) throw notFound();

      const preferredLang =
        typeof rsv.guest?.preferredLanguage === 'string' &&
        /^[a-z]{2}/i.test(rsv.guest.preferredLanguage.trim())
          ? rsv.guest.preferredLanguage.trim().toLowerCase().slice(0, 2)
          : 'en';

      await tx`
        insert into public.conversations (
          organization_id, customer_user_id, reservation_id, started_on, language
        )
        values (
          ${session.organizationId}::uuid,
          ${session.userId}::uuid,
          ${reservationId}::uuid,
          'voice',
          ${preferredLang}
        )
        on conflict (reservation_id, customer_user_id) do nothing
      `;

      const convRows = await tx<{ id: string; language: string }[]>`
        select id, coalesce(language, 'en') as language
        from public.conversations
        where reservation_id = ${reservationId}::uuid
          and customer_user_id = ${session.userId}::uuid
          and organization_id = ${session.organizationId}::uuid
        limit 1
      `;
      const created = convRows[0];
      if (!created) throw new AppError({ code: 'internal', messageKey: 'errors.internal' });

      await tx`
        insert into public.conversation_controls (conversation_id, organization_id)
        values (${created.id}::uuid, ${session.organizationId}::uuid)
        on conflict (conversation_id) do nothing
      `;

      return created;
    });

    const body = await issueSessionForConversation(c, conv.id, conv.language, provider);
    return c.json(body, 201);
  });

  return routes;
}
