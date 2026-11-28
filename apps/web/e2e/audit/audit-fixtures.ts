/**
 * E2E-only scenario for the auditor console screenshots. Every object is parsed with the
 * @arbio/contracts zod schemas, so the scenario is always contract-valid. Served to the browser
 * through page.route() on VITE_API_URL; it is never bundled into the app.
 */
import {
  AGENT_IDS,
  ActionEvent,
  AgentCard,
  ApprovalRequest,
  AuditBoardResponse,
  AuditCaseResponse,
  Case,
  CaseCard,
  CaseSeenMarker,
  ConversationControl,
  Message,
  Task,
  TriageDecision,
  computeCaseSla,
  slaDueAt as computeSlaDueAt,
  toKanbanColumn,
  type AgentId,
  type HandlingClass,
} from '@arbio/contracts';
import type { z } from 'zod';

export const ORG = '22222222-2222-4222-8222-222222222222';
export const AUDITOR_ID = '33333333-3333-4333-8333-333333333333';

let n = 0;
const id = () => `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, '0')}`;

export function buildScenario(nowMs: number) {
  const iso = (secondsAgo: number) => new Date(nowMs - secondsAgo * 1000).toISOString();
  const serverTime = iso(0);

  type CaseIn = Partial<z.input<typeof Case>> & Pick<z.input<typeof Case>, 'reference' | 'category'>;
  const mkCase = (c: CaseIn, createdSecondsAgo: number) =>
    Case.parse({
      id: id(),
      organizationId: ORG,
      conversationId: id(),
      reservationId: id(),
      intakeId: null,
      subcategory: null,
      caseType: null,
      playbookId: null,
      playbookVersion: null,
      priority: 'medium',
      triageMode: null,
      operationalStatus: 'new',
      commercialStatus: 'not_assessed',
      controlMode: 'agents',
      waitingReason: null,
      waitingOn: null,
      version: 1,
      createdAt: iso(createdSecondsAgo),
      updatedAt: iso(Math.max(0, createdSecondsAgo - 30)),
      resolvedAt: null,
      ...c,
    });

  const mkTriage = (
    c: z.infer<typeof Case>,
    t: Partial<z.input<typeof TriageDecision>> &
      Pick<z.input<typeof TriageDecision>, 'decision' | 'decidedBy' | 'latencyMs'>,
  ) =>
    TriageDecision.parse({
      id: id(),
      organizationId: ORG,
      caseId: c.id,
      trigger: 'intake_submitted',
      reason: 'Matched playbook signals from the confirmed intake.',
      caseType: c.caseType,
      matchedRuleIds: t.decidedBy === 'rules' ? ['hot_water_outage'] : [],
      confidence: 0.9,
      startedAt: c.createdAt,
      decidedAt: new Date(Date.parse(c.createdAt) + t.latencyMs).toISOString(),
      deadlineMissed: t.latencyMs > 60_000,
      decisionBudgetMissed: t.latencyMs > 20_000,
      caseVersion: 1,
      ...t,
    });

  const mkTask = (
    c: z.infer<typeof Case>,
    t: Partial<z.input<typeof Task>> & Pick<z.input<typeof Task>, 'title' | 'kind'>,
  ) =>
    Task.parse({
      id: id(),
      organizationId: ORG,
      caseId: c.id,
      assignedAgent: null,
      assignedUserId: null,
      assignedQueue: null,
      status: 'in_progress',
      waitingReason: null,
      dependsOn: [],
      attempts: 1,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      ...t,
    });

  const hotWater = mkCase(
    {
      reference: 'ARB-1042',
      category: 'apartment_equipment',
      subcategory: 'hot_water',
      caseType: 'no_hot_water',
      priority: 'high',
      triageMode: 'auditor_approval',
      operationalStatus: 'in_progress',
      commercialStatus: 'pending_approval',
      version: 6,
    },
    160,
  );
  const wifi = mkCase(
    {
      reference: 'ARB-1043',
      category: 'wifi',
      priority: 'medium',
      triageMode: 'autonomous',
      operationalStatus: 'waiting_provider',
      waitingOn: 'Netcom Berlin',
      version: 4,
    },
    95 * 60,
  );
  const noise = mkCase(
    {
      reference: 'ARB-1044',
      category: 'noise',
      priority: 'urgent',
      triageMode: 'human_escalation',
      operationalStatus: 'waiting_human',
      version: 3,
    },
    7 * 60,
  );
  const access = mkCase({ reference: 'ARB-1045', category: 'access_checkin', priority: 'urgent' }, 12);
  const cleaning = mkCase(
    {
      reference: 'ARB-1046',
      category: 'cleaning',
      priority: 'medium',
      triageMode: 'autonomous',
      operationalStatus: 'verifying',
      commercialStatus: 'not_eligible',
      version: 7,
    },
    3 * 3600,
  );
  const payment = mkCase(
    {
      reference: 'ARB-1047',
      category: 'payments',
      priority: 'low',
      triageMode: 'auditor_approval',
      operationalStatus: 'reviewing',
      controlMode: 'human',
      version: 5,
    },
    40 * 60,
  );
  const booking = mkCase(
    {
      reference: 'ARB-1040',
      category: 'booking_schedule',
      priority: 'low',
      operationalStatus: 'resolved',
      triageMode: 'autonomous',
      version: 9,
      resolvedAt: iso(600),
    },
    6 * 3600,
  );

  const review = ApprovalRequest.parse({
    id: id(),
    organizationId: ORG,
    caseId: hotWater.id,
    taskId: null,
    runId: id(),
    requestedByAgent: 'compensation',
    action: 'issue_coupon',
    params: {
      amount: { amountMinor: 2500, currency: 'EUR' },
      reservationRef: 'rsv-0a1b2c3d4e5f',
      expiresInDays: 90,
    },
    summary: 'Goodwill coupon for 18 hours without hot water while the plumber visit is pending.',
    proposalHash: 'sha256:9f2c1e0b7a6d5c4b3a291807f6e5d4c3',
    proposalVersion: 2,
    policyId: 'demo_compensation_policy',
    policyVersion: 1,
    evidenceIds: [id(), id()],
    verifierResult: {
      passed: true,
      reasons: [
        'Outage longer than 12 h is recorded by the guest statement',
        'Amount within the policy cap for 1 night',
      ],
    },
    status: 'pending',
    createdAt: iso(90),
    decidedAt: null,
  });

  const mkSeen = (c: z.infer<typeof Case>, seenVersion = c.version) =>
    CaseSeenMarker.parse({
      caseId: c.id,
      auditorUserId: AUDITOR_ID,
      seenCaseVersion: seenVersion,
      seenEventSeq: 12,
      seenAt: iso(60),
    });

  const card = (
    c: z.infer<typeof Case>,
    extra: Partial<z.input<typeof CaseCard>> &
      Pick<z.input<typeof CaseCard>, 'guestName' | 'unitName'> & {
        handledAt?: string | null;
        handlingClass?: HandlingClass | null;
        firstReplyAt?: string | null;
        firstReplyByTemplate?: boolean | null;
        nextFollowUpAt?: string | null;
      },
  ) => {
    const {
      handledAt = null,
      handlingClass = null,
      firstReplyAt,
      firstReplyByTemplate = false,
      nextFollowUpAt = null,
      ...cardFields
    } = extra;
    const triage = cardFields.triage ?? null;
    const resolvedFirstReply =
      firstReplyAt !== undefined
        ? firstReplyAt
        : triage
          ? new Date(Date.parse(c.createdAt) + Math.min(28_000, triage.latencyMs + 18_000)).toISOString()
          : null;
    const sla = computeCaseSla({
      startedAt: c.createdAt,
      triagedAt: triage ? triage.decidedAt : null,
      firstReplyAt: resolvedFirstReply,
      firstReplyByTemplate,
      handledAt,
      handlingClass,
      nextFollowUpAt,
      now: serverTime,
    });
    return CaseCard.parse({
      case: c,
      column: toKanbanColumn(c.operationalStatus),
      triage,
      openTasks: [],
      pendingReviewIds: [],
      slaDueAt: computeSlaDueAt(sla),
      sla,
      seen: cardFields.seen !== undefined ? cardFields.seen : mkSeen(c),
      ...cardFields,
    });
  };

  const cards = [
    card(hotWater, {
      guestName: 'Mara Lindqvist',
      unitName: 'Balcony 21',
      triage: mkTriage(hotWater, { decision: 'auditor_approval', decidedBy: 'rules', latencyMs: 4200, confidence: 0.94 }),
      openTasks: [
        mkTask(hotWater, {
          title: 'Book a plumber for the boiler',
          kind: 'operational',
          assignedAgent: 'operations',
          status: 'waiting',
          waitingReason: 'Plumber has not accepted yet',
        }),
        mkTask(hotWater, { title: 'Assess goodwill coupon', kind: 'commercial', assignedAgent: 'compensation' }),
      ],
      pendingReviewIds: [review.id],
    }),
    card(wifi, {
      guestName: 'Jonas Weber',
      unitName: 'Kanalblick 4',
      triage: mkTriage(wifi, { decision: 'autonomous', decidedBy: 'model', latencyMs: 11_800, confidence: 0.81 }),
      openTasks: [
        mkTask(wifi, { title: 'Router reset by provider', kind: 'operational', assignedAgent: 'operations', status: 'waiting' }),
      ],
      handledAt: new Date(Date.parse(wifi.createdAt) + 195_000).toISOString(),
      handlingClass: 'B_handled_fix_pending',
      nextFollowUpAt: new Date(nowMs + 45 * 60 * 1000).toISOString(),
      // Changed since the auditor last looked (version 4 > seenCaseVersion 3).
      seen: mkSeen(wifi, wifi.version - 1),
    }),
    card(noise, {
      guestName: 'Giulia Rossi',
      unitName: 'Lindenhof 2',
      triage: mkTriage(noise, {
        decision: 'human_escalation',
        decidedBy: 'timeout_failsafe',
        latencyMs: 60_000,
        deadlineMissed: true,
        decisionBudgetMissed: true,
        confidence: 0,
      }),
      firstReplyByTemplate: true,
      handledAt: new Date(Date.parse(noise.createdAt) + 75_000).toISOString(),
      handlingClass: 'C_needs_person',
    }),
    card(access, { guestName: 'Amélie Laurent', unitName: 'Atelier 7', firstReplyAt: null }),
    card(cleaning, {
      guestName: 'Sofia García',
      unitName: 'Hofgarten 12',
      triage: mkTriage(cleaning, { decision: 'autonomous', decidedBy: 'rules', latencyMs: 2100 }),
      openTasks: [
        mkTask(cleaning, { title: 'Check cleaning report photos', kind: 'verification', assignedAgent: 'verifier' }),
      ],
      handledAt: new Date(Date.parse(cleaning.createdAt) + 180_000).toISOString(),
      handlingClass: 'B_handled_fix_pending',
    }),
    card(payment, {
      guestName: 'Henrik Olsen',
      unitName: 'Spreeufer 3',
      triage: mkTriage(payment, { decision: 'auditor_approval', decidedBy: 'rules', latencyMs: 3600 }),
      handledAt: new Date(Date.parse(payment.createdAt) + 110_000).toISOString(),
      handlingClass: 'C_needs_person',
    }),
    card(booking, {
      guestName: 'Lena Fischer',
      unitName: 'Balcony 9',
      triage: mkTriage(booking, { decision: 'autonomous', decidedBy: 'rules', latencyMs: 1900 }),
      handledAt: new Date(Date.parse(booking.createdAt) + 95_000).toISOString(),
      handlingClass: 'A_closed',
    }),
  ];

  const agentSpecs: Record<
    AgentId,
    { status: z.input<typeof AgentCard>['status']; currentCaseId: string | null; currentAction: string | null }
  > = {
    triage: {
      status: 'working',
      currentCaseId: access.id,
      currentAction: 'Classifying the door code intake within 20s budget',
    },
    concierge: {
      status: 'working',
      currentCaseId: access.id,
      currentAction: 'Drafting the first reply with door code checks',
    },
    operations: {
      status: 'waiting',
      currentCaseId: hotWater.id,
      currentAction: 'Waiting on the plumber to accept the job',
    },
    stays: {
      status: 'idle',
      currentCaseId: null,
      currentAction: null,
    },
    compensation: {
      status: 'awaiting_review',
      currentCaseId: hotWater.id,
      currentAction: 'Coupon proposal sent for your decision',
    },
    verifier: {
      status: 'working',
      currentCaseId: cleaning.id,
      currentAction: 'Checking the cleaning report against the checklist',
    },
    sentinel: {
      status: 'idle',
      currentCaseId: null,
      currentAction: 'Monitoring follow-up timers and building signals',
    },
  };

  const agents = AGENT_IDS.map((agentId) => {
    const spec = agentSpecs[agentId];
    return AgentCard.parse({
      agentId,
      status: spec.status,
      currentCaseId: spec.currentCaseId,
      currentTaskId: null,
      currentAction: spec.currentAction,
      targetRef: spec.currentCaseId ? `case:${spec.currentCaseId}` : null,
      updatedAt: iso(20),
    });
  });

  const ev = (
    seq: number,
    caseObj: z.infer<typeof Case>,
    e: Partial<z.input<typeof ActionEvent>> & Pick<z.input<typeof ActionEvent>, 'type'>,
    secondsAgo: number,
  ) =>
    ActionEvent.parse({
      id: id(),
      seq,
      organizationId: ORG,
      conversationId: caseObj.conversationId,
      caseId: caseObj.id,
      taskId: null,
      runId: null,
      parentRunId: null,
      actor: { type: 'system', component: 'triage' },
      targetRef: `case:${caseObj.reference}`,
      tool: null,
      status: 'ok',
      publicSummary: null,
      payload: {},
      caseVersion: 1,
      createdAt: iso(secondsAgo),
      ...e,
    });
  const agent = (agentId: AgentId) => ({ type: 'agent', agentId, runId: id() }) as const;

  const hotWaterEvents = [
    ev(1, hotWater, { type: 'case.created', actor: { type: 'user', userId: id(), role: 'guest' } }, 160),
    ev(2, hotWater, { type: 'case.triaged', actor: agent('triage') }, 156),
    ev(3, hotWater, { type: 'case.first_reply_sent', actor: agent('concierge'), caseVersion: 2 }, 138),
    ev(4, hotWater, { type: 'service.requested', actor: agent('operations'), tool: 'request_service', status: 'waiting', caseVersion: 3 }, 120),
    ev(5, hotWater, { type: 'compensation.proposed', actor: agent('compensation'), tool: 'propose_compensation', caseVersion: 5 }, 95),
    ev(6, hotWater, { type: 'approval.requested', actor: agent('compensation'), tool: 'request_approval', status: 'pending', caseVersion: 6 }, 90),
  ];
  const otherEvents = [
    ev(7, noise, { type: 'case.triaged', status: 'waiting' }, 6 * 60),
    ev(8, noise, { type: 'human.escalated', caseVersion: 3 }, 6 * 60 - 1),
    ev(9, wifi, { type: 'case.status_changed', actor: agent('operations'), tool: 'update_case_status', caseVersion: 4 }, 3 * 60),
    ev(10, cleaning, { type: 'evidence.recorded', actor: { type: 'provider', provider: 'CleanCrew', simulated: true }, caseVersion: 7 }, 2 * 60),
    ev(11, payment, { type: 'conversation.takeover_started', actor: { type: 'user', userId: AUDITOR_ID, role: 'auditor' }, caseVersion: 5 }, 90),
    ev(12, access, { type: 'case.created', actor: { type: 'user', userId: id(), role: 'guest' } }, 12),
  ];
  const events = [...hotWaterEvents, ...otherEvents];

  const board = AuditBoardResponse.parse({
    agents,
    cases: cards,
    pendingReviews: [review],
    lastEventSeq: 12,
    queues: [],
    serverTime,
  });

  const msg = (
    c: z.infer<typeof Case>,
    seq: number,
    m: Partial<z.input<typeof Message>> & Pick<z.input<typeof Message>, 'authorType' | 'body'>,
    secondsAgo: number,
  ) =>
    Message.parse({
      id: id(),
      organizationId: ORG,
      conversationId: c.conversationId,
      caseId: c.id,
      agentId: null,
      authorUserId: null,
      channel: 'chat',
      visibility: 'public',
      clientMessageId: null,
      deliveryStatus: 'sent',
      seq,
      createdAt: iso(secondsAgo),
      ...m,
    });

  const mkControl = (c: z.infer<typeof Case>) =>
    ConversationControl.parse({
      conversationId: c.conversationId,
      organizationId: ORG,
      mode: c.controlMode,
      ownerUserId: c.controlMode === 'human' ? AUDITOR_ID : null,
      controlVersion: 1,
      leaseExpiresAt: null,
      handbackSummary: null,
      updatedAt: c.updatedAt,
    });

  const hotWaterCase = AuditCaseResponse.parse({
    card: cards[0],
    events: hotWaterEvents,
    reviews: [review],
    messages: [
      msg(hotWater, 1, { authorType: 'guest', body: 'There has been no hot water since last night. The boiler shows error E9.' }, 160),
      msg(
        hotWater,
        2,
        {
          authorType: 'agent',
          agentId: 'concierge',
          body: 'Thank you, Mara. I have asked a plumber; I will tell you as soon as someone confirms a time.',
        },
        138,
      ),
      msg(
        hotWater,
        3,
        { authorType: 'agent', agentId: 'operations', visibility: 'internal', body: 'Job sent to HeizTech Berlin. No acceptance yet.' },
        120,
      ),
    ],
    control: mkControl(hotWater),
    serviceRequests: [],
    compensations: [],
    refunds: [],
  });

  const paymentCase = AuditCaseResponse.parse({
    card: cards[5],
    events: otherEvents.filter((e) => e.caseId === payment.id),
    reviews: [],
    messages: [
      msg(payment, 1, { authorType: 'guest', body: 'I was charged twice for the city tax.' }, 40 * 60),
      msg(
        payment,
        2,
        { authorType: 'auditor', authorUserId: AUDITOR_ID, body: 'Hi Henrik, this is Sam from Arbio. I am checking both charges now.' },
        60,
      ),
    ],
    control: mkControl(payment),
    serviceRequests: [],
    compensations: [],
    refunds: [],
  });

  return { board, events, hotWaterCase, paymentCase, ids: { hotWater: hotWater.id, payment: payment.id } };
}
