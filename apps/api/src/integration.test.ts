import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, MeResponse, OtpRequestResponse, OtpVerifyResponse } from '@arbio/contracts';
import { createApp } from './app.js';
import { createSupabaseAuthClient } from './auth/supabase-auth.js';
import { createDatabase, type Database } from './db.js';
import { createLogger } from './logger.js';
import {
  createPostgresTransactionRunner,
  createToolExecutor,
  namespacedIdempotencyKey,
} from './tools/executor.js';
import { createToolRegistry } from './tools/registry.js';

const LOCAL_SUPABASE_URL = process.env.SUPABASE_URL || 'http://127.0.0.1:56321';
const LOCAL_SUPABASE_ANON_KEY =
  process.env.SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0';
const LOCAL_DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:56322/postgres';
const LOCAL_MAILPIT_URL = 'http://127.0.0.1:56324';

const SEEDED_ORG_ID = '00000000-0000-4000-a000-000000000001';
const SEEDED_GUEST_ID = '00000000-0000-4000-b000-000000000001';
const SEEDED_AUDITOR_ID = '00000000-0000-4000-b000-000000000002';
const SEEDED_GUEST_EMAIL = 'guest.dev@example.com';

async function isLocalSupabaseReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${LOCAL_SUPABASE_URL}/auth/v1/health`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

interface MailpitListResponse {
  messages: Array<{ ID: string; To: Array<{ Address: string }>; Created: string }>;
}

interface MailpitMessageResponse {
  Text: string;
  HTML: string;
}

async function fetchLatestOtpFromMailpit(email: string, sinceIso: string): Promise<string | null> {
  const sinceMs = Date.parse(sinceIso) - 2000;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const listRes = await fetch(`${LOCAL_MAILPIT_URL}/api/v1/messages?limit=20`);
    if (listRes.ok) {
      const list = (await listRes.json()) as MailpitListResponse;
      const match = list.messages.find(
        (m) =>
          m.To.some((recipient) => recipient.Address.toLowerCase() === email.toLowerCase()) &&
          Date.parse(m.Created) >= sinceMs,
      );
      if (match) {
        const msgRes = await fetch(`${LOCAL_MAILPIT_URL}/api/v1/message/${match.ID}`);
        if (msgRes.ok) {
          const msg = (await msgRes.json()) as MailpitMessageResponse;
          const combined = `${msg.Text}\n${msg.HTML}`;
          const codeMatch = /\b(\d{6})\b/.exec(combined);
          if (codeMatch?.[1]) {
            return codeMatch[1];
          }
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
}

const reachable = await isLocalSupabaseReachable();

describe.skipIf(!reachable)('integration against local Supabase (Auth + Postgres)', () => {
  let db: Database;

  // Ephemeral fixture IDs created & cleaned up strictly inside a throwaway organization
  // (NEVER inserts units, reservations, or cases into the seeded `arbio` org or `guest.dev@example.com`).
  const testOrgId = randomUUID();
  const otherOrgId = randomUUID();
  const testGuestId = randomUUID();
  const testAuditorId = randomUUID();
  const unitId = randomUUID();
  const reservationId = randomUUID();
  const conversationId = randomUUID();
  const caseId = randomUUID();
  const runId = randomUUID();
  const ephemeralTag = randomUUID().slice(0, 8);

  beforeAll(async () => {
    db = createDatabase(LOCAL_DATABASE_URL);

    // Create two isolated throwaway organizations + throwaway users for transactional executor tests
    await db.sql`
      insert into public.organizations (id, slug, name)
      values
        (${testOrgId}::uuid, ${`it-org-a-${ephemeralTag}`}, 'Integration Ephemeral Org A'),
        (${otherOrgId}::uuid, ${`it-org-b-${ephemeralTag}`}, 'Integration Ephemeral Org B')
    `;

    await db.sql`
      insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
      values
        (${testGuestId}::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         ${`it-guest-${ephemeralTag}@example.test`}, '{}'::jsonb, '{}'::jsonb, now(), now()),
        (${testAuditorId}::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         ${`it-auditor-${ephemeralTag}@example.test`}, '{}'::jsonb, '{}'::jsonb, now(), now())
    `;

    await db.sql`
      insert into public.profiles (id, org_id, role, display_name, locale)
      values
        (${testGuestId}::uuid, ${testOrgId}::uuid, 'guest', 'Ephemeral Test Guest', 'en'),
        (${testAuditorId}::uuid, ${testOrgId}::uuid, 'auditor', 'Ephemeral Test Auditor', 'en')
    `;

    await db.sql`
      insert into public.units (
        id, organization_id, external_ref, pms_id, listing_ref, name, max_occupancy, technical
      )
      values (
        ${unitId}::uuid,
        ${testOrgId}::uuid,
        ${`unt-test-${ephemeralTag}`},
        ${`pms-test-${ephemeralTag}`},
        ${`lst-test-${ephemeralTag}`},
        'Integration Test Unit',
        2,
        '{}'::jsonb
      )
    `;

    await db.sql`
      insert into public.reservations (
        id, organization_id, external_ref, unit_id, customer_user_id,
        channel_name, listing_name, lifecycle_state, payment_state,
        arrival_date, departure_date,
        total_price_minor, total_price_currency,
        total_paid_minor, total_paid_currency,
        guest
      )
      values (
        ${reservationId}::uuid,
        ${testOrgId}::uuid,
        ${`rsv-test-${ephemeralTag}`},
        ${unitId}::uuid,
        ${testGuestId}::uuid,
        'direct',
        'Integration Test Listing',
        'during_stay',
        'paid',
        '2026-11-27',
        '2026-11-30',
        25000, 'EUR',
        25000, 'EUR',
        '{"fullName":"Ephemeral Guest"}'::jsonb
      )
    `;

    await db.sql`
      insert into public.conversations (
        id, organization_id, customer_user_id, reservation_id, started_on, language
      )
      values (
        ${conversationId}::uuid,
        ${testOrgId}::uuid,
        ${testGuestId}::uuid,
        ${reservationId}::uuid,
        'chat',
        'en'
      )
    `;

    await db.sql`
      insert into public.cases (
        id, organization_id, conversation_id, reservation_id, category, priority
      )
      values (
        ${caseId}::uuid,
        ${testOrgId}::uuid,
        ${conversationId}::uuid,
        ${reservationId}::uuid,
        'apartment_equipment',
        'high'
      )
    `;

    await db.sql`
      insert into public.agent_runs (
        id, organization_id, case_id, agent_id, status
      )
      values (
        ${runId}::uuid,
        ${testOrgId}::uuid,
        ${caseId}::uuid,
        'concierge',
        'running'
      )
    `;
  });

  afterAll(async () => {
    if (!db) return;
    // Clean up all removable ephemeral rows; action_events is append-only so testOrgId stays isolated
    // and never touches SEEDED_ORG_ID or guest.dev@example.com.
    try {
      const conciergeKey = namespacedIdempotencyKey(
        { type: 'agent', agentId: 'concierge', runId },
        `it-${ephemeralTag}-escalate-1`,
      );
      await db.sql`delete from public.idempotency_keys where key = ${conciergeKey}`;
      await db.sql`delete from public.outbox_messages where case_id = ${caseId}::uuid`;
      await db.sql`delete from public.human_tasks where case_id = ${caseId}::uuid`;
      await db.sql`delete from public.organizations where id = ${otherOrgId}::uuid`;
    } finally {
      await db.close();
    }
  });

  it('executes OTP request/verify via local GoTrue + Mailpit and enforces auth/role guards on /api/me & /api/audit/*', async () => {
    const authClient = createSupabaseAuthClient({
      supabaseUrl: LOCAL_SUPABASE_URL,
      supabaseAnonKey: LOCAL_SUPABASE_ANON_KEY,
    });
    const app = createApp({
      webOrigin: 'http://localhost:5173',
      getClientIp: () => '203.0.113.7',
      authClient,
      loadProfile: db.loadProfile,
      logger: createLogger(() => undefined),
      otpTiming: { minResponseMs: 10, jitterMaxMs: 0 },
    });

    // 1. Unknown email and existing email return identical 200 payload
    const unknownReq = await app.request('/api/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `nonexistent-${ephemeralTag}@example.com` }),
    });
    expect(unknownReq.status).toBe(200);
    const unknownBody = OtpRequestResponse.parse(await unknownReq.json());

    const beforeOtpIso = new Date().toISOString();
    const guestReq = await app.request('/api/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: SEEDED_GUEST_EMAIL }),
    });
    expect(guestReq.status).toBe(200);
    const guestBody = OtpRequestResponse.parse(await guestReq.json());
    expect(guestBody).toEqual(unknownBody);

    // Verify forged JWT is rejected with 401 against real GoTrue
    const forgedRes = await app.request('/api/me', {
      headers: { Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.invalidsig' },
    });
    expect(forgedRes.status).toBe(401);
    expect(ApiError.parse(await forgedRes.json()).error.code).toBe('unauthorized');

    // Verify wrong OTP code is rejected with 401 otp_invalid against real GoTrue
    const wrongOtpRes = await app.request('/api/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `nonexistent-${ephemeralTag}@example.com`, code: '998877' }),
    });
    expect(wrongOtpRes.status).toBe(401);
    expect(ApiError.parse(await wrongOtpRes.json()).error.code).toBe('otp_invalid');

    // 2. If Mailpit received a fresh code (not within GoTrue's 60s resend cooldown from a prior run),
    //    verify it end-to-end and test /api/me + /api/audit/* with the real Supabase JWT!
    const otpCode = await fetchLatestOtpFromMailpit(SEEDED_GUEST_EMAIL, beforeOtpIso);
    if (otpCode) {
      const verifyRes = await app.request('/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: SEEDED_GUEST_EMAIL, code: otpCode }),
      });
      expect(verifyRes.status).toBe(200);
      const session = OtpVerifyResponse.parse(await verifyRes.json());
      expect(session.user.userId).toBe(SEEDED_GUEST_ID);
      expect(session.user.role).toBe('guest');
      expect(session.user.organizationId).toBe(SEEDED_ORG_ID);

      // GET /api/me with real Supabase JWT
      const meRes = await app.request('/api/me', {
        headers: { Authorization: `Bearer ${session.accessToken}` },
      });
      expect(meRes.status).toBe(200);
      expect(MeResponse.parse(await meRes.json())).toEqual(session.user);

      // Guest JWT on auditor route => 403
      const auditRes = await app.request('/api/audit/board', {
        headers: { Authorization: `Bearer ${session.accessToken}` },
      });
      expect(auditRes.status).toBe(403);
      expect(ApiError.parse(await auditRes.json()).error.code).toBe('forbidden');
    }
  });

  it('executes tools transactionally against Postgres with idempotency, version conflicts, permissions, and rollback', async () => {
    const runner = createPostgresTransactionRunner(db.sql);
    const registry = createToolRegistry();
    let handlerExecutions = 0;

    registry.register('escalate_to_human', async (ctx) => {
      handlerExecutions += 1;
      const inserted = await ctx.tx<{ id: string }[]>`
        insert into public.human_tasks (
          organization_id, case_id, reason, queue, created_by_agent, created_by_user_id
        )
        values (
          ${ctx.organizationId}::uuid,
          ${ctx.input.caseId}::uuid,
          ${ctx.input.reason},
          ${ctx.input.queue},
          ${ctx.envelope.actor.type === 'agent' ? ctx.envelope.actor.agentId : null},
          ${ctx.envelope.actor.type === 'user' ? ctx.envelope.actor.userId : null}
        )
        returning id
      `;
      const humanTaskId = inserted[0]?.id;
      if (!humanTaskId) throw new Error('Insert human_task failed');

      ctx.emitEvent({
        type: 'human.escalated',
        targetRef: `case:${ctx.input.caseId}`,
        payload: { humanTaskId, queue: ctx.input.queue },
      });
      ctx.enqueueOutbox({
        destination: 'staff_notification',
        dedupeKey: `it-${ephemeralTag}-outbox-${ctx.envelope.idempotencyKey}`,
        payload: { humanTaskId },
      });

      if (ctx.input.queue === 'FORCE_ROLLBACK') {
        throw new Error('forced rollback to verify atomicity');
      }

      return { kind: 'ok', output: { humanTaskId } };
    });

    const executor = createToolExecutor({
      runner,
      registry,
      logger: createLogger(() => undefined),
    });

    const idemKey = `it-${ephemeralTag}-escalate-1`;

    // 1. First execution commits human_task + action_event + outbox + idempotency + case version bump
    const first = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: idemKey,
      organizationId: testOrgId,
      caseId,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'concierge', runId },
      input: { caseId, reason: 'Hot water broken', queue: 'maintenance' },
    });
    expect(first.status).toBe('ok');
    if (first.status !== 'ok') throw new Error('expected ok');
    expect(first.replayed).toBe(false);
    expect(first.caseVersion).toBe(1);
    expect(first.eventIds).toHaveLength(1);
    expect(handlerExecutions).toBe(1);

    // 2. Replay with same idempotencyKey returns stored result without repeating effect or event
    const replay = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: idemKey,
      organizationId: testOrgId,
      caseId,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'concierge', runId },
      input: { caseId, reason: 'Hot water broken', queue: 'maintenance' },
    });
    expect(replay.status).toBe('ok');
    if (replay.status !== 'ok') throw new Error('expected ok');
    expect(replay.replayed).toBe(true);
    expect(replay.eventIds).toEqual(first.eventIds);
    expect(handlerExecutions).toBe(1);

    // Verify Postgres has exactly 1 human_task, 1 action_event, 1 outbox_message, case version 1
    const [taskCountRow] = await db.sql<{ count: string }[]>`
      select count(*)::text as count from public.human_tasks where case_id = ${caseId}::uuid
    `;
    const [eventCountRow] = await db.sql<{ count: string }[]>`
      select count(*)::text as count from public.action_events where case_id = ${caseId}::uuid
    `;
    const [outboxCountRow] = await db.sql<{ count: string }[]>`
      select count(*)::text as count from public.outbox_messages where case_id = ${caseId}::uuid
    `;
    expect(Number(taskCountRow?.count)).toBe(1);
    expect(Number(eventCountRow?.count)).toBe(1);
    expect(Number(outboxCountRow?.count)).toBe(1);

    // 3. Stale caseVersion => typed conflict, no new rows
    const stale = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: `it-${ephemeralTag}-stale-1`,
      organizationId: testOrgId,
      caseId,
      expectedCaseVersion: 0,
      actor: { type: 'user', userId: testAuditorId },
      input: { caseId, reason: 'Stale auditor escalation', queue: 'ops' },
    }, { kind: 'user', userId: testAuditorId, organizationId: testOrgId, role: 'auditor' });
    expect(stale.status).toBe('conflict');
    if (stale.status === 'conflict') {
      expect(stale.currentCaseVersion).toBe(1);
    }

    // 4. Unauthorized agent => denied
    const denied = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: `it-${ephemeralTag}-denied-1`,
      organizationId: testOrgId,
      caseId,
      expectedCaseVersion: 1,
      actor: { type: 'agent', agentId: 'operations', runId },
      input: { caseId, reason: 'Unauthorized agent', queue: 'ops' },
    });
    expect(denied.status).toBe('denied');

    // 5. Cross-organization access => denied
    const crossOrg = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: `it-${ephemeralTag}-crossorg-1`,
      organizationId: otherOrgId,
      caseId,
      expectedCaseVersion: 1,
      actor: { type: 'agent', agentId: 'concierge', runId },
      input: { caseId, reason: 'Wrong org', queue: 'ops' },
    });
    expect(crossOrg.status).toBe('denied');

    // 6. Transaction rollback on failure: human_tasks, action_events, outbox, idempotency_keys, cases.version ALL unchanged
    const rollbackKey = `it-${ephemeralTag}-rollback-1`;
    const failed = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: rollbackKey,
      organizationId: testOrgId,
      caseId,
      expectedCaseVersion: 1,
      actor: { type: 'agent', agentId: 'concierge', runId },
      input: { caseId, reason: 'Trigger rollback', queue: 'FORCE_ROLLBACK' },
    });
    expect(failed.status).toBe('failed');

    const [taskCountAfter] = await db.sql<{ count: string }[]>`
      select count(*)::text as count from public.human_tasks where case_id = ${caseId}::uuid
    `;
    const [eventCountAfter] = await db.sql<{ count: string }[]>`
      select count(*)::text as count from public.action_events where case_id = ${caseId}::uuid
    `;
    const [idemCountAfter] = await db.sql<{ count: string }[]>`
      select count(*)::text as count from public.idempotency_keys
      where organization_id = ${testOrgId}::uuid
        and key = ${namespacedIdempotencyKey({ type: 'agent', agentId: 'concierge', runId }, rollbackKey)}
    `;
    const [caseRowAfter] = await db.sql<{ version: number }[]>`
      select version from public.cases where id = ${caseId}::uuid
    `;
    expect(Number(taskCountAfter?.count)).toBe(1);
    expect(Number(eventCountAfter?.count)).toBe(1);
    expect(Number(idemCountAfter?.count)).toBe(0);
    expect(Number(caseRowAfter?.version)).toBe(1);
  });
});
