import { describe, expect, it } from 'vitest';
import {
  AGENT_IDS,
  AGENT_REGISTRY,
  AGENT_RUN_LIMITS,
  AGENT_TOOL_PERMISSIONS,
  AGENTS,
  API_ERROR_CODES,
  API_ROUTES,
  AuditBoardResponse,
  AuditCaseResponse,
  CaseHandledPayload,
  DeadlineMissedPayload,
  EVENT_PAYLOADS,
  EVENT_TYPES,
  FIRST_REPLY_DEADLINE_MS,
  FIRST_REPLY_TEMPLATE_AT_MS,
  FirstReplySentPayload,
  FirstReplyTemplates,
  GuestUpdatesResponse,
  HANDLING_DEADLINE_MS,
  HANDLING_WATCHDOG_AT_MS,
  IngestSignalInput,
  MAX_RUN_ATTEMPTS,
  MINIMAL_SENTINEL_DETECTORS,
  OtpVerifyBody,
  Playbook,
  PublicUpdate,
  READ_ONLY_TOOLS,
  RECOMMENDED_ONLY_TOOLS,
  RUN_LIMITS,
  SIGNAL_SOURCES,
  SLA_PHASES,
  SYSTEM_TOOLS,
  Signal,
  TOOL_NAMES,
  TOOL_SCHEMAS,
  TRIAGE_DEADLINE_MS,
  TRIAGE_DECISION_BUDGET_MS,
  TRIAGE_MODEL_MAX_ATTEMPTS,
  TRIAGE_MODEL_TIMEOUT_MS,
  TRIAGE_TRIGGERS,
  TriageDecision,
  TriageModelOutput,
  TriageRules,
  agentMayUse,
  classifyHandling,
  computeCaseSla,
  decideTriage,
  escalateOnly,
  guestCaseTopic,
  guestIsWaiting,
  matchesAgentRegistry,
  parseEventPayload,
  pickFirstReplyTemplate,
  requiresRetriage,
  retryAllowed,
  slaDueAt,
  toPublicCase,
  toPublicUpdate,
  type ActionEvent,
  type AgentId,
  type InternalCaseView,
  type ToolName,
  type TriageInput,
} from './index.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const t0 = '2026-11-28T10:00:00+01:00';
const at = (ms: number) => new Date(new Date(t0).getTime() + ms).toISOString();

describe('agent registry (roster derived from the data)', () => {
  it('is the roster of seven, in pipeline order, with unique 3-letter codes and colour tokens', () => {
    expect(AGENT_IDS).toEqual(['triage', 'concierge', 'operations', 'stays', 'compensation', 'verifier', 'sentinel']);
    expect(AGENT_REGISTRY.map((a) => a.id)).toEqual([...AGENT_IDS]);
    expect(AGENT_REGISTRY.map((a) => a.code)).toEqual(['TRI', 'CON', 'OPS', 'STA', 'CMP', 'VER', 'SEN']);
    for (const a of AGENT_REGISTRY) {
      expect(a.colorToken).toBe(`agent-${a.id}`);
      expect(a.labelKey).toBe(`agents.${a.id}.name`);
      expect(a.nameKey).toBe(a.labelKey);
      expect(AGENTS[a.id]).toBe(a);
    }
  });

  it('only Sentinel runs in the background; Triage and Compensation use the fast model', () => {
    expect(AGENT_REGISTRY.filter((a) => a.execution === 'background').map((a) => a.id)).toEqual(['sentinel']);
    expect(AGENT_REGISTRY.filter((a) => a.modelClass === 'fast').map((a) => a.id)).toEqual(['triage', 'compensation']);
    expect(AGENTS.sentinel.modelClass).toBe('strong');
  });

  it('matchesAgentRegistry rejects missing, extra, duplicated or reordered agents', () => {
    expect(matchesAgentRegistry([...AGENT_IDS])).toBe(true);
    expect(matchesAgentRegistry(AGENT_IDS.slice(0, 4))).toBe(false);
    expect(matchesAgentRegistry([...AGENT_IDS, 'triage'])).toBe(false);
    expect(matchesAgentRegistry([...AGENT_IDS].reverse())).toBe(false);
    expect(matchesAgentRegistry(['concierge', 'operations', 'compensation', 'verifier'])).toBe(false);
  });

  it('every agent has a permission list and run limits', () => {
    expect(Object.keys(AGENT_TOOL_PERMISSIONS).sort()).toEqual([...AGENT_IDS].sort());
    expect(Object.keys(AGENT_RUN_LIMITS).sort()).toEqual([...AGENT_IDS].sort());
  });
});

describe('tool permissions for the new agents', () => {
  const may = (agent: AgentId, tool: ToolName) => agentMayUse(agent, tool);
  const who = (tool: ToolName) => AGENT_IDS.filter((a) => may(a, tool));

  it('Concierge stays the only guest voice and the only one that resolves or escalates', () => {
    expect(who('publish_customer_update')).toEqual(['concierge']);
    expect(who('resolve_case')).toEqual(['concierge']);
    expect(who('escalate_to_human')).toEqual(['concierge']);
    expect(AGENT_IDS.filter((a) => AGENTS[a].speaksToGuest)).toEqual(['concierge']);
  });

  it('Triage and Sentinel never dispatch services, touch money or delegate', () => {
    const forbidden: ToolName[] = [
      'request_service',
      'propose_compensation',
      'issue_coupon',
      'request_refund',
      'delegate_task',
      'hold_unit',
      'set_access_window',
      'update_job',
      'create_payment_link',
      'verify_result',
    ];
    for (const agent of ['triage', 'sentinel'] as const) {
      for (const tool of forbidden) expect(may(agent, tool), `${agent} → ${tool}`).toBe(false);
    }
  });

  it('only Compensation issues money; only Verifier verifies; only Sentinel ingests signals', () => {
    expect(who('issue_coupon')).toEqual(['compensation']);
    expect(who('request_refund')).toEqual(['compensation']);
    expect(who('propose_compensation')).toEqual(['compensation']);
    expect(who('verify_result')).toEqual(['verifier']);
    expect(who('ingest_signal')).toEqual(['sentinel']);
    expect(who('link_signal_to_case')).toEqual(['triage']);
  });

  it('Stays owns calendar changes; Operations has the read tools of the minimal variant', () => {
    expect(who('propose_stay_change')).toEqual(['stays']);
    expect(who('hold_unit')).toEqual(['stays']);
    for (const tool of ['check_availability', 'get_turnover_window', 'get_device_status', 'get_unit_status'] as const) {
      expect(may('operations', tool)).toBe(true);
      expect(may('stays', tool)).toBe(true);
    }
  });

  it('no agent may call a system tool; every tool has schemas; read-only tools exist', () => {
    for (const a of AGENT_IDS) for (const t of SYSTEM_TOOLS) expect(may(a, t), `${a} → ${t}`).toBe(false);
    expect(Object.keys(TOOL_SCHEMAS).sort()).toEqual([...TOOL_NAMES].sort());
    for (const t of [...READ_ONLY_TOOLS, ...RECOMMENDED_ONLY_TOOLS]) expect(TOOL_NAMES).toContain(t);
    for (const t of ['check_availability', 'get_turnover_window', 'get_device_status', 'set_followup_timer'] as const) {
      expect(TOOL_NAMES).toContain(t);
      expect(RECOMMENDED_ONLY_TOOLS as readonly string[]).not.toContain(t);
    }
  });

  it('permissions only reference known tools, without duplicates', () => {
    for (const a of AGENT_IDS) {
      const list = AGENT_TOOL_PERMISSIONS[a];
      expect(new Set(list).size, a).toBe(list.length);
      for (const t of list) expect(TOOL_NAMES).toContain(t);
    }
  });
});

describe('SLA constants and run limits', () => {
  it('has the owner budgets and keeps TRIAGE_DEADLINE_MS as the 60 s alias', () => {
    expect(TRIAGE_DECISION_BUDGET_MS).toBe(20_000);
    expect(FIRST_REPLY_TEMPLATE_AT_MS).toBe(45_000);
    expect(FIRST_REPLY_DEADLINE_MS).toBe(60_000);
    expect(HANDLING_DEADLINE_MS).toBe(300_000);
    expect(TRIAGE_DEADLINE_MS).toBe(FIRST_REPLY_DEADLINE_MS);
    expect(TRIAGE_DECISION_BUDGET_MS).toBeLessThan(FIRST_REPLY_TEMPLATE_AT_MS);
    expect(FIRST_REPLY_TEMPLATE_AT_MS).toBeLessThan(FIRST_REPLY_DEADLINE_MS);
    expect(HANDLING_WATCHDOG_AT_MS).toBeLessThan(HANDLING_DEADLINE_MS);
  });

  it('the triage model call with its retry fits the decision budget', () => {
    expect(TRIAGE_MODEL_TIMEOUT_MS * TRIAGE_MODEL_MAX_ATTEMPTS).toBeLessThanOrEqual(TRIAGE_DECISION_BUDGET_MS);
    expect(AGENT_RUN_LIMITS.triage.branchTimeoutMs).toBe(TRIAGE_DECISION_BUDGET_MS);
    expect(AGENT_RUN_LIMITS.triage.stepTimeoutMs).toBe(TRIAGE_MODEL_TIMEOUT_MS);
  });

  it('one branch can never consume the five minutes', () => {
    const fg = AGENT_IDS.filter((a) => AGENTS[a].execution === 'foreground');
    for (const a of fg) {
      const l = AGENT_RUN_LIMITS[a];
      expect(l.stepTimeoutMs, a).toBeLessThanOrEqual(l.branchTimeoutMs);
      expect(l.branchTimeoutMs, a).toBeLessThanOrEqual(RUN_LIMITS.runTimeoutMs);
      expect(l.maxRetries + 1, a).toBeLessThanOrEqual(MAX_RUN_ATTEMPTS);
      expect(l.maxModelSteps, a).toBeLessThanOrEqual(RUN_LIMITS.maxModelStepsPerRun);
      expect(l.maxToolCalls, a).toBeLessThanOrEqual(RUN_LIMITS.maxToolCallsPerRun);
    }
    // Serial chain: triage → slowest parallel branch → verifier → closing Concierge message.
    const slowestBranch = Math.max(...(['operations', 'stays', 'compensation'] as const).map((a) => AGENT_RUN_LIMITS[a].branchTimeoutMs));
    const chain =
      AGENT_RUN_LIMITS.triage.branchTimeoutMs + slowestBranch + AGENT_RUN_LIMITS.verifier.branchTimeoutMs + AGENT_RUN_LIMITS.concierge.branchTimeoutMs;
    expect(chain).toBeLessThanOrEqual(HANDLING_WATCHDOG_AT_MS);
    // Concierge's first reply lands before the 45 s template.
    expect(TRIAGE_DECISION_BUDGET_MS + AGENT_RUN_LIMITS.concierge.branchTimeoutMs).toBeLessThanOrEqual(FIRST_REPLY_TEMPLATE_AT_MS);
    expect(RUN_LIMITS.leaseMs).toBeGreaterThan(RUN_LIMITS.runTimeoutMs);
  });

  it('retries are bounded by the retry budget, the branch clock and the case watchdog', () => {
    const ok = { agentId: 'operations', attempt: 1, branchElapsedMs: 30_000, caseElapsedMs: 60_000 } as const;
    expect(retryAllowed(ok)).toBe(true);
    expect(retryAllowed({ ...ok, attempt: 2 })).toBe(false);
    expect(retryAllowed({ ...ok, branchElapsedMs: 75_000 })).toBe(false);
    expect(retryAllowed({ ...ok, caseElapsedMs: HANDLING_WATCHDOG_AT_MS })).toBe(false);
    // Background Sentinel is not tied to a case clock but still capped by MAX_RUN_ATTEMPTS.
    expect(retryAllowed({ agentId: 'sentinel', attempt: 2, branchElapsedMs: 10_000, caseElapsedMs: 999_999 })).toBe(true);
    expect(retryAllowed({ agentId: 'sentinel', attempt: 3, branchElapsedMs: 10_000, caseElapsedMs: 0 })).toBe(false);
  });

  it('phases stay inside the five minutes', () => {
    for (const p of SLA_PHASES) {
      expect(p.startMs).toBeLessThan(p.endMs);
      expect(p.endMs).toBeLessThanOrEqual(HANDLING_DEADLINE_MS);
    }
  });

  it('classifies handling: a person needed wins over a pending fix', () => {
    expect(classifyHandling({ needsPerson: false, pendingCount: 0 })).toBe('A_closed');
    expect(classifyHandling({ needsPerson: false, pendingCount: 2 })).toBe('B_handled_fix_pending');
    expect(classifyHandling({ needsPerson: true, pendingCount: 0 })).toBe('C_needs_person');
    expect(classifyHandling({ needsPerson: true, pendingCount: 3 })).toBe('C_needs_person');
  });

  it('computes the case clock and the single due time server-side', () => {
    const base = { startedAt: t0, triagedAt: null, firstReplyAt: null, handledAt: null, handlingClass: null };
    const fresh = computeCaseSla({ ...base, now: at(5_000) });
    expect(fresh.state).toBe('awaiting_triage');
    expect(new Date(fresh.firstReplyDueAt).getTime()).toBe(new Date(t0).getTime() + 60_000);
    expect(slaDueAt(fresh)).toBe(fresh.firstReplyDueAt);

    expect(computeCaseSla({ ...base, triagedAt: at(3_000), now: at(30_000) }).state).toBe('awaiting_first_reply');
    expect(computeCaseSla({ ...base, triagedAt: at(3_000), now: at(61_000) }).state).toBe('first_reply_missed');

    const replied = computeCaseSla({ ...base, triagedAt: at(3_000), firstReplyAt: at(40_000), now: at(100_000) });
    expect(replied.state).toBe('handling');
    expect(slaDueAt(replied)).toBe(replied.handlingDueAt);
    expect(computeCaseSla({ ...base, triagedAt: at(3_000), firstReplyAt: at(40_000), now: at(301_000) }).state).toBe('handling_missed');

    const handled = computeCaseSla({
      ...base,
      triagedAt: at(3_000),
      firstReplyAt: at(40_000),
      handledAt: at(120_000),
      handlingClass: 'B_handled_fix_pending',
      nextFollowUpAt: at(1_800_000),
      now: at(400_000),
    });
    expect(handled.state).toBe('handled');
    expect(slaDueAt(handled)).toBe(at(1_800_000));
    expect(slaDueAt({ ...handled, nextFollowUpAt: null })).toBeNull();
  });
});

describe('SLA events', () => {
  it('the catalog has the three owner events and they are typed', () => {
    for (const t of ['case.first_reply_sent', 'case.handled', 'case.handling_deadline_missed', 'signal.received', 'case.signal_linked'] as const) {
      expect(EVENT_TYPES).toContain(t);
      expect(EVENT_PAYLOADS[t]).toBeDefined();
    }
    expect(new Set(EVENT_TYPES).size).toBe(EVENT_TYPES.length);
  });

  it('case.first_reply_sent records who answered and the latency', () => {
    const ok = { messageId: uuid(1), triageId: uuid(2), mode: 'autonomous', kind: 'template', language: 'de', latencyMs: 45_100, withinDeadline: true };
    expect(FirstReplySentPayload.safeParse(ok).success).toBe(true);
    expect(FirstReplySentPayload.safeParse({ ...ok, kind: 'guess' }).success).toBe(false);
  });

  const followUp = { timerId: uuid(3), kind: 'guest_update', dueAt: at(1_800_000), owner: { type: 'agent', agentId: 'concierge' } };
  const pending = [{ what: 'Technician visit', kind: 'service', targetRef: `service_request:${uuid(4)}`, waitingOn: { type: 'provider', ref: 'ppl-kowalczyk' } }];
  const handled = {
    handlingClass: 'B_handled_fix_pending',
    latencyMs: 140_000,
    withinDeadline: true,
    pending,
    followUp,
    humanTaskId: null,
    verificationEvidenceId: uuid(5),
    guestInformedMessageId: uuid(6),
  };

  it('case.handled class B needs what is pending, on whom, and a follow-up timer', () => {
    expect(CaseHandledPayload.safeParse(handled).success).toBe(true);
    expect(CaseHandledPayload.safeParse({ ...handled, followUp: null }).success).toBe(false);
    expect(CaseHandledPayload.safeParse({ ...handled, pending: [] }).success).toBe(false);
    expect(() => parseEventPayload('case.handled', { ...handled, pending: [] })).toThrow();
  });

  it('case.handled class A has nothing pending; class C needs the human task', () => {
    const a = { ...handled, handlingClass: 'A_closed', pending: [], followUp: null };
    expect(CaseHandledPayload.safeParse(a).success).toBe(true);
    expect(CaseHandledPayload.safeParse({ ...a, pending }).success).toBe(false);
    const c = {
      ...handled,
      handlingClass: 'C_needs_person',
      followUp: null,
      verificationEvidenceId: null,
      pending: [{ what: 'Approve weekend surcharge', kind: 'decision', targetRef: null, waitingOn: { type: 'queue', queue: 'pm_on_call_berlin' } }],
    };
    expect(CaseHandledPayload.safeParse(c).success).toBe(false);
    expect(CaseHandledPayload.safeParse({ ...c, humanTaskId: uuid(7) }).success).toBe(true);
  });

  it('a missed handling deadline always names a reason and the auditor task', () => {
    const miss = {
      deadline: 'handling',
      elapsedMs: 300_000,
      reason: 'branch_timeout',
      failedAgent: 'stays',
      failedRunId: uuid(8),
      failedStepId: 'find_relocation',
      humanTaskId: uuid(9),
      guestInformedMessageId: null,
    };
    expect(DeadlineMissedPayload.safeParse(miss).success).toBe(true);
    expect(DeadlineMissedPayload.safeParse({ ...miss, humanTaskId: null }).success).toBe(false);
    expect(DeadlineMissedPayload.safeParse({ ...miss, reason: 'because' }).success).toBe(false);
    expect(() => parseEventPayload('case.handling_deadline_missed', { ...miss, reason: undefined })).toThrow();
  });
});

describe('signals beyond the guest form', () => {
  it('has the eight sources and knows when a guest is waiting', () => {
    expect(SIGNAL_SOURCES).toEqual(['guest_form', 'guest_message', 'channel_message', 'email', 'device', 'calendar', 'partner', 'system_timer']);
    expect(SIGNAL_SOURCES.filter(guestIsWaiting)).toEqual(['guest_form', 'guest_message', 'channel_message']);
    for (const t of ['followup_message', 'email_received', 'device_event', 'calendar_event', 'partner_update', 'system_timer'] as const) {
      expect(TRIAGE_TRIGGERS).toContain(t);
    }
    expect(TRIAGE_TRIGGERS.slice(0, 2)).toEqual(['intake_submitted', 'first_message']);
  });

  it('a Sentinel device signal parses and may have no reservation', () => {
    const sig = {
      id: uuid(1),
      organizationId: uuid(2),
      source: 'device',
      channel: null,
      dedupeKey: 'battery:sml-a8eb8ee4c426:2026-11-28',
      externalRef: 'sml-a8eb8ee4c426',
      text: null,
      language: null,
      payload: { batteryPercent: 9 },
      reservationId: null,
      unitExternalRef: 'unt-04d1cfc2733a',
      buildingExternalRef: null,
      conversationId: null,
      messageId: null,
      caseId: null,
      status: 'received',
      producedByAgent: 'sentinel',
      detector: 'lock_battery_low_before_arrival',
      occurredAt: null,
      receivedAt: t0,
      createdAt: t0,
    };
    expect(Signal.safeParse(sig).success).toBe(true);
    expect(Signal.safeParse({ ...sig, source: 'fax' }).success).toBe(false);
    expect(MINIMAL_SENTINEL_DETECTORS).toContain('lock_battery_low_before_arrival');
    expect(
      IngestSignalInput.safeParse({
        source: 'email',
        channel: 'email',
        dedupeKey: 'email:9acba215',
        externalRef: '9acba215',
        text: 'Heizungsarbeiten im Vorderhaus 8–16 Uhr',
        payload: {},
        reservationId: null,
        unitExternalRef: null,
        buildingExternalRef: 'bld-000000000001',
        detector: 'unread_notice_affects_stay',
        occurredAt: null,
      }).success,
    ).toBe(true);
  });

  it('only new facts and aggravations re-triage; a re-triage never lowers the mode', () => {
    expect(requiresRetriage('new_fact')).toBe(true);
    expect(requiresRetriage('aggravation')).toBe(true);
    expect(requiresRetriage('status_question')).toBe(false);
    expect(requiresRetriage('confirmation')).toBe(false);
    expect(escalateOnly('auditor_approval', 'autonomous')).toBe('auditor_approval');
    expect(escalateOnly('autonomous', 'human_escalation')).toBe('human_escalation');
    expect(escalateOnly(null, 'autonomous')).toBe('autonomous');
  });

  it('a re-triage decision carries its sequence and signal; v1 decisions still parse', () => {
    const v1 = {
      id: uuid(10),
      organizationId: uuid(2),
      caseId: uuid(11),
      trigger: 'intake_submitted',
      decision: 'autonomous',
      reason: 'rule',
      caseType: 'wifi_outage',
      matchedRuleIds: ['T5'],
      confidence: 0.9,
      decidedBy: 'rules',
      startedAt: t0,
      decidedAt: t0,
      latencyMs: 40,
      deadlineMissed: false,
      caseVersion: 1,
    };
    expect(TriageDecision.safeParse(v1).success).toBe(true);
    expect(
      TriageDecision.safeParse({
        ...v1,
        trigger: 'followup_message',
        sequence: 2,
        supersedesTriageId: uuid(10),
        signalId: uuid(12),
        labelSource: 'model',
        category: 'wifi',
        subcategory: null,
        language: 'de',
        expectedHandlingClass: 'B_handled_fix_pending',
        decisionBudgetMissed: false,
      }).success,
    ).toBe(true);
  });
});

describe('free-text triage: the model labels, the rules decide', () => {
  const rules = TriageRules.parse({
    version: 1,
    minRuleConfidence: 0.6,
    rules: [
      { id: 'safety', priority: 0, when: { anyKeywords: ['police', 'fire'] }, decision: 'human_escalation', caseType: null, confidence: 0.95, reason: 'Safety' },
      { id: 'wifi', priority: 10, when: { categories: ['wifi'] }, decision: 'autonomous', caseType: 'wifi_outage', confidence: 0.85, reason: 'Wi-Fi playbook' },
      { id: 'device_battery', priority: 20, when: { sources: ['device'], anyKeywords: ['battery'] }, decision: 'autonomous', caseType: 'access_lock_failure', confidence: 0.8, reason: 'Preventive battery swap' },
    ],
  });
  const free: TriageInput = {
    category: null,
    subcategory: null,
    answers: [],
    text: 'Das Internet geht seit heute morgen nicht',
    reportedUrgency: 'normal',
    local: { day: 'sat', hhmm: '10:05' },
    source: 'channel_message',
  };
  const label = TriageModelOutput.parse({
    decision: 'auditor_approval',
    caseType: null,
    confidence: 0.5,
    reason: 'Guest reports no internet',
    category: 'wifi',
    subcategory: 'no_connection',
    language: 'de',
    extractedAnswers: [{ questionId: 'router_restarted', value: false }],
  });

  it('free text without a label is inconclusive (caller calls the model or the failsafe fires)', () => {
    expect(decideTriage(rules, free, null)).toBeNull();
  });

  it('with the model label the RULE decides, not the model', () => {
    const out = decideTriage(rules, free, label);
    expect(out).toMatchObject({ decision: 'autonomous', decidedBy: 'rules', labelSource: 'model', caseType: 'wifi_outage', matchedRuleIds: ['wifi'] });
    expect(out?.input.category).toBe('wifi');
    expect(out?.input.answers).toEqual([{ questionId: 'router_restarted', value: false }]);
  });

  it('a rule hit on the raw text needs no model at all', () => {
    expect(decideTriage(rules, { ...free, text: 'the police is at the door' }, null)).toMatchObject({ decidedBy: 'rules', decision: 'human_escalation' });
  });

  it('falls back to the model decision, downgrading low-confidence autonomy', () => {
    const noRule = TriageModelOutput.parse({ decision: 'autonomous', caseType: 'info_request', confidence: 0.5, reason: 'FAQ', category: 'other' });
    expect(decideTriage(rules, free, noRule)).toMatchObject({ decidedBy: 'model', decision: 'auditor_approval', labelSource: 'model' });
    expect(decideTriage(rules, free, { ...noRule, confidence: 0.9 })).toMatchObject({ decision: 'autonomous' });
  });

  it('a model safety flag forces human escalation; form data is never overwritten', () => {
    expect(decideTriage(rules, free, { ...label, safetyFlag: true })).toMatchObject({ decision: 'human_escalation', decidedBy: 'model' });
    const form: TriageInput = { ...free, category: 'cleaning', answers: [{ questionId: 'router_restarted', value: true }] };
    const out = decideTriage(rules, form, { ...label, decision: 'human_escalation', confidence: 0.9 });
    expect(out?.input.category).toBe('cleaning');
    expect(out?.input.answers).toEqual([{ questionId: 'router_restarted', value: true }]);
    expect(out?.labelSource).toBe('form');
  });

  it('rules can be scoped to a signal source; v1 inputs default to guest_form', () => {
    const device: TriageInput = { ...free, text: 'lock battery at 9 %', source: 'device' };
    expect(decideTriage(rules, device, null)).toMatchObject({ matchedRuleIds: ['device_battery'] });
    const { source: _omit, ...v1 } = device;
    expect(decideTriage(rules, v1, null)).toBeNull();
  });

  it('a v1-shaped model output still parses', () => {
    expect(TriageModelOutput.safeParse({ decision: 'autonomous', caseType: null, confidence: 0.8, reason: 'x' }).success).toBe(true);
  });
});

describe('knowledge additions', () => {
  const tpl = (kind: string, language = 'en') => ({ id: `${kind}_${language}`, kind, language, body: `Hello {guestFirstName}, ${kind}` });
  const all = ['autonomous', 'auditor_approval', 'human_escalation', 'failsafe', 'handling_missed'];

  it('first-reply templates need every kind in the fallback language', () => {
    expect(FirstReplyTemplates.safeParse({ version: 1, fallbackLanguage: 'en', templates: all.map((k) => tpl(k)) }).success).toBe(true);
    expect(FirstReplyTemplates.safeParse({ version: 1, fallbackLanguage: 'en', templates: all.slice(1).map((k) => tpl(k)) }).success).toBe(false);
  });

  it('picks by language and falls back', () => {
    const file = FirstReplyTemplates.parse({
      version: 1,
      fallbackLanguage: 'en',
      templates: [...all.map((k) => tpl(k)), tpl('autonomous', 'de'), { ...tpl('autonomous', 'de'), id: 'wifi_de', caseType: 'wifi_outage' }],
    });
    expect(pickFirstReplyTemplate(file, { kind: 'autonomous', language: 'de', caseType: 'wifi_outage' }).id).toBe('wifi_de');
    expect(pickFirstReplyTemplate(file, { kind: 'autonomous', language: 'de', caseType: null }).id).toBe('autonomous_de');
    expect(pickFirstReplyTemplate(file, { kind: 'failsafe', language: 'it', caseType: null }).id).toBe('failsafe_en');
  });

  it('playbook steps accept budgets and v1 playbooks still parse', () => {
    const step = { id: 'diagnose', agent: 'operations', tool: 'get_unit_status', instruction: 'Check equipment state' };
    const pb = { id: 'appliance_broken', version: 1, title: 'Appliance', caseTypes: ['appliance_broken'], sourceRefs: ['S05'], safety: [], steps: [step], closeConditions: ['fix_confirmed'] };
    expect(Playbook.safeParse(pb).success).toBe(true);
    expect(
      Playbook.safeParse({
        ...pb,
        handlingClass: 'B_handled_fix_pending',
        handledConditions: ['requests_dispatched', 'followup_scheduled', 'guest_informed'],
        steps: [{ ...step, kind: 'deterministic', budgetMs: 5_000, onTimeout: 'human_task' }, { id: 'ask_stays', agent: 'stays', tool: 'check_availability', instruction: 'Find options' }],
      }).success,
    ).toBe(true);
    expect(Playbook.safeParse({ ...pb, steps: [{ ...step, onTimeout: 'ignore' }] }).success).toBe(false);
  });
});

describe('API gaps', () => {
  const card = (agentId: string) => ({ agentId, status: 'idle', currentCaseId: null, currentTaskId: null, currentAction: null, targetRef: null, updatedAt: t0 });
  const board = (agents: unknown[]) => ({ agents, cases: [], pendingReviews: [], lastEventSeq: 0, queues: [], serverTime: t0 });

  it('the board roster must match the registry — no fixed count', () => {
    expect(AuditBoardResponse.safeParse(board(AGENT_IDS.map(card))).success).toBe(true);
    expect(AuditBoardResponse.safeParse(board(['concierge', 'operations', 'compensation', 'verifier'].map(card))).success).toBe(false);
    expect(AuditBoardResponse.safeParse(board([...AGENT_IDS.map(card), card('triage')])).success).toBe(false);
  });

  it('has OTP routes, bodies and error codes without mfa wording', () => {
    expect(API_ROUTES.otpRequest).toBe('POST /api/auth/otp/request');
    expect(API_ROUTES.otpVerify).toBe('POST /api/auth/otp/verify');
    for (const c of ['otp_invalid', 'otp_locked', 'rate_limited'] as const) expect(API_ERROR_CODES).toContain(c);
    expect(API_ERROR_CODES.some((c) => c.includes('mfa'))).toBe(false);
    expect(OtpVerifyBody.parse({ email: '  Guest@Example.com ', code: ' 123456 ' })).toEqual({ email: 'guest@example.com', code: '123456' });
    expect(OtpVerifyBody.safeParse({ email: 'guest@example.com', code: '12345' }).success).toBe(false);
  });

  it('has the seen marker, queues and signal routes', () => {
    expect(API_ROUTES.markCaseSeen).toBe('PUT /api/audit/cases/:caseId/seen');
    expect(API_ROUTES.auditQueues).toBe('GET /api/audit/queues');
    expect(API_ROUTES.startGuestConversation).toMatch(/^POST /);
    expect(new Set(Object.values(API_ROUTES)).size).toBe(Object.values(API_ROUTES).length);
  });

  const caseRow = {
    id: uuid(20),
    organizationId: uuid(2),
    reference: 'ARB-1042',
    conversationId: uuid(21),
    reservationId: uuid(22),
    intakeId: null,
    category: 'wifi',
    subcategory: null,
    caseType: 'wifi_outage',
    playbookId: 'wifi_outage',
    playbookVersion: 1,
    priority: 'medium',
    triageMode: 'autonomous',
    operationalStatus: 'waiting_provider',
    commercialStatus: 'not_assessed',
    controlMode: 'agents',
    waitingReason: 'Provider line check',
    waitingOn: 'provider',
    version: 4,
    createdAt: t0,
    updatedAt: at(120_000),
    resolvedAt: null,
    origin: 'guest',
    firstReplyAt: at(30_000),
    handledAt: at(120_000),
    handlingClass: 'B_handled_fix_pending',
  } as const;

  it('AuditCaseResponse carries control, branches and a typed transcript', () => {
    const sla = computeCaseSla({ startedAt: t0, triagedAt: at(2_000), firstReplyAt: at(30_000), handledAt: at(120_000), handlingClass: 'B_handled_fix_pending', now: at(130_000) });
    const response = {
      card: { case: caseRow, column: 'waiting', triage: null, openTasks: [], pendingReviewIds: [], guestName: 'A. Guest', unitName: 'Studio 11', slaDueAt: slaDueAt(sla), sla, seen: null },
      events: [],
      reviews: [],
      messages: [],
      control: { conversationId: uuid(21), organizationId: uuid(2), mode: 'agents', ownerUserId: null, controlVersion: 0, leaseExpiresAt: null, handbackSummary: null, updatedAt: t0 },
      serviceRequests: [],
      compensations: [],
      refunds: [],
    };
    expect(AuditCaseResponse.safeParse(response).success).toBe(true);
    const { control: _c, ...withoutControl } = response;
    expect(AuditCaseResponse.safeParse(withoutControl).success).toBe(false);
    expect(AuditCaseResponse.safeParse({ ...response, messages: [{ any: 'thing' }] }).success).toBe(false);
    const { slaDueAt: _s, ...cardWithoutSla } = response.card;
    expect(AuditCaseResponse.safeParse({ ...response, card: cardWithoutSla }).success).toBe(false);
  });

  const event = (over: Partial<ActionEvent>): ActionEvent => ({
    id: uuid(30),
    seq: 77,
    organizationId: uuid(2),
    conversationId: uuid(21),
    caseId: uuid(20),
    taskId: uuid(31),
    runId: uuid(32),
    parentRunId: null,
    actor: { type: 'agent', agentId: 'operations', runId: uuid(32) },
    type: 'service.requested',
    targetRef: 'task:x',
    tool: 'request_service',
    status: 'ok',
    publicSummary: null,
    payload: { providerRef: 'ppl-secret', internalNote: 'do not show' },
    caseVersion: 3,
    createdAt: t0,
    ...over,
  });

  it('guest updates are a public projection: no actor, runs, tool or payload (AC17)', () => {
    const update = toPublicUpdate(event({}));
    expect(update).toEqual({ id: uuid(30), seq: 77, kind: 'case_changed', at: t0 });
    expect(JSON.stringify(update)).not.toMatch(/secret|operations|request_service|internalNote/);
    expect(GuestUpdatesResponse.safeParse({ updates: [update], nextAfterSeq: 77 }).success).toBe(true);
    // An internal ActionEvent can never be passed off as a guest update.
    expect(PublicUpdate.safeParse(event({})).success).toBe(false);
    expect(GuestUpdatesResponse.safeParse({ updates: [event({})], nextAfterSeq: 77 }).success).toBe(false);
    expect(GuestUpdatesResponse.safeParse({ events: [], nextAfterSeq: 0 }).success).toBe(false);
  });

  it('internal events never reach the guest; messages only when marked public', () => {
    for (const type of ['task.delegated', 'run.started', 'run.failed', 'verification.failed', 'compensation.proposed', 'evidence.recorded', 'signal.received', 'case.handling_deadline_missed', 'run.timed_out'] as const) {
      expect(toPublicUpdate(event({ type })), type).toBeNull();
    }
    expect(toPublicUpdate(event({ type: 'message.sent', payload: { messageId: uuid(40), channel: 'chat', visibility: 'internal' } }))).toBeNull();
    expect(toPublicUpdate(event({ type: 'message.sent', payload: { messageId: uuid(40), channel: 'chat' } }))).toBeNull();
    expect(toPublicUpdate(event({ type: 'message.sent', payload: { messageId: uuid(40), channel: 'chat', visibility: 'public' } }))?.kind).toBe('message');
    expect(toPublicUpdate(event({ caseId: null }))).toBeNull();
    expect(toPublicUpdate(event({ type: 'case.handled' }))?.kind).toBe('case_changed');
    expect(guestCaseTopic(uuid(20))).toBe(`guest:case:${uuid(20)}`);
  });

  it('PublicCase shows handling honestly without leaking the class or internal fields', () => {
    const view: InternalCaseView = { case: { ...caseRow }, triage: null, serviceRequests: [], compensations: [], refunds: [], messages: [], nextFollowUpAt: at(1_800_000) };
    const pub = toPublicCase(view);
    expect(pub.createdAt).toBe(t0);
    expect(pub.handling).toMatchObject({ state: 'handled', firstReplyAt: at(30_000), handledAt: at(120_000), nextUpdateBy: at(1_800_000) });
    expect(pub.status).not.toBe('resolved');
    expect(JSON.stringify(pub)).not.toMatch(/B_handled_fix_pending|waitingReason|Provider line check/);
    const withStaff = toPublicCase({ ...view, case: { ...caseRow, handlingClass: 'C_needs_person' } });
    expect(withStaff.handling?.state).toBe('with_staff');
    const v1 = toPublicCase({ ...view, case: { ...caseRow, firstReplyAt: undefined, handledAt: undefined, handlingClass: undefined }, nextFollowUpAt: undefined });
    expect(v1.handling).toMatchObject({ state: 'in_progress', firstReplyAt: null, handledAt: null, nextUpdateBy: null });
  });
});
