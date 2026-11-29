/**
 * Integration tests against local Supabase Postgres covering all v2 / v2.1 guest, signal,
 * Sentinel minimal, and Stays branch features:
 *   1. POST /api/guest/cases/:id/request-human & POST /api/guest/cases/:id/resolution-feedback
 *   2. GET /api/guest/cases/:id (serverTime, unitName, timeline, handling.nextUpdateBy, firstReplyAt, currentStep, ownerKind, waitingOn)
 *   3. POST /api/guest/reservations/:reservationId/messages (startGuestConversation free text + triage)
 *   4. POST /api/signals (proactive case_opened, case_linked + retriageQueued, needs_person, idempotency)
 *   5. Sentinel minimal 3 detectors (lock_battery_low_before_arrival, reservation_overlap, unread_notice_affects_stay)
 *      + Stays read-only branch (check_availability + get_turnover_window).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  GuestCaseResponse,
  GuestRequestHumanResponse,
  GuestResolutionFeedbackResponse,
  IngestSignalResponse,
  MINIMAL_SENTINEL_DETECTORS,
  StartGuestConversationResponse,
} from '@arbio/contracts';
import type { ModelAdapter } from '../agents/model-adapter.js';
import { runSentinelSweep } from '../agents/sentinel.js';
import { executeStaysBranch, registerStaysTools } from '../agents/stays-branch.js';
import { createApp } from '../app.js';
import type { AuthClient } from '../auth/supabase-auth.js';
import { createDatabase, type Database } from '../db.js';
import { registerResolutionToolHandlers } from '../engine/tool-handlers.js';
import { createLogger } from '../logger.js';
import { createPostgresTransactionRunner, createToolExecutor } from '../tools/executor.js';
import { createToolRegistry } from '../tools/registry.js';
import { loadCaseContextInOneRoundTrip } from '../triage/context-loader.js';
import { runTriageFastPath } from '../triage/engine.js';
import { registerSignalTools } from '../triage/signal-tools.js';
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

describe.skipIf(!reachable)('v2.1 guest actions, projection, signals, Sentinel & Stays integration', () => {
  let db: Database;
  const tag = randomUUID().slice(0, 8);
  const orgId = randomUUID();
  const guestA = randomUUID();
  const guestB = randomUUID();
  const auditor = randomUUID();
  const unit1Id = randomUUID();
  const unit2Id = randomUUID();
  const unitBatteryId = randomUUID();
  const unitOverlapId = randomUUID();
  const unitNoticeId = randomUUID();
  const rsvMain = randomUUID();
  const rsvForeign = randomUUID();
  const rsvBattery = randomUUID();
  const rsvOverlap1 = randomUUID();
  const rsvOverlap2 = randomUUID();
  const rsvNotice = randomUUID();
  const rsvArrivingSameDay = randomUUID();

  const unit1Ref = `unt-v21-main-${tag}`;
  const unit2Ref = `unt-v21-alt-${tag}`;
  const unitBatteryRef = `unt-v21-bat-${tag}`;
  const unitOverlapRef = `unt-v21-ovl-${tag}`;
  const unitNoticeRef = `unt-v21-not-${tag}`;
  const bldRef = `bld-v21-${tag}`;
  const rsvMainRef = `rsv-v21-main-${tag}`;

  const TOKENS: Record<string, string> = {
    [`tok-a-${tag}`]: guestA,
    [`tok-b-${tag}`]: guestB,
    [`tok-aud-${tag}`]: auditor,
  };

  let app: ReturnType<typeof createApp>;
  let toolExecutor: ReturnType<typeof createToolExecutor>;
  const logger = createLogger(() => undefined);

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

  async function callAs(
    who: 'a' | 'b' | 'aud',
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    return app.request(path, {
      method,
      headers: {
        Authorization: `Bearer tok-${who}-${tag}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  beforeAll(async () => {
    db = createDatabase(DATABASE_URL);
    const sql = db.sql;

    await sql`
      insert into public.organizations (id, slug, name, default_timezone, default_country)
      values (${orgId}::uuid, ${`v21-int-${tag}`}, 'SolStay Test Org', 'Europe/Madrid', 'ES')
    `;

    for (const [id, label, role] of [
      [guestA, 'ga', 'guest'],
      [guestB, 'gb', 'guest'],
      [auditor, 'aud', 'auditor'],
    ] as const) {
      await sql`
        insert into auth.users (
          instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
          confirmation_token, recovery_token, email_change_token_new, email_change,
          email_change_token_current, phone_change, phone_change_token, reauthentication_token
        ) values (
          '00000000-0000-0000-0000-000000000000', ${id}::uuid, 'authenticated', 'authenticated',
          ${`v21-${label}-${tag}@example.invalid`}, '', now(),
          '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
          '', '', '', '', '', '', '', ''
        )
      `;
      await sql`
        insert into public.profiles (id, org_id, role, display_name, locale)
        values (${id}::uuid, ${orgId}::uuid, ${role}, ${`V21 ${label}`}, 'en')
      `;
    }

    await sql`
      insert into public.property_nodes (organization_id, external_ref, layer, pms_id, parent_pms_id, name, city, country, timezone)
      values
        (${orgId}::uuid, ${`cty-v21-${tag}`}, 'city', ${`m${tag}`}, null, 'Madrid', 'Madrid', 'ES', 'Europe/Madrid'),
        (${orgId}::uuid, ${bldRef}, 'building', ${`m${tag}.1`}, ${`m${tag}`}, 'Sol Building', 'Madrid', 'ES', 'Europe/Madrid')
    `;

    await sql`
      insert into public.units (
        id, organization_id, external_ref, pms_id, parent_pms_id, listing_ref, name, max_occupancy, technical, timezone, country
      ) values
        (${unit1Id}::uuid, ${orgId}::uuid, ${unit1Ref}, ${`m${tag}.1.1`}, ${`m${tag}.1`}, ${`LST1-${tag}`}, 'Sol Loft 1', 4, '{}'::jsonb, 'Europe/Madrid', 'ES'),
        (${unit2Id}::uuid, ${orgId}::uuid, ${unit2Ref}, ${`m${tag}.1.2`}, ${`m${tag}.1`}, ${`LST2-${tag}`}, 'Sol Loft 2', 4, '{}'::jsonb, 'Europe/Madrid', 'ES'),
        (${unitBatteryId}::uuid, ${orgId}::uuid, ${unitBatteryRef}, ${`m${tag}.1.3`}, ${`m${tag}.1`}, ${`LST3-${tag}`}, 'Sol Lock Unit', 2, ${sql.json({ lockBatteryPercent: 11 })}, 'Europe/Madrid', 'ES'),
        (${unitOverlapId}::uuid, ${orgId}::uuid, ${unitOverlapRef}, ${`m${tag}.1.4`}, ${`m${tag}.1`}, ${`LST4-${tag}`}, 'Sol Overlap Unit', 2, '{}'::jsonb, 'Europe/Madrid', 'ES'),
        (${unitNoticeId}::uuid, ${orgId}::uuid, ${unitNoticeRef}, ${`m${tag}.1.5`}, ${`m${tag}.1`}, ${`LST5-${tag}`}, 'Sol Notice Unit', 2, '{}'::jsonb, 'Europe/Madrid', 'ES')
    `;

    // Main guest reservation (2026-11-27 .. 2026-11-30) + same-day incoming reservation on 2026-11-30 for turnover test
    await sql`
      insert into public.reservations (
        id, organization_id, external_ref, unit_id, customer_user_id, channel_name, listing_name,
        lifecycle_state, payment_state, arrival_date, departure_date, check_in_time, check_out_time,
        total_price_minor, total_price_currency, total_paid_minor, total_paid_currency, guest
      ) values
        (${rsvMain}::uuid, ${orgId}::uuid, ${rsvMainRef}, ${unit1Id}::uuid, ${guestA}::uuid, 'direct', 'Sol Loft 1',
         'during_stay', 'paid', '2026-11-27', '2026-11-30', '15:00', '11:00', 45000, 'EUR', 45000, 'EUR',
         ${sql.json({ firstName: 'Elena', fullName: 'Elena Vega', preferredLanguage: 'es', composition: { adults: 2, children: 0, infants: 0, pets: 0, numberOfGuests: 2 } })}),
        (${rsvArrivingSameDay}::uuid, ${orgId}::uuid, ${`rsv-v21-arr-${tag}`}, ${unit1Id}::uuid, ${guestB}::uuid, 'direct', 'Sol Loft 1',
         'confirmed', 'paid', '2026-11-30', '2026-12-03', '15:00', '11:00', 45000, 'EUR', 45000, 'EUR',
         ${sql.json({ firstName: 'Marco', fullName: 'Marco Polo', preferredLanguage: 'en', composition: { adults: 2, children: 0, infants: 0, pets: 0, numberOfGuests: 2 } })}),
        (${rsvForeign}::uuid, ${orgId}::uuid, ${`rsv-v21-for-${tag}`}, ${unit2Id}::uuid, ${guestB}::uuid, 'direct', 'Sol Loft 2',
         'during_stay', 'paid', '2026-12-10', '2026-12-12', '15:00', '11:00', 30000, 'EUR', 30000, 'EUR',
         ${sql.json({ firstName: 'Other', fullName: 'Other Guest', preferredLanguage: 'en', composition: { adults: 2, children: 0, infants: 0, pets: 0, numberOfGuests: 2 } })}),
        -- Sentinel fixture 1: low lock battery before arrival (arriving 2026-11-29)
        (${rsvBattery}::uuid, ${orgId}::uuid, ${`rsv-v21-bat-${tag}`}, ${unitBatteryId}::uuid, ${guestA}::uuid, 'direct', 'Sol Lock Unit',
         'pre_checkin', 'paid', '2026-11-29', '2026-12-02', '15:00', '11:00', 30000, 'EUR', 30000, 'EUR',
         ${sql.json({ firstName: 'Elena', fullName: 'Elena Vega', preferredLanguage: 'en', composition: { adults: 1, children: 0, infants: 0, pets: 0, numberOfGuests: 1 } })}),
        -- Sentinel fixture 2: overlapping active reservations on same unit
        (${rsvOverlap1}::uuid, ${orgId}::uuid, ${`rsv-v21-ov1-${tag}`}, ${unitOverlapId}::uuid, ${guestA}::uuid, 'airbnbOfficial', 'Sol Overlap Unit',
         'confirmed', 'paid', '2026-11-29', '2026-12-02', '15:00', '11:00', 30000, 'EUR', 30000, 'EUR',
         ${sql.json({ firstName: 'Elena', fullName: 'Elena Vega', preferredLanguage: 'en', composition: { adults: 1, children: 0, infants: 0, pets: 0, numberOfGuests: 1 } })}),
        (${rsvOverlap2}::uuid, ${orgId}::uuid, ${`rsv-v21-ov2-${tag}`}, ${unitOverlapId}::uuid, ${guestB}::uuid, 'bookingcom', 'Sol Overlap Unit',
         'confirmed', 'paid', '2026-11-30', '2026-12-03', '15:00', '11:00', 30000, 'EUR', 30000, 'EUR',
         ${sql.json({ firstName: 'Marco', fullName: 'Marco Polo', preferredLanguage: 'en', composition: { adults: 1, children: 0, infants: 0, pets: 0, numberOfGuests: 1 } })}),
        -- Sentinel fixture 3: active stay affected by unread notice
        (${rsvNotice}::uuid, ${orgId}::uuid, ${`rsv-v21-not-${tag}`}, ${unitNoticeId}::uuid, ${guestA}::uuid, 'direct', 'Sol Notice Unit',
         'during_stay', 'paid', '2026-11-27', '2026-11-30', '15:00', '11:00', 30000, 'EUR', 30000, 'EUR',
         ${sql.json({ firstName: 'Elena', fullName: 'Elena Vega', preferredLanguage: 'en', composition: { adults: 1, children: 0, infants: 0, pets: 0, numberOfGuests: 1 } })})
    `;

    // Housekeeping turnover job on unit1 on 2026-11-30
    await sql`
      insert into public.service_jobs (
        organization_id, external_ref, unit_id, reservation_id, name, department, status,
        scheduled_date, scheduled_time, assignees
      )
      values (
        ${orgId}::uuid, ${`job-clean-${tag}`}, ${unit1Id}::uuid, ${rsvMain}::uuid,
        'Departure clean Sol Loft 1', 'housekeeping', 'not_started',
        '2026-11-30', '11:00', array['cleaner-1']
      )
    `;

    // Copy seeded knowledge bundle from Arbio org into throwaway org so real triage/templates/routing work
    await sql`
      insert into public.knowledge_documents (organization_id, kind, doc_id, version, body, source_path)
      select ${orgId}::uuid, kind, doc_id, version, body, source_path
      from public.knowledge_documents
      where organization_id = ${ARBIO_ORG_ID}::uuid
    `;

    // Add a time-bounded trusted KB notice affecting unitNoticeRef on 2026-11-28 for Sentinel detector 3
    await sql`
      insert into public.knowledge_documents (organization_id, kind, doc_id, version, body, source_path)
      values (
        ${orgId}::uuid, 'kb_entry', ${`NOTICE-${tag}`}, 1,
        ${sql.json({
          id: `NOTICE-${tag}`,
          title: 'Planned water shutoff on Sol Notice Unit',
          body: 'Scheduled municipal water maintenance from 09:00 to 13:00 on 2026-11-28.',
          appliesTo: [unitNoticeRef, 'hot_water'],
          sourceRef: `email-notice-${tag}`,
          reliability: 'trusted',
          conflictsWith: [],
          validFrom: '2026-11-28T08:00:00+01:00',
          validUntil: '2026-11-28T20:00:00+01:00',
          note: null,
        })},
        'kb/notice.yaml'
      )
    `;

    const registry = createToolRegistry();
    registerGuestTools(registry);
    registerResolutionToolHandlers(registry);
    registerSignalTools(registry);
    registerStaysTools(registry);
    toolExecutor = createToolExecutor({
      runner: createPostgresTransactionRunner(db.sql),
      registry,
      logger,
    });

    app = createApp({
      webOrigin: 'http://localhost:5173',
      authClient,
      loadProfile: db.loadProfile,
      logger,
      getClientIp: () => '203.0.113.55',
      guest: { sql: db.sql, toolExecutor },
      signals: { sql: db.sql, toolExecutor, logger },
    });
  });

  afterAll(async () => {
    await db?.close();
  });

  it('Points 1, 2 & 4a: free-text startGuestConversation -> triage -> GET case v2.1 projection -> request-human -> resolution-feedback', async () => {
    // 1. Start free-text conversation WITHOUT guided form (POST /api/guest/reservations/:reservationId/messages)
    const freeRes = await callAs('a', 'POST', `/api/guest/reservations/${rsvMain}/messages`, {
      body: 'La ducha está completamente fría, no sale agua caliente.',
      channel: 'chat',
      clientMessageId: `free-msg-1-${tag}`,
    });
    expect(freeRes.status).toBe(201);
    const freeBody = StartGuestConversationResponse.parse(await freeRes.json());
    expect(freeBody.replayed).toBe(false);
    expect(freeBody.signalId).toBeTruthy();
    expect(freeBody.linkedExistingCase).toBe(false);
    const caseId = freeBody.caseId;

    // Replay with same clientMessageId is idempotent
    const freeReplay = await callAs('a', 'POST', `/api/guest/reservations/${rsvMain}/messages`, {
      body: 'La ducha está completamente fría, no sale agua caliente.',
      channel: 'chat',
      clientMessageId: `free-msg-1-${tag}`,
    });
    expect(freeReplay.status).toBe(200);
    const freeReplayBody = StartGuestConversationResponse.parse(await freeReplay.json());
    expect(freeReplayBody.replayed).toBe(true);
    expect(freeReplayBody.caseId).toBe(caseId);

    // 2. Run triage fast path (`decideTriage` -> first reply + `followup_timers`)
    const fakeModel: ModelAdapter = {
      triageModel: 'test-fast',
      agentModel: 'test-main',
      generateStructured: vi.fn(),
    };
    const triageResult = await runTriageFastPath({
      sql: db.sql,
      toolExecutor,
      modelAdapter: fakeModel,
      logger,
      organizationId: orgId,
      caseId,
      localClock: { day: 'sat', hhmm: '18:30' },
    });
    expect(triageResult.firstReplyMessageId).toBeTruthy();
    expect(triageResult.nextUpdateBy).toBeTruthy();

    // 3. GET /api/guest/cases/:id returns serverTime, unitName, timeline, and populated handling.nextUpdateBy
    const getRes = await callAs('a', 'GET', `/api/guest/cases/${caseId}`);
    expect(getRes.status).toBe(200);
    const getBody = GuestCaseResponse.parse(await getRes.json());
    expect(getBody.serverTime).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(getBody.case.unitName).toBe('Sol Loft 1');
    expect(Array.isArray(getBody.case.timeline)).toBe(true);
    expect(getBody.case.timeline!.length).toBeGreaterThan(0);
    expect(getBody.case.handling?.nextUpdateBy).toBeTruthy();
    expect(getBody.case.handling?.firstReplyAt).toBeTruthy();
    expect(getBody.case.handling?.currentStep).toBeTruthy();
    expect(getBody.case.handling?.ownerKind).toBeTruthy();
    expect(getBody.case.handling?.lastAction).toBeTruthy();
    // Foreign guest cannot see case (404)
    expect((await callAs('b', 'GET', `/api/guest/cases/${caseId}`)).status).toBe(404);
    expect(
      (
        await callAs('b', 'POST', `/api/guest/cases/${caseId}/request-human`, {
          idempotencyKey: `for-req-${tag}`,
        })
      ).status,
    ).toBe(404);

    // 4. POST /api/guest/cases/:id/request-human (idempotent, creates human_task, pauses auto replies, posts ack)
    const reqHuman1 = await callAs('a', 'POST', `/api/guest/cases/${caseId}/request-human`, {
      note: 'Quiero hablar con una persona por favor.',
      idempotencyKey: `req-human-1-${tag}`,
    });
    expect(reqHuman1.status).toBe(200);
    const reqHumanBody1 = GuestRequestHumanResponse.parse(await reqHuman1.json());
    expect(reqHumanBody1.replayed).toBe(false);
    expect(reqHumanBody1.humanTaskId).toBeTruthy();
    expect(reqHumanBody1.case.humanInControl).toBe(true);
    expect(reqHumanBody1.case.handling?.ownerKind).toBe('human_person');
    expect(reqHumanBody1.case.handling?.nextUpdateBy).toBeTruthy();
    expect(reqHumanBody1.serverTime).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // Replay returns exact same humanTaskId with replayed: true
    const reqHuman2 = await callAs('a', 'POST', `/api/guest/cases/${caseId}/request-human`, {
      note: 'Quiero hablar con una persona por favor.',
      idempotencyKey: `req-human-1-${tag}`,
    });
    expect(reqHuman2.status).toBe(200);
    const reqHumanBody2 = GuestRequestHumanResponse.parse(await reqHuman2.json());
    expect(reqHumanBody2.replayed).toBe(true);
    expect(reqHumanBody2.humanTaskId).toBe(reqHumanBody1.humanTaskId);

    // 5. POST /api/guest/cases/:id/resolution-feedback (still_broken -> reopens & queues re-triage)
    const fbReopen = await callAs('a', 'POST', `/api/guest/cases/${caseId}/resolution-feedback`, {
      outcome: 'still_broken',
      note: 'Sigue sin salir agua caliente.',
      idempotencyKey: `fb-reopen-${tag}`,
    });
    expect(fbReopen.status).toBe(200);
    const fbReopenBody = GuestResolutionFeedbackResponse.parse(await fbReopen.json());
    expect(fbReopenBody.outcome).toBe('still_broken');
    expect(fbReopenBody.reopened).toBe(true);
    expect(fbReopenBody.replayed).toBe(false);
    expect(fbReopenBody.evidenceId).toBeNull();

    const triageJobsAfterReopen = await db.sql<{ sequence: number }[]>`
      select sequence from public.triage_jobs
      where case_id = ${caseId}::uuid and organization_id = ${orgId}::uuid
      order by sequence asc
    `;
    expect(triageJobsAfterReopen.map((r) => r.sequence)).toContain(2);

    // 6. POST /api/guest/cases/:id/resolution-feedback (confirmed + prior operator fix evidence -> double confirmation close!)
    await db.sql`
      insert into public.evidence (organization_id, case_id, kind, source, summary, guest_visible)
      values (
        ${orgId}::uuid, ${caseId}::uuid, 'operator_report',
        ${db.sql.json({ type: 'human', userId: auditor })},
        'Technician confirmed hot water pump restored.', true
      )
    `;
    // Release human takeover back to agents so resolve_case can publish closing message cleanly
    await db.sql`
      update public.cases set control_mode = 'agents'
      where id = ${caseId}::uuid and organization_id = ${orgId}::uuid
    `;
    await db.sql`
      update public.conversation_controls set mode = 'agents', owner_user_id = null
      where organization_id = ${orgId}::uuid
    `;

    const fbConfirm1 = await callAs('a', 'POST', `/api/guest/cases/${caseId}/resolution-feedback`, {
      outcome: 'confirmed',
      rating: 5,
      note: 'Ya sale agua caliente perfectamente, gracias.',
      idempotencyKey: `fb-confirm-${tag}`,
    });
    expect(fbConfirm1.status).toBe(200);
    const fbConfirmBody1 = GuestResolutionFeedbackResponse.parse(await fbConfirm1.json());
    expect(fbConfirmBody1.outcome).toBe('confirmed');
    expect(fbConfirmBody1.evidenceId).toBeTruthy();
    expect(fbConfirmBody1.reopened).toBe(false);
    expect(fbConfirmBody1.replayed).toBe(false);
    expect(fbConfirmBody1.case.status).toBe('resolved');
    expect(fbConfirmBody1.case.canConfirmResolution).toBe(false);
    expect(fbConfirmBody1.case.resolutionConfirmedAt).toBeTruthy();
    expect(fbConfirmBody1.case.resolutionRating).toBe(5);

    const [confirmEv] = await db.sql<{ data: Record<string, unknown> }[]>`
      select data from public.evidence
      where id = ${fbConfirmBody1.evidenceId}::uuid and organization_id = ${orgId}::uuid
    `;
    expect(confirmEv?.data?.rating).toBe(5);

    // Replay returns same evidenceId with replayed: true
    const fbConfirm2 = await callAs('a', 'POST', `/api/guest/cases/${caseId}/resolution-feedback`, {
      outcome: 'confirmed',
      rating: 5,
      note: 'Ya sale agua caliente perfectamente, gracias.',
      idempotencyKey: `fb-confirm-${tag}`,
    });
    expect(fbConfirm2.status).toBe(200);
    const fbConfirmBody2 = GuestResolutionFeedbackResponse.parse(await fbConfirm2.json());
    expect(fbConfirmBody2.replayed).toBe(true);
    expect(fbConfirmBody2.evidenceId).toBe(fbConfirmBody1.evidenceId);
    expect(fbConfirmBody2.case.canConfirmResolution).toBe(false);
    expect(fbConfirmBody2.case.resolutionRating).toBe(5);
  });

  it('Point 4b: POST /api/signals opens proactive case, links follow-up signals, handles needs_person, and blocks guests', async () => {
    // Guest token forbidden on /api/signals
    const guestDenied = await callAs('a', 'POST', '/api/signals', {
      source: 'device',
      dedupeKey: `sig-denied-${tag}`,
      payload: {},
    });
    expect(guestDenied.status).toBe(403);

    // 1. Unmatched unit/reservation -> needs_person
    const unmatched = await callAs('aud', 'POST', '/api/signals', {
      source: 'email',
      channel: 'email',
      dedupeKey: `sig-unmatched-${tag}`,
      text: 'Unknown guest inquiry without reservation reference',
      payload: {},
    });
    expect(unmatched.status).toBe(201);
    const unmatchedBody = IngestSignalResponse.parse(await unmatched.json());
    expect(unmatchedBody.status).toBe('needs_person');
    expect(unmatchedBody.caseId).toBeNull();

    // 2. Device signal for unit2 (rsvForeign) -> opens proactive case
    const opened = await callAs('aud', 'POST', '/api/signals', {
      source: 'device',
      dedupeKey: `sig-dev-open-${tag}`,
      unitExternalRef: unit2Ref,
      text: 'Smart lock keypad unreachable on Sol Loft 2',
      payload: { online: false },
    });
    expect(opened.status).toBe(201);
    const openedBody = IngestSignalResponse.parse(await opened.json());
    expect(openedBody.status).toBe('case_opened');
    expect(openedBody.caseId).toBeTruthy();
    expect(openedBody.replayed).toBe(false);

    // Replay same dedupeKey -> idempotent
    const openedReplay = await callAs('aud', 'POST', '/api/signals', {
      source: 'device',
      dedupeKey: `sig-dev-open-${tag}`,
      unitExternalRef: unit2Ref,
      text: 'Smart lock keypad unreachable on Sol Loft 2',
      payload: { online: false },
    });
    expect(openedReplay.status).toBe(200);
    const replayBody = IngestSignalResponse.parse(await openedReplay.json());
    expect(replayBody.replayed).toBe(true);
    expect(replayBody.signalId).toBe(openedBody.signalId);

    // 3. Follow-up email signal on the same unit/reservation -> links to open case + queues re-triage
    const linked = await callAs('aud', 'POST', '/api/signals', {
      source: 'email',
      channel: 'email',
      dedupeKey: `sig-mail-link-${tag}`,
      unitExternalRef: unit2Ref,
      text: 'Guest emailed saying door code stopped working',
      payload: {},
    });
    expect(linked.status).toBe(201);
    const linkedBody = IngestSignalResponse.parse(await linked.json());
    expect(linkedBody.status).toBe('case_linked');
    expect(linkedBody.caseId).toBe(openedBody.caseId);
    expect(linkedBody.retriageQueued).toBe(true);
  });

  it('Point 5: Sentinel minimal 3 detectors open proactive cases idempotently AND Stays branch runs check_availability + get_turnover_window', async () => {
    const fixedNow = new Date('2026-11-28T10:00:00Z');

    // Run Sentinel sweep on our isolated throwaway org
    const sweep1 = await runSentinelSweep({
      sql: db.sql,
      toolExecutor,
      logger,
      organizationId: orgId,
      now: fixedNow,
    });

    expect(sweep1.checkedDetectors).toEqual(MINIMAL_SENTINEL_DETECTORS);
    const detectorsFired = new Set(sweep1.findings.map((f) => f.detector));
    expect(detectorsFired.has('lock_battery_low_before_arrival')).toBe(true);
    expect(detectorsFired.has('reservation_overlap')).toBe(true);
    expect(detectorsFired.has('unread_notice_affects_stay')).toBe(true);
    expect(sweep1.casesOpened.length).toBeGreaterThanOrEqual(3);

    // Verify opened cases have origin='proactive'
    const proactiveRows = await db.sql<{ id: string; origin: string }[]>`
      select id, origin from public.cases
      where id = any(${sweep1.casesOpened}::uuid[])
        and organization_id = ${orgId}::uuid
    `;
    expect(proactiveRows.every((r) => r.origin === 'proactive')).toBe(true);

    // Second sweep is 100% idempotent (0 new proactive cases)
    const sweep2 = await runSentinelSweep({
      sql: db.sql,
      toolExecutor,
      logger,
      organizationId: orgId,
      now: fixedNow,
    });
    expect(sweep2.casesOpened).toEqual([]);

    // Stays read-only branch: check_availability + get_turnover_window for Sol Loft 1 on 2026-11-30
    const stayCaseRes = await callAs('a', 'POST', `/api/guest/reservations/${rsvMain}/messages`, {
      body: 'Could we have a late check-out on 2026-11-30 or extend by one night?',
      channel: 'chat',
      clientMessageId: `stay-msg-${tag}`,
    });
    const stayCase = StartGuestConversationResponse.parse(await stayCaseRes.json());
    const ctx = await loadCaseContextInOneRoundTrip(db.sql, orgId, stayCase.caseId);
    expect(ctx).not.toBeNull();

    const staysRes = await executeStaysBranch({
      sql: db.sql,
      toolExecutor,
      context: ctx!,
      logger,
      scope: 'extension',
      fromDate: '2026-11-30',
      untilDate: '2026-12-01',
      turnoverDate: '2026-11-30',
    });

    expect(staysRes.status).toBe('ok');
    expect(staysRes.requiresApproval).toBe(true);
    // unit2 (Sol Loft 2) is free on 2026-11-30..12-01 in same building!
    expect(staysRes.availabilityOptions.some((o) => o.unitExternalRef === unit2Ref)).toBe(true);
    // Turnover on 2026-11-30 detects departing rsvMain, arriving rsvArrivingSameDay, and scheduled cleaning job
    expect(staysRes.turnoverWindow).not.toBeNull();
    expect(staysRes.turnoverWindow?.departure?.reservationRef).toBe(rsvMainRef);
    expect(staysRes.turnoverWindow?.arrival?.reservationRef).toBe(`rsv-v21-arr-${tag}`);
    expect(staysRes.turnoverWindow?.cleaning?.jobRef).toBe(`job-clean-${tag}`);
    expect(staysRes.turnoverWindow?.needsPartnerConfirmation).toBe(true);
    expect(staysRes.turnoverWindow?.latestCheckOutAt).toBeTruthy();
    expect(staysRes.turnoverWindow?.earliestCheckInAt).toBeTruthy();
  });
});
