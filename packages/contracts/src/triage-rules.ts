/**
 * Pure, deterministic evaluator for knowledge/triage.yaml. Shared by the backend fast path
 * (WP-B5) and the offline evals (WP-O3) so both agree on what the rules decide.
 * Returns null when no rule fires with enough confidence → caller makes ONE fast model call.
 */
import type { TriageRule, TriageRules } from './knowledge.js';
import type { IntakeCategory } from './intake.js';

export interface TriageInput {
  category: IntakeCategory | null;
  subcategory: string | null;
  answers: ReadonlyArray<{ questionId: string; value: string | boolean | readonly string[] }>;
  /** Guest free text + first message, any language. */
  text: string;
  reportedUrgency: 'normal' | 'urgent';
  /** Local time in the unit's city. */
  local: { day: 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'; hhmm: string };
}

export interface RuleMatch {
  rule: TriageRule;
}

function inWindow(hhmm: string, from: string, to: string): boolean {
  // Window may cross midnight (e.g. 23:00 → 07:00).
  return from <= to ? hhmm >= from && hhmm < to : hhmm >= from || hhmm < to;
}

export function ruleMatches(rule: TriageRule, input: TriageInput): boolean {
  const w = rule.when;
  if (w.categories && (!input.category || !w.categories.includes(input.category))) return false;
  if (w.subcategories && (!input.subcategory || !w.subcategories.includes(input.subcategory))) return false;
  if (w.reportedUrgency && w.reportedUrgency !== input.reportedUrgency) return false;
  if (w.anyKeywords) {
    const text = input.text.toLowerCase();
    if (!w.anyKeywords.some((k) => text.includes(k.toLowerCase()))) return false;
  }
  if (w.answers) {
    for (const cond of w.answers) {
      const a = input.answers.find((x) => x.questionId === cond.question);
      if (!a) return false;
      const v = a.value;
      const ok = Array.isArray(v) ? v.includes(String(cond.equals)) : v === cond.equals;
      if (!ok) return false;
    }
  }
  if (w.localTime) {
    if (w.localTime.days && !w.localTime.days.includes(input.local.day)) return false;
    if (!inWindow(input.local.hhmm, w.localTime.from, w.localTime.to)) return false;
  }
  return true;
}

/**
 * Highest-priority matching rule wins (lower number = higher priority). If the winner's
 * confidence is below `minRuleConfidence`, the result is inconclusive (null).
 */
export function evaluateTriageRules(rules: TriageRules, input: TriageInput): RuleMatch | null {
  const sorted = [...rules.rules].sort((a, b) => a.priority - b.priority);
  const hit = sorted.find((r) => ruleMatches(r, input));
  if (!hit || hit.confidence < rules.minRuleConfidence) return null;
  return { rule: hit };
}
