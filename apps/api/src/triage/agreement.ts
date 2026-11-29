/**
 * Deterministic agreement rule combining triage rules and fast-model decisions.
 *
 * Policy invariants:
 * - A safety override from the rules ALWAYS wins (`human_escalation`) and is never downgraded.
 * - When both rules and model produce a decision and they AGREE -> keep that decision (`agreement`).
 * - When both rules and model produce a decision and they DISAGREE -> NEVER `autonomous`:
 *   if either side said `human_escalation`, result is `human_escalation`; otherwise `auditor_approval`
 *   (`disagreement`).
 * - When only rules decided -> `rules`; when only model decided -> `model`; when model failed/timed
 *   out -> `timeout_failsafe` (`human_escalation`).
 */
import type { ResolutionMode, TriageDecidedBy } from '@arbio/contracts';

export const TRIAGE_DECISION_PATHS = [
  'rules',
  'model',
  'agreement',
  'disagreement',
  'timeout_failsafe',
] as const;

export type TriageDecisionPath = (typeof TRIAGE_DECISION_PATHS)[number];

export interface AgreementRuleInput {
  /** Decision from deterministic rules (raw or post-label), or null if rules were inconclusive. */
  ruleDecision: ResolutionMode | null;
  /** Effective decision from the fast model (after confidence floor), or null if model did not decide. */
  modelDecision: ResolutionMode | null;
  /** True when a deterministic safety override (code-level or T1_* safety rule) fired. */
  ruleSafetyOverride?: boolean;
  /** True when the fast model raised `safetyFlag: true`. */
  modelSafetyFlag?: boolean;
}

export interface AgreementRuleResult {
  decision: ResolutionMode;
  decisionPath: TriageDecisionPath;
  /**
   * Contract/DB-compatible `TriageDecidedBy` (`rules` | `model` | `timeout_failsafe`) for
   * `public.triage_decisions.decided_by` while `decisionPath` carries the full 5-way breakdown
   * on the triage outcome and `case.triaged` / `case.retriaged` event payload.
   */
  decidedBy: TriageDecidedBy;
  disagreed: boolean;
  reasonNote: string | null;
}

/**
 * Resolves the final triage decision from rule and model decisions according to the
 * conservative agreement rule.
 */
export function resolveTriageAgreement(input: AgreementRuleInput): AgreementRuleResult {
  const ruleDecision = input.ruleDecision;
  const effectiveModelDecision: ResolutionMode | null = input.modelSafetyFlag
    ? 'human_escalation'
    : input.modelDecision;

  // 1. Safety override from rules ALWAYS wins and is never downgraded by the model.
  if (input.ruleSafetyOverride) {
    if (effectiveModelDecision === null) {
      return {
        decision: 'human_escalation',
        decisionPath: 'rules',
        decidedBy: 'rules',
        disagreed: false,
        reasonNote: null,
      };
    }
    const agreed = effectiveModelDecision === 'human_escalation';
    return {
      decision: 'human_escalation',
      decisionPath: agreed ? 'agreement' : 'rules',
      decidedBy: 'rules',
      disagreed: !agreed,
      reasonNote: agreed
        ? 'Rules safety override and model agreed on human_escalation.'
        : `Rules safety override forced human_escalation (never downgraded by model decision "${effectiveModelDecision}").`,
    };
  }

  // 2. Neither rules nor model produced a decision -> conservative failsafe.
  if (ruleDecision === null && effectiveModelDecision === null) {
    return {
      decision: 'human_escalation',
      decisionPath: 'timeout_failsafe',
      decidedBy: 'timeout_failsafe',
      disagreed: false,
      reasonNote: 'Neither rules nor model produced a decision; escalated via failsafe.',
    };
  }

  // 3. Rules-only path (0 model decision).
  if (ruleDecision !== null && effectiveModelDecision === null) {
    return {
      decision: ruleDecision,
      decisionPath: 'rules',
      decidedBy: 'rules',
      disagreed: false,
      reasonNote: null,
    };
  }

  // 4. Model-only path (rules inconclusive even after label).
  if (ruleDecision === null && effectiveModelDecision !== null) {
    return {
      decision: effectiveModelDecision,
      decisionPath: 'model',
      decidedBy: 'model',
      disagreed: false,
      reasonNote: null,
    };
  }

  // 5. Both rules and model produced a decision.
  if (ruleDecision === effectiveModelDecision) {
    return {
      decision: ruleDecision!,
      decisionPath: 'agreement',
      decidedBy: 'rules',
      disagreed: false,
      reasonNote: null,
    };
  }

  // 6. Disagreement between rules and model -> NEVER autonomous.
  //    human_escalation if either side said so, otherwise auditor_approval.
  const finalDecision: ResolutionMode =
    ruleDecision === 'human_escalation' || effectiveModelDecision === 'human_escalation'
      ? 'human_escalation'
      : 'auditor_approval';

  return {
    decision: finalDecision,
    decisionPath: 'disagreement',
    decidedBy: 'model',
    disagreed: true,
    reasonNote: `Rules (${ruleDecision}) and model (${effectiveModelDecision}) disagreed; resolved conservatively to ${finalDecision}.`,
  };
}
