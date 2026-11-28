/**
 * E2E-only scenario for the auditor console screenshots. Every object is parsed with the
 * @arbio/contracts zod schemas, so the scenario is always contract-valid. Served to the browser
 * through page.route() on VITE_API_URL; it is never bundled into the app.
 */
import {
  ActionEvent,
  AgentCard,
  ApprovalRequest,
  AuditBoardResponse,
  AuditCaseResponse,
  Case,
  CaseCard,
  Message,
  Task,
  TriageDecision,
  toKanbanColumn,
} from '@arbio/contracts';
import type { z } from 'zod';

export const ORG = '22222222-2222-4222-8222-222222222222';
export const AUDITOR_ID = '33333333-3333-4333-8333-333333333333';

let n = 0;
const id = () => `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, '0')}`;

export function buildScenario(nowMs: number) {
  const iso = (secondsAgo: number) => new Date(nowMs - secondsAgo * 1000).toISOString();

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
      deadlineMissed: false,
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
    50 * 60,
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
  const access = mkCase({ reference: 'ARB-1045', category: 'access_checkin', priority: 'urgent' }, 22);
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
    createdAt: iso(4 * 60),
    decidedAt: null,
  });

  const card = (
    c: z.infer<typeof Case>,
    extra: Partial<z.input<typeof CaseCard>> & Pick<z.input<typeof CaseCard>, 'guestName' | 'unitName'>,
  ) =>
    CaseCard.parse({
      case: c,
      column: toKanbanColumn(c.operationalStatus),
      triage: null,
      openTasks: [],
      pendingReviewIds: [],
      ...extra,
    });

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
    }),
    card(noise, {
      guestName: 'Giulia Rossi',
      unitName: 'Lindenhof 2',
      triage: mkTriage(noise, {
        decision: 'human_escalation',
        decidedBy: 'timeout_failsafe',
        latencyMs: 60_000,
        confidence: 0,
      }),
    }),
    card(access, { guestName: 'Amélie Laurent', unitName: 'Atelier 7' }),
    card(cleaning, {
      guestName: 'Sofia García',
      unitName: 'Hofgarten 12',
      triage: mkTriage(cleaning, { decision: 'autonomous', decidedBy: 'rules', latencyMs: 2100 }),
      openTasks: [
        mkTask(cleaning, { title: 'Check cleaning report photos', kind: 'verification', assignedAgent: 'verifier' }),
      ],
    }),
    card(payment, {
      guestName: 'Henrik Olsen',
      unitName: 'Spreeufer 3',
      triage: mkTriage(payment, { decision: 'auditor_approval', decidedBy: 'rules', latencyMs: 3600 }),
    }),
    card(booking, {
      guestName: 'Lena Fischer',
      unitName: 'Balcony 9',
      triage: mkTriage(booking, { decision: 'autonomous', decidedBy: 'rules', latencyMs: 1900 }),
    }),
  ];

  const agents = [
    { agentId: 'concierge', status: 'working', currentCaseId: access.id, currentAction: 'Collecting the door code issue details' },
    { agentId: 'operations', status: 'waiting', currentCaseId: hotWater.id, currentAction: 'Waiting on the plumber to accept the job' },
    { agentId: 'compensation', status: 'awaiting_review', currentCaseId: hotWater.id, currentAction: 'Coupon proposal sent for your decision' },
    { agentId: 'verifier', status: 'working', currentCaseId: cleaning.id, currentAction: 'Checking the cleaning report against the checklist' },
  ].map((a) => AgentCard.parse({ currentTaskId: null, targetRef: `case:${a.currentCaseId}`, updatedAt: iso(30), ...a }));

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
  const agent = (agentId: 'concierge' | 'operations' | 'compensation' | 'verifier') =>
    ({ type: 'agent', agentId, runId: id() }) as const;

  const hotWaterEvents = [
    ev(1, hotWater, { type: 'case.created', actor: { type: 'user', userId: id(), role: 'guest' } }, 50 * 60),
    ev(2, hotWater, { type: 'case.triaged' }, 50 * 60 - 4),
    ev(3, hotWater, { type: 'task.delegated', actor: agent('concierge'), tool: 'delegate_task', caseVersion: 2 }, 49 * 60),
    ev(4, hotWater, { type: 'service.requested', actor: agent('operations'), tool: 'request_service', status: 'waiting', caseVersion: 3 }, 45 * 60),
    ev(5, hotWater, { type: 'compensation.proposed', actor: agent('compensation'), tool: 'propose_compensation', caseVersion: 5 }, 6 * 60),
    ev(6, hotWater, { type: 'approval.requested', actor: agent('compensation'), tool: 'request_approval', status: 'pending', caseVersion: 6 }, 4 * 60),
  ];
  const otherEvents = [
    ev(7, noise, { type: 'case.triaged', status: 'waiting' }, 6 * 60),
    ev(8, noise, { type: 'human.escalated', caseVersion: 3 }, 6 * 60 - 1),
    ev(9, wifi, { type: 'case.status_changed', actor: agent('operations'), tool: 'update_case_status', caseVersion: 4 }, 3 * 60),
    ev(10, cleaning, { type: 'evidence.recorded', actor: { type: 'provider', provider: 'CleanCrew', simulated: true }, caseVersion: 7 }, 2 * 60),
    ev(11, payment, { type: 'conversation.takeover_started', actor: { type: 'user', userId: AUDITOR_ID, role: 'auditor' }, caseVersion: 5 }, 90),
    ev(12, access, { type: 'case.created', actor: { type: 'user', userId: id(), role: 'guest' } }, 22),
  ];
  const events = [...hotWaterEvents, ...otherEvents];

  const board = AuditBoardResponse.parse({ agents, cases: cards, pendingReviews: [review], lastEventSeq: 12 });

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

  const hotWaterCase = AuditCaseResponse.parse({
    card: cards[0],
    events: hotWaterEvents,
    reviews: [review],
    messages: [
      msg(hotWater, 1, { authorType: 'guest', body: 'There has been no hot water since last night. The boiler shows error E9.' }, 50 * 60),
      msg(
        hotWater,
        2,
        {
          authorType: 'agent',
          agentId: 'concierge',
          body: 'Thank you, Mara. I have asked a plumber; I will tell you as soon as someone confirms a time.',
        },
        49 * 60,
      ),
      msg(
        hotWater,
        3,
        { authorType: 'agent', agentId: 'operations', visibility: 'internal', body: 'Job sent to HeizTech Berlin. No acceptance yet.' },
        45 * 60,
      ),
    ],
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
  });

  /** Seen baseline: everything seen except ARB-1043, which changed since the auditor looked. */
  const seen = {
    initialized: true,
    cases: Object.fromEntries(
      cards.map((c) => [
        c.case.id,
        c.case.id === wifi.id
          ? { v: c.case.version - 1, op: 'in_progress', com: c.case.commercialStatus }
          : { v: c.case.version, op: c.case.operationalStatus, com: c.case.commercialStatus },
      ]),
    ),
  };

  return { board, events, hotWaterCase, paymentCase, seen, ids: { hotWater: hotWater.id, payment: payment.id } };
}
