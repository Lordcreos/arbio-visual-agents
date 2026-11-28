/**
 * WP-B4 integration tests against the local Supabase Postgres (ports 5632x).
 *
 * Isolation: everything is created inside a throwaway organization with two throwaway guests, so
 * nothing appears in the seeded Arbio organization or for the seeded accounts. action_events is
 * append-only by design, so case rows of the throwaway org cannot be deleted afterwards; they stay
 * tagged under the `b4-test-<tag>` organization.
 *
 * Auth: a fake AuthClient maps fixed bearer tokens to the throwaway users; profile, role and
 * organization are still loaded from public.profiles by the real middleware.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GuestCaseResponse,
  GuestCatalog,
  GuestReservationsResponse,
  GuestUpdatesResponse,
  PublicWaitingOn,
  SaveIntakeDraftResponse,
  SendMessageResponse,
  SubmitIntakeResponse,
} from '@arbio/contracts';
import { createApp } from '../app.js';
import type { AuthClient } from '../auth/supabase-auth.js';
import { createDatabase, type Database } from '../db.js';
import { createLogger } from '../logger.js';
import { createPostgresTransactionRunner, createToolExecutor } from '../tools/executor.js';
import { createToolRegistry } from '../tools/registry.js';
import { registerGuestTools } from './submit-intake-tool.js';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:56322/postgres';
const ARBIO_ORG_ID = '00000000-0000-4000-a000-000000000001';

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

/** Keys that must never appear in a guest response (AC17). */
const DENYLIST_KEYS = [
  'organizationId',
  'customerUserId',
  'reason',
  'confidence',
  'matchedRuleIds',
  'decidedBy',
  'latencyMs',
  'caseType',
  'playbookId',
  'priority',
  'commercialStatus',
  'operationalStatus',
  'waitingReason',
  'waiting_on',
  'triageMode',
  'visibility',
  'agentId',
  'authorUserId',
  'clientMessageId',
  'payload',
  'actor',
  'tool',
  'wifi',
  'operationalNotes',
  'lockCode',
  'accessCode',
  'guestNotes',
  'email',
  'phone',
  'providerRef',
  'uniquenessKey',
  'policyId',
  'ruleId',
];

function collectKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const v of value) collectKeys(v, out);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      collectKeys(v, out);
    }
  }
  return out;
}

/**
 * `waitingOn` is a v2.1 public contract field, but ONLY as `case.handling.waitingOn` holding the
 * closed PublicWaitingOn enum (or null). Anywhere else, or with any other value (e.g. the raw
 * internal `cases.waiting_on` text), it is a leak.
 */
function collectWaitingOnViolations(value: unknown, path: string, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((v, i) => collectWaitingOnViolations(v, `${path}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const next = `${path}.${k}`;
      if (k === 'waitingOn') {
        const publicSlot = /\.case\.handling\.waitingOn$/.test(next);
        if (!publicSlot) out.push(`${next} (outside case.handling)`);
        else if (v !== null && !PublicWaitingOn.safeParse(v).success) out.push(`${next}=${JSON.stringify(v)}`);
      }
      collectWaitingOnViolations(v, next, out);
    }
  }
  return out;
}

function expectNoInternalFields(body: unknown, secrets: string[]): void {
  const keys = collectKeys(body);
  for (const key of DENYLIST_KEYS) expect(keys.has(key), `leaked key ${key}`).toBe(false);
  expect(collectWaitingOnViolations(body, '$'), 'leaked waitingOn').toEqual([]);
  const text = JSON.stringify(body);
  for (const secret of secrets) expect(text.includes(secret), `leaked value ${secret}`).toBe(false);
}

interface SummaryRow {
  summary: { answers: { questionId: string }[]; subcategory: string | null };
}

describe.skipIf(!reachable)('WP-B4 guest routes against local Postgres', () => {
  let db: Database;
  const tag = randomUUID().slice(0, 8);
  const orgId = randomUUID();
  const guestA = randomUUID();
  const guestB = randomUUID();
  const unitId = randomUUID();
  const reservationA = randomUUID();
  const reservationB = randomUUID();
  const WIFI_SECRET = `wifi-secret-${tag}`;
  const LOCK_SECRET = `lock-secret-${tag}`;
  const INTERNAL_NOTE = `internal-note-${tag}`;
  const WAITING_REASON = `waiting-reason-${tag}`;
  const WAITING_ON_RAW = `Haustechnik Kowalczyk ${tag}`;
  const TOKENS: Record<string, string> = { [`tok-a-${tag}`]: guestA, [`tok-b-${tag}`]: guestB };

  let app: ReturnType<typeof createApp>;
  let executor: ReturnType<typeof createToolExecutor>;

  const authClient = {
    async verifyToken(jwt: string) {
      const userId = TOKENS[jwt];
      return userId ? { userId } : null;
    },
    async requestEmailOtp() {
      return { kind: 'ok' as const };
    },
    async verifyEmailOtp() {
      return { kind: 'invalid' as const };
    },
  } as unknown as AuthClient;

  async function call(token: 'a' | 'b', method: string, path: string, body?: unknown): Promise<Response> {
    return app.request(path, {
      method,
      headers: {
        Authorization: `Bearer tok-${token}-${tag}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  beforeAll(async () => {
    db = createDatabase(DATABASE_URL);
    const sql = db.sql;
    await sql`insert into public.organizations (id, slug, name) values (${orgId}::uuid, ${`b4-test-${tag}`}, 'B4 Test Org')`;
    for (const [id, label] of [
      [guestA, 'a'],
      [guestB, 'b'],
    ] as const) {
      await sql`
        insert into auth.users (
          instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
          confirmation_token, recovery_token, email_change_token_new, email_change,
          email_change_token_current, phone_change, phone_change_token, reauthentication_token
        ) values (
          '00000000-0000-0000-0000-000000000000', ${id}::uuid, 'authenticated', 'authenticated',
          ${`b4-${label}-${tag}@example.invalid`}, '', now(),
          '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
          '', '', '', '', '', '', '', ''
        )
      `;
      await sql`
        insert into public.profiles (id, org_id, role, display_name, locale)
        values (${id}::uuid, ${orgId}::uuid, 'guest', ${`B4 Guest ${label}`}, 'en')
      `;
    }
    await sql`
      insert into public.property_nodes (organization_id, external_ref, layer, pms_id, parent_pms_id, name, city)
      values (${orgId}::uuid, ${`cty-${tag}`}, 'city', ${`c${tag}`}, null, 'Berlin', 'Berlin')
    `;
    await sql`
      insert into public.property_nodes (organization_id, external_ref, layer, pms_id, parent_pms_id, name, city)
      values (${orgId}::uuid, ${`bld-${tag}`}, 'building', ${`c${tag}.b`}, ${`c${tag}`}, 'Test Building', 'Berlin')
    `;
    await sql`
      insert into public.units (
        id, organization_id, external_ref, pms_id, parent_pms_id, listing_ref, name, max_occupancy,
        technical, wifi, operational_notes
      ) values (
        ${unitId}::uuid, ${orgId}::uuid, ${`unt-${tag}`}, ${`c${tag}.b.u`}, ${`c${tag}.b`}, ${`lst-${tag}`},
        'B4 Test Loft', 2, ${sql.json({ lockCode: LOCK_SECRET })}, ${sql.json({ password: WIFI_SECRET })},
        ${`notes ${LOCK_SECRET}`}
      )
    `;
    for (const [rid, uid, ref] of [
      [reservationA, guestA, `rsv-a-${tag}`],
      [reservationB, guestB, `rsv-b-${tag}`],
    ] as const) {
      await sql`
        insert into public.reservations (
          id, organization_id, external_ref, unit_id, customer_user_id, channel_name, listing_name,
          lifecycle_state, payment_state, arrival_date, departure_date,
          total_price_minor, total_price_currency, total_paid_minor, total_paid_currency, guest, guest_notes
        ) values (
          ${rid}::uuid, ${orgId}::uuid, ${ref}, ${unitId}::uuid, ${uid}::uuid, 'direct', 'B4 Listing',
          'during_stay', 'paid', '2026-11-27', '2026-12-01', 30000, 'EUR', 30000, 'EUR',
          ${sql.json({ firstName: 'Ada', fullName: 'Ada Test', email: `x-${tag}@example.invalid` })},
          ${`guest notes ${LOCK_SECRET}`}
        )
      `;
    }
    // Copy the loaded guest catalog into the throwaway org (fail loudly if the seed is missing).
    const copied = await sql`
      insert into public.knowledge_documents (organization_id, kind, doc_id, version, body)
      select ${orgId}::uuid, kind, doc_id, version, body
      from public.knowledge_documents
      where organization_id = ${ARBIO_ORG_ID}::uuid and kind = 'guest_catalog'
      returning id
    `;
    if (copied.length === 0) throw new Error('guest_catalog not seeded: run the domain seed (supabase/README.md)');

    const registry = createToolRegistry();
    registerGuestTools(registry);
    executor = createToolExecutor({
      runner: createPostgresTransactionRunner(db.sql),
      registry,
      logger: createLogger(() => undefined),
    });
    app = createApp({
      webOrigin: 'http://localhost:5173',
      authClient,
      loadProfile: db.loadProfile,
      logger: createLogger(() => undefined),
      getClientIp: () => '203.0.113.44',
      guest: { sql: db.sql, toolExecutor: executor },
    });
  });

  afterAll(async () => {
    await db?.close();
  });

  const intakeId = randomUUID();
  const clientRequestId = `crid-${randomUUID()}`;
  let caseId = '';
  let conversationId = '';

  it('serves the catalog and only the guest’s own reservations', async () => {
    const catRes = await call('a', 'GET', '/api/guest/catalog');
    expect(catRes.status).toBe(200);
    const catalog = GuestCatalog.parse(await catRes.json());
    expect(catalog.categories.length).toBeGreaterThan(0);

    const res = await call('a', 'GET', '/api/guest/reservations');
    expect(res.status).toBe(200);
    const json = await res.json();
    const body = GuestReservationsResponse.parse(json);
    expect(body.reservations.map((r) => r.reservationId)).toEqual([reservationA]);
    expect(body.reservations[0]).toMatchObject({ unitName: 'B4 Test Loft', city: 'Berlin', arrivalDate: '2026-11-27' });
    expectNoInternalFields(json, [WIFI_SECRET, LOCK_SECRET]);
  });

  it('saves drafts with optimistic versions and clears incompatible answers when the category changes', async () => {
    const base = { reservationId: reservationA, reportedUrgency: 'urgent', preferredLanguage: 'en' };
    const hotWater = {
      category: 'apartment_equipment',
      subcategory: 'hot_water',
      answers: [
        { questionId: 'radiators_also_cold', value: true },
        { questionId: 'not_in_catalog', value: 'x' },
      ],
      freeText: 'No hot water since this morning',
      attachmentRefs: [],
      partial: false,
    };
    const first = await call('a', 'PUT', `/api/guest/intakes/${intakeId}`, { ...base, summary: hotWater, intakeVersion: 0 });
    expect(first.status).toBe(200);
    expect(SaveIntakeDraftResponse.parse(await first.json()).intakeVersion).toBe(1);
    let [row] = await db.sql<SummaryRow[]>`select summary from public.guest_intakes where id = ${intakeId}::uuid`;
    expect(row?.summary.answers.map((a) => a.questionId)).toEqual(['radiators_also_cold']);

    // Category change while the client still sends the old answers: the server drops them.
    const wifi = { ...hotWater, category: 'wifi', subcategory: 'hot_water' };
    const second = await call('a', 'PUT', `/api/guest/intakes/${intakeId}`, { ...base, summary: wifi, intakeVersion: 1 });
    expect(second.status).toBe(200);
    [row] = await db.sql<SummaryRow[]>`select summary from public.guest_intakes where id = ${intakeId}::uuid`;
    expect(row?.summary.answers).toEqual([]);
    expect(row?.summary.subcategory).toBeNull();

    const stale = await call('a', 'PUT', `/api/guest/intakes/${intakeId}`, { ...base, summary: hotWater, intakeVersion: 1 });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { error: { currentVersion: number } }).error.currentVersion).toBe(2);

    const third = await call('a', 'PUT', `/api/guest/intakes/${intakeId}`, { ...base, summary: hotWater, intakeVersion: 2 });
    expect(SaveIntakeDraftResponse.parse(await third.json()).intakeVersion).toBe(3);

    // Guest B cannot draft on A's reservation, nor take over A's intake id.
    const foreign = await call('b', 'PUT', `/api/guest/intakes/${randomUUID()}`, { ...base, summary: hotWater, intakeVersion: 0 });
    expect(foreign.status).toBe(404);
    const hijack = await call('b', 'PUT', `/api/guest/intakes/${intakeId}`, {
      ...base,
      reservationId: reservationB,
      summary: hotWater,
      intakeVersion: 3,
    });
    expect(hijack.status).toBe(404);
  });

  it('submits idempotently: double click, reload and channel switch create exactly one case', async () => {
    const submit = { channel: 'chat', intakeVersion: 3, clientRequestId };
    const [r1, r2] = await Promise.all([
      call('a', 'POST', `/api/guest/intakes/${intakeId}/submit`, submit),
      call('a', 'POST', `/api/guest/intakes/${intakeId}/submit`, submit),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const b1 = SubmitIntakeResponse.parse(await r1.json());
    const b2 = SubmitIntakeResponse.parse(await r2.json());
    expect(b1.caseId).toBe(b2.caseId);
    expect([b1.replayed, b2.replayed].sort()).toEqual([false, true]);
    caseId = b1.caseId;
    conversationId = b1.conversationId;

    const reload = SubmitIntakeResponse.parse(
      await (await call('a', 'POST', `/api/guest/intakes/${intakeId}/submit`, submit)).json(),
    );
    const voice = SubmitIntakeResponse.parse(
      await (
        await call('a', 'POST', `/api/guest/intakes/${intakeId}/submit`, {
          channel: 'voice',
          intakeVersion: 3,
          clientRequestId: `crid-${randomUUID()}`,
        })
      ).json(),
    );
    for (const r of [reload, voice]) {
      expect(r).toMatchObject({ caseId, conversationId, replayed: true });
    }

    const [counts] = await db.sql<
      { cases: string; jobs: string; window_s: string; handoffs: string; submitted: string; created: string }[]
    >`
      select
        (select count(*) from public.cases where intake_id = ${intakeId}::uuid)::text as cases,
        (select count(*) from public.triage_jobs where case_id = ${caseId}::uuid)::text as jobs,
        (select extract(epoch from deadline_at - started_at)::int from public.triage_jobs where case_id = ${caseId}::uuid)::text as window_s,
        (select count(*) from public.outbox_messages where dedupe_key = ${`concierge-handoff:${intakeId}`})::text as handoffs,
        (select count(*) from public.action_events where case_id = ${caseId}::uuid and type = 'intake.submitted')::text as submitted,
        (select count(*) from public.action_events where case_id = ${caseId}::uuid and type = 'case.created')::text as created
    `;
    expect(counts).toEqual({ cases: '1', jobs: '1', window_s: '60', handoffs: '1', submitted: '1', created: '1' });

    const [handoff] = await db.sql<
      { payload: { context: { answeredQuestionIds: string[]; verified: { guestFirstName: string } } } }[]
    >`select payload from public.outbox_messages where dedupe_key = ${`concierge-handoff:${intakeId}`}`;
    expect(handoff?.payload.context.answeredQuestionIds).toEqual(['radiators_also_cold']);
    expect(handoff?.payload.context.verified.guestFirstName).toBe('Ada');

    // A second intake on the same reservation reuses the conversation (chat and voice share it).
    const intake2 = randomUUID();
    const draft2 = await call('a', 'PUT', `/api/guest/intakes/${intake2}`, {
      reservationId: reservationA,
      reportedUrgency: 'normal',
      preferredLanguage: 'en',
      intakeVersion: 0,
      summary: { category: 'noise', subcategory: null, answers: [], freeText: null, attachmentRefs: [], partial: true },
    });
    expect(draft2.status).toBe(200);
    const second = SubmitIntakeResponse.parse(
      await (
        await call('a', 'POST', `/api/guest/intakes/${intake2}/submit`, {
          channel: 'voice',
          intakeVersion: 1,
          clientRequestId: `crid-${randomUUID()}`,
        })
      ).json(),
    );
    expect(second.conversationId).toBe(conversationId);
    expect(second.caseId).not.toBe(caseId);
    expect(second.replayed).toBe(false);
  });

  it('returns only the public projection of the guest’s own case (honest triage pending)', async () => {
    // Internal material that must never reach the guest.
    await db.sql`
      insert into public.messages (organization_id, conversation_id, case_id, author_type, agent_id, channel, visibility, body, seq)
      values (${orgId}::uuid, ${conversationId}::uuid, ${caseId}::uuid, 'agent', 'operations', 'chat', 'internal', ${INTERNAL_NOTE}, 0)
    `;
    await db.sql`update public.cases set waiting_reason = ${WAITING_REASON}, waiting_on = ${WAITING_ON_RAW} where id = ${caseId}::uuid`;

    const res = await call('a', 'GET', `/api/guest/cases/${caseId}`);
    expect(res.status).toBe(200);
    const json = await res.json();
    const body = GuestCaseResponse.parse(json);
    expect(body.conversationId).toBe(conversationId);
    expect(body.case.status).toBe('triaging');
    expect(body.case.triage).toEqual({ state: 'pending', handledBy: null, decidedAt: null });
    expectNoInternalFields(json, [INTERNAL_NOTE, WAITING_REASON, WAITING_ON_RAW, WIFI_SECRET, LOCK_SECRET]);

    const list = await call('a', 'GET', '/api/guest/cases');
    expect(list.status).toBe(200);
    const listJson = (await list.json()) as { cases: { case: { id: string } }[] };
    expect(listJson.cases.map((c) => c.case.id)).toContain(caseId);
    expectNoInternalFields(listJson, [INTERNAL_NOTE, WAITING_REASON, WAITING_ON_RAW, WIFI_SECRET, LOCK_SECRET]);

    const home = GuestReservationsResponse.parse(await (await call('a', 'GET', '/api/guest/reservations')).json());
    expect(home.reservations[0]?.openCaseIds).toContain(caseId);
  });

  it('answers 404 (not 403) for other guests’ ids, and the executor denies cross-guest tool calls', async () => {
    expect((await call('b', 'GET', `/api/guest/cases/${caseId}`)).status).toBe(404);
    expect((await call('b', 'GET', `/api/guest/cases/${caseId}/updates?afterSeq=0`)).status).toBe(404);
    expect(
      (
        await call('b', 'POST', `/api/guest/intakes/${intakeId}/submit`, {
          channel: 'chat',
          intakeVersion: 3,
          clientRequestId: `crid-${randomUUID()}`,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call('b', 'POST', `/api/guest/conversations/${conversationId}/messages`, {
          body: 'hi',
          channel: 'chat',
          clientMessageId: `cmid-${randomUUID()}`,
        })
      ).status,
    ).toBe(404);
    expect((await call('b', 'GET', '/api/guest/cases/not-a-uuid')).status).toBe(404);
    const bCases = (await (await call('b', 'GET', '/api/guest/cases')).json()) as { cases: unknown[] };
    expect(bCases.cases).toEqual([]);

    // Security B1: guest B drives the tool directly with A's reservation ⇒ denied, no effect.
    const result = await executor.executeTool(
      {
        tool: 'submit_guest_intake',
        idempotencyKey: `b1-${randomUUID()}`,
        organizationId: orgId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId: guestB },
        input: {
          intakeId,
          reservationId: reservationA,
          summary: { category: 'wifi', subcategory: null, answers: [], freeText: null, attachmentRefs: [], partial: true },
          reportedUrgency: 'normal',
          preferredLanguage: 'en',
          channel: 'chat',
          clientRequestId: `crid-${randomUUID()}`,
          intakeVersion: 3,
        },
      },
      { kind: 'user', userId: guestB, organizationId: orgId, role: 'guest' },
    );
    expect(result).toEqual({ status: 'denied', reason: 'Resource not found' });
  });

  it('posts guest messages linked to the open case, idempotently, and exposes public updates only', async () => {
    const clientMessageId = `cmid-${randomUUID()}`;
    const payload = {
      body: 'Still no hot water',
      channel: 'chat',
      clientMessageId,
      agentId: 'operations',
      visibility: 'internal',
    };
    const first = await call('a', 'POST', `/api/guest/conversations/${conversationId}/messages`, payload);
    expect(first.status).toBe(201);
    const sent = SendMessageResponse.parse(await first.json());
    expect(sent.replayed).toBe(false);
    expect(sent.message.author).toBe('guest');

    const again = await call('a', 'POST', `/api/guest/conversations/${conversationId}/messages`, payload);
    expect(again.status).toBe(200);
    const replay = SendMessageResponse.parse(await again.json());
    expect(replay).toMatchObject({ replayed: true, message: { id: sent.message.id } });

    const [row] = await db.sql<{ case_id: string; author_type: string; agent_id: string | null; visibility: string }[]>`
      select case_id, author_type, agent_id, visibility from public.messages where id = ${sent.message.id}::uuid`;
    // Linked to the most recently updated open case of the conversation.
    const [latest] = await db.sql<{ id: string }[]>`
      select id from public.cases where conversation_id = ${conversationId}::uuid
      and operational_status <> 'resolved' order by updated_at desc limit 1`;
    expect(latest).toBeDefined();
    expect(row).toEqual({ case_id: latest?.id, author_type: 'guest', agent_id: null, visibility: 'public' });

    const [counts] = await db.sql<{ events: string; turns: string }[]>`
      select
        (select count(*) from public.action_events where type = 'message.sent' and payload->>'messageId' = ${sent.message.id})::text as events,
        (select count(*) from public.outbox_messages where dedupe_key = ${`concierge-turn:${sent.message.id}`})::text as turns
    `;
    expect(counts).toEqual({ events: '1', turns: '1' });

    const targetCase = latest?.id ?? caseId;
    const res = await call('a', 'GET', `/api/guest/cases/${targetCase}/updates?afterSeq=0`);
    expect(res.status).toBe(200);
    const json = await res.json();
    const updates = GuestUpdatesResponse.parse(json);
    expect(updates.updates.some((u) => u.kind === 'message')).toBe(true);
    expect(updates.updates.some((u) => u.kind === 'case_changed')).toBe(true);
    expect(updates.nextAfterSeq).toBeGreaterThan(0);
    expectNoInternalFields(json, [INTERNAL_NOTE, WAITING_REASON]);

    const after = GuestUpdatesResponse.parse(
      await (
        await call('a', 'GET', `/api/guest/cases/${targetCase}/updates?afterSeq=${updates.nextAfterSeq}`)
      ).json(),
    );
    expect(after.updates).toEqual([]);
    expect(after.nextAfterSeq).toBe(updates.nextAfterSeq);
  });
});
