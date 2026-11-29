/**
 * Regression test suite for QA v2 video bugs F-01 through F-06 against real local Postgres.
 *
 * Covers:
 * - F-01: Refund approval proposals always include paymentRecordId + exact amountMinor/currency/hash;
 *         approving succeeds (200, executed=true); incomplete proposal returns 422 `invalid` (not 409).
 * - F-02: POST /api/audit/conversations/:id/takeover & /release satisfy BOTH ConversationControl
 *         and ConversationControlOutput schemas from @arbio/contracts.
 * - F-03: Human takeover on an existing case NEVER suppresses a brand-new safety emergency's 112
 *         reply (unconditional safety override + per-case human control).
 * - F-04: "Any update?" status inquiry on a waiting_human case replies immediately with real state.
 * - F-05: Simple parking_request info question passes Verifier and either answers from verified KB
 *         or honestly hands off to a human (C_needs_person) — never fails silently.
 * - F-06: Internal KB caveats ("NOT applicable during a central heating/hot-water outage.") never
 *         leak into guest-facing replies (filtered at selection AND blocked in guardOutgoingGuestMessage).
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  ConversationControl,
  ConversationControlOutput,
  type KbEntry,
  type Playbook,
} from '@arbio/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { guardOutgoingGuestMessage, runDeterministicVerifierChecks } from '../agents/step-executors.js';
import type { ModelAdapter } from '../agents/model-adapter.js';
import { runSentinelSweep } from '../agents/sentinel.js';
import { createApp } from '../app.js';
import { registerAuditTools } from '../audit/tools.js';
import { createDatabase, type Database } from '../db.js';
import { createLogger, type LogEntry } from '../logger.js';
import { registerSignalTools } from '../triage/signal-tools.js';
import {
  canonicalJson,
  createPostgresTransactionRunner,
  createToolExecutor,
} from '../tools/executor.js';
import { createToolRegistry } from '../tools/registry.js';
import { loadCaseContextInOneRoundTrip } from '../triage/context-loader.js';
import {
  containsInternalKbCaveat,
  sanitizeKbTextForGuest,
  selectVerifiedKbFactForFirstReply,
} from '../triage/first-reply.js';
import {
  handleGuestStatusInquiry,
  isPureStatusInquiry,
  runPlaybookEngine,
} from './playbook-engine.js';
import { registerResolutionToolHandlers } from './tool-handlers.js';

const DATABASE_URL =
  process.env['DATABASE_URL'] ?? 'postgresql://postgres:postgres@127.0.0.1:56322/postgres';

describe('QA v2 regression suite (F-01 .. F-06)', () => {
  let db: Database;
  const tag = randomUUID().slice(0, 8);
  const orgId = randomUUID();
  const guestId = randomUUID();
  const auditorId = randomUUID();
  const unitId = randomUUID();
  const reservationId = randomUUID();
  const conversationId = randomUUID();
  const takenOverCaseId = randomUUID();
  const safetyCaseId = randomUUID();
  const waitingHumanCaseId = randomUUID();
  const parkingCaseId = randomUUID();
  const refundCaseId = randomUUID();
  const incompleteApprovalId = randomUUID();

  let app: ReturnType<typeof createApp>;
  let toolExecutor: ReturnType<typeof createToolExecutor>;
  const logger = createLogger(() => undefined);

  const stubModel: ModelAdapter = {
    triageModel: 'test-triage',
    agentModel: 'test-agent',
    async generateStructured() {
      throw new Error('Model should not be needed for deterministic regression tests');
    },
  };

  async function callApi(
    who: 'guest' | 'auditor',
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    return app.request(path, {
      method,
      headers: {
        Authorization: `Bearer token-${who}`,
        'Content-Type': 'application/json',
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  beforeAll(async () => {
    db = createDatabase(DATABASE_URL);
    const sql = db.sql;

    await sql`
      insert into public.organizations (id, slug, name, default_timezone, default_country)
      values (${orgId}::uuid, ${`qa-v2-${tag}`}, 'QA Test Stay', 'Europe/Berlin', 'DE')
    `;

    for (const u of [
      { id: guestId, role: 'guest' as const, label: 'guest' },
      { id: auditorId, role: 'auditor' as const, label: 'auditor' },
    ]) {
      await sql`
        insert into auth.users (
          instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
          confirmation_token, recovery_token, email_change_token_new, email_change,
          email_change_token_current, phone_change, phone_change_token, reauthentication_token
        ) values (
          '00000000-0000-0000-0000-000000000000', ${u.id}::uuid, 'authenticated', 'authenticated',
          ${`qav2-${u.label}-${tag}@example.invalid`}, '', now(),
          '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
          '', '', '', '', '', '', '', ''
        )
      `;
      await sql`
        insert into public.profiles (id, org_id, role, display_name, locale)
        values (${u.id}::uuid, ${orgId}::uuid, ${u.role}, ${`QA ${u.label}`}, 'en')
      `;
    }

    await sql`
      insert into public.units (
        id, organization_id, external_ref, pms_id, listing_ref, name, max_occupancy, technical, timezone, country
      ) values (
        ${unitId}::uuid, ${orgId}::uuid, ${`unt-qav2-${tag}`}, ${`pms-qav2-${tag}`}, ${`lst-qav2-${tag}`},
        'Suite 31', 4, '{}'::jsonb, 'Europe/Berlin', 'DE'
      )
    `;

    await sql`
      insert into public.reservations (
        id, organization_id, external_ref, unit_id, customer_user_id, channel_name, listing_name,
        lifecycle_state, payment_state, arrival_date, departure_date,
        total_price_minor, total_price_currency, total_paid_minor, total_paid_currency, guest
      ) values (
        ${reservationId}::uuid, ${orgId}::uuid, ${`rsv-qav2-${tag}`}, ${unitId}::uuid, ${guestId}::uuid,
        'airbnb', 'Suite 31 Listing', 'during_stay', 'paid', '2026-11-27', '2026-11-30',
        45000, 'EUR', 45000, 'EUR', ${sql.json({ firstName: 'Alex', fullName: 'Alex Guest', preferredLanguage: 'en' })}
      )
    `;

    await sql`
      insert into public.conversations (
        id, organization_id, customer_user_id, reservation_id, started_on, language
      ) values (
        ${conversationId}::uuid, ${orgId}::uuid, ${guestId}::uuid, ${reservationId}::uuid, 'chat', 'en'
      )
    `;
    await sql`
      insert into public.conversation_controls (conversation_id, organization_id)
      values (${conversationId}::uuid, ${orgId}::uuid)
    `;

    // Seed minimal knowledge docs (cases, triage, routing, policy, playbooks, kb_entry)
    const parkingPlaybook: Playbook = {
      id: 'parking_request',
      version: 2,
      title: 'Parking inquiry',
      caseTypes: ['parking_request'],
      sourceRefs: ['S05'],
      handlingClass: 'B_handled_fix_pending',
      handledConditions: ['guest_informed'],
      serviceKind: 'other',
      dispatchPolicy: 'auto',
      checkRelocation: false,
      compensationEnabled: true,
      safety: ['Never invent parking.'],
      steps: [
        {
          id: 's1_check',
          agent: 'stays',
          tool: 'get_unit_status',
          instruction: 'Check unit parking status',
          waitFor: null,
          parallelGroup: null,
          kind: 'deterministic',
          budgetMs: 4000,
          onTimeout: 'human_task',
        },
        {
          id: 's5_comp',
          agent: 'compensation',
          tool: 'propose_compensation',
          instruction: 'Only if unused paid extra',
          waitFor: null,
          parallelGroup: null,
          kind: 'deterministic',
          budgetMs: 4000,
          onTimeout: 'human_task',
        },
      ],
      approvalRequiredFor: ['request_refund'],
      closeConditions: ['guest_informed'],
      openingKey: 'playbook.parking.opening',
    };

    const outagePlaybook: Playbook = {
      id: 'heating_hot_water',
      version: 2,
      title: 'Heating/hot water outage',
      caseTypes: ['heating_hot_water'],
      sourceRefs: ['S01'],
      handlingClass: 'B_handled_fix_pending',
      handledConditions: ['guest_informed'],
      serviceKind: 'maintenance',
      dispatchPolicy: 'auto',
      checkRelocation: false,
      compensationEnabled: true,
      safety: [],
      steps: [
        {
          id: 's_comp',
          agent: 'compensation',
          tool: 'propose_compensation',
          instruction: 'Evaluate policy compensation',
          waitFor: null,
          parallelGroup: null,
          kind: 'deterministic',
          budgetMs: 4000,
          onTimeout: 'human_task',
        },
      ],
      approvalRequiredFor: ['request_refund'],
      closeConditions: ['guest_informed'],
      openingKey: 'playbook.heating.opening',
    };

    const docs: Array<{ kind: string; doc_id: string; body: unknown }> = [
      {
        kind: 'cases',
        doc_id: 'cases',
        body: {
          version: 2,
          cases: [
            {
              id: 'parking_request',
              category: 'other',
              subcategories: ['parking'],
              title: 'Parking inquiry',
              sourceRefs: ['S05'],
              inScope: true,
              resolutionMode: 'autonomous',
              playbookId: 'parking_request',
              defaultPriority: 'low',
              handlingClass: 'B_handled_fix_pending',
              signals: ['guest_message'],
              requiredData: ['unit_profile'],
              risks: ['invented_parking'],
              rationale: 'Parking inquiry playbook',
            },
            {
              id: 'heating_hot_water',
              category: 'apartment_equipment',
              subcategories: ['hot_water', 'heating'],
              title: 'Heating/hot water outage',
              sourceRefs: ['S01'],
              inScope: true,
              resolutionMode: 'auditor_approval',
              playbookId: 'heating_hot_water',
              defaultPriority: 'high',
              handlingClass: 'C_needs_person',
              signals: ['guest_message'],
              requiredData: ['unit_profile'],
              risks: ['unapproved_refund'],
              rationale: 'Heating/hot water outage compensation review',
            },
          ],
        },
      },
      {
        kind: 'triage',
        doc_id: 'triage',
        body: {
          version: 2,
          minRuleConfidence: 0.7,
          rules: [
            {
              id: 'r-parking',
              priority: 10,
              when: { categories: ['other'] },
              decision: 'autonomous',
              caseType: 'parking_request',
              confidence: 0.85,
              reason: 'Parking inquiry rule',
            },
          ],
        },
      },
      {
        kind: 'routing',
        doc_id: 'routing',
        body: {
          version: 2,
          defaultQueueRef: 'ops_queue',
          rules: [
            {
              id: 'r-default',
              description: 'Default ops routing',
              when: {},
              targets: [{ role: 'owner_of_case', ref: 'ops_queue' }],
              doNotContact: [],
            },
          ],
        },
      },
      {
        kind: 'compensation_policy',
        doc_id: 'compensation_policy',
        body: {
          id: 'test_policy',
          version: 1,
          currency: 'EUR',
          effectiveFrom: '2026-01-01',
          autoIssueMaxAmountMinor: 5000,
          refundsRequireApproval: true,
          simulation: {
            simulated: true,
            kind: 'commercial_policy',
            label: 'Test Commercial Policy',
          },
          tiers: [
            {
              level: 'auto',
              maxPercentOfAccommodation: 15,
              maxAmountMinor: 5000,
              directOnly: true,
              mechanism: 'coupon',
            },
            {
              level: 'auditor',
              maxPercentOfAccommodation: 50,
              maxAmountMinor: 25000,
              directOnly: false,
              mechanism: 'refund',
            },
          ],
          ignoredFactors: ['review_threat'],
          rules: [
            {
              id: 'R-HEATING-REFUND',
              caseTypes: ['heating_hot_water'],
              kind: 'coupon',
              basis: 'percent_of_nightly_rate',
              amount: 30,
              maxAmountMinor: 20000,
              validityDays: 90,
              conditions: ['overnight_affected'],
              approver: 'auditor',
            },
          ],
        },
      },
      { kind: 'playbook', doc_id: 'parking_request', body: parkingPlaybook },
      { kind: 'playbook', doc_id: 'heating_hot_water', body: outagePlaybook },
    ];

    for (const d of docs) {
      await sql`
        insert into public.knowledge_documents (organization_id, kind, doc_id, version, body, source_path)
        values (${orgId}::uuid, ${d.kind}, ${d.doc_id}, 1, ${sql.json(d.body as never)}, ${`test/${d.doc_id}.yaml`})
      `;
    }

    // Create test cases
    await sql`
      insert into public.cases (
        id, organization_id, conversation_id, reservation_id, category, subcategory,
        priority, triage_mode, operational_status, control_mode
      ) values
        (${takenOverCaseId}::uuid, ${orgId}::uuid, ${conversationId}::uuid, ${reservationId}::uuid,
         'wifi', 'no_connection', 'medium', 'autonomous', 'in_progress', 'agents'),
        (${waitingHumanCaseId}::uuid, ${orgId}::uuid, ${conversationId}::uuid, ${reservationId}::uuid,
         'other', null, 'medium', 'human_escalation', 'waiting_human', 'agents'),
        (${parkingCaseId}::uuid, ${orgId}::uuid, ${conversationId}::uuid, ${reservationId}::uuid,
         'other', null, 'low', 'autonomous', 'in_progress', 'agents'),
        (${refundCaseId}::uuid, ${orgId}::uuid, ${conversationId}::uuid, ${reservationId}::uuid,
         'apartment_equipment', 'hot_water', 'high', 'auditor_approval', 'in_progress', 'agents')
    `;

    await sql`
      update public.cases
      set case_type = 'parking_request', playbook_id = 'parking_request'
      where id = ${parkingCaseId}::uuid and organization_id = ${orgId}::uuid
    `;
    await sql`
      update public.cases
      set case_type = 'heating_hot_water', playbook_id = 'heating_hot_water'
      where id = ${refundCaseId}::uuid and organization_id = ${orgId}::uuid
    `;

    // Pre-seed triage decisions for parkingCaseId & refundCaseId so engine runs LangGraph directly
    await sql`
      insert into public.triage_decisions (
        organization_id, case_id, trigger, decision, reason, case_type, matched_rule_ids,
        confidence, decided_by, started_at, decided_at, latency_ms, deadline_missed, case_version
      ) values
        (${orgId}::uuid, ${parkingCaseId}::uuid, 'first_message', 'autonomous',
         'Parking availability inquiry', 'parking_request', array['r-parking'], 0.9, 'rules',
         now(), now(), 100, false, 0),
        (${orgId}::uuid, ${refundCaseId}::uuid, 'first_message', 'auditor_approval',
         'Overnight hot water outage compensation review', 'heating_hot_water', array['r-hw'], 0.9, 'rules',
         now(), now(), 100, false, 0)
    `;
    await sql`
      insert into public.messages (
        organization_id, conversation_id, case_id, author_type, author_user_id,
        channel, visibility, body, delivery_status, seq
      ) values
        (${orgId}::uuid, ${conversationId}::uuid, ${parkingCaseId}::uuid, 'guest', ${guestId}::uuid,
         'chat', 'public', 'Do you have parking available for our car?', 'sent', 0),
        (${orgId}::uuid, ${conversationId}::uuid, ${refundCaseId}::uuid, 'guest', ${guestId}::uuid,
         'chat', 'public', 'We had no hot water or heating all night last night. Can we get a partial refund?', 'sent', 0)
    `;

    // Seed an intentionally incomplete legacy refund approval (missing paymentRecordId) to verify 422 vs 409
    const badParams = { amountMinor: 5000, currency: 'EUR' };
    const badHash = createHash('sha256').update(canonicalJson(badParams)).digest('hex');
    await sql`
      insert into public.approval_requests (
        id, organization_id, case_id, requested_by_agent, action, params, summary,
        proposal_hash, proposal_version, status
      ) values (
        ${incompleteApprovalId}::uuid, ${orgId}::uuid, ${takenOverCaseId}::uuid, 'compensation',
        'request_refund', ${sql.json(badParams)}, 'Legacy incomplete refund proposal',
        ${badHash}, 1, 'pending'
      )
    `;

    const registry = createToolRegistry();
    registerResolutionToolHandlers(registry);
    registerAuditTools(registry);
    toolExecutor = createToolExecutor({
      runner: createPostgresTransactionRunner(sql),
      registry,
      logger,
    });

    app = createApp({
      webOrigin: 'http://localhost:5173',
      logger,
      getClientIp: () => '203.0.113.88',
      authClient: {
        async verifyToken(jwt: string) {
          if (jwt === 'token-guest') return { userId: guestId };
          if (jwt === 'token-auditor') return { userId: auditorId };
          return null;
        },
        async requestEmailOtp() {
          return { kind: 'ok' as const };
        },
        async verifyEmailOtp() {
          return { kind: 'invalid' as const };
        },
      },
      loadProfile: db.loadProfile,
      guest: { sql, toolExecutor },
      audit: { sql, toolExecutor, logger },
    });
  });

  afterAll(async () => {
    await db?.close();
  });

  it('F-02 & F-03: takeover returns full ConversationControl schema AND never blocks a new gas emergency 112 reply', async () => {
    // 1. Auditor takes over conversation (F-02: verify response satisfies BOTH ConversationControl & ConversationControlOutput)
    const takeRes = await callApi('auditor', 'POST', `/api/audit/conversations/${conversationId}/takeover`, {
      idempotencyKey: `take-qav2-${tag}`,
    });
    expect(takeRes.status).toBe(200);
    const takeBody = ConversationControl.parse(await takeRes.json());
    expect(() => ConversationControlOutput.parse(takeBody)).not.toThrow();
    expect(takeBody.mode).toBe('human');
    expect(takeBody.ownerUserId).toBe(auditorId);

    // 2. Non-safety agent publication on the ALREADY taken-over case IS still blocked (AC16)
    const [verTaken] = await db.sql<{ version: number }[]>`
      select version from public.cases where id = ${takenOverCaseId}::uuid
    `;
    const blockedRes = await toolExecutor.executeTool({
      tool: 'publish_customer_update',
      idempotencyKey: `blocked-taken-${tag}`,
      organizationId: orgId,
      caseId: takenOverCaseId,
      expectedCaseVersion: Number(verTaken?.version ?? 0),
      actor: { type: 'agent', agentId: 'concierge', runId: randomUUID() },
      input: {
        caseId: takenOverCaseId,
        conversationId,
        body: 'I am an AI assistant checking your Wi-Fi router.',
        language: 'en',
        purpose: 'first_reply',
        factRefs: [{ type: 'case', id: takenOverCaseId }],
      },
    });
    expect(blockedRes.status).toBe('conflict');

    // 3. Brand-new gas emergency opens on the SAME conversation while human takeover is active (F-03)
    await db.sql`
      insert into public.cases (
        id, organization_id, conversation_id, reservation_id, category, subcategory,
        priority, triage_mode, operational_status, control_mode
      ) values (
        ${safetyCaseId}::uuid, ${orgId}::uuid, ${conversationId}::uuid, ${reservationId}::uuid,
        'other', null, 'urgent', 'human_escalation', 'waiting_human', 'agents'
      )
    `;
    await db.sql`
      insert into public.messages (
        organization_id, conversation_id, case_id, author_type, author_user_id,
        channel, visibility, body, delivery_status, seq
      ) values (
        ${orgId}::uuid, ${conversationId}::uuid, ${safetyCaseId}::uuid, 'guest', ${guestId}::uuid,
        'chat', 'public', 'I smell gas strongly in the kitchen right now!', 'sent', 0
      )
    `;

    // Safety 112 reply MUST publish unconditionally even though conversation_controls.mode === 'human'
    const [safetyRun] = await db.sql<{ id: string }[]>`
      insert into public.agent_runs (organization_id, case_id, agent_id, status, model, summary, started_at)
      values (${orgId}::uuid, ${safetyCaseId}::uuid, 'concierge', 'running', 'safety-test', 'Safety test run', now())
      returning id
    `;
    const safetyRes = await toolExecutor.executeTool({
      tool: 'publish_customer_update',
      idempotencyKey: `safety-override-pub-${tag}`,
      organizationId: orgId,
      caseId: safetyCaseId,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'concierge', runId: safetyRun!.id },
      input: {
        caseId: safetyCaseId,
        conversationId,
        body: 'EMERGENCY: Evacuate the apartment immediately, do not use electrical switches or open flames, and call 112 from outside. (Automated safety alert — I am an AI assistant; our emergency team is alerted.)',
        language: 'en',
        purpose: 'first_reply',
        factRefs: [{ type: 'case', id: safetyCaseId }],
      },
    });
    expect(safetyRes.status).toBe('ok');

    // 4. Release control also satisfies BOTH ConversationControl & ConversationControlOutput (F-02)
    const relRes = await callApi('auditor', 'POST', `/api/audit/conversations/${conversationId}/release`, {
      handbackSummary: 'Checked in with guest; returning to automated monitoring.',
      idempotencyKey: `rel-qav2-${tag}`,
    });
    expect(relRes.status).toBe(200);
    const relBody = ConversationControl.parse(await relRes.json());
    expect(() => ConversationControlOutput.parse(relBody)).not.toThrow();
    expect(relBody.mode).toBe('agents');
  });

  it('F-01: incomplete refund proposal returns HTTP 422 invalid (not 409), while engine refund proposal approves cleanly with 200', async () => {
    // 1. Legacy incomplete proposal (missing paymentRecordId) -> HTTP 422 code='invalid' (NOT 409 conflict!)
    const badRes = await callApi('auditor', 'POST', `/api/audit/reviews/${incompleteApprovalId}/decision`, {
      decision: 'approve',
      reason: null,
      expectedProposalVersion: 1,
      idempotencyKey: `bad-ref-approve-${tag}`,
    });
    expect(badRes.status).toBe(422);
    const badBody = (await badRes.json()) as { error: { code: string } };
    expect(badBody.error.code).toBe('invalid');

    // 2. Engine runs refundCaseId (paid Airbnb reservation with NO pre-seeded payment_records row) ->
    //    auto-ensures simulated captured payment_record, embeds paymentRecordId in approval_requests.params
    const engineRes = await runPlaybookEngine({
      sql: db.sql,
      toolExecutor,
      modelAdapter: stubModel,
      logger,
      organizationId: orgId,
      caseId: refundCaseId,
      options: {
        useModelForOperations: false,
        useModelForConsolidatedUpdate: false,
        pauseOnApprovalInterrupt: false,
      },
    });
    expect(engineRes.approvalRequestId).toBeTruthy();

    const [arRow] = await db.sql<{ action: string; params: Record<string, unknown>; proposal_version: number }[]>`
      select action, params, proposal_version
      from public.approval_requests
      where id = ${engineRes.approvalRequestId!}::uuid
    `;
    expect(arRow?.action).toBe('request_refund');
    expect(typeof arRow?.params['paymentRecordId']).toBe('string');
    expect(typeof arRow?.params['amountMinor']).toBe('number');
    expect(arRow?.params['currency']).toBe('EUR');

    // 3. Approving the refund proposal succeeds cleanly with HTTP 200 & executed=true!
    const approveRes = await callApi('auditor', 'POST', `/api/audit/reviews/${engineRes.approvalRequestId}/decision`, {
      decision: 'approve',
      reason: null,
      expectedProposalVersion: Number(arRow!.proposal_version),
      idempotencyKey: `good-ref-approve-${tag}`,
    });
    expect(approveRes.status).toBe(200);
    const approveBody = (await approveRes.json()) as { requestStatus: string; executed: boolean };
    expect(approveBody.requestStatus).toBe('approved');
    expect(approveBody.executed).toBe(true);
  });

  it('F-04: "Any update?" status inquiry on a waiting_human case replies immediately with real persisted state', async () => {
    expect(isPureStatusInquiry('Any update?')).toBe(true);
    expect(isPureStatusInquiry('Hi, any updates on this?')).toBe(true);
    expect(isPureStatusInquiry('Gibt es schon Neuigkeiten?')).toBe(true);

    const statusRes = await handleGuestStatusInquiry({
      sql: db.sql,
      toolExecutor,
      organizationId: orgId,
      caseId: waitingHumanCaseId,
      messageId: randomUUID(),
      messageBody: 'Any update?',
    });
    expect(statusRes.replied).toBe(true);
    expect(statusRes.replyMessageId).toBeTruthy();

    const [msg] = await db.sql<{ body: string }[]>`
      select body from public.messages where id = ${statusRes.replyMessageId!}::uuid
    `;
    expect(msg?.body).toMatch(/colleague|team/i);
    expect(msg?.body).toMatch(/\d{2}:\d{2}/);
  });

  it('F-05: parking_request inquiry without KB facts passes Verifier and hands off honestly to a human (C_needs_person)', async () => {
    // Unit verification: null assessment (no compensation proposed) passes Verifier cleanly
    const verUnit = runDeterministicVerifierChecks({
      triageExists: true,
      triageLatencyMs: 250,
      paymentState: 'paid',
      channelName: 'airbnb',
      assessment: null,
      dispatchedProviders: [],
      doNotContact: [],
      staleKbUsed: false,
    });
    expect(verUnit.passed).toBe(true);

    // End-to-end engine check on parkingCaseId (no parking KB entry on file)
    const parkRes = await runPlaybookEngine({
      sql: db.sql,
      toolExecutor,
      modelAdapter: stubModel,
      logger,
      organizationId: orgId,
      caseId: parkingCaseId,
      options: {
        useModelForOperations: false,
        useModelForConsolidatedUpdate: false,
        pauseOnApprovalInterrupt: false,
      },
    });
    expect(parkRes.verifierPassed).toBe(true);
    expect(parkRes.handlingClass).toBe('C_needs_person');
    expect(parkRes.humanTaskId).toBeTruthy();

    const msgs = await db.sql<{ body: string }[]>`
      select body from public.messages
      where case_id = ${parkingCaseId}::uuid
        and author_type = 'agent'
        and visibility = 'public'
      order by seq asc
    `;
    expect(msgs.length).toBeGreaterThanOrEqual(1);
    expect(msgs.map((m) => m.body).join('\n')).toMatch(/do not have confirmed details|verified property records|human colleague/i);
  });

  it('F-06: internal KB caveats ("NOT applicable during a central heating/hot-water outage.") never leak to guests', async () => {
    const rawKb =
      'Normally hot water takes about 1 minute to reach the tap in the front building due to long pipes. NOT applicable during a central heating/hot-water outage.';

    expect(containsInternalKbCaveat(rawKb)).toBe(true);
    expect(sanitizeKbTextForGuest(rawKb)).toBe(
      'Normally hot water takes about 1 minute to reach the tap in the front building due to long pipes.',
    );

    // guardOutgoingGuestMessage MUST reject any outgoing message containing an internal KB caveat
    const guardRes = guardOutgoingGuestMessage({
      text: `Hi Alex, I am an AI assistant. ${rawKb}`,
      language: 'en',
      isFirstReply: true,
      hasAcceptedService: false,
      hasConfirmedRefund: false,
      hasIssuedCoupon: false,
    });
    expect(guardRes.allowed).toBe(false);
    expect(guardRes.reasons.some((r) => /internal KB caveat/i.test(r))).toBe(true);

    // selectVerifiedKbFactForFirstReply MUST skip the entry completely when guest reports radiators_also_cold = Yes
    const ctx = await loadCaseContextInOneRoundTrip(db.sql, orgId, refundCaseId);
    expect(ctx).not.toBeNull();
    const kbEntry: KbEntry = {
      id: 'kb-hot-water-1min',
      title: 'Hot water tap wait time',
      body: rawKb,
      reliability: 'trusted',
      appliesTo: [ctx!.unit.externalRef],
      conflictsWith: [],
      sourceRef: 'kb-hot-water-1min',
      note: null,
      validFrom: null,
      validUntil: null,
      supersedes: [],
    };
    const ctxWithKb = {
      ...ctx!,
      intake: {
        id: randomUUID(),
        summary: {
          category: 'apartment_equipment' as const,
          subcategory: 'hot_water',
          answers: [{ questionId: 'radiators_also_cold', value: true }],
          freeText: 'No hot water and radiators are cold',
          attachmentRefs: [],
          partial: false,
        },
        reportedUrgency: 'urgent' as const,
        preferredLanguage: 'en',
        channel: 'chat' as const,
        submittedAt: new Date().toISOString(),
      },
      relevantKbEntries: [kbEntry],
      knowledge: { ...ctx!.knowledge, kbEntries: [kbEntry] },
    };
    const pickedDuringOutage = selectVerifiedKbFactForFirstReply(ctxWithKb, new Date(), {
      category: 'apartment_equipment',
      subcategory: 'hot_water',
      guestText: 'No hot water and radiators are cold',
      replyLanguage: 'en',
    });
    expect(pickedDuringOutage).toBeNull();

    // When NOT an outage (radiators warm), it picks the entry WITH the internal caveat stripped
    const ctxNotOutage = {
      ...ctx!,
      intake: {
        id: randomUUID(),
        summary: {
          category: 'apartment_equipment' as const,
          subcategory: 'hot_water',
          answers: [{ questionId: 'radiators_also_cold', value: false }],
          freeText: 'Shower water takes long to warm up',
          attachmentRefs: [],
          partial: false,
        },
        reportedUrgency: 'normal' as const,
        preferredLanguage: 'en',
        channel: 'chat' as const,
        submittedAt: new Date().toISOString(),
      },
      relevantKbEntries: [kbEntry],
      knowledge: { ...ctx!.knowledge, kbEntries: [kbEntry] },
    };
    const pickedNormal = selectVerifiedKbFactForFirstReply(ctxNotOutage, new Date(), {
      category: 'apartment_equipment',
      subcategory: 'hot_water',
      guestText: 'Shower water takes long to warm up',
      replyLanguage: 'en',
    });
    expect(pickedNormal).not.toBeNull();
    expect(pickedNormal!.summary).not.toMatch(/NOT applicable/i);
    expect(pickedNormal!.summary).toMatch(/takes about 1 minute/i);
  });

  it('Sentinel repeated sweeps across different timestamps produce 0 sentinel.signal_ingest_failed and 0 tool.aborted', async () => {
    const overlapRsvId = randomUUID();
    await db.sql`
      insert into public.reservations (
        id, organization_id, external_ref, unit_id, customer_user_id, channel_name, listing_name,
        lifecycle_state, payment_state, arrival_date, departure_date,
        total_price_minor, total_price_currency, total_paid_minor, total_paid_currency, guest
      ) values (
        ${overlapRsvId}::uuid, ${orgId}::uuid, ${`rsv-ov-${tag}`}, ${unitId}::uuid, ${guestId}::uuid,
        'direct', 'Suite 31 Listing', 'during_stay', 'paid', '2026-11-28', '2026-11-30',
        20000, 'EUR', 20000, 'EUR',
        ${db.sql.json({ fullName: 'Overlap Guest', preferredLanguage: 'en', composition: { adults: 1, children: 0, infants: 0, numberOfGuests: 1 } })}
      )
    `;

    const logs: LogEntry[] = [];
    const sweepLogger = createLogger((e) => logs.push(e));
    const sweepRegistry = createToolRegistry();
    registerSignalTools(sweepRegistry);
    const sweepExecutor = createToolExecutor({
      runner: createPostgresTransactionRunner(db.sql),
      registry: sweepRegistry,
      logger: sweepLogger,
    });

    const t1 = new Date('2026-11-28T22:00:00.000Z');
    const t2 = new Date('2026-11-28T22:01:00.000Z');
    const first = await runSentinelSweep({
      sql: db.sql,
      toolExecutor: sweepExecutor,
      logger: sweepLogger,
      organizationId: orgId,
      now: t1,
    });
    const second = await runSentinelSweep({
      sql: db.sql,
      toolExecutor: sweepExecutor,
      logger: sweepLogger,
      organizationId: orgId,
      now: t2,
    });

    const overlapFirst = first.findings.filter((f) => f.detector === 'reservation_overlap');
    const overlapSecond = second.findings.filter((f) => f.detector === 'reservation_overlap');
    expect(overlapFirst.length).toBeGreaterThanOrEqual(1);
    expect(overlapSecond.length).toBeGreaterThanOrEqual(1);
    expect(overlapSecond.every((f) => f.replayed)).toBe(true);
    expect(logs.filter((l) => l.event === 'sentinel.signal_ingest_failed')).toHaveLength(0);
    expect(logs.filter((l) => l.event === 'tool.aborted')).toHaveLength(0);
  });
});
