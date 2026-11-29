import { Playbook, type ResolutionMode, type TriageRules } from '@arbio/contracts';
import { describe, expect, it, vi } from 'vitest';
import { ModelTimeoutError, type ModelAdapter } from '../agents/model-adapter.js';
import { createLogger } from '../logger.js';
import { resolveTriageAgreement } from './agreement.js';
import type { CaseContext } from './context-loader.js';
import { evaluateTriageDecision } from './engine.js';

const ALL_MODES: readonly ResolutionMode[] = [
  'autonomous',
  'auditor_approval',
  'human_escalation',
];

function makeTestContext(guestText: string, rules: TriageRules): CaseContext {
  return {
    organizationId: '00000000-0000-4000-a000-000000000001',
    organizationName: 'SolStay',
    caseData: {
      id: '00000000-0000-4000-8000-000000000701',
      reference: 'SOL-701',
      conversationId: '00000000-0000-4000-8000-000000000702',
      reservationId: '00000000-0000-4000-8000-000000000703',
      intakeId: null,
      category: 'other',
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
      version: 0,
      createdAt: '2026-11-28T10:00:00.000Z',
      updatedAt: '2026-11-28T10:00:00.000Z',
    },
    intake: null,
    triageJob: null,
    existingTriage: null,
    reservation: {
      id: '00000000-0000-4000-8000-000000000703',
      externalRef: 'sol-rsv-701',
      customerUserId: '00000000-0000-4000-8000-000000000704',
      channelName: 'direct',
      lifecycleState: 'during_stay',
      paymentState: 'paid',
      arrivalDate: '2026-11-27',
      departureDate: '2026-11-30',
      checkInTime: '15:00',
      checkOutTime: '11:00',
      totalPriceMinor: 30000,
      totalPriceCurrency: 'EUR',
      totalPaidMinor: 30000,
      nights: 3,
      estimatedNightlyMinor: 10000,
      guestFirstName: 'Ines',
      guestFullName: 'Ines Test',
      preferredLanguage: 'en',
      composition: { adults: 2, children: 0, infants: 0, pets: 0, numberOfGuests: 2 },
      guestNotes: null,
      cancellationPolicy: null,
    },
    unit: {
      id: '00000000-0000-4000-8000-000000000705',
      externalRef: 'sol-unit-1',
      pmsId: 'pms-1',
      parentPmsId: null,
      name: 'Sol Loft 1',
      unitType: 'apartment',
      floor: 1,
      locationInBuilding: null,
      maxOccupancy: 2,
      maxPetsAllowed: 0,
      technical: {},
      wifiSsid: 'SolNet',
      wifiRouterLocation: null,
      operationalNotes: null,
    },
    propertyHierarchy: [],
    city: 'Lisbon',
    country: 'PT',
    timezone: 'Europe/Lisbon',
    buildingExternalRef: null,
    propertyExternalRef: null,
    openJobs: [],
    recentMessages: [
      {
        id: '00000000-0000-4000-8000-000000000709',
        caseId: '00000000-0000-4000-8000-000000000701',
        authorType: 'guest',
        agentId: null,
        channel: 'chat',
        visibility: 'public',
        body: guestText,
        seq: 1,
        createdAt: '2026-11-28T10:00:00.000Z',
      },
    ],
    serviceRequests: [],
    compensations: [],
    approvalRequests: [],
    humanTasks: [],
    evidence: [],
    tasks: [],
    conversationControl: { mode: 'agents', controlVersion: 0, ownerUserId: null, handbackSummary: null },
    relevantKbEntries: [],
    knowledge: {
      loadedAtMs: Date.now(),
      triage: rules,
      cases: {
        version: 2,
        cases: [
          {
            id: 'info_request',
            title: 'General stay FAQ',
            sourceRefs: ['PRD-27'],
            category: 'other',
            subcategories: ['info_request'],
            inScope: true,
            resolutionMode: 'autonomous',
            defaultPriority: 'low',
            handlingClass: 'A_closed',
            signals: [],
            requiredData: [],
            risks: [],
            playbookId: 'pb_info',
            rationale: 'test',
          },
          {
            id: 'compensation_followup',
            title: 'Refund or compensation claim',
            sourceRefs: ['PRD-27'],
            category: 'payments',
            subcategories: ['compensation_claim'],
            inScope: true,
            resolutionMode: 'auditor_approval',
            defaultPriority: 'medium',
            handlingClass: 'C_needs_person',
            signals: [],
            requiredData: [],
            risks: [],
            playbookId: 'pb_comp',
            rationale: 'test',
          },
        ],
      },
      routing: { version: 1, defaultQueueRef: 'sol-ops', rules: [] },
      compensationPolicy: {
        version: 1,
        id: 'sol-comp',
        simulation: { simulated: true, kind: 'commercial_policy', label: 'Simulated' },
        currency: 'EUR',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        autoIssueMaxAmountMinor: 5000,
        refundsRequireApproval: true,
        ignoredFactors: [],
        tiers: [],
        rules: [],
      },
      playbooks: new Map([
        [
          'pb_info',
          Playbook.parse({
            id: 'pb_info',
            version: 1,
            title: 'Info FAQ',
            caseTypes: ['info_request'],
            sourceRefs: ['PRD-27'],
            safety: [],
            steps: [
              {
                id: 's1',
                agent: 'concierge',
                tool: 'publish_customer_update',
                instruction: 'Answer FAQ',
                waitFor: null,
                parallelGroup: null,
              },
            ],
            approvalRequiredFor: [],
            closeConditions: ['guest_informed'],
            handlingClass: 'A_closed',
          }),
        ],
        [
          'pb_comp',
          Playbook.parse({
            id: 'pb_comp',
            version: 1,
            title: 'Compensation',
            caseTypes: ['compensation_followup'],
            sourceRefs: ['PRD-27'],
            safety: [],
            steps: [
              {
                id: 's1',
                agent: 'compensation',
                tool: 'propose_compensation',
                instruction: 'Review claim',
                waitFor: null,
                parallelGroup: null,
              },
            ],
            approvalRequiredFor: ['request_refund'],
            closeConditions: ['guest_informed'],
            handlingClass: 'C_needs_person',
          }),
        ],
      ]),
      kbEntries: [],
      agentInstructions: new Map(),
      firstReplyTemplates: null,
    },
  };
}

describe('resolveTriageAgreement (exhaustive 3x3 matrix + safety overrides)', () => {
  it.each([
    // Agreements (3)
    { rule: 'autonomous', model: 'autonomous', expected: 'autonomous', path: 'agreement', decidedBy: 'rules', disagreed: false },
    { rule: 'auditor_approval', model: 'auditor_approval', expected: 'auditor_approval', path: 'agreement', decidedBy: 'rules', disagreed: false },
    { rule: 'human_escalation', model: 'human_escalation', expected: 'human_escalation', path: 'agreement', decidedBy: 'rules', disagreed: false },
    // Disagreements (6) — NEVER autonomous!
    { rule: 'autonomous', model: 'auditor_approval', expected: 'auditor_approval', path: 'disagreement', decidedBy: 'model', disagreed: true },
    { rule: 'autonomous', model: 'human_escalation', expected: 'human_escalation', path: 'disagreement', decidedBy: 'model', disagreed: true },
    { rule: 'auditor_approval', model: 'autonomous', expected: 'auditor_approval', path: 'disagreement', decidedBy: 'model', disagreed: true },
    { rule: 'auditor_approval', model: 'human_escalation', expected: 'human_escalation', path: 'disagreement', decidedBy: 'model', disagreed: true },
    { rule: 'human_escalation', model: 'autonomous', expected: 'human_escalation', path: 'disagreement', decidedBy: 'model', disagreed: true },
    { rule: 'human_escalation', model: 'auditor_approval', expected: 'human_escalation', path: 'disagreement', decidedBy: 'model', disagreed: true },
  ] as const)(
    'rule=$rule × model=$model => decision=$expected (path=$path)',
    ({ rule, model, expected, path, decidedBy, disagreed }) => {
      const res = resolveTriageAgreement({ ruleDecision: rule, modelDecision: model });
      expect(res.decision).toBe(expected);
      expect(res.decisionPath).toBe(path);
      expect(res.decidedBy).toBe(decidedBy);
      expect(res.disagreed).toBe(disagreed);
      if (disagreed) {
        expect(res.decision).not.toBe('autonomous');
        expect(res.reasonNote).toBeTruthy();
      }
    },
  );

  it('safety override from rules ALWAYS wins and is never downgraded by any model decision', () => {
    for (const modelDecision of [...ALL_MODES, null] as const) {
      const res = resolveTriageAgreement({
        ruleDecision: 'human_escalation',
        modelDecision,
        ruleSafetyOverride: true,
      });
      expect(res.decision).toBe('human_escalation');
      expect(res.decidedBy).toBe('rules');
      expect(res.decisionPath).toBe(modelDecision === 'human_escalation' ? 'agreement' : 'rules');
    }
  });

  it('model safetyFlag forces human_escalation regardless of rule decision', () => {
    for (const ruleDecision of [...ALL_MODES, null] as const) {
      const res = resolveTriageAgreement({
        ruleDecision,
        modelDecision: 'autonomous',
        modelSafetyFlag: true,
      });
      expect(res.decision).toBe('human_escalation');
    }
  });

  it('handles single-sided decisions (rules-only, model-only) and neither (timeout_failsafe)', () => {
    for (const mode of ALL_MODES) {
      expect(resolveTriageAgreement({ ruleDecision: mode, modelDecision: null })).toMatchObject({
        decision: mode,
        decisionPath: 'rules',
        decidedBy: 'rules',
      });
      expect(resolveTriageAgreement({ ruleDecision: null, modelDecision: mode })).toMatchObject({
        decision: mode,
        decisionPath: 'model',
        decidedBy: 'model',
      });
    }

    expect(resolveTriageAgreement({ ruleDecision: null, modelDecision: null })).toMatchObject({
      decision: 'human_escalation',
      decisionPath: 'timeout_failsafe',
      decidedBy: 'timeout_failsafe',
    });
  });
});

describe('evaluateTriageDecision decisionPath & decidedBy end-to-end', () => {
  const RULES: TriageRules = {
    version: 2,
    minRuleConfidence: 0.65,
    rules: [
      {
        id: 'T1_gas',
        priority: 1,
        when: { anyKeywords: ['gas smell'] },
        decision: 'human_escalation',
        caseType: null,
        confidence: 0.99,
        reason: 'Gas hazard',
      },
      {
        id: 'T6_comp',
        priority: 60,
        when: { categories: ['payments'], subcategories: ['compensation_claim'] },
        decision: 'auditor_approval',
        caseType: 'compensation_followup',
        confidence: 0.9,
        reason: 'Payment claim',
      },
      {
        id: 'T7_info',
        priority: 78,
        when: { categories: ['other'], subcategories: ['info_request'] },
        decision: 'autonomous',
        caseType: 'info_request',
        confidence: 0.88,
        reason: 'General FAQ',
      },
    ],
  };

  it('records decisionPath="rules" on deterministic safety / rule hit (0 model calls)', async () => {
    const spy = vi.fn();
    const out = await evaluateTriageDecision({
      context: makeTestContext('There is a strong gas smell in the kitchen!', RULES),
      modelAdapter: { triageModel: 'fast', agentModel: 'main', generateStructured: spy },
      logger: createLogger(() => undefined),
      fewShotExamples: [],
    });
    expect(spy).not.toHaveBeenCalled();
    expect(out.decision).toBe('human_escalation');
    expect(out.decidedBy).toBe('rules');
    expect(out.decisionPath).toBe('rules');
  });

  it('records decisionPath="disagreement" and NEVER autonomous when post-label rule says autonomous but model escalates', async () => {
    const adapter: ModelAdapter = {
      triageModel: 'fast',
      agentModel: 'main',
      generateStructured: vi.fn().mockResolvedValue({
        object: {
          category: 'other',
          subcategory: 'info_request',
          caseType: null,
          decision: 'human_escalation',
          confidence: 0.92,
          language: 'en',
          reason: 'Guest wants to buy the property (out of scope)',
        },
        model: 'fast',
        latencyMs: 120,
        inputTokens: 100,
        outputTokens: 40,
      }),
    };

    const out = await evaluateTriageDecision({
      context: makeTestContext('Is this apartment for sale? Can I buy it?', RULES),
      modelAdapter: adapter,
      logger: createLogger(() => undefined),
      fewShotExamples: [],
    });

    expect(out.decision).toBe('human_escalation');
    expect(out.decisionPath).toBe('disagreement');
    expect(out.decidedBy).toBe('model');
    expect(out.ruleDecision).toBe('autonomous');
    expect(out.modelDecision).toBe('human_escalation');
    expect(out.caseType).toBeNull();
  });

  it('records decisionPath="agreement" when post-label rule and high-confidence model agree', async () => {
    const adapter: ModelAdapter = {
      triageModel: 'fast',
      agentModel: 'main',
      generateStructured: vi.fn().mockResolvedValue({
        object: {
          category: 'other',
          subcategory: 'info_request',
          caseType: 'info_request',
          decision: 'autonomous',
          confidence: 0.92,
          language: 'en',
          reason: 'Standard stay FAQ',
        },
        model: 'fast',
        latencyMs: 110,
        inputTokens: 100,
        outputTokens: 40,
      }),
    };

    const out = await evaluateTriageDecision({
      context: makeTestContext('Where can we buy groceries nearby?', RULES),
      modelAdapter: adapter,
      logger: createLogger(() => undefined),
      fewShotExamples: [],
    });

    expect(out.decision).toBe('autonomous');
    expect(out.decisionPath).toBe('agreement');
    expect(out.decidedBy).toBe('rules');
    expect(out.ruleDecision).toBe('autonomous');
    expect(out.modelDecision).toBe('autonomous');
  });

  it('records decisionPath="model" when rules remain inconclusive after label', async () => {
    const adapter: ModelAdapter = {
      triageModel: 'fast',
      agentModel: 'main',
      generateStructured: vi.fn().mockResolvedValue({
        object: {
          category: 'booking_schedule',
          subcategory: 'change_cancel',
          caseType: null,
          decision: 'auditor_approval',
          confidence: 0.85,
          language: 'en',
          reason: 'Booking change requires human approval',
        },
        model: 'fast',
        latencyMs: 140,
        inputTokens: 100,
        outputTokens: 40,
      }),
    };

    const out = await evaluateTriageDecision({
      context: makeTestContext('Could I switch my dates to next month?', RULES),
      modelAdapter: adapter,
      logger: createLogger(() => undefined),
      fewShotExamples: [],
    });

    expect(out.decision).toBe('auditor_approval');
    expect(out.decisionPath).toBe('model');
    expect(out.decidedBy).toBe('model');
    expect(out.ruleDecision).toBeNull();
    expect(out.modelDecision).toBe('auditor_approval');
  });

  it('recovers from a single timeout on attempt 1 by retrying once within the 20s budget', async () => {
    const generateStructured = vi
      .fn()
      .mockRejectedValueOnce(new ModelTimeoutError('fast', 8_000))
      .mockResolvedValueOnce({
        object: {
          category: 'payments',
          subcategory: 'compensation_claim',
          caseType: 'compensation_followup',
          decision: 'auditor_approval',
          confidence: 0.9,
          language: 'en',
          reason: 'Billing review needed',
        },
        model: 'fast',
        latencyMs: 250,
        inputTokens: 100,
        outputTokens: 40,
      });

    const out = await evaluateTriageDecision({
      context: makeTestContext('I would like to receive a reimbutsement', RULES),
      modelAdapter: { triageModel: 'fast', agentModel: 'main', generateStructured },
      logger: createLogger(() => undefined),
      fewShotExamples: [],
    });

    expect(generateStructured).toHaveBeenCalledTimes(2);
    expect(out.decision).toBe('auditor_approval');
    expect(out.decisionPath).toBe('agreement');
    expect(out.decidedBy).toBe('rules');
  });
});
