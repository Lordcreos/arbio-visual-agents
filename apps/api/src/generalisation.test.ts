/**
 * Generalisation & data-driven architecture proof suite.
 *
 * 1. Static audit: greps `apps/api/src/triage/`, `apps/api/src/providers/`, and
 *    `apps/api/src/agents/` (all non-test `.ts` files) and FAILS on any hardcoded
 *    Arbio / Berlin / Vienna / S01-S14 / building / router / staff-ID / EUR-amount literals.
 * 2. Synthetic second-organization tests (SolStay in Lisbon, Portugal):
 *    - Wi-Fi first reply contains zero Arbio facts and only Lisbon runtime data
 *    - Dynamic triage prompt uses organization name (`SolStay`), never `Arbio`
 *    - Free-string city, `Europe/Lisbon` timezone, `defaultQueueRef`, and policy percentage caps
 *    - Unknown case type / missing playbook => `human_escalation` (never `autonomous`)
 *    - Stale KB reliance => Verifier blocks (`passed: false`)
 *    - Multilingual (DE/ES/EN/IT/FR) unconfirmed-promise guard catches technician/refund/amount claims
 *    - `detectedLanguage` respected on consolidated updates with localized deterministic fallback
 *    - Per-request unit secrets redacted from `openJobs[].notes` and model prompts
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CaseCatalog,
  CompensationPolicy,
  FirstReplyTemplates,
  KbEntry,
  Playbook,
  Routing,
  SERVICE_KINDS,
  TriageRules,
} from '@arbio/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { ModelAdapter } from './agents/model-adapter.js';
import {
  checkOutgoingHonesty,
  detectStaleKbUsage,
  executeOperationsBranch,
  executeVerifierGate,
  generateConsolidatedGuestUpdate,
  validateKnowledgeRefs,
  type VersionAwareToolCaller,
} from './agents/step-executors.js';
import { createLogger } from './logger.js';
import { evaluateCompensationPolicy } from './providers/compensation-calc.js';
import { dispatchToSimulatedProvider } from './providers/maintenance.sim.js';
import { generateSimulatedCouponCode } from './providers/payments.sim.js';
import {
  getLocalClock,
  resolveDefaultQueueRef,
  resolveRouting,
} from './providers/routing-resolver.js';
import {
  attachContextSecrets,
  buildPromptSafeContext,
  filterRelevantKbEntries,
  type CaseContext,
  type OrgKnowledgeBundle,
} from './triage/context-loader.js';
import { evaluateTriageDecision } from './triage/engine.js';
import {
  composeFirstReply,
  selectVerifiedKbFactForFirstReply,
} from './triage/first-reply.js';
import { buildTriageSystemPrompt } from './triage/model.js';

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const OWNED_FOLDERS = ['triage', 'providers', 'agents'] as const;

function collectProductionTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectProductionTsFiles(full));
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('generalisation static grep audit (triage/, providers/, agents/)', () => {
  const FORBIDDEN_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
    { label: 'Situation IDs S01..S14', regex: /\bS(?:0[1-9]|1[0-4])\b/ },
    // Allow npm workspace scope `@arbio/contracts`, forbid `Arbio` anywhere else in logic/strings/comments
    { label: 'Arbio brand literal', regex: /(?<!@)\barbio\b/i },
    { label: 'ARB- prefix literal', regex: /\bARB-/ },
    { label: 'Berlin literal', regex: /\bBerlin\b/i },
    { label: 'Vienna literal', regex: /\bVienna\b/i },
    { label: 'Brandl literal', regex: /\bBrandl\b/i },
    { label: 'Kanalblick literal', regex: /\bKanalblick\b/i },
    { label: 'Lindenhof literal', regex: /\bLindenhof\b/i },
    { label: 'FRITZ literal', regex: /\bFRITZ\b/i },
    {
      label: 'Known Arbio staff IDs',
      regex:
        /\b(?:6213096e4461829f8814e3d4|ee1603d1d91df0af67ac0065|0f4b0b0bd3d1d4ea1f71edbf|17f8847be6bf83c9f64c669a|b70fe5232d0d2703da973a5d|dd54e7d341657b56b714fe19|2aec7d45f8cb75e49400c780|fb7bdca5867c9faacdfdf684|7744564f62565b04b93a2314|2fcb089de60880a30459fbe0)\b/i,
    },
    { label: 'Known Arbio dataset resource IDs', regex: /\b(?:kne|rsv|unt|prp|bld)-[0-9a-f]{12}\b/i },
    { label: 'Known Arbio KB IDs', regex: /\b(?:KAN-12-WIFI|LIN-PLANNED-WORKS|HOF-SMOKE)\b/i },
    { label: 'Hardcoded EUR amounts', regex: /\b\d+(?:[.,]\d+)?\s*EUR\b/i },
    {
      label: 'Hardcoded compensation constants/rules',
      regex: /\b(?:L1_MAX_PCT|L2_MAX_PCT|R-HEATING-NIGHT|R-HOT-WATER-HEATING-PARTIAL-DAY|R-NO-RULE-MANUAL|CASE_ADDENDUM|getBerlinLocalClock)\b/,
    },
  ];

  it('contains zero demo/Arbio/city/staff/EUR hardcodes across triage/, providers/, and agents/', () => {
    const violations: string[] = [];

    for (const folder of OWNED_FOLDERS) {
      const files = collectProductionTsFiles(path.join(SRC_DIR, folder));
      expect(files.length).toBeGreaterThan(0);

      for (const filePath of files) {
        const rel = path.relative(SRC_DIR, filePath);
        const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);

        for (let idx = 0; idx < lines.length; idx += 1) {
          const line = lines[idx] ?? '';
          for (const rule of FORBIDDEN_PATTERNS) {
            if (rule.regex.test(line)) {
              violations.push(`${rel}:${idx + 1} [${rule.label}] -> ${line.trim()}`);
            }
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('deleted triage/contracts-v2.ts duplicate', () => {
    const triageFiles = collectProductionTsFiles(path.join(SRC_DIR, 'triage')).map((f) =>
      path.basename(f),
    );
    expect(triageFiles).not.toContain('contracts-v2.ts');
  });
});

// ---------- Synthetic Second Organization: SolStay (Lisbon, Portugal) ----------

function buildSolStayKnowledge(): OrgKnowledgeBundle {
  const routing = Routing.parse({
    version: 1,
    defaultQueueRef: 'sol-lisbon-desk',
    rules: [
      {
        id: 'lisbon_wifi_day',
        when: {
          caseTypes: ['wifi_outage'],
          city: 'Lisbon',
          localTime: { from: '08:00', to: '22:00' },
        },
        targets: [
          { ref: 'sol-lisbon-it', role: 'provider', channel: 'internal_queue' },
          { ref: 'sol-lisbon-desk', role: 'owner_of_case', channel: 'internal_queue' },
        ],
        doNotContact: ['sol-owner-alfama'],
        note: 'Lisbon local fiber support desk',
      },
    ],
  });

  const triage = TriageRules.parse({
    version: 1,
    minRuleConfidence: 0.65,
    rules: [
      {
        id: 'T1_emergency_pt',
        priority: 1,
        when: { anyKeywords: ['fire', 'gas leak', 'fogo', 'fuga de gás'] },
        decision: 'human_escalation',
        caseType: null,
        confidence: 0.99,
        reason: 'Immediate safety risk',
      },
      {
        id: 'T7_wifi_lisbon',
        priority: 50,
        when: { categories: ['wifi'], subcategories: ['connected_no_internet'] },
        decision: 'autonomous',
        caseType: 'wifi_outage',
        confidence: 0.9,
        reason: 'Known daytime connectivity playbook',
      },
    ],
  });

  const cases = CaseCatalog.parse({
    version: 1,
    cases: [
      {
        id: 'wifi_outage',
        title: 'Apartment internet outage',
        sourceRefs: ['PRD-27'],
        category: 'wifi',
        subcategories: ['connected_no_internet'],
        inScope: true,
        resolutionMode: 'autonomous',
        defaultPriority: 'high',
        signals: ['wifi', 'internet', 'sem internet'],
        requiredData: ['unit wifi details'],
        risks: ['remote work deadline'],
        playbookId: 'sol_wifi_playbook',
        rationale: 'Standard connectivity handling',
        handlingClass: 'B_handled_fix_pending',
      },
    ],
  });

  const wifiPlaybook = Playbook.parse({
    id: 'sol_wifi_playbook',
    version: 1,
    title: 'SolStay Wi-Fi Outage Playbook',
    caseTypes: ['wifi_outage'],
    sourceRefs: ['PRD-27'],
    safety: ['Never share outdated router credentials.'],
    steps: [
      {
        id: 'dispatch_it',
        agent: 'operations',
        tool: 'request_service',
        instruction: 'Log ticket to regional IT support queue.',
        waitFor: null,
        parallelGroup: null,
      },
      {
        id: 'comp_check',
        agent: 'compensation',
        tool: 'propose_compensation',
        instruction: 'Check compensation policy.',
        waitFor: null,
        parallelGroup: null,
      },
    ],
    approvalRequiredFor: ['request_refund'],
    closeConditions: ['guest_informed'],
    handlingClass: 'B_handled_fix_pending',
  });

  // Synthetic SolStay policy using contracts v2.1 percentage caps & declarative selectors directly
  const compensationPolicy = CompensationPolicy.parse({
    id: 'solstay_comp_v1',
    version: 1,
    simulation: {
      simulated: true,
      kind: 'commercial_policy',
      label: 'SolStay Test Commercial Policy',
    },
    currency: 'EUR',
    effectiveFrom: '2026-11-01',
    autoIssueMaxAmountMinor: 6000,
    tiers: [
      { level: 'auto', maxAmountMinor: 6000, maxPercentOfAccommodation: 15 },
      { level: 'auditor', maxAmountMinor: 20000, maxPercentOfAccommodation: 40 },
      { level: 'senior_finance', maxAmountMinor: 80000, maxPercentOfAccommodation: 100 },
    ],
    ignoredFactors: ['review_threat'],
    refundsRequireApproval: true,
    rules: [
      {
        id: 'SOL-WIFI-DAY',
        caseTypes: ['wifi_outage'],
        kind: 'coupon',
        basis: 'percent_of_nightly_rate',
        amount: 50,
        maxAmountMinor: 8000,
        conditions: ['Daytime connectivity disruption'],
        validityDays: 60,
        approver: 'auto',
        when: { overnightAffected: false },
      },
      {
        id: 'SOL-WIFI-OVERNIGHT',
        caseTypes: ['wifi_outage'],
        kind: 'discount',
        basis: 'percent_of_nightly_rate',
        amount: 100,
        maxAmountMinor: 20000,
        conditions: ['Overnight connectivity disruption'],
        validityDays: 60,
        approver: 'auditor',
        when: { overnightAffected: true },
      },
    ],
  });

  const firstReplyTemplates = FirstReplyTemplates.parse({
    version: 1,
    fallbackLanguage: 'en',
    emergencyNumbersByCountry: {
      PT: { general: '112' },
      DEFAULT: { general: '112' },
    },
    templates: [
      {
        id: 'sol_auto_en',
        kind: 'autonomous',
        language: 'en',
        caseType: null,
        body: 'Hi {guestFirstName}, SolStay opened case {caseReference} and our Lisbon desk is checking your apartment now.',
      },
      {
        id: 'sol_auto_wifi_en',
        kind: 'autonomous',
        language: 'en',
        caseType: 'wifi_outage',
        body: 'Hi {guestFirstName}, we opened case {caseReference} for your internet connection and are checking line status right away.',
      },
      {
        id: 'sol_appr_en',
        kind: 'auditor_approval',
        language: 'en',
        caseType: null,
        body: 'Hi {guestFirstName}, case {caseReference} is under review by a SolStay specialist.',
      },
      {
        id: 'sol_esc_en',
        kind: 'human_escalation',
        language: 'en',
        caseType: null,
        body: 'Hi {guestFirstName}, a SolStay team member is taking over case {caseReference} right now.',
      },
      {
        id: 'sol_fail_en',
        kind: 'failsafe',
        language: 'en',
        caseType: null,
        body: 'Hi {guestFirstName}, a SolStay colleague is handling case {caseReference} directly.',
      },
      {
        id: 'sol_miss_en',
        kind: 'handling_missed',
        language: 'en',
        caseType: null,
        body: 'Hi {guestFirstName}, case {caseReference} has been handed directly to our SolStay team.',
      },
    ],
  });

  const kbEntries: KbEntry[] = [
    KbEntry.parse({
      id: 'SOL-LIS-WIFI-CURRENT',
      sourceRef: 'sol-kb-101',
      title: 'Alfama Loft Fiber Router',
      body: 'This Lisbon apartment uses the MEO FiberGateway router (SSID SolStay-Alfama-5G).',
      appliesTo: ['sol-unit-alfama-3', 'wifi'],
      reliability: 'trusted',
      conflictsWith: [],
      note: null,
      supersedes: ['SOL-LIS-WIFI-OLD'],
    }),
    KbEntry.parse({
      id: 'SOL-LIS-WIFI-OLD',
      sourceRef: 'sol-kb-009',
      title: 'Old NOS Cable Modem',
      body: 'Legacy router NOS-Box-2022 uses SSID AlfamaLegacy-2G.',
      appliesTo: ['sol-unit-alfama-3', 'wifi'],
      reliability: 'stale',
      conflictsWith: [],
      note: 'Replaced in 2026',
    }),
    KbEntry.parse({
      id: 'SOL-LIS-EXPIRED-NOTICE',
      sourceRef: 'sol-kb-050',
      title: 'Old Street Works',
      body: 'Street works in 2025.',
      appliesTo: ['sol-unit-alfama-3'],
      reliability: 'trusted',
      conflictsWith: [],
      note: null,
      validUntil: '2025-01-01T00:00:00Z',
    }),
  ];

  return {
    loadedAtMs: Date.now(),
    triage,
    cases,
    routing,
    compensationPolicy,
    playbooks: new Map([[wifiPlaybook.id, wifiPlaybook]]),
    kbEntries,
    agentInstructions: new Map(),
    firstReplyTemplates,
  };
}

function buildSolStayContext(overrides?: Partial<CaseContext>): CaseContext {
  const knowledge = buildSolStayKnowledge();
  const relevantKbEntries = filterRelevantKbEntries(knowledge.kbEntries, {
    refs: ['sol-unit-alfama-3', 'sol-bld-alfama', 'sol-prp-lisbon'],
    category: 'wifi',
    subcategory: 'connected_no_internet',
    text: 'wifi down in Lisbon apartment',
  });

  const ctx: CaseContext = {
    organizationId: '00000000-0000-4000-a000-000000000099',
    organizationName: 'SolStay',
    caseData: {
      id: '00000000-0000-4000-8000-000000000201',
      reference: 'SOL-2001',
      conversationId: '00000000-0000-4000-8000-000000000202',
      reservationId: '00000000-0000-4000-8000-000000000203',
      intakeId: '00000000-0000-4000-8000-000000000204',
      category: 'wifi',
      subcategory: 'connected_no_internet',
      caseType: 'wifi_outage',
      playbookId: 'sol_wifi_playbook',
      playbookVersion: 1,
      priority: 'high',
      triageMode: 'autonomous',
      operationalStatus: 'in_progress',
      commercialStatus: 'not_assessed',
      controlMode: 'agents',
      waitingReason: null,
      waitingOn: null,
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    intake: {
      id: '00000000-0000-4000-8000-000000000204',
      summary: {
        category: 'wifi',
        subcategory: 'connected_no_internet',
        answers: [],
        freeText: 'Internet dropped before my meeting in Lisbon.',
        attachmentRefs: [],
        partial: false,
      },
      reportedUrgency: 'normal',
      preferredLanguage: 'en',
      channel: 'chat',
      submittedAt: new Date().toISOString(),
    },
    triageJob: null,
    existingTriage: {
      id: '00000000-0000-4000-8000-000000000205',
      decision: 'autonomous',
      caseType: 'wifi_outage',
      decidedBy: 'rules',
      reason: 'Known daytime connectivity playbook',
      confidence: 0.9,
      latencyMs: 12,
      decidedAt: new Date().toISOString(),
      language: 'en',
    },
    reservation: {
      id: '00000000-0000-4000-8000-000000000203',
      externalRef: 'sol-rsv-8801',
      customerUserId: '00000000-0000-4000-b000-000000000099',
      channelName: 'direct',
      lifecycleState: 'during_stay',
      paymentState: 'paid',
      arrivalDate: '2026-11-26',
      departureDate: '2026-11-30',
      checkInTime: '15:00',
      checkOutTime: '11:00',
      totalPriceMinor: 32_000,
      totalPriceCurrency: 'EUR',
      totalPaidMinor: 32_000,
      nights: 4,
      estimatedNightlyMinor: 8_000,
      guestFirstName: 'Ines',
      guestFullName: 'Ines Monteiro',
      preferredLanguage: 'en',
      composition: { adults: 1, children: 0, infants: 0, pets: 0, numberOfGuests: 1 },
      guestNotes: null,
      cancellationPolicy: 'moderate',
    },
    unit: {
      id: '00000000-0000-4000-8000-000000000206',
      externalRef: 'sol-unit-alfama-3',
      pmsId: 'lis.alfama.3',
      parentPmsId: 'lis.alfama',
      name: 'Alfama Terrace Loft 3',
      unitType: 'apartment',
      floor: 3,
      locationInBuilding: 'Top floor',
      maxOccupancy: 2,
      maxPetsAllowed: 0,
      technical: { timezone: 'Europe/Lisbon' },
      wifiSsid: 'SolStay-Alfama-5G',
      wifiRouterLocation: 'Living room shelf',
      operationalNotes: null,
    },
    propertyHierarchy: [
      {
        externalRef: 'sol-bld-alfama',
        layer: 'building',
        pmsId: 'lis.alfama',
        parentPmsId: 'lis',
        name: 'Alfama Residence',
        city: 'Lisbon',
        country: 'PT',
        timezone: 'Europe/Lisbon',
        fullAddress: 'Rua de São Miguel 14, Lisbon',
        operationalNotes: null,
      },
    ],
    city: 'Lisbon',
    country: 'PT',
    timezone: 'Europe/Lisbon',
    buildingExternalRef: 'sol-bld-alfama',
    propertyExternalRef: 'sol-prp-lisbon',
    openJobs: [],
    recentMessages: [],
    serviceRequests: [],
    compensations: [],
    approvalRequests: [],
    humanTasks: [],
    evidence: [],
    tasks: [],
    conversationControl: { mode: 'agents', controlVersion: 0, ownerUserId: null, handbackSummary: null },
    relevantKbEntries,
    knowledge,
    ...overrides,
  };

  attachContextSecrets(ctx, ['LisbonSecretWifiPass!77', '4829#']);
  return ctx;
}

describe('synthetic second organization (SolStay in Lisbon) & architecture proofs', () => {
  it('first reply for a wifi case in Lisbon contains no Arbio facts and uses current Lisbon KB + template', () => {
    const ctx = buildSolStayContext();
    const verifiedFact = selectVerifiedKbFactForFirstReply(ctx);

    expect(verifiedFact).not.toBeNull();
    expect(verifiedFact?.entryId).toBe('SOL-LIS-WIFI-CURRENT');
    expect(verifiedFact?.summary).toContain('SolStay-Alfama-5G');

    const reply = composeFirstReply({
      language: 'en',
      decision: 'autonomous',
      caseReference: ctx.caseData.reference,
      caseType: 'wifi_outage',
      isSafetyEmergency: false,
      guestFirstName: ctx.reservation.guestFirstName,
      templates: ctx.knowledge.firstReplyTemplates,
      country: ctx.country,
      verifiedKbFact: verifiedFact,
    });

    expect(reply.templateId).toBe('sol_auto_wifi_en');
    expect(reply.knowledgeRefs).toEqual(['SOL-LIS-WIFI-CURRENT']);
    expect(reply.body).toContain('SOL-2001');
    expect(reply.body).toContain('SolStay-Alfama-5G');
    // Zero Arbio / Berlin / Vienna / legacy facts
    expect(reply.body).not.toMatch(/Arbio|Brandl|Kanalblick|Lindenhof|FRITZ|KB12|Berlin|Vienna|AlfamaLegacy/i);

    // Emergency reply uses Portugal emergency number (112), no Austria/Germany labels
    const emergencyReply = composeFirstReply({
      language: 'en',
      decision: 'human_escalation',
      caseReference: ctx.caseData.reference,
      caseType: null,
      isSafetyEmergency: true,
      guestFirstName: ctx.reservation.guestFirstName,
      templates: ctx.knowledge.firstReplyTemplates,
      country: 'PT',
    });
    expect(emergencyReply.body).toContain('112');
    expect(emergencyReply.body).not.toMatch(/Austria|Germany|144|122/i);
  });

  it('triage prompt, routing, timezone, coupon prefix, maintenance kinds, and compensation caps are 100% data-driven', async () => {
    const ctx = buildSolStayContext();

    // Dynamic triage prompt uses SolStay, not Arbio
    const sysPrompt = buildTriageSystemPrompt(ctx);
    expect(sysPrompt).toContain('SolStay');
    expect(sysPrompt).not.toMatch(/arbio/i);

    // IANA timezone clock for Lisbon works cleanly
    const lisbonClock = getLocalClock('Europe/Lisbon', new Date('2026-11-28T10:30:00Z'));
    expect(lisbonClock).toEqual({ day: 'sat', hhmm: '10:30' });

    // Routing resolves Lisbon rule & org defaultQueueRef
    const route = resolveRouting(ctx.knowledge.routing, {
      caseType: 'wifi_outage',
      category: 'wifi',
      city: 'Lisbon',
      language: 'en',
      local: lisbonClock,
    });
    expect(route.primaryProviderRef).toBe('sol-lisbon-it');
    expect(route.doNotContact).toContain('sol-owner-alfama');
    expect(resolveDefaultQueueRef(ctx.knowledge.routing)).toBe('sol-lisbon-desk');

    // Policy percentage cap from SolStay data (15% L1, 40% L2):
    // 50% of 8000 = 4000 minor = 12.5% of 32000 (<= 6000 & <= 15% -> auto!)
    const l1Ok = evaluateCompensationPolicy({
      policy: ctx.knowledge.compensationPolicy,
      caseType: 'wifi_outage',
      accommodationMinor: 32_000,
      nightlyRateMinor: 8_000,
      currency: 'EUR',
      channelName: 'direct',
      paymentState: 'paid',
      overnightAffected: false,
    });
    expect(l1Ok.rule?.id).toBe('SOL-WIFI-DAY');
    expect(l1Ok.amountMinor).toBe(4_000);
    expect(l1Ok.canAutoIssueCoupon).toBe(true);

    // Same 4000 minor on a 20000 stay = 20% > SolStay's 15% L1 cap -> escalated to auditor!
    const l1PctExceeded = evaluateCompensationPolicy({
      policy: ctx.knowledge.compensationPolicy,
      caseType: 'wifi_outage',
      accommodationMinor: 20_000,
      nightlyRateMinor: 8_000,
      currency: 'EUR',
      channelName: 'direct',
      paymentState: 'paid',
      overnightAffected: false,
    });
    expect(l1PctExceeded.effectiveApprover).toBe('auditor');
    expect(l1PctExceeded.canAutoIssueCoupon).toBe(false);

    // Declarative overnightAffected selects SOL-WIFI-OVERNIGHT without hardcoded rule names
    const overnight = evaluateCompensationPolicy({
      policy: ctx.knowledge.compensationPolicy,
      caseType: 'wifi_outage',
      accommodationMinor: 32_000,
      nightlyRateMinor: 8_000,
      currency: 'EUR',
      channelName: 'direct',
      paymentState: 'paid',
      overnightAffected: true,
    });
    expect(overnight.rule?.id).toBe('SOL-WIFI-OVERNIGHT');
    expect(overnight.amountMinor).toBe(8_000);
    expect(overnight.effectiveApprover).toBe('auditor');

    // Coupon code uses tenant prefix (never hardcoded ARBIO)
    const coupon = generateSimulatedCouponCode('SOL');
    expect(coupon).toMatch(/^SOL-TEST-/);
    expect(coupon).not.toContain('ARBIO');

    // Simulated maintenance provider accepts all 9 contract ServiceKinds
    for (const kind of SERVICE_KINDS) {
      const receipt = await dispatchToSimulatedProvider(
        {
          serviceRequestId: '00000000-0000-4000-8000-000000000333',
          providerRef: 'sol-lisbon-it',
          kind,
          description: `Test dispatch ${kind}`,
        },
        0,
      );
      expect(receipt.acceptedBySystem).toBe(true);
      expect(receipt.simulation.simulated).toBe(true);
    }
  });

  it('unknown case type or missing playbook ALWAYS forces human_escalation (B2)', async () => {
    const ctx = buildSolStayContext({
      caseData: {
        ...buildSolStayContext().caseData,
        category: 'other',
        subcategory: null,
        caseType: null,
        playbookId: null,
      },
      intake: {
        id: '00000000-0000-4000-8000-000000000204',
        summary: {
          category: 'other',
          subcategory: null,
          answers: [],
          freeText: 'The courtyard elevator stopped between floors 2 and 3.',
          attachmentRefs: [],
          partial: false,
        },
        reportedUrgency: 'normal',
        preferredLanguage: 'en',
        channel: 'chat',
        submittedAt: new Date().toISOString(),
      },
      existingTriage: null,
    });

    const overconfidentModel: ModelAdapter = {
      triageModel: 'gemini-fast',
      agentModel: 'gemini-main',
      generateStructured: vi.fn().mockResolvedValue({
        object: {
          category: 'other',
          subcategory: null,
          decision: 'autonomous',
          caseType: 'elevator_stuck', // not in SolStay catalog & no playbook!
          confidence: 0.98,
          language: 'en',
          reason: 'Elevator issue',
        },
        model: 'gemini-fast',
        latencyMs: 120,
        inputTokens: 100,
        outputTokens: 40,
      }),
    };

    const outcome = await evaluateTriageDecision({
      context: ctx,
      modelAdapter: overconfidentModel,
      localClock: { day: 'sat', hhmm: '11:00' },
      logger: createLogger(() => undefined),
    });

    expect(outcome.decision).toBe('human_escalation');
    expect(outcome.reason).toMatch(/not in the organization case catalog|escalating to human/i);
  });

  it('stale KB reliance blocks Verifier and expired/superseded KB entries are filtered (I2, I6)', async () => {
    const ctx = buildSolStayContext();

    // I6: filterRelevantKbEntries excludes expired SOL-LIS-EXPIRED-NOTICE and superseded SOL-LIS-WIFI-OLD
    const filteredIds = ctx.relevantKbEntries.map((k) => k.id);
    expect(filteredIds).toContain('SOL-LIS-WIFI-CURRENT');
    expect(filteredIds).not.toContain('SOL-LIS-WIFI-OLD');
    expect(filteredIds).not.toContain('SOL-LIS-EXPIRED-NOTICE');

    // I2: detectStaleKbUsage catches reliance on stale router/SSID from SOL-LIS-WIFI-OLD
    const staleInText = detectStaleKbUsage({
      texts: ['Please connect to AlfamaLegacy-2G on the NOS-Box-2022 router.'],
      kbEntries: ctx.knowledge.kbEntries,
    });
    expect(staleInText.staleKbUsed).toBe(true);
    expect(staleInText.offendingEntryIds).toContain('SOL-LIS-WIFI-OLD');

    // I2: validateKnowledgeRefs rejects stale/expired refs and accepts current trusted refs
    expect(validateKnowledgeRefs(['SOL-LIS-WIFI-CURRENT'], ctx.knowledge.kbEntries).valid).toBe(true);
    const badRefs = validateKnowledgeRefs(['SOL-LIS-WIFI-OLD', 'NON-EXISTENT'], ctx.knowledge.kbEntries);
    expect(badRefs.valid).toBe(false);
    expect(badRefs.invalidRefs).toEqual(['SOL-LIS-WIFI-OLD', 'NON-EXISTENT']);

    // I2: executeVerifierGate actually computes staleKbUsed and BLOCKS when outgoing text uses stale KB
    const verifyToolMock = vi.fn().mockResolvedValue({
      status: 'ok',
      output: { evidenceId: '00000000-0000-4000-8000-000000000901', passed: false },
      caseVersion: 2,
      eventIds: [],
      replayed: false,
    });
    const fakeToolCaller: VersionAwareToolCaller = { call: verifyToolMock };

    const verResult = await executeVerifierGate({
      context: ctx,
      runId: '00000000-0000-4000-8000-000000000902',
      toolCaller: fakeToolCaller,
      opsResult: null,
      compResult: null,
      outgoingGuestText: 'Try reconnecting to AlfamaLegacy-2G right away.',
      knowledgeRefs: ['SOL-LIS-WIFI-OLD'],
    });

    expect(verResult.passed).toBe(false);
    expect(verResult.requiresAuditorApproval).toBe(true);
    const staleItem = verResult.checklist.find((c) => c.item === 'no_stale_kb_relied_on');
    expect(staleItem?.passed).toBe(false);
    const refsItem = verResult.checklist.find((c) => c.item === 'knowledge_refs_valid');
    expect(refsItem?.passed).toBe(false);
  });

  it('catches unconfirmed technician, refund, and amount promises in German, Spanish, English, Italian, and French (I2, I7)', async () => {
    // German unconfirmed technician arrival
    const deTech = checkOutgoingHonesty({
      text: 'Der Techniker kommt um 15:00 Uhr in Ihre Wohnung.',
      hasAcceptedService: false,
      hasConfirmedRefund: false,
      hasIssuedCoupon: false,
    });
    expect(deTech.honest).toBe(false);
    expect(deTech.violations[0]).toContain('(DE)');

    // German unconfirmed refund paid
    const deRefund = checkOutgoingHonesty({
      text: 'Ihre Erstattung wurde bereits überwiesen.',
      hasAcceptedService: false,
      hasConfirmedRefund: false,
      hasIssuedCoupon: false,
    });
    expect(deRefund.honest).toBe(false);

    // Spanish unconfirmed technician arrival
    const esTech = checkOutgoingHonesty({
      text: 'El técnico llegará a las 16:00 para revisar la caldera.',
      hasAcceptedService: false,
      hasConfirmedRefund: false,
      hasIssuedCoupon: false,
    });
    expect(esTech.honest).toBe(false);
    expect(esTech.violations[0]).toContain('(ES)');

    // Spanish unconfirmed compensation approval
    const esComp = checkOutgoingHonesty({
      text: 'Hemos aprobado un reembolso de 80 EUR por las molestias.',
      hasAcceptedService: false,
      hasConfirmedRefund: false,
      hasIssuedCoupon: false,
    });
    expect(esComp.honest).toBe(false);

    // Italian & French unconfirmed promises
    expect(
      checkOutgoingHonesty({
        text: 'Il tecnico arriverà alle 14:30.',
        hasAcceptedService: false,
        hasConfirmedRefund: false,
        hasIssuedCoupon: false,
      }).honest,
    ).toBe(false);
    expect(
      checkOutgoingHonesty({
        text: 'Le remboursement a été versé sur votre compte.',
        hasAcceptedService: false,
        hasConfirmedRefund: false,
        hasIssuedCoupon: false,
      }).honest,
    ).toBe(false);

    // Honest text passes cleanly
    expect(
      checkOutgoingHonesty({
        text: 'Hemos enviado la solicitud al equipo técnico; te confirmaremos la hora en cuanto la acepten.',
        hasAcceptedService: false,
        hasConfirmedRefund: false,
        hasIssuedCoupon: false,
      }).honest,
    ).toBe(true);

    // generateConsolidatedGuestUpdate rejects dishonest model text and falls back to localized Spanish update (I7)
    const ctx = buildSolStayContext({
      existingTriage: {
        ...buildSolStayContext().existingTriage!,
        language: 'es',
      },
    });
    const dishonestModel: ModelAdapter = {
      triageModel: 'gemini-fast',
      agentModel: 'gemini-main',
      generateStructured: vi.fn().mockResolvedValue({
        object: {
          message: 'Hola Ines, el técnico está confirmado y llegará a las 14:00 sin falta.',
        },
        model: 'gemini-main',
        latencyMs: 180,
        inputTokens: 120,
        outputTokens: 30,
      }),
    };

    const update = await generateConsolidatedGuestUpdate({
      context: ctx,
      modelAdapter: dishonestModel,
      opsSummary: 'Solicitud enviada al equipo de soporte.',
      compSummary: '',
      outcomeSummary: 'Te avisaremos en cuanto recibamos confirmación.',
    });

    expect(update.language).toBe('es');
    expect(update.body).toContain('Hola Ines');
    expect(update.body).not.toContain('llegará a las 14:00');
  });

  it('redacts real unit secrets from openJobs[].notes and Operations dispatch descriptions (I5, B1)', async () => {
    const ctx = buildSolStayContext({
      openJobs: [
        {
          id: '00000000-0000-4000-8000-000000000401',
          externalRef: 'sol-job-1',
          name: 'Fiber check',
          department: 'maintenance',
          status: 'not_started',
          scheduledDate: '2026-11-28',
          scheduledTime: '10:00',
          finishedAt: null,
          assignees: [],
          notes: 'Wifi: SolStay-Alfama-5G / LisbonSecretWifiPass!77 and lock 4829#',
        },
      ],
    });

    const promptSafe = JSON.stringify(buildPromptSafeContext(ctx));
    expect(promptSafe).not.toContain('LisbonSecretWifiPass!77');
    expect(promptSafe).not.toContain('4829#');

    // Operations branch dispatches cleanly with no hardcoded KAN-12-WIFI-OLD literal
    const capturedDescriptions: string[] = [];
    const fakeToolCaller: VersionAwareToolCaller = {
      async call(req) {
        if (req.tool === 'request_service') {
          const inp = req.input as { description: string };
          capturedDescriptions.push(inp.description);
          return {
            status: 'ok',
            output: { serviceRequestId: '00000000-0000-4000-8000-000000000501', status: 'requested' },
            caseVersion: 2,
            eventIds: [],
            replayed: false,
          };
        }
        return { status: 'ok', output: {}, caseVersion: 2, eventIds: [], replayed: false };
      },
    };

    const opsRes = await executeOperationsBranch({
      context: ctx,
      taskId: '00000000-0000-4000-8000-000000000500',
      runId: '00000000-0000-4000-8000-000000000502',
      toolCaller: fakeToolCaller,
      modelAdapter: { triageModel: 'fake', agentModel: 'fake', generateStructured: vi.fn() },
      logger: createLogger(() => undefined),
      localClock: { day: 'sat', hhmm: '10:30' },
      useModelDiagnosis: false,
    });

    expect(opsRes.serviceRequestIds).toHaveLength(1);
    expect(capturedDescriptions[0]).not.toMatch(/KAN-12-WIFI-OLD|kne-4ce8284acf81/i);
  });
});
