import { describe, expect, it } from 'vitest';
import { TriageRules, evaluateTriageRules, type TriageInput } from './index.js';

const rules = TriageRules.parse({
  version: 1,
  minRuleConfidence: 0.6,
  rules: [
    {
      id: 'safety_override',
      priority: 0,
      when: { anyKeywords: ['police', 'polizei', 'asthma', 'danger', 'fire'] },
      decision: 'human_escalation',
      caseType: null,
      confidence: 0.95,
      reason: 'Safety signal',
    },
    {
      id: 'hot_water',
      priority: 10,
      when: { categories: ['apartment_equipment'], subcategories: ['no_hot_water'] },
      decision: 'autonomous',
      caseType: 'hot_water',
      confidence: 0.85,
      reason: 'Playbook hot_water',
    },
    {
      id: 'vague_other',
      priority: 90,
      when: { categories: ['other'] },
      decision: 'human_escalation',
      caseType: null,
      confidence: 0.3,
      reason: 'Too vague',
    },
  ],
});

const base: TriageInput = {
  category: 'apartment_equipment',
  subcategory: 'no_hot_water',
  answers: [],
  text: 'The shower is cold since last night',
  reportedUrgency: 'normal',
  local: { day: 'sat', hhmm: '10:05' },
};

describe('evaluateTriageRules', () => {
  it('matches the playbook rule', () => {
    expect(evaluateTriageRules(rules, base)?.rule.id).toBe('hot_water');
  });
  it('safety override wins regardless of category', () => {
    expect(evaluateTriageRules(rules, { ...base, text: 'my child has asthma and there is mould' })?.rule.decision).toBe(
      'human_escalation',
    );
  });
  it('low-confidence match is inconclusive (model fallback)', () => {
    expect(evaluateTriageRules(rules, { ...base, category: 'other', subcategory: null })).toBeNull();
  });
  it('no match is inconclusive', () => {
    expect(evaluateTriageRules(rules, { ...base, category: 'wifi', subcategory: 'slow' })).toBeNull();
  });
});
