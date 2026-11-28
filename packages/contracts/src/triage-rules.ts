/**
 * Pure, deterministic evaluator for knowledge/triage.yaml. Shared by the backend fast path
 * (WP-B5) and the offline evals (WP-O3) so both agree on what the rules decide.
 * Returns null when no rule fires with enough confidence → caller makes ONE fast model call.
 */
import type { TriageRule, TriageRules } from './knowledge.js';
import type { IntakeCategory } from './intake.js';
import type { SignalSource } from './signals.js';
import { TRIAGE_MIN_AUTONOMOUS_CONFIDENCE, type ResolutionMode, type TriageDecidedBy, type TriageLabelSource, type TriageModelOutput } from './triage.js';

export interface TriageInput {
  /** Null for free text (channel message, email, device…): the fast model may label it. */
  category: IntakeCategory | null;
  subcategory: string | null;
  answers: ReadonlyArray<{ questionId: string; value: string | boolean | readonly string[] }>;
  /** Guest free text + first message, any language. */
  text: string;
  reportedUrgency: 'normal' | 'urgent';
  /** Local time in the unit's city. */
  local: { day: 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'; hhmm: string };
  /** v2: where the signal came from. Omitted = guest_form (v1 behaviour). */
  source?: SignalSource;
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
  if (w.sources && !w.sources.includes(input.source ?? 'guest_form')) return false;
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

// ---------- v2: free text → label → rules ----------

/**
 * Merges the fast model's LABEL into the input. Form data always wins: the model only fills what
 * the guest did not provide, and never overwrites an answer.
 */
export function applyTriageLabel(input: TriageInput, label: TriageModelOutput): TriageInput {
  const answered = new Set(input.answers.map((a) => a.questionId));
  const extra = (label.extractedAnswers ?? []).filter((a) => !answered.has(a.questionId));
  return {
    ...input,
    category: input.category ?? label.category ?? null,
    subcategory: input.subcategory ?? label.subcategory ?? null,
    answers: [...input.answers, ...extra],
  };
}

export interface TriageOutcome {
  decision: ResolutionMode;
  caseType: string | null;
  matchedRuleIds: string[];
  confidence: number;
  decidedBy: TriageDecidedBy;
  labelSource: TriageLabelSource;
  reason: string;
  /** Input the decision was taken on (with the model label merged in, if any). */
  input: TriageInput;
}

/**
 * Pure decision used by the backend fast path AND the offline evals:
 *   rules on the raw input → rules on the model-labelled input → the model's own decision.
 * `label` is null until the model answered; with no rule hit and no label the result is null and
 * the caller either calls the model or lets the failsafe timer escalate.
 * A model `safetyFlag` forces human_escalation; a low-confidence autonomous model decision is
 * downgraded to auditor_approval.
 */
export function decideTriage(rules: TriageRules, input: TriageInput, label: TriageModelOutput | null): TriageOutcome | null {
  const formLabel: TriageLabelSource = input.category ? 'form' : 'none';
  const direct = evaluateTriageRules(rules, input);
  if (direct) return fromRule(direct.rule, input, formLabel);
  if (!label) return null;

  const labelled = applyTriageLabel(input, label);
  const labelSource: TriageLabelSource = input.category ? 'form' : labelled.category ? 'model' : 'none';
  if (label.safetyFlag) {
    return {
      decision: 'human_escalation',
      caseType: label.caseType,
      matchedRuleIds: [],
      confidence: label.confidence,
      decidedBy: 'model',
      labelSource,
      reason: label.reason,
      input: labelled,
    };
  }
  const onLabel = evaluateTriageRules(rules, labelled);
  if (onLabel) return fromRule(onLabel.rule, labelled, labelSource);

  const lowConfidence = label.decision === 'autonomous' && label.confidence < TRIAGE_MIN_AUTONOMOUS_CONFIDENCE;
  // v2.1 (audit B2): an unrecognised incident with no caseType / playbook must never run autonomously.
  const noPlaybookAutonomous = label.decision === 'autonomous' && label.caseType === null;
  const finalDecision: ResolutionMode = noPlaybookAutonomous
    ? 'human_escalation'
    : lowConfidence
      ? 'auditor_approval'
      : label.decision;
  return {
    decision: finalDecision,
    caseType: label.caseType,
    matchedRuleIds: [],
    confidence: label.confidence,
    decidedBy: 'model',
    labelSource,
    reason: label.reason,
    input: labelled,
  };
}

function fromRule(rule: TriageRule, input: TriageInput, labelSource: TriageLabelSource): TriageOutcome {
  return {
    decision: rule.decision,
    caseType: rule.caseType,
    matchedRuleIds: [rule.id],
    confidence: rule.confidence,
    decidedBy: 'rules',
    labelSource,
    reason: rule.reason,
    input,
  };
}
