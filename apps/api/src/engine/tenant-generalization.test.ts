/**
 * Multi-tenant generalization test (ARCH_VALIDATION B1 + B2 + B4).
 *
 * Exercises the entire LangGraph resolution engine on a brand-new synthetic organization
 * ("SolStay Hospitality") operating in Madrid (`Europe/Madrid`, ES) and Lisbon (`Europe/Lisbon`, PT)
 * with its own units, staff queues, routing rules, compensation policy, playbooks, and KB.
 *
 * Runs 5 distinct incidents (including 1 unknown incident with NO playbook) and verifies:
 * 1. ZERO Arbio-specific strings, unit names, staff IDs, or cities leak into any tool call,
 *    guest message, routing target, or decision card.
 * 2. Every incident produces an honest handling class (`A_closed`, `B_handled_fix_pending`,
 *    or `C_needs_person`), schedules a `followup_timer`, and emits `mark_case_handled`.
 * 3. The unknown incident without a playbook NEVER closes as `A_closed` (B2 invariant) and
 *    escalates cleanly to SolStay's `defaultQueueRef`.
 */
import type {
  CaseCatalog,
  CompensationPolicy,
  KbEntry,
  Playbook,
  Routing,
  ToolCallEnvelope,
  TriageRules,
} from '@arbio/contracts';
import { describe, expect, it } from 'vitest';
import { createVersionAwareToolCaller } from '../agents/step-executors.js';
import type { DatabaseSql } from '../db.js';
import { createLogger } from '../logger.js';
import type { ToolExecutor } from '../tools/types.js';
import type { CaseContext, OrgKnowledgeBundle } from '../triage/context-loader.js';
import {
  buildCaseResolutionGraph,
  Command,
  createMemoryLangGraphCheckpointer,
} from './graph.js';

const SOLSTAY_ORG_ID = '22222222-2222-4222-a222-222222222222';

const ARBIO_FORBIDDEN_PATTERNS = [
  /arbio/i,
  /berlin/i,
  /vienna/i,
  /wien/i,
  /brandl/i,
  /lindenhof/i,
  /kanalblick/i,
  /kb12/i,
  /kowalczyk/i,
  /wendt/i,
  /6213096e/,
  /\bkne-/,
  /\bprp-0efd/,
  /\bunt-6afa/,
];

function buildSolStayKnowledge(): OrgKnowledgeBundle {
  const routing: Routing = {
    version: 1,
    defaultQueueRef: 'solstay_human_default',
    rules: [
      {
        id: 'sol_madrid_wifi',
        when: { caseTypes: ['sol_wifi_drop'], city: 'Madrid' },
        targets: [
          { role: 'provider', ref: 'sol_it_madrid', channel: 'email' },
          { role: 'owner_of_case', ref: 'solstay_madrid_ops', channel: 'internal_queue' },
        ],
        doNotContact: ['sol_owner_restricted'],
        note: 'Madrid fiber provider ticket',
      },
      {
        id: 'sol_lisbon_plumbing',
        when: { caseTypes: ['sol_water_leak'], city: 'Lisbon' },
        targets: [
          { role: 'provider', ref: 'sol_plumber_lisbon', channel: 'email' },
          { role: 'owner_of_case', ref: 'solstay_lisbon_ops', channel: 'internal_queue' },
        ],
        doNotContact: ['sol_owner_restricted'],
        note: 'Lisbon building maintenance',
      },
      {
        id: 'sol_finance_approval',
        when: { caseTypes: ['sol_refund_claim'] },
        targets: [
          { role: 'approver', ref: 'solstay_finance_l2', channel: 'internal_queue' },
          { role: 'owner_of_case', ref: 'solstay_finance_l2', channel: 'internal_queue' },
        ],
        doNotContact: [],
        note: 'SolStay finance queue',
      },
      {
        id: 'sol_lisbon_safety',
        when: { caseTypes: ['sol_gas_smell'], city: 'Lisbon' },
        targets: [
          { role: 'owner_of_case', ref: 'solstay_lisbon_safety', channel: 'phone' },
        ],
        doNotContact: [],
        note: 'Immediate safety escalation',
      },
    ],
  };

  const compensationPolicy: CompensationPolicy = {
    id: 'solstay_comp_policy',
    version: 1,
    simulation: { simulated: true, kind: 'commercial_policy', label: 'SolStay simulated test policy' },
    currency: 'EUR',
    effectiveFrom: '2026-01-01',
    autoIssueMaxAmountMinor: 6_000,
    tiers: [
      { level: 'auto', maxAmountMinor: 6_000, maxPercentOfAccommodation: 15 },
      { level: 'auditor', maxAmountMinor: 25_000, maxPercentOfAccommodation: 40 },
    ],
    ignoredFactors: ['review_threat'],
    refundsRequireApproval: true,
    rules: [
      {
        id: 'SOL-R-WIFI',
        caseTypes: ['sol_wifi_drop'],
        kind: 'coupon',
        basis: 'percent_of_nightly_rate',
        amount: 25,
        maxAmountMinor: 6_000,
        conditions: ['paid_stay'],
        validityDays: 180,
        approver: 'auto',
      },
      {
        id: 'SOL-R-WATER',
        caseTypes: ['sol_water_leak'],
        kind: 'coupon',
        basis: 'percent_of_stay',
        amount: 10,
        maxAmountMinor: 6_000,
        conditions: ['paid_stay'],
        validityDays: 180,
        approver: 'auto',
      },
      {
        id: 'SOL-R-REFUND',
        caseTypes: ['sol_refund_claim'],
        kind: 'discount',
        basis: 'percent_of_stay',
        amount: 30,
        maxAmountMinor: 25_000,
        conditions: ['paid_stay'],
        validityDays: 180,
        approver: 'auditor',
      },
    ],
  };

  const triage: TriageRules = {
    version: 1,
    minRuleConfidence: 0.75,
    rules: [],
  };

  const cases: CaseCatalog = {
    version: 1,
    cases: [],
  };

  const wifiPlaybook: Playbook = {
    id: 'pb_sol_wifi',
    version: 1,
    title: 'SolStay Wi-Fi Outage',
    caseTypes: ['sol_wifi_drop'],
    sourceRefs: [],
    steps: [
      {
        id: 'dispatch_it',
        agent: 'operations',
        kind: 'deterministic',
        tool: 'request_service',
        instruction: 'Open an IT support ticket for router reboot and line check.',
        waitFor: null,
        parallelGroup: 'ops_comp',
        onTimeout: 'skip',
      },
      {
        id: 'assess_comp',
        agent: 'compensation',
        kind: 'deterministic',
        tool: 'propose_compensation',
        instruction: 'Evaluate SolStay Wi-Fi policy rule SOL-R-WIFI.',
        waitFor: null,
        parallelGroup: 'ops_comp',
        onTimeout: 'skip',
      },
      {
        id: 'verify',
        agent: 'verifier',
        kind: 'deterministic',
        tool: 'verify_result',
        instruction: 'Verify IT ticket and compensation.',
        waitFor: null,
        parallelGroup: null,
        onTimeout: 'human_task',
      },
    ],
    approvalRequiredFor: [],
    closeConditions: ['requests_dispatched', 'guest_informed'],
    openingKey: null,
    safety: ['Never share router admin passwords'],
  };

  const waterPlaybook: Playbook = {
    id: 'pb_sol_water',
    version: 1,
    title: 'SolStay Lisbon Water Issue',
    caseTypes: ['sol_water_leak'],
    sourceRefs: [],
    steps: [
      {
        id: 'dispatch_plumber',
        agent: 'operations',
        kind: 'deterministic',
        tool: 'request_service',
        instruction: 'Dispatch Lisbon building maintenance plumber.',
        waitFor: null,
        parallelGroup: null,
        onTimeout: 'skip',
      },
      {
        id: 'verify',
        agent: 'verifier',
        kind: 'deterministic',
        tool: 'verify_result',
        instruction: 'Verify plumber dispatch.',
        waitFor: null,
        parallelGroup: null,
        onTimeout: 'human_task',
      },
    ],
    approvalRequiredFor: [],
    closeConditions: ['requests_dispatched', 'guest_informed'],
    openingKey: null,
    safety: ['Never promise arrival time before plumber confirms'],
  };

  const refundPlaybook: Playbook = {
    id: 'pb_sol_refund',
    version: 1,
    title: 'SolStay Channel Refund Claim',
    caseTypes: ['sol_refund_claim'],
    sourceRefs: [],
    steps: [
      {
        id: 'check_ledger',
        agent: 'operations',
        kind: 'deterministic',
        tool: 'lookup_payment_records',
        instruction: 'Check payment ledger before preparing finance package.',
        waitFor: null,
        parallelGroup: 'ops_comp',
        onTimeout: 'skip',
      },
      {
        id: 'propose_refund',
        agent: 'compensation',
        kind: 'deterministic',
        tool: 'propose_compensation',
        instruction: 'Prepare L2 refund proposal for SolStay finance.',
        waitFor: null,
        parallelGroup: 'ops_comp',
        onTimeout: 'skip',
      },
      {
        id: 'verify_refund',
        agent: 'verifier',
        kind: 'deterministic',
        tool: 'verify_result',
        instruction: 'Gate before finance approval request.',
        waitFor: null,
        parallelGroup: null,
        onTimeout: 'human_task',
      },
    ],
    approvalRequiredFor: ['propose_compensation', 'request_refund'],
    closeConditions: ['handoff_ready', 'guest_informed'],
    openingKey: null,
    safety: ['Never auto-issue channel refunds'],
  };

  const playbooks = new Map<string, Playbook>([
    [wifiPlaybook.id, wifiPlaybook],
    [waterPlaybook.id, waterPlaybook],
    [refundPlaybook.id, refundPlaybook],
  ]);

  const kbEntries: KbEntry[] = [
    {
      id: 'SOL-MAD-WIFI-01',
      sourceRef: null,
      title: 'Madrid Gran Via fiber router',
      appliesTo: ['SOL-MAD-101'],
      reliability: 'trusted',
      conflictsWith: [],
      note: null,
      body: 'Fiber ONT is located in the entrance cabinet; SSID SolStay-MAD-101.',
    },
    {
      id: 'SOL-LIS-WATER-01',
      sourceRef: null,
      title: 'Lisbon Alfama water pressure notice',
      appliesTo: ['SOL-BLD-LIS'],
      reliability: 'trusted',
      conflictsWith: [],
      note: null,
      body: 'Municipal pipe maintenance scheduled in Alfama district; building valve monitored.',
    },
  ];

  return {
    loadedAtMs: Date.now(),
    triage,
    cases,
    routing,
    compensationPolicy,
    playbooks,
    kbEntries,
    agentInstructions: new Map(),
    firstReplyTemplates: null,
  };
}

function createFakeSql(): DatabaseSql {
  let seq = 1;
  const fn = (async (strings: TemplateStringsArray) => {
    const q = strings.join(' ');
    if (q.includes('insert into public.agent_runs')) {
      return [{ id: `22222222-2222-4222-8100-${String(seq++).padStart(12, '0')}` }];
    }
    return [];
  }) as unknown as DatabaseSql;
  (fn as unknown as { json: (v: unknown) => unknown }).json = (v: unknown) => v;
  return fn;
}

function createFakeToolExecutor(recorded: ToolCallEnvelope[]): ToolExecutor {
  let seq = 1;
  let version = 1;
  return {
    async executeTool(rawEnvelope: unknown) {
      const env = rawEnvelope as ToolCallEnvelope;
      recorded.push(env);
      const id = `22222222-2222-4222-8200-${String(seq++).padStart(12, '0')}`;
      const nextVersion = ++version;
      switch (env.tool) {
        case 'delegate_task':
          return { status: 'ok', output: { taskId: id, delegationId: id }, caseVersion: nextVersion, eventIds: [id], replayed: false };
        case 'request_service':
          return { status: 'ok', output: { serviceRequestId: id, status: 'requested' }, caseVersion: nextVersion, eventIds: [id], replayed: false };
        case 'propose_compensation':
          return { status: 'ok', output: { compensationId: id, status: 'proposed', blockedReason: null }, caseVersion: nextVersion, eventIds: [id], replayed: false };
        case 'issue_coupon':
          return {
            status: 'ok',
            output: {
              compensationId: (env.input as { compensationId: string }).compensationId,
              code: 'SOL-COUPON-25',
              expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
            },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        case 'verify_result':
          return { status: 'ok', output: { evidenceId: id, passed: true }, caseVersion: nextVersion, eventIds: [id], replayed: false };
        case 'request_review':
          return { status: 'ok', output: { approvalRequestId: id, proposalVersion: 1 }, caseVersion: nextVersion, eventIds: [id], replayed: false };
        case 'escalate_to_human':
          return { status: 'ok', output: { humanTaskId: id }, caseVersion: nextVersion, eventIds: [id], replayed: false };
        case 'set_followup_timer':
          return { status: 'ok', output: { timerId: id, dueAt: (env.input as { dueAt: string }).dueAt }, caseVersion: nextVersion, eventIds: [id], replayed: false };
        case 'publish_customer_update':
          return { status: 'ok', output: { messageId: id, deliveryStatus: 'sent' }, caseVersion: nextVersion, eventIds: [id], replayed: false };
        case 'mark_case_handled':
          return {
            status: 'ok',
            output: {
              caseId: (env.input as { caseId: string }).caseId,
              handlingClass: (env.input as { handlingClass: string }).handlingClass,
              handledAt: new Date().toISOString(),
              latencyMs: 35,
              withinDeadline: true,
            },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        case 'lookup_payment_records':
          return { status: 'ok', output: { records: [], duplicateCaptureDetected: false, pendingAuthorizations: 0 }, caseVersion: nextVersion, eventIds: [id], replayed: false };
        default:
          return { status: 'ok', output: { id }, caseVersion: nextVersion, eventIds: [id], replayed: false };
      }
    },
  };
}

function makeSolStayContext(params: {
  caseNum: number;
  city: 'Madrid' | 'Lisbon';
  country: 'ES' | 'PT';
  timezone: 'Europe/Madrid' | 'Europe/Lisbon';
  unitRef: string;
  unitName: string;
  language: 'es' | 'en';
  channelName: 'direct' | 'bookingCom';
  category: CaseContext['caseData']['category'];
  caseType: string | null;
  playbookId: string | null;
  triageMode: 'autonomous' | 'auditor_approval' | 'human_escalation';
  knowledge: OrgKnowledgeBundle;
}): CaseContext {
  const pad = String(params.caseNum).padStart(12, '0');
  return {
    organizationId: SOLSTAY_ORG_ID,
    organizationName: 'SolStay Hospitality',
    caseData: {
      id: `22222222-2222-4222-8000-${pad}`,
      reference: `SOL-${100 + params.caseNum}`,
      conversationId: `22222222-2222-4222-8001-${pad}`,
      reservationId: `22222222-2222-4222-8002-${pad}`,
      intakeId: null,
      category: params.category,
      subcategory: null,
      caseType: params.caseType,
      playbookId: params.playbookId,
      playbookVersion: params.playbookId ? 1 : null,
      priority: params.triageMode === 'human_escalation' ? 'urgent' : 'medium',
      triageMode: params.triageMode,
      operationalStatus: 'in_progress',
      commercialStatus: 'not_assessed',
      controlMode: 'agents',
      waitingReason: null,
      waitingOn: null,
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    intake: null,
    triageJob: null,
    existingTriage: {
      id: `22222222-2222-4222-8003-${pad}`,
      decision: params.triageMode,
      caseType: params.caseType,
      decidedBy: 'rules',
      reason: `SolStay rule for ${params.caseType ?? 'unknown'}`,
      confidence: 0.9,
      latencyMs: 9,
      decidedAt: new Date().toISOString(),
    },
    reservation: {
      id: `22222222-2222-4222-8002-${pad}`,
      externalRef: `sol-rsv-${params.caseNum}`,
      customerUserId: '22222222-2222-4222-b000-000000000001',
      channelName: params.channelName,
      lifecycleState: 'during_stay',
      paymentState: 'paid',
      arrivalDate: '2026-11-26',
      departureDate: '2026-11-30',
      checkInTime: '15:00',
      checkOutTime: '11:00',
      totalPriceMinor: 60_000,
      totalPriceCurrency: 'EUR',
      totalPaidMinor: 60_000,
      nights: 4,
      estimatedNightlyMinor: 15_000,
      guestFirstName: 'Lucia',
      guestFullName: 'Lucia Mendes',
      preferredLanguage: params.language,
      composition: { adults: 2, children: 0, infants: 0, pets: 0, numberOfGuests: 2 },
      guestNotes: null,
      cancellationPolicy: 'flexible',
    },
    unit: {
      id: `22222222-2222-4222-8004-${pad}`,
      externalRef: params.unitRef,
      pmsId: params.unitRef,
      parentPmsId: null,
      name: params.unitName,
      unitType: 'apartment',
      floor: 3,
      locationInBuilding: 'Exterior',
      maxOccupancy: 4,
      maxPetsAllowed: 1,
      technical: {},
      wifiSsid: 'SolStay-Guest',
      wifiRouterLocation: 'Entrance cabinet',
      operationalNotes: null,
    },
    propertyHierarchy: [],
    city: params.city,
    country: params.country,
    timezone: params.timezone,
    buildingExternalRef: params.city === 'Lisbon' ? 'SOL-BLD-LIS' : 'SOL-BLD-MAD',
    propertyExternalRef: params.city === 'Lisbon' ? 'SOL-PRP-LIS' : 'SOL-PRP-MAD',
    openJobs: [],
    recentMessages: [],
    serviceRequests: [],
    compensations: [],
    approvalRequests: [],
    humanTasks: [],
    evidence: [],
    tasks: [],
    conversationControl: {
      mode: 'agents',
      controlVersion: 0,
      ownerUserId: null,
      handbackSummary: null,
    },
    relevantKbEntries: params.knowledge.kbEntries.filter(
      (k) =>
        k.appliesTo.includes(params.unitRef) ||
        k.appliesTo.includes(params.city === 'Lisbon' ? 'SOL-BLD-LIS' : 'SOL-BLD-MAD'),
    ),
    knowledge: params.knowledge,
  };
}

describe('Multi-tenant generalization: 2nd synthetic organization (SolStay Hospitality, Madrid & Lisbon)', () => {
  it('resolves 5 diverse incidents (including 1 without playbook) with ZERO Arbio references and honest handling classes', async () => {
    const knowledge = buildSolStayKnowledge();
    const scenarios = [
      {
        name: '1. Madrid Wi-Fi outage (autonomous + direct L1 coupon)',
        ctx: makeSolStayContext({
          caseNum: 1,
          city: 'Madrid',
          country: 'ES',
          timezone: 'Europe/Madrid',
          unitRef: 'SOL-MAD-101',
          unitName: 'Gran Via Loft 101',
          language: 'es',
          channelName: 'direct',
          category: 'wifi',
          caseType: 'sol_wifi_drop',
          playbookId: 'pb_sol_wifi',
          triageMode: 'autonomous',
          knowledge,
        }),
        expectedClass: 'B_handled_fix_pending',
        expectProvider: 'sol_it_madrid',
        expectCoupon: true,
        expectInterrupt: false,
      },
      {
        name: '2. Lisbon water issue (autonomous dispatch + followup timer)',
        ctx: makeSolStayContext({
          caseNum: 2,
          city: 'Lisbon',
          country: 'PT',
          timezone: 'Europe/Lisbon',
          unitRef: 'SOL-LIS-204',
          unitName: 'Alfama Terrace 204',
          language: 'en',
          channelName: 'direct',
          category: 'apartment_equipment',
          caseType: 'sol_water_leak',
          playbookId: 'pb_sol_water',
          triageMode: 'autonomous',
          knowledge,
        }),
        expectedClass: 'B_handled_fix_pending',
        expectProvider: 'sol_plumber_lisbon',
        expectCoupon: false,
        expectInterrupt: false,
      },
      {
        name: '3. Madrid Booking.com refund claim (auditor approval interrupt + resume)',
        ctx: makeSolStayContext({
          caseNum: 3,
          city: 'Madrid',
          country: 'ES',
          timezone: 'Europe/Madrid',
          unitRef: 'SOL-MAD-101',
          unitName: 'Gran Via Loft 101',
          language: 'es',
          channelName: 'bookingCom',
          category: 'payments',
          caseType: 'sol_refund_claim',
          playbookId: 'pb_sol_refund',
          triageMode: 'auditor_approval',
          knowledge,
        }),
        expectedClass: 'C_needs_person',
        expectProvider: null,
        expectCoupon: false,
        expectInterrupt: true,
      },
      {
        name: '4. Lisbon gas smell (human escalation to safety queue)',
        ctx: makeSolStayContext({
          caseNum: 4,
          city: 'Lisbon',
          country: 'PT',
          timezone: 'Europe/Lisbon',
          unitRef: 'SOL-LIS-204',
          unitName: 'Alfama Terrace 204',
          language: 'en',
          channelName: 'direct',
          category: 'other',
          caseType: 'sol_gas_smell',
          playbookId: null,
          triageMode: 'human_escalation',
          knowledge,
        }),
        expectedClass: 'C_needs_person',
        expectProvider: null,
        expectQueue: 'solstay_lisbon_safety',
        expectCoupon: false,
        expectInterrupt: false,
      },
      {
        name: '5. Unknown incident with NO playbook (B2 invariant -> C_needs_person to defaultQueueRef)',
        ctx: makeSolStayContext({
          caseNum: 5,
          city: 'Madrid',
          country: 'ES',
          timezone: 'Europe/Madrid',
          unitRef: 'SOL-MAD-101',
          unitName: 'Gran Via Loft 101',
          language: 'es',
          channelName: 'direct',
          category: 'other',
          caseType: null,
          playbookId: null,
          triageMode: 'autonomous',
          knowledge,
        }),
        expectedClass: 'C_needs_person',
        expectProvider: null,
        expectQueue: 'solstay_human_default',
        expectCoupon: false,
        expectInterrupt: false,
      },
    ];

    const allRecordedTools: ToolCallEnvelope[] = [];

    for (const sc of scenarios) {
      const recorded: ToolCallEnvelope[] = [];
      const sql = createFakeSql();
      const toolExecutor = createFakeToolExecutor(recorded);
      const toolCaller = createVersionAwareToolCaller({
        sql,
        toolExecutor,
        organizationId: SOLSTAY_ORG_ID,
        caseId: sc.ctx.caseData.id,
        initialVersion: sc.ctx.caseData.version,
      });
      const cpHandle = createMemoryLangGraphCheckpointer();

      const graph = buildCaseResolutionGraph(
        {
          sql,
          toolExecutor,
          modelAdapter: {
            triageModel: 'fake',
            agentModel: 'fake',
            async generateStructured() {
              throw new Error('Deterministic fast path should not need model');
            },
          },
          logger: createLogger(() => undefined),
          context: sc.ctx,
          toolCaller,
          useModelForOperations: false,
          useModelForConsolidatedUpdate: false,
          pauseOnApprovalInterrupt: sc.expectInterrupt,
        },
        cpHandle.checkpointer,
      );

      const threadConfig = { configurable: { thread_id: sc.ctx.caseData.id } };
      const out = (await graph.invoke(
        {
          organizationId: SOLSTAY_ORG_ID,
          caseId: sc.ctx.caseData.id,
          conversationId: sc.ctx.caseData.conversationId,
          caseReference: sc.ctx.caseData.reference,
          caseType: sc.ctx.caseData.caseType,
          playbookId: sc.ctx.caseData.playbookId,
          triageDecision: sc.ctx.existingTriage!.decision,
          triageId: sc.ctx.existingTriage!.id,
          language: sc.ctx.reservation.preferredLanguage,
        },
        threadConfig,
      )) as {
        handlingClass: string | null;
        approvalRequestId: string | null;
        couponCode: string | null;
        followUpTimerId: string | null;
        __interrupt__?: unknown[];
      };

      expect(out.handlingClass, sc.name).toBe(sc.expectedClass);
      expect(out.followUpTimerId, `${sc.name}: followup_timer`).toBeTruthy();
      expect(recorded.some((e) => e.tool === 'mark_case_handled'), `${sc.name}: mark_case_handled`).toBe(true);
      expect(recorded.some((e) => e.tool === 'publish_customer_update'), `${sc.name}: guest update`).toBe(true);

      if (sc.expectProvider) {
        const srv = recorded.find((e) => e.tool === 'request_service');
        expect((srv?.input as { providerRef?: string })?.providerRef, sc.name).toBe(sc.expectProvider);
      }
      if (sc.expectCoupon) {
        expect(out.couponCode, sc.name).toBe('SOL-COUPON-25');
      }
      if (sc.expectQueue) {
        const esc = recorded.find((e) => e.tool === 'escalate_to_human');
        expect((esc?.input as { queue?: string })?.queue, sc.name).toBe(sc.expectQueue);
      }
      if (sc.expectInterrupt) {
        expect(Array.isArray(out.__interrupt__), sc.name).toBe(true);
        const resumed = (await graph.invoke(
          new Command({
            resume: {
              organizationId: SOLSTAY_ORG_ID,
              caseId: sc.ctx.caseData.id,
              requestId: out.approvalRequestId!,
              decisionId: '22222222-2222-4222-8999-000000000001',
              action: 'request_refund',
              decision: 'approve',
              auditorUserId: '22222222-2222-4222-b000-000000000099',
              proposalVersion: 1,
              reason: 'Approved by SolStay finance',
              executed: true,
              caseVersion: null,
            },
          }),
          threadConfig,
        )) as { postApprovalMessageId: string | null };
        expect(resumed.postApprovalMessageId, `${sc.name}: resumed message`).toBeTruthy();
      }

      allRecordedTools.push(...recorded);
      await cpHandle.close();
    }

    // Strict zero-Arbio leak assertion across ALL 5 SolStay incidents
    const serialized = JSON.stringify(allRecordedTools);
    for (const pattern of ARBIO_FORBIDDEN_PATTERNS) {
      expect(serialized).not.toMatch(pattern);
    }
  });
});
