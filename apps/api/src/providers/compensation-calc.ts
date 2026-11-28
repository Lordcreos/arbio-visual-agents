/**
 * Deterministic compensation policy evaluator driven strictly by
 * `knowledge_documents(kind='compensation_policy')` and `@arbio/contracts` v2.1 helpers
 * (`selectCompensationRule`, `tierCapMinor`).
 *
 * Guarantees:
 * - Equal verified facts ALWAYS yield the identical rule, integer minor-unit amount, and tier.
 * - Review threats, guest tone, or language are NEVER inputs and NEVER change amount or tier.
 * - Both absolute (`tier.maxAmountMinor`) and percentage (`tier.maxPercentOfAccommodation`) caps
 *   apply via `tierCapMinor` — the lower cap wins.
 * - Channel bookings (non-direct) require auditor approval when `policy.refundsRequireApproval` is true.
 */
import {
  selectCompensationRule,
  tierCapMinor,
  type ApproverLevel,
  type CompensationMatchContext,
  type CompensationPolicy,
  type CompensationRule,
} from '@arbio/contracts';

export const COMPENSATION_MECHANISMS = {
  COUPON: 'coupon',
  REFUND: 'refund',
  MANUAL_REVIEW: 'manual_review',
} as const;
export type CompensationMechanism =
  (typeof COMPENSATION_MECHANISMS)[keyof typeof COMPENSATION_MECHANISMS];

export interface CompensationCalcInput {
  policy: CompensationPolicy;
  caseType: string;
  /** Optional subcategory for declarative `rule.when.subcategories` matching. */
  subcategory?: string | null;
  /** Optional explicit rule id override (must still exist in policy & match caseType). */
  preferredRuleId?: string | null;
  accommodationMinor: number;
  nightlyRateMinor: number;
  currency: string;
  channelName: string;
  paymentState: string;
  /** True when the disruption extends overnight (matched declaratively via `rule.when`). */
  overnightAffected?: boolean;
  /** Optional disruption duration in hours for declarative `minDurationHours` / `maxDurationHours`. */
  durationHours?: number | null;
  /** Optional calendar month (1..12) for declarative seasonal rules. */
  month?: number | null;
  /** Optional deterministic context flags for declarative `rule.when.flags`. */
  flags?: readonly string[];
}

export interface CompensationAssessment {
  eligible: boolean;
  rule: CompensationRule | null;
  policyId: string;
  policyVersion: number;
  amountMinor: number;
  currency: string;
  percentOfAccommodation: number;
  effectiveApprover: ApproverLevel;
  requiresApproval: boolean;
  canAutoIssueCoupon: boolean;
  mechanism: CompensationMechanism;
  blockedReason: string | null;
  rationale: string;
}

const ELIGIBLE_PAYMENT_STATES = new Set(['paid', 'partially_refunded']);

function pickRule(input: CompensationCalcInput): CompensationRule | null {
  const { policy, caseType, preferredRuleId } = input;

  if (preferredRuleId) {
    const exact = policy.rules.find(
      (r) => r.id === preferredRuleId && (r.when?.caseTypes ?? r.caseTypes).includes(caseType),
    );
    if (exact) return exact;
  }

  const matchCtx: CompensationMatchContext = {
    caseType,
    subcategory: input.subcategory ?? null,
    overnightAffected: input.overnightAffected,
    durationHours: input.durationHours ?? null,
    channel: input.channelName,
    month: input.month ?? null,
    flags: input.flags,
  };

  // Primary path: contract v2.1 declarative selector
  const selected = selectCompensationRule(policy, matchCtx);

  // Structural tie-breaker ONLY for v1 policies where multiple rules share a caseType with no `when`/`priority`
  if (selected && !selected.when && input.overnightAffected === true) {
    const sameCaseRules = policy.rules.filter(
      (r) => !r.when && r.caseTypes.includes(caseType),
    );
    if (sameCaseRules.length > 1) {
      const perNight = sameCaseRules.find((r) => r.basis === 'percent_of_nightly_rate');
      if (perNight) return perNight;
    }
  }

  return selected;
}

function computeRawAmountMinor(
  rule: CompensationRule,
  accommodationMinor: number,
  nightlyRateMinor: number,
): number {
  let raw = 0;
  switch (rule.basis) {
    case 'fixed':
      raw = Math.round(rule.amount);
      break;
    case 'percent_of_nightly_rate':
      raw = Math.round((nightlyRateMinor * rule.amount) / 100);
      break;
    case 'percent_of_stay':
      raw = Math.round((accommodationMinor * rule.amount) / 100);
      break;
  }
  return Math.max(0, Math.min(raw, rule.maxAmountMinor));
}

function effectiveTierCapMinor(
  policy: CompensationPolicy,
  level: ApproverLevel,
  accommodationMinor: number,
): number {
  const tier = policy.tiers.find((t) => t.level === level);
  if (!tier) return 0;
  return tierCapMinor(tier, accommodationMinor);
}

export function evaluateCompensationPolicy(input: CompensationCalcInput): CompensationAssessment {
  const { policy, caseType, accommodationMinor, nightlyRateMinor, channelName, paymentState } =
    input;
  const currency = policy.currency || input.currency;

  const rule = pickRule(input);
  if (!rule) {
    return {
      eligible: false,
      rule: null,
      policyId: policy.id,
      policyVersion: policy.version,
      amountMinor: 0,
      currency,
      percentOfAccommodation: 0,
      effectiveApprover: 'senior_finance',
      requiresApproval: true,
      canAutoIssueCoupon: false,
      mechanism: COMPENSATION_MECHANISMS.MANUAL_REVIEW,
      blockedReason: `No automatic rule in ${policy.id} v${policy.version} for case type "${caseType}"`,
      rationale: `No matching rule for case type ${caseType}; requires manual commercial review.`,
    };
  }

  const amountMinor = computeRawAmountMinor(rule, accommodationMinor, nightlyRateMinor);
  const percentOfAccommodation =
    accommodationMinor > 0 ? Number(((amountMinor / accommodationMinor) * 100).toFixed(2)) : 100;

  if (amountMinor <= 0 || rule.amount <= 0 || Boolean(rule.manualOnly)) {
    return {
      eligible: false,
      rule,
      policyId: policy.id,
      policyVersion: policy.version,
      amountMinor: 0,
      currency,
      percentOfAccommodation: 0,
      effectiveApprover: 'senior_finance',
      requiresApproval: true,
      canAutoIssueCoupon: false,
      mechanism: COMPENSATION_MECHANISMS.MANUAL_REVIEW,
      blockedReason: `Rule ${rule.id} requires manual human decision (no automatic emission)`,
      rationale: `Rule ${rule.id} (${policy.id} v${policy.version}): manual commercial review required.`,
    };
  }

  const isDirectBooking = channelName.toLowerCase() === 'direct';
  const paymentEligible = ELIGIBLE_PAYMENT_STATES.has(paymentState);

  // Use `@arbio/contracts` `tierCapMinor` so the lower of absolute cap and % cap wins
  const autoCapMinor = Math.min(
    policy.autoIssueMaxAmountMinor,
    effectiveTierCapMinor(policy, 'auto', accommodationMinor),
  );
  const auditorCapMinor = effectiveTierCapMinor(policy, 'auditor', accommodationMinor);

  const exceedsAutoCap = amountMinor > autoCapMinor;
  const exceedsAuditorCap = amountMinor > auditorCapMinor;

  let effectiveApprover: ApproverLevel = rule.approver;
  if (!paymentEligible) {
    effectiveApprover = 'senior_finance';
  } else if (exceedsAuditorCap) {
    effectiveApprover = 'senior_finance';
  } else if (effectiveApprover === 'auto' && exceedsAutoCap) {
    effectiveApprover = 'auditor';
  }

  const requiresChannelRefundApproval = !isDirectBooking && policy.refundsRequireApproval;
  if (requiresChannelRefundApproval && effectiveApprover === 'auto') {
    effectiveApprover = 'auditor';
  }

  const canAutoIssueCoupon =
    isDirectBooking &&
    paymentEligible &&
    rule.kind === 'coupon' &&
    effectiveApprover === 'auto' &&
    !exceedsAutoCap;

  const requiresApproval = !canAutoIssueCoupon;
  const mechanism: CompensationMechanism = !isDirectBooking
    ? COMPENSATION_MECHANISMS.REFUND
    : rule.kind === 'coupon'
      ? COMPENSATION_MECHANISMS.COUPON
      : COMPENSATION_MECHANISMS.REFUND;

  let blockedReason: string | null = null;
  if (!paymentEligible) {
    blockedReason = `Booking payment state is "${paymentState}" (not paid/partially_refunded); senior_finance approval required`;
  } else if (requiresChannelRefundApproval) {
    blockedReason = `Channel booking (${channelName}) requires auditor approval before refund (refundsRequireApproval=true)`;
  } else if (requiresApproval) {
    blockedReason = `Amount ${(amountMinor / 100).toFixed(2)} ${currency} (${percentOfAccommodation}% of stay) exceeds automatic tier cap; ${effectiveApprover} approval required`;
  }

  const rationale = [
    `Policy ${policy.id} v${policy.version} rule ${rule.id} (${rule.basis}=${rule.amount}):`,
    `${(amountMinor / 100).toFixed(2)} ${currency} (${percentOfAccommodation}% of stay).`,
    `Channel: ${channelName}, paymentState: ${paymentState}, tier: ${effectiveApprover}.`,
    canAutoIssueCoupon
      ? 'Eligible for automatic direct test coupon after Verifier check.'
      : `Requires ${effectiveApprover} approval.`,
  ].join(' ');

  return {
    eligible: true,
    rule,
    policyId: policy.id,
    policyVersion: policy.version,
    amountMinor,
    currency,
    percentOfAccommodation,
    effectiveApprover,
    requiresApproval,
    canAutoIssueCoupon,
    mechanism,
    blockedReason,
    rationale,
  };
}
