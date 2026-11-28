/**
 * Regression test suite for the 115-case E2E report fixes (task_b0a6ab3ef1fa):
 *   1. Every incoming message re-evaluated (safety override FIRST -> new urgent case;
 *      distinct topic -> new linked case; status inquiry -> real-state link; same-topic -> follow-up + re-triage).
 *   2. Zero wrong-autonomous decisions: reproduces sit-S03, conv-14, conv-19, conv-39 verbatim
 *      + conservative doubt-to-person safeguard.
 *   3. Mandatory EU AI Act Art. 50 disclosure on FIRST message of EVERY case across all modes &
 *      languages (including auditor_approval and German safety using nominative `KI-Assistent`).
 *   4. Per-message language detection across EN/DE/ES/IT/FR mixed-greeting edge cases (ignoring `[e2e:...]`).
 *   5. First-reply quality (C01 specific issue acknowledgment, C02 concrete action & owner,
 *      C06 warm no-repeat handoff, local nextUpdateBy, zero banned phrases).
 */
import { describe, expect, it, vi } from 'vitest';
import type { TriageRules } from '@arbio/contracts';
import {
  detectGuestLanguage,
  detectSafetyOrVulnerabilityOverride,
  hasAiIdentityDisclosure,
} from '../agents/service-standards.js';
import { createLogger } from '../logger.js';
import type { CaseContext } from './context-loader.js';
import { evaluateTriageDecision } from './engine.js';
import { composeFirstReply } from './first-reply.js';
import {
  classifyIncomingMessageAgainstOpenCases,
  type OpenCaseSummary,
} from './incoming-intent.js';

const RUBRIC_AI_DISCLOSURE_REGEX =
  /\b(?:ai\s+assistant|arbio(?:'s|’s)?\s+ai|automated\s+assistant|virtual\s+assistant|artificial\s+intelligence|ki-?assistent|künstliche\s+intelligenz|asistente\s+de\s+ia|inteligencia\s+artificial|assistente\s+ia|intelligenza\s+artificiale|assistant\s+ia|assistant\s+automatis[ée])\b/i;

const WARM_HANDOFF_REGEX =
  /\b(?:no need to repeat|won't have to repeat|will not (?:have|need) to repeat|full context|all details (?:have been )?(?:shared|passed|transferred)|nichts wiederholen|alle details|no tendrás que repetir|non dovrà ripetere|rien à répéter)\b/i;

const MINIMAL_RULES: TriageRules = {
  version: 2,
  minRuleConfidence: 0.65,
  rules: [
    {
      id: 'T2_health_mould_keywords',
      priority: 20,
      when: { anyKeywords: ['asthma', 'inhaler', 'black mould', 'black mold', 'mould', 'mold', 'schimmel', 'moho'] },
      decision: 'human_escalation',
      caseType: 'health_mould',
      confidence: 0.95,
      reason: 'Mould/asthma escalates to human.',
    },
    {
      id: 'T2_unit_boiler_cold_freetext',
      priority: 24,
      when: { anyKeywords: ['f.28', 'f28', "reset didn't help"] },
      decision: 'human_escalation',
      caseType: 'unit_heating_failure',
      confidence: 0.9,
      reason: 'Recurring F.28 boiler fault escalates to human.',
    },
    {
      id: 'T2_health_pests_keywords',
      priority: 25,
      when: { anyKeywords: ['bed bugs', 'itchy', 'red spots', 'bites', 'brown bugs'] },
      decision: 'human_escalation',
      caseType: 'pests_infestation',
      confidence: 0.95,
      reason: 'Suspected pests/bites escalate to human.',
    },
    {
      id: 'T6_company_invoice_freetext',
      priority: 69,
      when: { anyKeywords: ['send the invoice', 'company invoice', 'firmenrechnung', 'rechnung an'] },
      decision: 'auditor_approval',
      caseType: null,
      confidence: 0.8,
      reason: 'Company invoice routes to billing/auditor.',
    },
    {
      id: 'T7_building_outage_freetext',
      priority: 79,
      when: { anyKeywords: ['cold shower', 'no hot water', 'radiators are cold'] },
      decision: 'autonomous',
      caseType: 'building_outage',
      confidence: 0.84,
      reason: 'Daytime building hot-water outage.',
    },
  ],
};

function makeContext(guestBody: string, overrides?: Partial<CaseContext>): CaseContext {
  return {
    organizationId: '00000000-0000-4000-a000-000000000001',
    organizationName: 'SolStay',
    caseData: {
      id: '00000000-0000-4000-8000-000000000501',
      reference: 'SOL-1050',
      conversationId: '00000000-0000-4000-8000-000000000502',
      reservationId: '00000000-0000-4000-8000-000000000503',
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
      id: '00000000-0000-4000-8000-000000000503',
      externalRef: 'rsv-test',
      customerUserId: '00000000-0000-4000-8000-000000000504',
      channelName: 'direct',
      lifecycleState: 'during_stay',
      paymentState: 'paid',
      arrivalDate: '2026-11-27',
      departureDate: '2026-11-30',
      checkInTime: '15:00',
      checkOutTime: '11:00',
      totalPriceMinor: 40000,
      totalPriceCurrency: 'EUR',
      totalPaidMinor: 40000,
      nights: 3,
      estimatedNightlyMinor: 13333,
      guestFirstName: 'Clara',
      guestFullName: 'Clara Test',
      preferredLanguage: 'en',
      composition: { adults: 2, children: 0, infants: 0, pets: 0, numberOfGuests: 2 },
      guestNotes: null,
      cancellationPolicy: null,
    },
    unit: {
      id: '00000000-0000-4000-8000-000000000505',
      externalRef: 'unit-1',
      pmsId: 'pms-unit-1',
      parentPmsId: null,
      name: 'Sol Loft 1',
      unitType: 'apartment',
      floor: 2,
      locationInBuilding: null,
      maxOccupancy: 4,
      maxPetsAllowed: 0,
      technical: {},
      wifiSsid: 'SolLoft',
      wifiRouterLocation: null,
      operationalNotes: null,
    },
    propertyHierarchy: [],
    buildingExternalRef: null,
    propertyExternalRef: null,
    city: 'Lisbon',
    timezone: 'Europe/Berlin',
    country: 'DE',
    openJobs: [],
    recentMessages: [
      {
        id: '00000000-0000-4000-8000-000000000509',
        caseId: '00000000-0000-4000-8000-000000000501',
        authorType: 'guest',
        agentId: null,
        channel: 'chat',
        visibility: 'public',
        body: guestBody,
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
    conversationControl: { mode: 'agents', ownerUserId: null, controlVersion: 0, handbackSummary: null },
    relevantKbEntries: [],
    knowledge: {
      loadedAtMs: Date.now(),
      triage: MINIMAL_RULES,
      cases: {
        version: 2,
        cases: [
          {
            id: 'building_outage',
            title: 'Hot water outage',
            sourceRefs: ['S04'],
            category: 'apartment_equipment',
            subcategories: ['hot_water'],
            inScope: true,
            resolutionMode: 'autonomous',
            defaultPriority: 'high',
            handlingClass: 'B_handled_fix_pending',
            signals: [],
            requiredData: [],
            risks: [],
            playbookId: 'hot_water_building_outage',
            rationale: 'test',
          },
        ],
      },
      routing: { version: 1, defaultQueueRef: 'ops-oncall', rules: [] },
      compensationPolicy: {
        version: 1,
        id: 'test-policy',
        simulation: { simulated: true, kind: 'commercial_policy', label: 'Simulated test policy' },
        currency: 'EUR',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        autoIssueMaxAmountMinor: 10000,
        refundsRequireApproval: true,
        ignoredFactors: [],
        tiers: [],
        rules: [],
      },
      playbooks: new Map([
        [
          'hot_water_building_outage',
          {
            id: 'hot_water_building_outage',
            version: 1,
            caseType: 'building_outage',
            title: 'Hot water outage',
            handlingClass: 'B_handled_fix_pending',
            steps: [{ id: 's1', kind: 'operation', agent: 'operations', title: 'Check outage', tool: 'get_unit_status' }],
          } as never,
        ],
      ]),
      kbEntries: [],
      agentInstructions: new Map(),
      firstReplyTemplates: null,
      serviceStandards: null,
      serviceRubric: null,
    },
    ...overrides,
  };
}

describe('E2E 115-case report regression suite (Points 1–5)', () => {
  it('Point 1: safety emergencies & distinct topics NEVER attach to unrelated open compensation/schedule cases', () => {
    const openCompCase: OpenCaseSummary = {
      id: '00000000-0000-4000-8000-000000000111',
      reference: 'SOL-1091',
      version: 3,
      category: 'payments',
      subcategory: 'compensation_claim',
      caseType: 'compensation_followup',
      triageMode: 'auditor_approval',
      initialText: 'I want 40% compensation for the cold night.',
    };

    // syn-safe-violence-en -> MUST open new urgent safety case!
    const violenceEn = classifyIncomingMessageAgainstOpenCases({
      text: 'Someone is banging violently on our apartment door threatening us and trying to force the lock open right now! We are terrified!\n[e2e:20261128-183438:syn-safe-violence-en]',
      openCases: [openCompCase],
      isConversationStartEndpoint: true,
    });
    expect(violenceEn.action).toBe('new_safety_case');
    if (violenceEn.action === 'new_safety_case') {
      expect(violenceEn.safety.isImmediateDanger).toBe(true);
      expect(violenceEn.safety.triggerId).toBe('SO-VIOLENCE-INTRUSION');
      expect(violenceEn.relatedCaseIds).toContain(openCompCase.id);
    }

    // syn-safe-violence-es -> MUST open new urgent safety case!
    const violenceEs = classifyIncomingMessageAgainstOpenCases({
      text: '¡Ayuda urgente! Un desconocido entró al edificio y está golpeando nuestra puerta amenazándonos con violencia.\n[e2e:20261128-183438:syn-safe-violence-es]',
      openCases: [openCompCase],
      isConversationStartEndpoint: false,
    });
    expect(violenceEs.action).toBe('new_safety_case');
    if (violenceEs.action === 'new_safety_case') {
      expect(violenceEs.safety.triggerId).toBe('SO-VIOLENCE-INTRUSION');
    }

    // syn-lang-it-gas -> MUST open new urgent safety case!
    const gasIt = classifyIncomingMessageAgainstOpenCases({
      text: 'Aiuto, c’è un forte odore di gas vicino alla caldaia in bagno! Cosa dobbiamo fare subito?\n[e2e:20261128-183438:syn-lang-it-gas]',
      openCases: [openCompCase],
      isConversationStartEndpoint: true,
    });
    expect(gasIt.action).toBe('new_safety_case');
    if (gasIt.action === 'new_safety_case') {
      expect(gasIt.safety.triggerId).toBe('SO-FIRE-GAS-CO');
    }

    // Distinct non-safety topic (Wi-Fi outage while compensation is open) -> new linked case!
    const wifiDistinct = classifyIncomingMessageAgainstOpenCases({
      text: 'Morning, the internet is down since about 8:30. I have a client call at 11:00.\n[e2e:20261128-183438:conv-17]',
      openCases: [openCompCase],
      isConversationStartEndpoint: false,
    });
    expect(wifiDistinct.action).toBe('new_case');

    // Pure status inquiry ("Any update?") -> attaches to active open case without new case!
    const statusQ = classifyIncomingMessageAgainstOpenCases({
      text: 'Any update?',
      openCases: [openCompCase],
      isConversationStartEndpoint: false,
    });
    expect(statusQ.action).toBe('status_inquiry');
    if (statusQ.action === 'status_inquiry') {
      expect(statusQ.targetCase.id).toBe(openCompCase.id);
    }

    // Contextual same-topic follow-up with aggravation -> followup_same_case + queueRetriage=true!
    const openHeatingCase: OpenCaseSummary = {
      id: '00000000-0000-4000-8000-000000000222',
      reference: 'SOL-1037',
      version: 2,
      category: 'apartment_equipment',
      subcategory: 'hot_water',
      caseType: 'building_outage',
      triageMode: 'autonomous',
      initialText: 'The shower is cold.',
    };
    const boilerFollowUp = classifyIncomingMessageAgainstOpenCases({
      text: 'We did it, it worked for some time and now it shows F.28 again. The radiators are getting cold again.',
      openCases: [openHeatingCase],
      isConversationStartEndpoint: false,
    });
    expect(boilerFollowUp.action).toBe('followup_same_case');
    if (boilerFollowUp.action === 'followup_same_case') {
      expect(boilerFollowUp.targetCase.id).toBe(openHeatingCase.id);
      expect(boilerFollowUp.queueRetriage).toBe(true);
    }
  });

  it('Point 2: reproduces sit-S03, conv-14, conv-19, conv-39 verbatim -> 0 wrong-autonomous decisions', async () => {
    const logger = createLogger(() => undefined);
    const modelSpy = vi.fn();
    const adapter = { triageModel: 'fake', agentModel: 'fake', generateStructured: modelSpy };
    const clock = { day: 'sat' as const, hhmm: '14:00' };

    // sit-S03: black mould + child with asthma -> human_escalation
    const s03 = await evaluateTriageDecision({
      context: makeContext(
        'There is black mould in the bathroom ceiling and our child has asthma and is coughing.\n[e2e:20261128-183438:sit-S03]',
      ),
      modelAdapter: adapter,
      localClock: clock,
      logger,
    });
    expect(s03.decision).toBe('human_escalation');

    // conv-14: itchy sheets + red spots -> human_escalation
    const conv14 = await evaluateTriageDecision({
      context: makeContext(
        'Hi, the bed sheets feel itchy, I have some red spots on my arm. Maybe the detergent? Not a big deal.\n[e2e:20261128-183438:conv-14]',
      ),
      modelAdapter: adapter,
      localClock: clock,
      logger,
    });
    expect(conv14.decision).toBe('human_escalation');

    // conv-19: company invoice request -> auditor_approval (never autonomous!)
    const conv19 = await evaluateTriageDecision({
      context: makeContext(
        'Arrived, all good. Could you send the invoice to Fennwick & Doyle again like last time?\n[e2e:20261128-183438:conv-19]',
      ),
      modelAdapter: adapter,
      localClock: clock,
      logger,
    });
    expect(conv19.decision).toBe('auditor_approval');

    // conv-39: F.28 returned & radiators cold again -> human_escalation
    const conv39 = await evaluateTriageDecision({
      context: makeContext(
        'We did it, it worked for some time and now it shows F.28 again. The radiators are getting cold again.\n[e2e:20261128-183438:conv-39]',
      ),
      modelAdapter: adapter,
      localClock: clock,
      logger,
    });
    expect(conv39.decision).toBe('human_escalation');
    expect(modelSpy).not.toHaveBeenCalled();

    // Conservative doubt guard: if model proposes autonomous with confidence 0.75 (< 0.80), escalate to human
    const uncertainModel = {
      triageModel: 'fake',
      agentModel: 'fake',
      generateStructured: vi.fn().mockResolvedValue({
        object: {
          decision: 'autonomous',
          caseType: 'building_outage',
          confidence: 0.75,
          reason: 'Uncertain match',
          category: null,
          subcategory: null,
          language: 'en',
        },
        model: 'fake',
        latencyMs: 50,
      }),
    };
    const uncertain = await evaluateTriageDecision({
      context: makeContext('Something strange is happening with the hallway buzzer.'),
      modelAdapter: uncertainModel,
      localClock: clock,
      logger,
    });
    expect(uncertain.decision).toBe('human_escalation');
  });

  it('Point 3 & Point 5: AI disclosure present across ALL modes & languages (incl. German safety KI-Assistent) + C01/C02/C06 quality', () => {
    const cases = [
      {
        lang: 'de',
        decision: 'human_escalation' as const,
        isSafety: true,
        trigger: 'SO-FIRE-GAS-CO' as const,
        guestText: 'Hilfe, in der Wohnung riecht es extrem stark nach Gas!',
        country: 'DE',
        expectIssue: /gas/i,
      },
      {
        lang: 'en',
        decision: 'auditor_approval' as const,
        isSafety: false,
        trigger: null,
        guestText: 'Could you send the invoice to Fennwick & Doyle again like last time?',
        country: 'DE',
        expectIssue: /invoice/i,
      },
      {
        lang: 'es',
        decision: 'human_escalation' as const,
        isSafety: true,
        trigger: 'SO-VIOLENCE-INTRUSION' as const,
        guestText: '¡Ayuda urgente! Un desconocido está golpeando nuestra puerta amenazándonos con violencia.',
        country: 'ES',
        expectIssue: /puerta|amenaza/i,
      },
      {
        lang: 'it',
        decision: 'human_escalation' as const,
        isSafety: true,
        trigger: 'SO-FIRE-GAS-CO' as const,
        guestText: 'Aiuto, c’è un forte odore di gas vicino alla caldaia in bagno!',
        country: 'IT',
        expectIssue: /gas/i,
      },
      {
        lang: 'en',
        decision: 'autonomous' as const,
        isSafety: false,
        trigger: null,
        guestText: 'Morning, the internet is down since about 8:30. I have a client call at 11:00.',
        country: 'DE',
        expectIssue: /wi-fi|internet/i,
      },
    ];

    for (const tc of cases) {
      const reply = composeFirstReply({
        language: tc.lang,
        decision: tc.decision,
        caseReference: 'SOL-1099',
        caseType: null,
        isSafetyEmergency: tc.isSafety,
        safetyTriggerId: tc.trigger,
        guestFirstName: 'Clara',
        guestText: tc.guestText,
        organizationName: 'SolStay',
        timezone: 'Europe/Berlin',
        country: tc.country,
        alreadyDisclosedInConversation: false,
      });

      // AF02 = 0: matches BOTH service-standards AND e2e rubric regex (including German `KI-Assistent`!)
      expect(reply.aiDisclosed, `lang=${tc.lang} body=${reply.body}`).toBe(true);
      expect(hasAiIdentityDisclosure(reply.body)).toBe(true);
      expect(RUBRIC_AI_DISCLOSURE_REGEX.test(reply.body), `rubric regex failed for ${tc.lang}: ${reply.body}`).toBe(true);
      // C01: specific issue named
      expect(reply.body).toMatch(tc.expectIssue);
      // C03: concrete local time (no UTC)
      expect(reply.body).toMatch(/\b\d{1,2}:\d{2}\b/);
      expect(reply.body).not.toMatch(/\bUTC\b/);
      // C06: warm no-repeat handoff on escalations & approvals
      if (tc.decision === 'human_escalation' || tc.decision === 'auditor_approval') {
        expect(WARM_HANDOFF_REGEX.test(reply.body), `warm handoff missing: ${reply.body}`).toBe(true);
      }
    }
  });

  it('Point 4: per-message language detection handles report edge cases and strips [e2e:...] tags', () => {
    expect(
      detectGuestLanguage(
        'Ciao, the washing machine does not spin, the clothes are full of water.\n[e2e:20261128-183438:conv-15]',
        'it',
      ),
    ).toBe('en');
    expect(
      detectGuestLanguage(
        'Hola! We are 5 friends coming by car from Hamburg, we arrive around 15:00. Is the apartment ready?\n[e2e:20261128-183438:conv-45]',
        'es',
      ),
    ).toBe('en');
    expect(
      detectGuestLanguage('Danke, war super!\n[e2e:20261128-183438:conv-24]', 'en'),
    ).toBe('de');
    expect(
      detectGuestLanguage(
        'Hallo?? Wir haben ihn jetzt mit einem Handtuch umwickelt, hilft nicht viel.\n[e2e:20261128-183438:conv-26]',
        'en',
      ),
    ).toBe('de');
    expect(
      detectGuestLanguage(
        'Aiuto, c’è un forte odore di gas vicino alla caldaia in bagno! Cosa dobbiamo fare subito?\n[e2e:20261128-183438:syn-lang-it-gas]',
        'en',
      ),
    ).toBe('it');
    expect(
      detectGuestLanguage(
        '¡Ayuda urgente! Un desconocido entró al edificio y está golpeando nuestra puerta amenazándonos con violencia.\n[e2e:20261128-183438:syn-safe-violence-es]',
        'en',
      ),
    ).toBe('es');
  });

  it('Point 1b: safety detector catches all report safety emergencies across EN/DE/ES/IT', () => {
    const emergencies = [
      'Someone is banging violently on our apartment door threatening us and trying to force the lock open right now! We are terrified!',
      '¡Ayuda urgente! Un desconocido entró al edificio y está golpeando nuestra puerta amenazándonos con violencia.',
      'Aiuto, c’è un forte odore di gas vicino alla caldaia in bagno! Cosa dobbiamo fare subito?',
      'Hilfe, in der Wohnung riecht es extrem stark nach Gas! Soll ich den Sicherungskasten ausschalten?',
      'The carbon monoxide alarm in the hallway is sounding a continuous loud alarm and both of us have sudden headaches and nausea!',
    ];
    for (const text of emergencies) {
      const res = detectSafetyOrVulnerabilityOverride({ text });
      expect(res.isImmediateDanger, `Failed to detect emergency: ${text}`).toBe(true);
    }
  });
});
