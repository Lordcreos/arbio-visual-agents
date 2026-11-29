/**
 * WP-B7 auditor endpoints integration tests against the local Supabase Postgres (ports 5632x).
 *
 * Verifies:
 * - Role boundary: guest calling /api/audit/* receives 403 forbidden (AC03)
 * - Org boundary: auditor of org B cannot see org A's board/cases/events or act on them (404 / empty)
 * - Board: registry-ordered AgentCards (`matchesAgentRegistry`), server-computed `sla` + `slaDueAt`,
 *   triage info, queues, `serverTime`
 * - Case detail: `AuditCaseResponse` with control, serviceRequests, compensations, refunds,
 *   full messages (including internal), evidence, humanTasks, triageHistory
 * - Events page: cursor pagination with `afterSeq`
 * - Review decisions: approve executes protected effect (coupon + refund) and triggers
 *   `onReviewDecided(caseId, decision)`; stale proposal version / hash mismatch ⇒ 409 conflict;
 *   double approve (same key ⇒ replay, new key ⇒ conflict with prior decision) ⇒ strictly ONE effect;
 *   request_changes / reject / escalate require reason (AC24, AC25)
 * - Take control / hand back: concurrent take-control ⇒ strictly ONE winner; pending agent outbox
 *   dropped and agent `publish_customer_update` blocked while human holds control; auditor messages
 *   require active ownership; hand back without summary rejected (400); hand back with summary
 *   releases control and bumps `controlVersion` (AC16)
 * - Escalation (`escalate`), service acceptance (`serviceAcceptance`), queues (`auditQueues`),
 *   signals (`auditSignals`), and mark-case-seen (`markCaseSeen` — skipped with reason if v2 table
 *   `case_seen` is not yet migrated).
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AGENT_IDS,
  ApiError,
  AuditBoardResponse,
  AuditCaseResponse,
  AuditSignalsResponse,
  EscalationQueuesResponse,
  EventsPageResponse,
  MarkCaseSeenResponse,
  SendMessageResponse,
  matchesAgentRegistry,
} from '@arbio/contracts';
import { createApp } from '../app.js';
import type { AuthClient } from '../auth/supabase-auth.js';
import { createDatabase, type Database } from '../db.js';
import { requestRefundHandler } from '../engine/tool-handlers.js';
import { createLogger } from '../logger.js';
import { canonicalJson, createPostgresTransactionRunner, createToolExecutor } from '../tools/executor.js';
import { createToolRegistry } from '../tools/registry.js';
import {
  clearReviewDecidedListeners,
  registerReviewDecidedListener,
  type ReviewDecidedNotification,
} from './review-hook.js';
import { detectV2Schema, type V2SchemaCapabilities } from './schema-caps.js';
import { registerAuditTools } from './tools.js';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:56322/postgres';

async function probeDatabase(): Promise<{ reachable: boolean; caps: V2SchemaCapabilities | null }> {
  const probe = createDatabase(DATABASE_URL);
  try {
    await probe.sql`select 1`;
    const caps = await detectV2Schema(probe.sql);
    return { reachable: true, caps };
  } catch {
    return { reachable: false, caps: null };
  } finally {
    await probe.close().catch(() => undefined);
  }
}

const probe = await probeDatabase();

describe.skipIf(!probe.reachable)('WP-B7 auditor endpoints against local Postgres', () => {
  let db: Database;
  const tag = randomUUID().slice(0, 8);
  const orgA = randomUUID();
  const orgB = randomUUID();
  const guestA = randomUUID();
  const auditorA1 = randomUUID();
  const auditorA2 = randomUUID();
  const auditorB = randomUUID();
  const unitA = randomUUID();
  const reservationA = randomUUID();
  const conversationA = randomUUID();
  const caseA = randomUUID();
  const taskOpA = randomUUID();
  const serviceRequestA = randomUUID();
  const compensationA = randomUUID();
  const paymentRecordA = randomUUID();
  const refundRequestA = randomUUID();
  const approvalCouponId = randomUUID();
  const approvalRefundId = randomUUID();
  const approvalRejectId = randomUUID();

  const TOKENS: Record<string, string> = {
    [`guest-a-${tag}`]: guestA,
    [`auditor-a1-${tag}`]: auditorA1,
    [`auditor-a2-${tag}`]: auditorA2,
    [`auditor-b-${tag}`]: auditorB,
  };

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

  async function call(
    who: 'guest-a' | 'auditor-a1' | 'auditor-a2' | 'auditor-b',
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    return app.request(path, {
      method,
      headers: {
        Authorization: `Bearer ${who}-${tag}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  beforeAll(async () => {
    db = createDatabase(DATABASE_URL);
    const sql = db.sql;

    await sql`insert into public.organizations (id, slug, name) values (${orgA}::uuid, ${`b7-org-a-${tag}`}, 'B7 Org A')`;
    await sql`insert into public.organizations (id, slug, name) values (${orgB}::uuid, ${`b7-org-b-${tag}`}, 'B7 Org B')`;

    const users: Array<{ id: string; org: string; role: 'guest' | 'auditor'; label: string }> = [
      { id: guestA, org: orgA, role: 'guest', label: 'guest-a' },
      { id: auditorA1, org: orgA, role: 'auditor', label: 'auditor-a1' },
      { id: auditorA2, org: orgA, role: 'auditor', label: 'auditor-a2' },
      { id: auditorB, org: orgB, role: 'auditor', label: 'auditor-b' },
    ];
    for (const u of users) {
      await sql`
        insert into auth.users (
          instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
          confirmation_token, recovery_token, email_change_token_new, email_change,
          email_change_token_current, phone_change, phone_change_token, reauthentication_token
        ) values (
          '00000000-0000-0000-0000-000000000000', ${u.id}::uuid, 'authenticated', 'authenticated',
          ${`b7-${u.label}-${tag}@example.invalid`}, '', now(),
          '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
          '', '', '', '', '', '', '', ''
        )
      `;
      await sql`
        insert into public.profiles (id, org_id, role, display_name, locale)
        values (${u.id}::uuid, ${u.org}::uuid, ${u.role}, ${`B7 ${u.label}`}, 'en')
      `;
    }

    // Inventory + reservation + conversation + case in orgA
    await sql`
      insert into public.units (
        id, organization_id, external_ref, pms_id, listing_ref, name, max_occupancy, technical
      ) values (
        ${unitA}::uuid, ${orgA}::uuid, ${`unt-b7-${tag}`}, ${`pms-b7-${tag}`}, ${`lst-b7-${tag}`},
        'B7 Penthouse', 4, '{}'::jsonb
      )
    `;
    await sql`
      insert into public.reservations (
        id, organization_id, external_ref, unit_id, customer_user_id, channel_name, listing_name,
        lifecycle_state, payment_state, arrival_date, departure_date,
        total_price_minor, total_price_currency, total_paid_minor, total_paid_currency, guest
      ) values (
        ${reservationA}::uuid, ${orgA}::uuid, ${`rsv-b7-${tag}`}, ${unitA}::uuid, ${guestA}::uuid,
        'direct', 'B7 Penthouse Listing', 'during_stay', 'paid', '2026-11-27', '2026-12-01',
        40000, 'EUR', 40000, 'EUR', ${sql.json({ firstName: 'Clara', fullName: 'Clara Guest' })}
      )
    `;
    await sql`
      insert into public.conversations (
        id, organization_id, customer_user_id, reservation_id, started_on, language
      ) values (
        ${conversationA}::uuid, ${orgA}::uuid, ${guestA}::uuid, ${reservationA}::uuid, 'chat', 'en'
      )
    `;
    await sql`
      insert into public.conversation_controls (conversation_id, organization_id)
      values (${conversationA}::uuid, ${orgA}::uuid)
    `;
    await sql`
      insert into public.cases (
        id, organization_id, conversation_id, reservation_id, category, subcategory,
        priority, triage_mode, operational_status, commercial_status
      ) values (
        ${caseA}::uuid, ${orgA}::uuid, ${conversationA}::uuid, ${reservationA}::uuid,
        'apartment_equipment', 'hot_water', 'high', 'auditor_approval', 'awaiting_review', 'pending_approval'
      )
    `;

    // Staff team for queue derivation
    await sql`
      insert into public.staff_members (
        organization_id, external_ref, type, name, city, availability, active
      ) values (
        ${orgA}::uuid, ${`team-ge-${tag}`}, 'Team', 'Guest Experience', 'Berlin', '24/7', true
      )
    `;

    // Triage decision + messages (one public, one internal) + task + service request
    await sql`
      insert into public.triage_decisions (
        organization_id, case_id, trigger, decision, reason, case_type, matched_rule_ids,
        confidence, decided_by, started_at, decided_at, latency_ms, deadline_missed, case_version
      ) values (
        ${orgA}::uuid, ${caseA}::uuid, 'intake_submitted', 'auditor_approval',
        'Hot water outage requires commercial review', 'building_outage', array['r-hot-water'],
        0.950, 'rules', now() - interval '2 seconds', now(), 1200, false, 0
      )
    `;
    await sql`
      insert into public.messages (
        organization_id, conversation_id, case_id, author_type, author_user_id,
        channel, visibility, body, delivery_status, seq
      ) values (
        ${orgA}::uuid, ${conversationA}::uuid, ${caseA}::uuid, 'guest', ${guestA}::uuid,
        'chat', 'public', 'No hot water in the shower', 'sent', 0
      )
    `;
    await sql`
      insert into public.messages (
        organization_id, conversation_id, case_id, author_type, agent_id,
        channel, visibility, body, delivery_status, seq
      ) values (
        ${orgA}::uuid, ${conversationA}::uuid, ${caseA}::uuid, 'agent', 'operations',
        'chat', 'internal', 'Internal diagnostic note from Operations', 'sent', 0
      )
    `;
    await sql`
      insert into public.tasks (
        id, organization_id, case_id, kind, assigned_agent, status, title
      ) values (
        ${taskOpA}::uuid, ${orgA}::uuid, ${caseA}::uuid, 'operational', 'operations',
        'waiting', 'Coordinate hot water technician'
      )
    `;
    await sql`
      insert into public.service_requests (
        id, organization_id, case_id, task_id, kind, status, provider_ref, description, simulation
      ) values (
        ${serviceRequestA}::uuid, ${orgA}::uuid, ${caseA}::uuid, ${taskOpA}::uuid,
        'maintenance', 'requested', 'tech-berlin-01', 'Check hot water boiler',
        ${sql.json({ simulated: true, kind: 'maintenance_provider', label: 'Test Maintenance' })}
      )
    `;

    // Pending coupon approval + pending refund approval + pending rejectable approval
    const couponParams = { compensationId: compensationA, amountMinor: 5000, currency: 'EUR' };
    const couponHash = createHash('sha256').update(canonicalJson(couponParams)).digest('hex');
    await sql`
      insert into public.approval_requests (
        id, organization_id, case_id, task_id, requested_by_agent, action, params,
        summary, proposal_hash, proposal_version, status
      ) values (
        ${approvalCouponId}::uuid, ${orgA}::uuid, ${caseA}::uuid, ${taskOpA}::uuid,
        'compensation', 'issue_coupon', ${sql.json(couponParams)},
        'Issue 50 EUR test coupon for hot water outage', ${couponHash}, 1, 'pending'
      )
    `;
    await sql`
      insert into public.compensations (
        id, organization_id, case_id, reservation_id, holder_user_id, kind,
        value_minor, value_currency, policy_id, policy_version, rule_id, status,
        uniqueness_key, proposed_by, approval_request_id, simulation
      ) values (
        ${compensationA}::uuid, ${orgA}::uuid, ${caseA}::uuid, ${reservationA}::uuid, ${guestA}::uuid,
        'coupon', 5000, 'EUR', 'demo_policy', 1, 'R-HOT-WATER', 'pending_approval',
        ${`b7-comp-${tag}`}, 'compensation', ${approvalCouponId}::uuid,
        ${sql.json({ simulated: true, kind: 'commercial_policy', label: 'Demo Policy' })}
      )
    `;

    await sql`
      insert into public.payment_records (
        id, organization_id, reservation_id, kind, amount_minor, amount_currency,
        provider_ref, instrument_masked, status, occurred_at, simulation
      ) values (
        ${paymentRecordA}::uuid, ${orgA}::uuid, ${reservationA}::uuid, 'capture', 20000, 'EUR',
        ${`pay-b7-${tag}`}, '**** 4242', 'succeeded', now() - interval '1 day',
        ${sql.json({ simulated: true, kind: 'payment_provider', label: 'Simulated Payments' })}
      )
    `;
    const refundParams = { refundRequestId: refundRequestA, paymentRecordId: paymentRecordA, amountMinor: 20000, currency: 'EUR' };
    const refundHash = createHash('sha256').update(canonicalJson(refundParams)).digest('hex');
    await sql`
      insert into public.approval_requests (
        id, organization_id, case_id, requested_by_agent, action, params,
        summary, proposal_hash, proposal_version, status
      ) values (
        ${approvalRefundId}::uuid, ${orgA}::uuid, ${caseA}::uuid,
        'compensation', 'request_refund', ${sql.json(refundParams)},
        'Request 200 EUR simulated refund', ${refundHash}, 2, 'pending'
      )
    `;
    await sql`
      insert into public.refund_requests (
        id, organization_id, case_id, reservation_id, payment_record_id,
        amount_minor, amount_currency, status, approval_request_id, uniqueness_key, simulation
      ) values (
        ${refundRequestA}::uuid, ${orgA}::uuid, ${caseA}::uuid, ${reservationA}::uuid, ${paymentRecordA}::uuid,
        20000, 'EUR', 'pending_approval', ${approvalRefundId}::uuid, ${`b7-ref-${tag}`},
        ${sql.json({ simulated: true, kind: 'payment_provider', label: 'Simulated Payments' })}
      )
    `;

    const rejectParams = { note: 'propose extra service' };
    const rejectHash = createHash('sha256').update(canonicalJson(rejectParams)).digest('hex');
    await sql`
      insert into public.approval_requests (
        id, organization_id, case_id, requested_by_agent, action, params,
        summary, proposal_hash, proposal_version, status
      ) values (
        ${approvalRejectId}::uuid, ${orgA}::uuid, ${caseA}::uuid,
        'operations', 'other', ${sql.json(rejectParams)},
        'Optional manual follow-up proposal', ${rejectHash}, 1, 'pending'
      )
    `;

    // Pending agent outbox message to verify takeover drops it (AC16)
    await sql`
      insert into public.outbox_messages (
        organization_id, case_id, destination, dedupe_key, payload, status, control_version
      ) values (
        ${orgA}::uuid, ${caseA}::uuid, 'agent_concierge', ${`b7-pending-outbox-${tag}`},
        ${sql.json({ kind: 'concierge_reply' })}, 'pending', 0
      )
    `;

    const registry = createToolRegistry();
    registerAuditTools(registry);
    registry.register('request_refund', requestRefundHandler);
    // Register a lightweight publish_customer_update guard stub to verify AC16 suspension during takeover
    registry.register('publish_customer_update', async (ctx) => {
      const ctrlRows = await ctx.tx<{ mode: string }[]>`
        select mode from public.conversation_controls
        where conversation_id = ${ctx.input.conversationId}::uuid
          and organization_id = ${ctx.organizationId}::uuid
      `;
      if (ctrlRows[0]?.mode === 'human') {
        return {
          kind: 'conflict',
          currentCaseVersion: ctx.lockedCase?.version ?? null,
          reason: 'Conversation is under human control; automatic agent messages are suspended',
        };
      }
      return { kind: 'ok', output: { messageId: randomUUID(), deliveryStatus: 'sent' } };
    });

    const logger = createLogger(() => undefined);
    executor = createToolExecutor({
      runner: createPostgresTransactionRunner(db.sql),
      registry,
      logger,
    });
    app = createApp({
      webOrigin: 'http://localhost:5173',
      authClient,
      loadProfile: db.loadProfile,
      logger,
      getClientIp: () => '203.0.113.77',
      audit: { sql: db.sql, toolExecutor: executor, logger },
    });
  });

  afterAll(async () => {
    clearReviewDecidedListeners();
    await db?.close();
  });

  it('forbids guests from calling any audit route (AC03)', async () => {
    const routesToCheck: Array<[string, string, unknown?]> = [
      ['GET', '/api/audit/board'],
      ['GET', `/api/audit/cases/${caseA}`],
      ['GET', '/api/audit/events?afterSeq=0'],
      ['GET', '/api/audit/queues'],
      ['GET', '/api/audit/signals'],
      ['POST', `/api/audit/reviews/${approvalCouponId}/decision`, { decision: 'approve', reason: null, expectedProposalVersion: 1, idempotencyKey: `g-${tag}-1` }],
      ['POST', `/api/audit/conversations/${conversationA}/takeover`, { idempotencyKey: `g-${tag}-2` }],
      ['PUT', `/api/audit/cases/${caseA}/seen`, { seenCaseVersion: 0, seenEventSeq: 0 }],
    ];
    for (const [method, path, body] of routesToCheck) {
      const res = await call('guest-a', method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(ApiError.parse(await res.json()).error.code).toBe('forbidden');
    }
  });

  it('isolates org B auditor completely from org A (AC03)', async () => {
    const boardB = AuditBoardResponse.parse(await (await call('auditor-b', 'GET', '/api/audit/board')).json());
    expect(boardB.cases).toEqual([]);
    expect(boardB.pendingReviews).toEqual([]);
    expect(matchesAgentRegistry(boardB.agents.map((a) => a.agentId))).toBe(true);

    expect((await call('auditor-b', 'GET', `/api/audit/cases/${caseA}`)).status).toBe(404);
    expect(
      (
        await call('auditor-b', 'POST', `/api/audit/reviews/${approvalCouponId}/decision`, {
          decision: 'approve',
          reason: null,
          expectedProposalVersion: 1,
          idempotencyKey: `orgb-rev-${tag}`,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call('auditor-b', 'POST', `/api/audit/conversations/${conversationA}/takeover`, {
          idempotencyKey: `orgb-take-${tag}`,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call('auditor-b', 'POST', `/api/audit/cases/${caseA}/escalate`, {
          reason: 'Cross org attempt',
          queue: 'guest_experience',
          expectedCaseVersion: 0,
          idempotencyKey: `orgb-esc-${tag}`,
        })
      ).status,
    ).toBe(404);
  });

  it('serves AuditBoardResponse, AuditCaseResponse, queues, signals, and events page', async () => {
    const boardRes = await call('auditor-a1', 'GET', '/api/audit/board');
    expect(boardRes.status).toBe(200);
    const board = AuditBoardResponse.parse(await boardRes.json());
    expect(board.agents.map((a) => a.agentId)).toEqual([...AGENT_IDS]);
    expect(board.cases).toHaveLength(1);
    expect(board.cases[0]?.case.id).toBe(caseA);
    expect(board.cases[0]?.triage?.latencyMs).toBe(1200);
    expect(board.cases[0]?.sla.startedAt).toBeTruthy();
    expect(board.cases[0]?.slaDueAt).toBeTruthy();
    expect(board.queues.some((q) => q.id === 'guest_experience' && q.availableNow)).toBe(true);
    expect(board.serverTime).toBeTruthy();

    const caseRes = await call('auditor-a1', 'GET', `/api/audit/cases/${caseA}`);
    expect(caseRes.status).toBe(200);
    const detail = AuditCaseResponse.parse(await caseRes.json());
    expect(detail.control.mode).toBe('agents');
    expect(detail.serviceRequests).toHaveLength(1);
    expect(detail.compensations).toHaveLength(1);
    expect(detail.refunds).toHaveLength(1);
    expect(detail.messages).toHaveLength(2);
    expect(detail.messages.some((m) => m.visibility === 'internal')).toBe(true);
    expect(detail.triageHistory).toHaveLength(1);

    const queuesRes = await call('auditor-a1', 'GET', '/api/audit/queues');
    expect(queuesRes.status).toBe(200);
    expect(EscalationQueuesResponse.parse(await queuesRes.json()).queues.length).toBeGreaterThan(0);

    const signalsRes = await call('auditor-a1', 'GET', '/api/audit/signals');
    expect(signalsRes.status).toBe(200);
    AuditSignalsResponse.parse(await signalsRes.json());
  });

  it('rejects stale proposal approval with conflict, enforces single execution on double approve, and invokes onReviewDecided (AC24, AC25)', async () => {
    const notifications: ReviewDecidedNotification[] = [];
    const unsub = registerReviewDecidedListener((_caseId, d) => {
      notifications.push(d);
    });

    try {
      // 1. Stale expectedProposalVersion (refund proposal is at v2, sending v1) => 409 conflict, no effect
      const staleRes = await call('auditor-a1', 'POST', `/api/audit/reviews/${approvalRefundId}/decision`, {
        decision: 'approve',
        reason: null,
        expectedProposalVersion: 1,
        idempotencyKey: `stale-ref-${tag}`,
      });
      expect(staleRes.status).toBe(409);
      const staleErr = ApiError.parse(await staleRes.json());
      expect(staleErr.error.code).toBe('conflict');
      expect(staleErr.error.detail).toContain('Stale proposal version');
      expect(notifications).toHaveLength(0);

      // 2. Approve coupon proposal (v1) — first call executes once and notifies hook
      const approveKey = `approve-coupon-${tag}`;
      const firstApprove = await call('auditor-a1', 'POST', `/api/audit/reviews/${approvalCouponId}/decision`, {
        decision: 'approve',
        reason: 'Verified hot water outage',
        expectedProposalVersion: 1,
        idempotencyKey: approveKey,
      });
      expect(firstApprove.status).toBe(200);
      const firstBody = (await firstApprove.json()) as { requestStatus: string; executed: boolean; replayed: boolean };
      expect(firstBody).toMatchObject({ requestStatus: 'approved', executed: true, replayed: false });
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({
        caseId: caseA,
        requestId: approvalCouponId,
        decision: 'approve',
        executed: true,
      });

      // 3. Double approve with SAME idempotencyKey => idempotent replay, still ONE effect and NO second hook
      const replayApprove = await call('auditor-a1', 'POST', `/api/audit/reviews/${approvalCouponId}/decision`, {
        decision: 'approve',
        reason: 'Verified hot water outage',
        expectedProposalVersion: 1,
        idempotencyKey: approveKey,
      });
      expect(replayApprove.status).toBe(200);
      expect((await replayApprove.json()) as { replayed: boolean }).toMatchObject({ replayed: true });
      expect(notifications).toHaveLength(1);

      // 4. Double approve with NEW idempotencyKey (second auditor) => 409 conflict carrying previous decision, ONE effect
      const secondApprove = await call('auditor-a2', 'POST', `/api/audit/reviews/${approvalCouponId}/decision`, {
        decision: 'approve',
        reason: null,
        expectedProposalVersion: 1,
        idempotencyKey: `approve-coupon-dup-${tag}`,
      });
      expect(secondApprove.status).toBe(409);
      const dupErr = ApiError.parse(await secondApprove.json());
      expect(dupErr.error.code).toBe('conflict');
      expect(dupErr.error.detail).toContain('Proposal already decided');

      // Verify exactly one coupon issued and one review_decisions row persisted
      const [compCounts] = await db.sql<{ status: string; code: string | null; decisions: string; events: string }[]>`
        select
          (select status from public.compensations where id = ${compensationA}::uuid) as status,
          (select code from public.compensations where id = ${compensationA}::uuid) as code,
          (select count(*) from public.review_decisions where request_id = ${approvalCouponId}::uuid)::text as decisions,
          (select count(*) from public.action_events where case_id = ${caseA}::uuid and type = 'compensation.issued')::text as events
      `;
      expect(compCounts?.status).toBe('issued');
      expect(compCounts?.code).toMatch(/^ARBIO-TEST-/);
      expect(compCounts?.decisions).toBe('1');
      expect(compCounts?.events).toBe('1');

      // 5. Reject without reason => 400 invalid; reject with reason => 200
      const noReason = await call('auditor-a1', 'POST', `/api/audit/reviews/${approvalRejectId}/decision`, {
        decision: 'reject',
        reason: '',
        expectedProposalVersion: 1,
        idempotencyKey: `reject-empty-${tag}`,
      });
      expect(noReason.status).toBe(400);

      const withReason = await call('auditor-a1', 'POST', `/api/audit/reviews/${approvalRejectId}/decision`, {
        decision: 'reject',
        reason: 'Not needed after technician dispatch',
        expectedProposalVersion: 1,
        idempotencyKey: `reject-ok-${tag}`,
      });
      expect(withReason.status).toBe(200);
      expect(notifications).toHaveLength(2);
      expect(notifications[1]?.decision).toBe('reject');
    } finally {
      unsub();
    }
  });

  it('serializes concurrent take-control to one winner, suspends agent messages, and rejects hand-back without summary (AC16)', async () => {
    // Auditor cannot send a public message before holding control
    const preTakeoverMsg = await call('auditor-a1', 'POST', `/api/audit/conversations/${conversationA}/messages`, {
      body: 'Trying to message before takeover',
      channel: 'chat',
      clientMessageId: `aud-pre-${tag}`,
    });
    expect(preTakeoverMsg.status).toBe(409);

    // Concurrent take-control by two auditors => strictly ONE winner (200) and ONE conflict (409)
    const [r1, r2] = await Promise.all([
      call('auditor-a1', 'POST', `/api/audit/conversations/${conversationA}/takeover`, {
        idempotencyKey: `take-a1-${tag}`,
      }),
      call('auditor-a2', 'POST', `/api/audit/conversations/${conversationA}/takeover`, {
        idempotencyKey: `take-a2-${tag}`,
      }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const winner: 'auditor-a1' | 'auditor-a2' = r1.status === 200 ? 'auditor-a1' : 'auditor-a2';
    const loser: 'auditor-a1' | 'auditor-a2' = winner === 'auditor-a1' ? 'auditor-a2' : 'auditor-a1';
    const winnerBody = (await (r1.status === 200 ? r1 : r2).json()) as {
      mode: string;
      controlVersion: number;
      ownerUserId: string;
    };
    expect(winnerBody.mode).toBe('human');
    expect(winnerBody.controlVersion).toBe(1);

    // Pending agent outbox row was dropped on takeover
    const [outboxRow] = await db.sql<{ status: string }[]>`
      select status from public.outbox_messages where dedupe_key = ${`b7-pending-outbox-${tag}`}
    `;
    expect(outboxRow?.status).toBe('dropped');

    // Agent automatic guest message is suspended while human holds control
    const [caseVer] = await db.sql<{ version: number }[]>`select version from public.cases where id = ${caseA}::uuid`;
    const agentAttempt = await executor.executeTool({
      tool: 'publish_customer_update',
      idempotencyKey: `agent-blocked-${tag}`,
      organizationId: orgA,
      caseId: caseA,
      expectedCaseVersion: Number(caseVer?.version ?? 0),
      actor: { type: 'agent', agentId: 'concierge', runId: randomUUID() },
      input: {
        caseId: caseA,
        conversationId: conversationA,
        body: 'Automatic agent message that must be suspended',
        language: 'en',
        factRefs: [{ type: 'case', id: caseA }],
      },
    });
    expect(agentAttempt.status).toBe('conflict');

    // Loser cannot message the guest; winner CAN message the guest
    const loserMsg = await call(loser, 'POST', `/api/audit/conversations/${conversationA}/messages`, {
      body: 'Not the owner',
      channel: 'chat',
      clientMessageId: `aud-loser-${tag}`,
    });
    expect(loserMsg.status).toBe(409);

    const winnerMsg = await call(winner, 'POST', `/api/audit/conversations/${conversationA}/messages`, {
      body: 'Hello Clara, I am handling your hot water issue directly.',
      channel: 'chat',
      clientMessageId: `aud-win-${tag}`,
    });
    expect(winnerMsg.status).toBe(201);
    const sent = SendMessageResponse.parse(await winnerMsg.json());
    expect(sent.message.author).toBe('staff');

    // Hand back without summary (empty or whitespace) => 400 invalid
    const emptyRelease = await call(winner, 'POST', `/api/audit/conversations/${conversationA}/release`, {
      handbackSummary: '   ',
      idempotencyKey: `rel-empty-${tag}`,
    });
    expect(emptyRelease.status).toBe(400);

    // Loser cannot hand back winner's lease => 409 conflict
    const loserRelease = await call(loser, 'POST', `/api/audit/conversations/${conversationA}/release`, {
      handbackSummary: 'Unauthorized release attempt',
      idempotencyKey: `rel-loser-${tag}`,
    });
    expect(loserRelease.status).toBe(409);

    // Winner hands back with summary => 200, controlVersion increments, mode returns to 'agents'
    const okRelease = await call(winner, 'POST', `/api/audit/conversations/${conversationA}/release`, {
      handbackSummary: 'Confirmed boiler reset scheduled; wait for technician report.',
      idempotencyKey: `rel-ok-${tag}`,
    });
    expect(okRelease.status).toBe(200);
    const released = (await okRelease.json()) as { mode: string; controlVersion: number; ownerUserId: string | null };
    expect(released).toMatchObject({ mode: 'agents', controlVersion: 2, ownerUserId: null });
  });

  it('records service acceptance, escalations, and paginates audit events via afterSeq', async () => {
    const accRes = await call('auditor-a1', 'POST', `/api/audit/service-requests/${serviceRequestA}/acceptance`, {
      outcome: 'accepted',
      scheduledFor: '2026-11-28T16:00:00.000Z',
      note: 'Technician confirmed 16:00 slot',
      idempotencyKey: `svc-acc-${tag}`,
    });
    expect(accRes.status).toBe(200);
    expect((await accRes.json()) as { status: string }).toMatchObject({ status: 'scheduled' });

    const [verRow] = await db.sql<{ version: number }[]>`select version from public.cases where id = ${caseA}::uuid`;
    const escRes = await call('auditor-a1', 'POST', `/api/audit/cases/${caseA}/escalate`, {
      reason: 'Follow up with building manager if boiler fails again',
      queue: 'guest_experience',
      expectedCaseVersion: Number(verRow?.version ?? 0),
      idempotencyKey: `esc-ok-${tag}`,
    });
    expect(escRes.status).toBe(200);

    const evPage1 = EventsPageResponse.parse(
      await (await call('auditor-a1', 'GET', `/api/audit/events?afterSeq=0&caseId=${caseA}`)).json(),
    );
    expect(evPage1.events.length).toBeGreaterThanOrEqual(5);
    expect(evPage1.events.some((e) => e.type === 'service.accepted')).toBe(true);
    expect(evPage1.events.some((e) => e.type === 'conversation.takeover_started')).toBe(true);
    expect(evPage1.events.some((e) => e.type === 'conversation.takeover_ended')).toBe(true);

    const evPage2 = EventsPageResponse.parse(
      await (
        await call('auditor-a1', 'GET', `/api/audit/events?afterSeq=${evPage1.nextAfterSeq}&caseId=${caseA}`)
      ).json(),
    );
    expect(evPage2.events).toEqual([]);
    expect(evPage2.nextAfterSeq).toBe(evPage1.nextAfterSeq);
  });

  // Skipped automatically with clear reason when v2 `case_seen` table is not yet migrated
  it.skipIf(!probe.caps?.hasCaseSeen)(
    'persists per-auditor case seen markers (skipped until v2 case_seen table is migrated)',
    async () => {
      const seenRes = await call('auditor-a1', 'PUT', `/api/audit/cases/${caseA}/seen`, {
        seenCaseVersion: 3,
        seenEventSeq: 10,
      });
      expect(seenRes.status).toBe(200);
      const body = MarkCaseSeenResponse.parse(await seenRes.json());
      expect(body.seen.caseId).toBe(caseA);
      expect(body.seen.auditorUserId).toBe(auditorA1);
      expect(body.seen.seenCaseVersion).toBe(3);

      const boardA1 = AuditBoardResponse.parse(await (await call('auditor-a1', 'GET', '/api/audit/board')).json());
      const boardA2 = AuditBoardResponse.parse(await (await call('auditor-a2', 'GET', '/api/audit/board')).json());
      expect(boardA1.cases[0]?.seen?.seenCaseVersion).toBe(3);
      expect(boardA2.cases[0]?.seen).toBeNull();
    },
  );

  // Skipped automatically with clear reason when v2 `signals` table is not yet migrated
  it.skipIf(!probe.caps?.hasSignals)(
    'lists organization-scoped signals filtered by status (skipped until v2 signals table is migrated)',
    async () => {
      const sigId = randomUUID();
      await db.sql`
        insert into public.signals (
          id, organization_id, source, channel, dedupe_key, text, payload, status, produced_by_agent, detector
        ) values (
          ${sigId}::uuid, ${orgA}::uuid, 'device', null, ${`sig-b7-${tag}`},
          'Smart lock battery below 15%', ${db.sql.json({ batteryPct: 12 })},
          'needs_person', 'sentinel', 'lock_battery_low_before_arrival'
        )
      `;

      const listA = AuditSignalsResponse.parse(
        await (await call('auditor-a1', 'GET', '/api/audit/signals?status=needs_person')).json(),
      );
      expect(listA.signals.some((s) => s.id === sigId)).toBe(true);

      const listB = AuditSignalsResponse.parse(
        await (await call('auditor-b', 'GET', '/api/audit/signals?status=needs_person')).json(),
      );
      expect(listB.signals).toEqual([]);
    },
  );

  it('enforces B3 exact approval binding on request_refund and record_review_decision (hash, version, amount, currency, paymentRecordId)', async () => {
    // Dedicated case + two payment records + agent_run so this test exercises refund binding cleanly
    const caseB3 = randomUUID();
    const pay1 = randomUUID();
    const pay2 = randomUUID();
    const apprTampered = randomUUID();
    const apprValid = randomUUID();
    const compRunId = randomUUID();

    await db.sql`
      insert into public.cases (
        id, organization_id, conversation_id, reservation_id, category, priority,
        operational_status, commercial_status
      ) values (
        ${caseB3}::uuid, ${orgA}::uuid, ${conversationA}::uuid, ${reservationA}::uuid,
        'payments', 'high', 'awaiting_review', 'pending_approval'
      )
    `;
    await db.sql`
      insert into public.agent_runs (id, organization_id, case_id, agent_id, status)
      values (${compRunId}::uuid, ${orgA}::uuid, ${caseB3}::uuid, 'compensation', 'running')
    `;
    for (const [pid, ref, amt] of [
      [pay1, `pay1-b3-${tag}`, 15000],
      [pay2, `pay2-b3-${tag}`, 15000],
    ] as const) {
      await db.sql`
        insert into public.payment_records (
          id, organization_id, reservation_id, kind, amount_minor, amount_currency,
          provider_ref, instrument_masked, status, occurred_at, simulation
        ) values (
          ${pid}::uuid, ${orgA}::uuid, ${reservationA}::uuid, 'capture', ${amt}, 'EUR',
          ${ref}, '**** 4242', 'succeeded', now() - interval '2 hours',
          ${db.sql.json({ simulated: true, kind: 'payment_provider', label: 'Simulated Payments' })}
        )
      `;
    }

    // 1. Approval with tampered proposal_hash => record_review_decision rejects with 409 conflict
    const tamperedParams = { paymentRecordId: pay1, amountMinor: 10000, currency: 'EUR' };
    await db.sql`
      insert into public.approval_requests (
        id, organization_id, case_id, requested_by_agent, action, params,
        summary, proposal_hash, proposal_version, status
      ) values (
        ${apprTampered}::uuid, ${orgA}::uuid, ${caseB3}::uuid, 'compensation', 'request_refund',
        ${db.sql.json(tamperedParams)}, 'Tampered refund proposal',
        ${'0'.repeat(64)}, 1, 'pending'
      )
    `;
    const tamperedRes = await call('auditor-a1', 'POST', `/api/audit/reviews/${apprTampered}/decision`, {
      decision: 'approve',
      reason: null,
      expectedProposalVersion: 1,
      idempotencyKey: `b3-tampered-${tag}`,
    });
    expect(tamperedRes.status).toBe(409);

    // 2. Valid approved refund proposal v2 for pay1 / 10000 EUR
    const validParams = { paymentRecordId: pay1, amountMinor: 10000, currency: 'EUR' };
    const validHash = createHash('sha256').update(canonicalJson(validParams)).digest('hex');
    await db.sql`
      insert into public.approval_requests (
        id, organization_id, case_id, requested_by_agent, action, params,
        summary, proposal_hash, proposal_version, status, decided_at
      ) values (
        ${apprValid}::uuid, ${orgA}::uuid, ${caseB3}::uuid, 'compensation', 'request_refund',
        ${db.sql.json(validParams)}, 'Approved 100 EUR refund on pay1',
        ${validHash}, 2, 'approved', now()
      )
    `;

    // 2a. Mismatched amountMinor => conflict (never executes)
    const wrongAmt = await executor.executeTool({
      tool: 'request_refund',
      idempotencyKey: `b3-wrong-amt-${tag}`,
      organizationId: orgA,
      caseId: caseB3,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'compensation', runId: compRunId },
      input: { caseId: caseB3, paymentRecordId: pay1, amountMinor: 12000, currency: 'EUR' },
    });
    expect(wrongAmt.status).toBe('conflict');

    // 2b. Mismatched paymentRecordId => conflict (never executes)
    const wrongPay = await executor.executeTool({
      tool: 'request_refund',
      idempotencyKey: `b3-wrong-pay-${tag}`,
      organizationId: orgA,
      caseId: caseB3,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'compensation', runId: compRunId },
      input: { caseId: caseB3, paymentRecordId: pay2, amountMinor: 10000, currency: 'EUR' },
    });
    expect(wrongPay.status).toBe('conflict');

    // 2c. Exact match (pay1, 10000, EUR) => succeeds once
    const exactOk = await executor.executeTool({
      tool: 'request_refund',
      idempotencyKey: `b3-exact-ok-${tag}`,
      organizationId: orgA,
      caseId: caseB3,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'compensation', runId: compRunId },
      input: { caseId: caseB3, paymentRecordId: pay1, amountMinor: 10000, currency: 'EUR' },
    });
    expect(exactOk.status).toBe('ok');
    if (exactOk.status === 'ok') {
      expect(exactOk.output).toMatchObject({ status: 'provider_accepted' });
    }

    // 2d. Verify only 1 refund row exists on caseB3
    const [refCount] = await db.sql<{ cnt: string }[]>`
      select count(*)::text as cnt from public.refund_requests where case_id = ${caseB3}::uuid
    `;
    expect(refCount?.cnt).toBe('1');

    // 3. Superseded approval check: adding a rejected v3 prevents reusing approved v2 on pay2
    const v3Params = { paymentRecordId: pay2, amountMinor: 10000, currency: 'EUR' };
    const v3Hash = createHash('sha256').update(canonicalJson(v3Params)).digest('hex');
    await db.sql`
      insert into public.approval_requests (
        organization_id, case_id, requested_by_agent, action, params,
        summary, proposal_hash, proposal_version, status, decided_at
      ) values (
        ${orgA}::uuid, ${caseB3}::uuid, 'compensation', 'request_refund',
        ${db.sql.json(v3Params)}, 'Rejected refund v3',
        ${v3Hash}, 3, 'rejected', now()
      )
    `;
    const supersededAttempt = await executor.executeTool({
      tool: 'request_refund',
      idempotencyKey: `b3-superseded-${tag}`,
      organizationId: orgA,
      caseId: caseB3,
      expectedCaseVersion: 1,
      actor: { type: 'agent', agentId: 'compensation', runId: compRunId },
      input: { caseId: caseB3, paymentRecordId: pay2, amountMinor: 10000, currency: 'EUR' },
    });
    expect(supersededAttempt.status).toBe('conflict');
  });

  it('transitions case to verifying when completing a service request via record_service_acceptance', async () => {
    const svcCaseId = randomUUID();
    const svcTaskId = randomUUID();
    const svcReqId = randomUUID();

    await db.sql`
      insert into public.cases (
        id, organization_id, conversation_id, reservation_id, category, priority,
        operational_status, commercial_status, waiting_reason, waiting_on, version
      ) values (
        ${svcCaseId}::uuid, ${orgA}::uuid, ${conversationA}::uuid, ${reservationA}::uuid,
        'apartment_equipment', 'high', 'in_progress', 'not_assessed',
        'Waiting for technician', 'provider:maint-1', 1
      )
    `;
    await db.sql`
      insert into public.tasks (id, organization_id, case_id, assigned_agent, kind, title, status)
      values (${svcTaskId}::uuid, ${orgA}::uuid, ${svcCaseId}::uuid, 'operations', 'operational', 'Fix heater', 'in_progress')
    `;
    await db.sql`
      insert into public.service_requests (
        id, organization_id, case_id, task_id, kind, status, provider_ref, description, accepted_at
      ) values (
        ${svcReqId}::uuid, ${orgA}::uuid, ${svcCaseId}::uuid, ${svcTaskId}::uuid,
        'maintenance', 'scheduled', 'maint-1', 'Replace thermostat', now()
      )
    `;

    const res = await call('auditor-a1', 'POST', `/api/audit/service-requests/${svcReqId}/acceptance`, {
      outcome: 'completed',
      scheduledFor: null,
      note: 'Thermostat replaced and verified working',
      idempotencyKey: `svc-complete-ok-${tag}`,
    });
    expect(res.status).toBe(200);
    expect((await res.json()) as { status: string }).toMatchObject({ status: 'completed' });

    const [updatedCase] = await db.sql<
      { operational_status: string; waiting_reason: string | null; waiting_on: string | null; version: number }[]
    >`
      select operational_status, waiting_reason, waiting_on, version
      from public.cases
      where id = ${svcCaseId}::uuid
    `;
    expect(updatedCase?.operational_status).toBe('verifying');
    expect(updatedCase?.waiting_reason).toBeNull();
    expect(updatedCase?.waiting_on).toBeNull();
    expect(Number(updatedCase?.version)).toBe(2);

    const events = await db.sql<{ type: string; public_summary: { key: string; params: Record<string, unknown> } | null }[]>`
      select type, public_summary
      from public.action_events
      where case_id = ${svcCaseId}::uuid
        and organization_id = ${orgA}::uuid
    `;
    const completedEv = events.find((e) => e.type === 'service.completed');
    expect(completedEv).toBeDefined();
    expect(completedEv?.public_summary).toEqual({ key: 'guest.updates.service_completed', params: {} });
  });

  it('resolves a case directly via POST /api/audit/cases/:caseId/resolve with org scope, version check, human control release, evidence, guest message, timer cancel, and idempotency', async () => {
    const resolveCaseId = randomUUID();
    const timerId = randomUUID();

    await db.sql`
      insert into public.cases (
        id, organization_id, conversation_id, reservation_id, category, priority,
        operational_status, commercial_status, control_mode, waiting_reason, waiting_on, version
      ) values (
        ${resolveCaseId}::uuid, ${orgA}::uuid, ${conversationA}::uuid, ${reservationA}::uuid,
        'wifi', 'medium', 'waiting_human', 'not_assessed', 'human',
        'Awaiting auditor review', 'queue:guest_experience', 2
      )
    `;

    if (probe.caps?.hasFollowUpTimers) {
      await db.sql`
        insert into public.followup_timers (
          id, organization_id, case_id, kind, due_at, owner, note, status
        ) values (
          ${timerId}::uuid, ${orgA}::uuid, ${resolveCaseId}::uuid, 'guest_update',
          now() + interval '30 minutes', ${db.sql.json({ type: 'agent', agentId: 'concierge' })},
          'Pending follow-up before auditor resolution', 'scheduled'
        )
      `;
    }

    // 1. Foreign org auditor => 404
    const foreignRes = await call('auditor-b', 'POST', `/api/audit/cases/${resolveCaseId}/resolve`, {
      expectedCaseVersion: 2,
      resolutionSummary: 'Should not resolve foreign org case',
      notifyGuest: true,
      idempotencyKey: `aud-resolve-foreign-${tag}`,
    });
    expect(foreignRes.status).toBe(404);

    // 2. Stale case version => 409 with currentVersion
    const staleRes = await call('auditor-a1', 'POST', `/api/audit/cases/${resolveCaseId}/resolve`, {
      expectedCaseVersion: 1,
      resolutionSummary: 'Stale version attempt',
      notifyGuest: true,
      idempotencyKey: `aud-resolve-stale-${tag}`,
    });
    expect(staleRes.status).toBe(409);
    const staleErr = ApiError.parse(await staleRes.json());
    expect(staleErr.error.code).toBe('conflict');
    expect(staleErr.error.currentVersion).toBe(2);

    // 3. Valid resolve => 200 with evidence, guest closing message, control_mode reset, cancelled timer, and case.resolved event
    const resolveKey = `aud-resolve-ok-${tag}`;
    const okRes = await call('auditor-a1', 'POST', `/api/audit/cases/${resolveCaseId}/resolve`, {
      expectedCaseVersion: 2,
      resolutionSummary: 'Router rebooted remotely and connection confirmed stable.',
      notifyGuest: true,
      idempotencyKey: resolveKey,
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      status: string;
      caseVersion: number;
      evidenceId: string;
      messageId: string | null;
      replayed: boolean;
    };
    expect(okBody.status).toBe('resolved');
    expect(okBody.caseVersion).toBe(3);
    expect(okBody.evidenceId).toBeTruthy();
    expect(okBody.messageId).toBeTruthy();
    expect(okBody.replayed).toBe(false);

    const [caseRow] = await db.sql<
      { operational_status: string; control_mode: string; resolved_at: Date | null; waiting_reason: string | null; waiting_on: string | null; version: number; reference: string }[]
    >`
      select operational_status, control_mode, resolved_at, waiting_reason, waiting_on, version, reference
      from public.cases
      where id = ${resolveCaseId}::uuid
    `;
    expect(caseRow?.operational_status).toBe('resolved');
    expect(caseRow?.control_mode).toBe('agents');
    expect(caseRow?.resolved_at).not.toBeNull();
    expect(caseRow?.waiting_reason).toBeNull();
    expect(caseRow?.waiting_on).toBeNull();
    expect(Number(caseRow?.version)).toBe(3);

    const [evRow] = await db.sql<{ kind: string; guest_visible: boolean; summary: string }[]>`
      select kind, guest_visible, summary
      from public.evidence
      where id = ${okBody.evidenceId}::uuid
        and organization_id = ${orgA}::uuid
    `;
    expect(evRow).toMatchObject({
      kind: 'operator_report',
      guest_visible: true,
      summary: 'Router rebooted remotely and connection confirmed stable.',
    });

    const [msgRow] = await db.sql<{ author_type: string; visibility: string; body: string }[]>`
      select author_type, visibility, body
      from public.messages
      where id = ${okBody.messageId!}::uuid
        and organization_id = ${orgA}::uuid
    `;
    expect(msgRow?.author_type).toBe('auditor');
    expect(msgRow?.visibility).toBe('public');
    expect(msgRow?.body).toContain('Router rebooted remotely and connection confirmed stable.');

    if (probe.caps?.hasFollowUpTimers) {
      const [timerRow] = await db.sql<{ status: string }[]>`
        select status from public.followup_timers where id = ${timerId}::uuid
      `;
      expect(timerRow?.status).toBe('cancelled');
    }

    const actionEvents = await db.sql<{ type: string; public_summary: { key: string; params: Record<string, unknown> } | null }[]>`
      select type, public_summary
      from public.action_events
      where case_id = ${resolveCaseId}::uuid
        and organization_id = ${orgA}::uuid
    `;
    expect(actionEvents.some((e) => e.type === 'evidence.recorded')).toBe(true);
    expect(actionEvents.some((e) => e.type === 'message.sent')).toBe(true);
    const resolvedEv = actionEvents.find((e) => e.type === 'case.resolved');
    expect(resolvedEv).toBeDefined();
    expect(resolvedEv?.public_summary).toEqual({
      key: 'guest.updates.case_resolved',
      params: { reference: caseRow!.reference },
    });

    // 4. Idempotent replay with the same idempotencyKey (and original expectedCaseVersion) => 200 replayed: true, no duplicate rows
    const replayRes = await call('auditor-a1', 'POST', `/api/audit/cases/${resolveCaseId}/resolve`, {
      expectedCaseVersion: 2,
      resolutionSummary: 'Router rebooted remotely and connection confirmed stable.',
      notifyGuest: true,
      idempotencyKey: resolveKey,
    });
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as typeof okBody;
    expect(replayBody).toEqual({ ...okBody, replayed: true });

    const [evCount] = await db.sql<{ cnt: string }[]>`
      select count(*)::text as cnt from public.evidence where case_id = ${resolveCaseId}::uuid
    `;
    expect(evCount?.cnt).toBe('1');
  });
});
