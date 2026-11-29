/**
 * WP-B9 Voice Integration Tests against local Supabase Postgres (ports 5632x).
 *
 * Tests real DB persistence, guest auth/ownership isolation, shared conversation/case context
 * between chat & voice (AC14), deterministic safety emergency utterance path, and hang-up cleanup,
 * using an isolated throwaway organization and real `resolutionWorker` / `runTriageFastPath`.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { ApiError, GuestCaseResponse, VoiceSessionResponse } from '@arbio/contracts';
import type { ModelAdapter } from '../agents/model-adapter.js';
import { createApp } from '../app.js';
import type { AuthClient } from '../auth/supabase-auth.js';
import { createDatabase, type Database } from '../db.js';
import { registerResolutionToolHandlers } from '../engine/tool-handlers.js';
import { createResolutionWorker, type ResolutionWorker } from '../engine/worker.js';
import { registerGuestTools } from '../guest/submit-intake-tool.js';
import { createLogger } from '../logger.js';
import { createPostgresTransactionRunner, createToolExecutor } from '../tools/executor.js';
import { createToolRegistry } from '../tools/registry.js';
import { registerSignalTools } from '../triage/signal-tools.js';
import {
  attachVoiceWebSocketServer,
  createVoicePipeline,
  createVoiceSessionStore,
  type ServerVoiceMessage,
  type VoiceProvider,
} from './index.js';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:56322/postgres';
const ARBIO_ORG_ID = '00000000-0000-4000-a000-000000000001';
const TEST_ORIGIN = 'http://localhost:5173';

async function isDatabaseReachable(): Promise<boolean> {
  const probe = createDatabase(DATABASE_URL);
  try {
    await probe.sql`select 1`;
    return true;
  } catch {
    return false;
  } finally {
    await probe.close().catch(() => undefined);
  }
}

const reachable = await isDatabaseReachable();

function createDummyTone(durationMs = 80, sampleRate = 48000): Buffer {
  const samples = Math.round((durationMs / 1000) * sampleRate);
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(Math.round(Math.sin(i * 0.1) * 8000), i * 2);
  }
  return buf;
}

/** Deterministic stub model adapter — rule-decided & safety cases should use 0 model calls. */
const stubModelAdapter: ModelAdapter = {
  triageModel: 'stub-triage',
  agentModel: 'stub-agent',
  async generateStructured() {
    return {
      object: {
        decision: 'human_escalation',
        caseType: null,
        category: 'other',
        subcategory: null,
        extractedAnswers: [],
        language: 'en',
        linkedCaseId: null,
        followUpEffect: 'new_issue',
        safetyFlag: false,
        reason: 'Stub fallback',
        confidence: 0.9,
      } as never,
      model: 'stub-triage',
      inputTokens: 10,
      outputTokens: 10,
      latencyMs: 5,
    };
  },
};

describe.skipIf(!reachable)('WP-B9 Voice Integration (Auth, Persistence, Safety, Cleanup)', () => {
  let db: Database;
  let worker: ResolutionWorker;
  let httpServer: Server;
  let wsPort: number;
  let closeWs: () => Promise<void>;

  const tag = randomUUID().slice(0, 8);
  const orgId = randomUUID();
  const guestAId = randomUUID();
  const guestBId = randomUUID();
  const auditorId = randomUUID();
  const unitAId = randomUUID();
  const reservationAId = randomUUID();
  const reservationBId = randomUUID();

  const TOKEN_A = `voice-guest-a-${tag}`;
  const TOKEN_B = `voice-guest-b-${tag}`;
  const TOKEN_AUDITOR = `voice-auditor-${tag}`;

  // Controlled utterance queue for deterministic fixture STT in DB integration tests
  const nextTranscriptQueue: string[] = [];
  let app!: ReturnType<typeof createApp>;

  beforeAll(async () => {
    db = createDatabase(DATABASE_URL);
    const { sql } = db;
    const logger = createLogger((entry) => {
      if (entry.level === 'error') {
        console.error('[voice-int-err]', JSON.stringify(entry));
      }
    });

    await sql`
      insert into public.organizations (id, slug, name)
      values (${orgId}::uuid, ${`b9-voice-${tag}`}, ${`B9 Voice Test ${tag}`})
    `;

    // Clone seeded knowledge documents from Arbio org so triage rules, playbooks, templates & standards work
    await sql`
      insert into public.knowledge_documents (organization_id, kind, doc_id, version, body)
      select ${orgId}::uuid, kind, doc_id, version, body
      from public.knowledge_documents
      where organization_id = ${ARBIO_ORG_ID}::uuid
    `;

    const users = [
      { id: guestAId, email: `voice-a-${tag}@test.local`, name: 'Alice Guest', role: 'guest' },
      { id: guestBId, email: `voice-b-${tag}@test.local`, name: 'Bob Guest', role: 'guest' },
      { id: auditorId, email: `voice-aud-${tag}@test.local`, name: 'Carl Auditor', role: 'auditor' },
    ];
    for (const u of users) {
      await sql`
        insert into auth.users (
          id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
          confirmation_token, recovery_token, email_change_token_new, email_change,
          email_change_token_current, phone_change, phone_change_token, reauthentication_token
        )
        values (
          ${u.id}::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          ${u.email}, '', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
          now(), now(), '', '', '', '', '', '', '', ''
        )
      `;
      await sql`
        insert into public.profiles (id, org_id, role, display_name, locale)
        values (${u.id}::uuid, ${orgId}::uuid, ${u.role}, ${u.name}, 'en')
      `;
    }

    await sql`
      insert into public.property_nodes (organization_id, external_ref, layer, pms_id, parent_pms_id, name, city)
      values (${orgId}::uuid, ${`cty-b9-${tag}`}, 'city', ${`c${tag}`}, null, 'Berlin', 'Berlin')
    `;
    await sql`
      insert into public.property_nodes (organization_id, external_ref, layer, pms_id, parent_pms_id, name, city)
      values (${orgId}::uuid, ${`bld-b9-${tag}`}, 'building', ${`c${tag}.b`}, ${`c${tag}`}, 'Canal Building', 'Berlin')
    `;
    await sql`
      insert into public.units (
        id, organization_id, external_ref, pms_id, parent_pms_id, listing_ref, name, max_occupancy,
        technical, wifi
      )
      values (
        ${unitAId}::uuid, ${orgId}::uuid, ${`unit-b9-${tag}`}, ${`c${tag}.b.u`}, ${`c${tag}.b`},
        ${`lst-b9-${tag}`}, 'Canal Loft 4B', 2, ${sql.json({})}, ${sql.json({})}
      )
    `;
    await sql`
      insert into public.reservations (
        id, organization_id, unit_id, customer_user_id, external_ref, channel_name, listing_name,
        lifecycle_state, payment_state, arrival_date, departure_date,
        total_price_minor, total_price_currency, total_paid_minor, total_paid_currency, guest
      )
      values
        (${reservationAId}::uuid, ${orgId}::uuid, ${unitAId}::uuid, ${guestAId}::uuid,
         ${`res-a-${tag}`}, 'direct', 'Canal Loft 4B', 'during_stay', 'paid',
         '2026-11-27', '2026-12-01', 42000, 'EUR', 42000, 'EUR',
         ${sql.json({ firstName: 'Alice', fullName: 'Alice Guest', preferredLanguage: 'en' })}),
        (${reservationBId}::uuid, ${orgId}::uuid, ${unitAId}::uuid, ${guestBId}::uuid,
         ${`res-b-${tag}`}, 'direct', 'Canal Loft 4B', 'during_stay', 'paid',
         '2026-11-27', '2026-12-01', 42000, 'EUR', 42000, 'EUR',
         ${sql.json({ firstName: 'Bob', fullName: 'Bob Guest', preferredLanguage: 'de' })})
    `;

    const toolRegistry = createToolRegistry();
    registerGuestTools(toolRegistry);
    registerResolutionToolHandlers(toolRegistry);
    registerSignalTools(toolRegistry);
    const toolExecutor = createToolExecutor({
      runner: createPostgresTransactionRunner(sql),
      registry: toolRegistry,
      logger,
    });

    worker = createResolutionWorker({
      sql,
      toolExecutor,
      modelAdapter: stubModelAdapter,
      logger,
      pollIntervalMs: 60_000,
      timerSweepIntervalMs: 60_000,
    });

    const fixtureProvider: VoiceProvider = {
      name: 'gradium',
      async transcribe() {
        const text = nextTranscriptQueue.shift() ?? 'There is no hot water in the shower.';
        return {
          text,
          language: 'en',
          latencyMs: 25,
          tailLatencyMs: 15,
          firstTokenMs: 10,
          provider: 'gradium',
        };
      },
      async synthesize(_text, options) {
        const pcm = createDummyTone(80, 48000);
        return {
          pcm,
          sampleRate: 48000,
          channels: 1,
          encoding: 'pcm_s16le',
          firstChunkMs: 15,
          totalMs: 30,
          provider: 'gradium',
          voiceId: options.voice ?? 'fixture',
          aborted: false,
        };
      },
      async *synthesizeStream(_text, options) {
        const pcm = createDummyTone(80, 48000);
        yield { pcm, sampleRate: 48000, channels: 1, encoding: 'pcm_s16le' };
        return {
          pcm,
          sampleRate: 48000,
          channels: 1,
          encoding: 'pcm_s16le',
          firstChunkMs: 12,
          totalMs: 20,
          provider: 'gradium',
          voiceId: options.voice ?? 'fixture',
          aborted: false,
        };
      },
    };

    const sessionStore = createVoiceSessionStore();
    const voicePipeline = createVoicePipeline({
      sql,
      logger,
      onCaseQueued: (oId, cId) => worker.processCase(oId, cId),
      onOutboxQueued: () => worker.pollOnce(),
      replyTimeoutMs: 10_000,
      replyPollIntervalMs: 25,
    });

    const authClient: AuthClient = {
      async verifyToken(token) {
        if (token === TOKEN_A) return { userId: guestAId, email: `voice-a-${tag}@test.local` };
        if (token === TOKEN_B) return { userId: guestBId, email: `voice-b-${tag}@test.local` };
        if (token === TOKEN_AUDITOR) return { userId: auditorId, email: `voice-aud-${tag}@test.local` };
        return null;
      },
      async requestEmailOtp() {
        return { kind: 'ok' };
      },
      async verifyEmailOtp() {
        return { kind: 'invalid' };
      },
    };

    httpServer = createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    const wsHandle = attachVoiceWebSocketServer(httpServer, {
      provider: fixtureProvider,
      sessionStore,
      pipeline: voicePipeline,
      webOrigin: TEST_ORIGIN,
      logger,
    });
    closeWs = () => wsHandle.close();

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    wsPort = typeof addr === 'object' && addr ? addr.port : 0;

    app = createApp({
      webOrigin: TEST_ORIGIN,
      getClientIp: () => '127.0.0.1',
      authClient,
      loadProfile: db.loadProfile,
      logger,
      guest: {
        sql,
        toolExecutor,
        onCaseQueued: (oId, cId) => void worker.processCase(oId, cId),
        onOutboxQueued: () => void worker.pollOnce(),
      },
      voice: {
        sql,
        sessionStore,
        provider: fixtureProvider,
        apiPublicUrl: `http://127.0.0.1:${wsPort}`,
      },
    });
  });

  afterAll(async () => {
    await closeWs?.();
    await worker?.stop();
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
    await db?.close();
  });

  it('enforces guest auth & ownership (401/403/404) on voice-session creation', async () => {
    // 1. No token -> 401
    const unauth = await app.request(`/api/guest/reservations/${reservationAId}/voice-session`, {
      method: 'POST',
    });
    expect(unauth.status).toBe(401);

    // 2. Auditor token on guest route -> 403
    const asAuditor = await app.request(`/api/guest/reservations/${reservationAId}/voice-session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN_AUDITOR}` },
    });
    expect(asAuditor.status).toBe(403);

    // 3. Guest B requesting Guest A's reservation -> 404 (no existence oracle)
    const wrongGuest = await app.request(`/api/guest/reservations/${reservationAId}/voice-session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN_B}` },
    });
    expect(wrongGuest.status).toBe(404);
    expect(ApiError.parse(await wrongGuest.json()).error.code).toBe('not_found');

    // 4. Guest A creates session from own reservation -> 201 + VoiceSessionResponse
    const okRes = await app.request(`/api/guest/reservations/${reservationAId}/voice-session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(okRes.status).toBe(201);
    const created = VoiceSessionResponse.parse(await okRes.json());
    expect(created.provider).toBe('gradium');
    expect(created.websocketUrl).toContain(`ws://127.0.0.1:${wsPort}/api/voice/ws?token=`);

    // 5. Verify conversation was created and Guest B gets 404 on that conversationId
    const convRows = await db.sql<{ id: string }[]>`
      select id from public.conversations
      where reservation_id = ${reservationAId}::uuid and organization_id = ${orgId}::uuid
    `;
    const convId = convRows[0]!.id;
    const foreignConv = await app.request(`/api/guest/conversations/${convId}/voice-session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN_B}` },
    });
    expect(foreignConv.status).toBe(404);

    // 6. Guest A creates session on existing conversationId (contract route)
    const okConv = await app.request(`/api/guest/conversations/${convId}/voice-session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(okConv.status).toBe(201);
    VoiceSessionResponse.parse(await okConv.json());
  });

  it('persists voice transcript (channel=voice), handles safety emergency utterance immediately, and cleans up on hangup', async () => {
    // Open voice session for Guest A
    const sessionRes = await app.request(`/api/guest/reservations/${reservationAId}/voice-session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(sessionRes.status).toBe(201);
    const session = VoiceSessionResponse.parse(await sessionRes.json());

    // Queue 2 utterances: (1) normal hot water issue, (2) immediate gas safety emergency
    nextTranscriptQueue.push(
      'Hello, there is no hot water in the shower since this morning.',
      'Wait, there is a strong gas smell in the kitchen right now!',
    );

    const events: ServerVoiceMessage[] = [];
    const ws = new WebSocket(session.websocketUrl, { headers: { Origin: TEST_ORIGIN } });
    ws.on('message', (data, isBinary) => {
      if (!isBinary) events.push(JSON.parse(data.toString()) as ServerVoiceMessage);
    });

    try {
      const waitForCount = (pred: (m: ServerVoiceMessage) => boolean, count: number, timeoutMs = 12_000) =>
        new Promise<void>((resolve, reject) => {
          const start = Date.now();
          const iv = setInterval(() => {
            if (events.filter(pred).length >= count) {
              clearInterval(iv);
              resolve();
            } else if (Date.now() - start > timeoutMs) {
              clearInterval(iv);
              reject(
                new Error(
                  `Timeout waiting for ${count} matching events; got ${JSON.stringify(events.map((e) => e.type))}`,
                ),
              );
            }
          }, 25);
        });

      // Wait for AI disclosure greeting to finish
      await waitForCount((m) => m.type === 'tts_end', 1);

      // Turn 1: Hot water issue
      ws.send(createDummyTone(160, 24000), { binary: true });
      ws.send(JSON.stringify({ type: 'end_of_speech' }));
      await waitForCount((m) => m.type === 'metrics', 1);

      // Turn 2: Gas smell emergency utterance!
      ws.send(createDummyTone(160, 24000), { binary: true });
      ws.send(JSON.stringify({ type: 'end_of_speech' }));
      await waitForCount((m) => m.type === 'metrics', 2);

      // Hang up cleanly
      ws.send(JSON.stringify({ type: 'hangup' }));
      await waitForCount((m) => m.type === 'ended' && m.reason === 'hangup', 1);
    } finally {
      ws.terminate();
    }

    // Verify safety reply carried emergency number 112 and safetyEmergency=true
    const safetyConciergeTranscript = events.find(
      (m) => m.type === 'transcript' && m.speaker === 'concierge' && m.safetyEmergency === true,
    );
    expect(safetyConciergeTranscript).toBeDefined();
    if (safetyConciergeTranscript?.type === 'transcript') {
      expect(safetyConciergeTranscript.text).toContain('112');
      expect(safetyConciergeTranscript.caseId).toBeTruthy();

      // Verify guest API exposes the shared case & voice messages cleanly
      const guestCaseRes = await app.request(`/api/guest/cases/${safetyConciergeTranscript.caseId}`, {
        headers: { Authorization: `Bearer ${TOKEN_A}` },
      });
      expect(guestCaseRes.status).toBe(200);
      const publicCase = GuestCaseResponse.parse(await guestCaseRes.json());
      expect(publicCase.case.messages.some((m) => m.channel === 'voice' && m.author === 'guest')).toBe(
        true,
      );
      expect(
        publicCase.case.messages.some((m) => m.channel === 'voice' && m.author === 'assistant'),
      ).toBe(true);
    }

    // Verify DB call_sessions row finalized with status='ended' and end_reason='hangup'
    const csRows = await db.sql<{ status: string; end_reason: string | null; ended_at: Date | null }[]>`
      select status, end_reason, ended_at
      from public.call_sessions
      where id = ${session.callSessionId}::uuid and organization_id = ${orgId}::uuid
    `;
    expect(csRows[0]?.status).toBe('ended');
    expect(csRows[0]?.end_reason).toBe('hangup');
    expect(csRows[0]?.ended_at).not.toBeNull();

    // Verify BOTH guest utterances & Concierge replies are persisted in public.messages with channel='voice'
    const voiceMsgs = await db.sql<{ author_type: string; channel: string; body: string }[]>`
      select author_type, channel, body
      from public.messages
      where organization_id = ${orgId}::uuid and channel = 'voice'
      order by seq asc
    `;
    expect(voiceMsgs.filter((m) => m.author_type === 'guest').length).toBeGreaterThanOrEqual(2);
    expect(voiceMsgs.filter((m) => m.author_type === 'agent').length).toBeGreaterThanOrEqual(3); // greeting + 2 replies
  }, 25_000);
});
