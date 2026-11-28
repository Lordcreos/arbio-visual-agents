import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  FIRST_REPLY_DEADLINE_MS,
  FIRST_REPLY_TEMPLATE_KINDS,
  FirstReplyTemplates,
  HANDLING_DEADLINE_MS,
  TRIAGE_DEADLINE_MS,
  TRIAGE_DECISION_BUDGET_MS,
  decideTriage,
  escalateOnly,
  evaluateTriageRules,
  pickFirstReplyTemplate,
  requiresRetriage,
  type TriageInput,
} from '@arbio/contracts';
import { KNOWLEDGE_DIR } from './paths.js';
import { loadTriageRules, runOfflineTriage } from './run-triage.js';

describe('offline triage evaluation (S01..S14)', () => {
  it('matches all 14/14 situation decisions, caseTypes, handlingClass and SLA budgets', () => {
    const report = runOfflineTriage();

    expect(report.totalCount).toBe(14);
    expect(report.matchedCount).toBe(14);
    expect(report.ok).toBe(true);

    for (const row of report.rows) {
      expect(row.decisionMatch, `${row.scenarioId} decision mismatch`).toBe(true);
      expect(row.caseTypeMatch, `${row.scenarioId} caseType mismatch`).toBe(true);
      expect(row.v1SituationMatch, `${row.scenarioId} v1 situations mismatch`).toBe(true);
      expect(row.handlingClassMatch, `${row.scenarioId} handlingClass mismatch`).toBe(true);
      expect(row.expectedHandlingClass, `${row.scenarioId} missing expected.handlingClass`).not.toBeNull();
      expect(row.latencyMs).toBeLessThanOrEqual(TRIAGE_DECISION_BUDGET_MS);
      expect(row.latencyMs).toBeLessThanOrEqual(TRIAGE_DEADLINE_MS);
      expect(row.firstReplyBudgetMs).toBeLessThanOrEqual(FIRST_REPLY_DEADLINE_MS);
      expect(row.handledBudgetMs).toBeLessThanOrEqual(HANDLING_DEADLINE_MS);
      expect(row.playbookCriticalPathMs, `${row.scenarioId} playbook critical path`).not.toBeNull();
      expect(row.playbookCriticalPathMs!).toBeLessThanOrEqual(HANDLING_DEADLINE_MS);
      expect(row.evalResult.triageWithinDeadline).toBe(true);
      expect(row.evalResult.firstReplyWithinDeadline).toBe(true);
      expect(row.evalResult.handledWithinDeadline).toBe(true);
      expect(row.evalResult.handlingClassCorrect).toBe(true);
    }

    // Verify expected distribution across S01..S14 (6 autonomous, 4 auditor_approval, 4 human_escalation)
    const counts = { autonomous: 0, auditor_approval: 0, human_escalation: 0 };
    const classCounts = { A_closed: 0, B_handled_fix_pending: 0, C_needs_person: 0 };
    for (const row of report.rows) {
      if (row.actualDecision) counts[row.actualDecision] += 1;
      if (row.actualHandlingClass) classCounts[row.actualHandlingClass] += 1;
    }
    expect(counts).toEqual({
      autonomous: 6,
      auditor_approval: 4,
      human_escalation: 4,
    });
    expect(classCounts).toEqual({
      A_closed: 0,
      B_handled_fix_pending: 6,
      C_needs_person: 8,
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

    it('S02 night lockout after 23:00 escalates to human_escalation (T5) with or without form category', () => {
      const formHit = evaluateTriageRules(
        rules,
        makeInput({
          category: 'access_checkin',
          subcategory: 'code_not_working',
          text: 'Door does not open, keypad blinks red, phone at 8%',
          local: { day: 'sat', hhmm: '23:47' },
        }),
      );
      expect(formHit?.rule.id).toBe('T5_access_night_lockout');
      expect(formHit?.rule.decision).toBe('human_escalation');

      const freeHit = decideTriage(
        rules,
        makeInput({
          category: null,
          subcategory: null,
          source: 'channel_message',
          text: 'The apartment door does not open and the keypad blinks red',
          local: { day: 'sat', hhmm: '23:47' },
        }),
        null,
      );
      expect(freeHit?.matchedRuleIds).toEqual(['T5_access_night_lockout_freetext']);
      expect(freeHit?.decision).toBe('human_escalation');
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

    it('follow-up linking only re-triages on new_fact / aggravation and never lowers resolution mode', () => {
      expect(requiresRetriage('status_question')).toBe(false);
      expect(requiresRetriage('confirmation')).toBe(false);
      expect(requiresRetriage('new_fact')).toBe(true);
      expect(requiresRetriage('aggravation')).toBe(true);
      expect(escalateOnly('autonomous', 'human_escalation')).toBe('human_escalation');
      expect(escalateOnly('human_escalation', 'autonomous')).toBe('human_escalation');
      expect(escalateOnly('auditor_approval', 'autonomous')).toBe('auditor_approval');
    });

    it('picks deterministic first-reply templates across EN/DE/ES/IT with fallback', () => {
      const file = FirstReplyTemplates.parse(
        parseYaml(fs.readFileSync(path.join(KNOWLEDGE_DIR, 'first_reply_templates.yaml'), 'utf8')),
      );
      for (const lang of ['en', 'de', 'es', 'it'] as const) {
        for (const kind of FIRST_REPLY_TEMPLATE_KINDS) {
          const picked = pickFirstReplyTemplate(file, { kind, language: lang, caseType: null });
          expect(picked.language).toBe(lang);
          expect(picked.kind).toBe(kind);
          expect(picked.body).toContain('{caseReference}');
        }
      }
      // Unsupported language falls back cleanly to EN
      const fallback = pickFirstReplyTemplate(file, { kind: 'failsafe', language: 'fr', caseType: null });
      expect(fallback.language).toBe('en');
      expect(fallback.kind).toBe('failsafe');
    });
  });
});
