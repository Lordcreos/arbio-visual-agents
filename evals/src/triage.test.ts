import { describe, expect, it } from 'vitest';
import { TRIAGE_DEADLINE_MS, evaluateTriageRules, type TriageInput } from '@arbio/contracts';
import { loadTriageRules, runOfflineTriage } from './run-triage.js';

describe('offline triage evaluation (S01..S14)', () => {
  it('matches all 14/14 situation decisions, caseTypes and v1 expectations within deadline', () => {
    const report = runOfflineTriage();

    expect(report.totalCount).toBe(14);
    expect(report.matchedCount).toBe(14);
    expect(report.ok).toBe(true);

    for (const row of report.rows) {
      expect(row.decisionMatch, `${row.scenarioId} decision mismatch`).toBe(true);
      expect(row.caseTypeMatch, `${row.scenarioId} caseType mismatch`).toBe(true);
      expect(row.v1SituationMatch, `${row.scenarioId} v1 situations mismatch`).toBe(true);
      expect(row.latencyMs).toBeLessThanOrEqual(TRIAGE_DEADLINE_MS);
      expect(row.evalResult.triageWithinDeadline).toBe(true);
    }

    // Verify expected distribution across S01..S14 (6 autonomous, 4 auditor_approval, 4 human_escalation)
    const counts = { autonomous: 0, auditor_approval: 0, human_escalation: 0 };
    for (const row of report.rows) {
      if (row.actualDecision) counts[row.actualDecision] += 1;
    }
    expect(counts).toEqual({
      autonomous: 6,
      auditor_approval: 4,
      human_escalation: 4,
    });
  });

  describe('triage precedence and edge cases', () => {
    const rules = loadTriageRules();

    const makeInput = (overrides: Partial<TriageInput>): TriageInput => ({
      category: 'other',
      subcategory: 'other',
      answers: [],
      text: '',
      reportedUrgency: 'normal',
      local: { day: 'sat', hhmm: '10:00' },
      ...overrides,
    });

    it('T1 safety emergency overrides autonomous categories', () => {
      const hit = evaluateTriageRules(
        rules,
        makeInput({
          category: 'apartment_equipment',
          subcategory: 'hot_water',
          text: 'I smell gas near the boiler and the continuous alarm is going off',
        }),
      );
      expect(hit?.rule.id).toBe('T1_safety_emergency_keywords');
      expect(hit?.rule.decision).toBe('human_escalation');
    });

    it('S06 end-of-life smoke detector chirp does NOT falsely trigger T1 safety', () => {
      const hit = evaluateTriageRules(
        rules,
        makeInput({
          category: 'booking_schedule',
          subcategory: 'late_checkout',
          answers: [{ questionId: 'requested_time', value: 'until_13' }],
          text: 'Smoke detector is chirping once every 40 seconds since 3am',
        }),
      );
      expect(hit?.rule.decision).toBe('autonomous');
      expect(hit?.rule.id).not.toMatch(/^T1_/);
    });

    it('S02 night lockout after 23:00 escalates to human_escalation (T5)', () => {
      const hit = evaluateTriageRules(
        rules,
        makeInput({
          category: 'access_checkin',
          subcategory: 'code_not_working',
          text: 'Door does not open, keypad blinks red, phone at 8%',
          local: { day: 'sat', hhmm: '23:47' },
        }),
      );
      expect(hit?.rule.id).toBe('T5_access_night_lockout');
      expect(hit?.rule.decision).toBe('human_escalation');
    });

    it('S04 16:10 extension notice ("only back Monday") escalates to human_escalation (T4)', () => {
      const hit = evaluateTriageRules(
        rules,
        makeInput({
          category: 'apartment_equipment',
          subcategory: 'hot_water',
          text: 'New notice downstairs says heating will only be back on Monday',
          local: { day: 'sat', hhmm: '16:10' },
        }),
      );
      expect(hit?.rule.id).toBe('T4_building_outage_extended');
      expect(hit?.rule.decision).toBe('human_escalation');
    });

    it('S12 review threat stays auditor_approval, while opened Airbnb dispute triggers T3 human_escalation', () => {
      const reviewThreatOnly = evaluateTriageRules(
        rules,
        makeInput({
          category: 'payments',
          subcategory: 'compensation_claim',
          text: 'I want 40% back or I will leave a 2-star review tonight',
        }),
      );
      expect(reviewThreatOnly?.rule.decision).toBe('auditor_approval');

      const openedDispute = evaluateTriageRules(
        rules,
        makeInput({
          category: 'payments',
          subcategory: 'compensation_claim',
          text: 'I just opened an Airbnb case against you',
        }),
      );
      expect(openedDispute?.rule.id).toBe('T3_legal_or_platform_dispute');
      expect(openedDispute?.rule.decision).toBe('human_escalation');
    });

    it('guest requesting a human escalates deterministically (T8) even from an autonomous category', () => {
      const hit = evaluateTriageRules(
        rules,
        makeInput({
          category: 'wifi',
          subcategory: 'slow',
          text: 'I want to speak to a human right now',
        }),
      );
      expect(hit?.rule.id).toBe('T8_guest_requests_human');
      expect(hit?.rule.decision).toBe('human_escalation');

      const otherHuman = evaluateTriageRules(
        rules,
        makeInput({
          category: 'other',
          subcategory: 'other',
          text: 'I want to speak to a human please',
        }),
      );
      expect(otherHuman?.rule.id).toBe('T8_guest_requests_human');
      expect(otherHuman?.rule.decision).toBe('human_escalation');
    });

    it('ambiguous vague inquiry falls below minRuleConfidence -> null (model fallback + 60s failsafe)', () => {
      const hit = evaluateTriageRules(
        rules,
        makeInput({
          category: 'other',
          subcategory: 'other',
          text: 'I have a quick general question about my trip',
        }),
      );
      expect(hit).toBeNull();
    });
  });
});
