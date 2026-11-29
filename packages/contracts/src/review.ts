import { z } from 'zod';
import { AgentId } from './agents.js';
import { CurrencyCode, IdempotencyKey, IsoDateTime, Uuid } from './common.js';

/** Protected actions that may require an auditor decision (PRD §24). */
export const REVIEWABLE_ACTIONS = [
  'issue_coupon',
  'request_refund',
  'resolve_case',
  'request_service',
  'other',
  // --- v2 (recommended variant: stay changes need hold + approval + the guest's yes) ---
  'apply_stay_change',
  'hold_unit',
  'set_access_window',
] as const;
export const ReviewableAction = z.enum(REVIEWABLE_ACTIONS);
export type ReviewableAction = z.infer<typeof ReviewableAction>;

export const APPROVAL_STATUSES = [
  'pending',
  'approved',
  'changes_requested',
  'rejected',
  'escalated',
  'expired',
  'cancelled',
] as const;
export const ApprovalStatus = z.enum(APPROVAL_STATUSES);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

export const ApprovalRequest = z.object({
  id: Uuid,
  organizationId: Uuid,
  caseId: Uuid,
  /** Optional human-readable case reference (e.g. "ARB-1042") joined on audit reads so review queues never show blank refs. */
  caseReference: z.string().min(1).optional(),
  taskId: Uuid.nullable(),
  runId: Uuid.nullable(),
  requestedByAgent: AgentId,
  action: ReviewableAction,
  /** Exact parameters that will be executed if approved (amount, target, refs). */
  params: z.record(z.string(), z.unknown()),
  /** Human-readable summary of the proposal shown in the "Requires your decision" inbox. */
  summary: z.string().min(1).max(500),
  /** sha256 of canonical params; approvals bind to this + proposalVersion (AC25). */
  proposalHash: z.string().min(16),
  proposalVersion: z.number().int().min(1),
  policyId: z.string().nullable(),
  policyVersion: z.number().int().positive().nullable(),
  evidenceIds: z.array(Uuid),
  verifierResult: z
    .object({ passed: z.boolean(), reasons: z.array(z.string()) })
    .nullable(),
  status: ApprovalStatus,
  createdAt: IsoDateTime,
  decidedAt: IsoDateTime.nullable(),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequest>;

export const REVIEW_DECISIONS = ['approve', 'request_changes', 'reject', 'escalate'] as const;
export const ReviewDecisionKind = z.enum(REVIEW_DECISIONS);
export type ReviewDecisionKind = z.infer<typeof ReviewDecisionKind>;

/** Append-only history row. */
export const ReviewDecision = z.object({
  id: Uuid,
  organizationId: Uuid,
  requestId: Uuid,
  auditorUserId: Uuid,
  decision: ReviewDecisionKind,
  /** Required for everything except approve. */
  reason: z.string().max(1000).nullable(),
  proposalVersion: z.number().int().min(1),
  /** v2.1 (audit B3): sha256 proposalHash that was decided on. */
  proposalHash: z.string().min(16).optional(),
  correlationId: z.string().min(1),
  createdAt: IsoDateTime,
});
export type ReviewDecision = z.infer<typeof ReviewDecision>;

/** Body the auditor sends. Server derives auditor identity from the JWT. */
export const ReviewDecisionInput = z
  .object({
    requestId: Uuid,
    decision: ReviewDecisionKind,
    reason: z.string().trim().max(1000).nullable(),
    expectedProposalVersion: z.number().int().min(1),
    /** v2.1 (audit B3): optional client-verified proposalHash; when supplied, server must match it. */
    expectedProposalHash: z.string().min(16).optional(),
    idempotencyKey: IdempotencyKey,
  })
  .refine((v) => v.decision === 'approve' || (v.reason !== null && v.reason.length > 0), {
    message: 'reason is required unless approving',
    path: ['reason'],
  });
export type ReviewDecisionInput = z.infer<typeof ReviewDecisionInput>;

// ---------- v2.1: Approval binding (audit B3 / AC25) ----------

/**
 * Cryptographic & version binding linking execution of a protected action (e.g. request_refund,
 * issue_coupon) to the exact approved ApprovalRequest row.
 */
export const ApprovalBinding = z.strictObject({
  approvalRequestId: Uuid,
  proposalVersion: z.number().int().min(1),
  proposalHash: z.string().min(16),
});
export type ApprovalBinding = z.infer<typeof ApprovalBinding>;

/** Exact parameters bound into `proposalHash` for `action = 'request_refund'`. */
export const RefundApprovalParams = z.strictObject({
  caseId: Uuid,
  paymentRecordId: Uuid,
  amountMinor: z.number().int().positive(),
  currency: CurrencyCode,
});
export type RefundApprovalParams = z.infer<typeof RefundApprovalParams>;

/** Refund execution binding carrying both approval proof and exact money/payment fields. */
export const RefundApprovalBinding = ApprovalBinding.extend({
  paymentRecordId: Uuid,
  amountMinor: z.number().int().positive(),
  currency: CurrencyCode,
});
export type RefundApprovalBinding = z.infer<typeof RefundApprovalBinding>;

/** Exact parameters bound into `proposalHash` for `action = 'issue_coupon'`. */
export const CompensationApprovalParams = z.strictObject({
  caseId: Uuid,
  compensationId: Uuid,
  amountMinor: z.number().int().positive(),
  currency: CurrencyCode,
  ruleId: z.string().min(1).optional(),
});
export type CompensationApprovalParams = z.infer<typeof CompensationApprovalParams>;

export type ApprovalBindingCheckResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | 'not_approved'
        | 'wrong_action'
        | 'wrong_case'
        | 'wrong_approval_id'
        | 'version_mismatch'
        | 'hash_mismatch'
        | 'params_mismatch';
      reason: string;
    };

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonicalizeValue(v);
    }
    return out;
  }
  return value;
}

/**
 * Deterministic canonical JSON representation of proposal params so `sha256(canonicalizeApprovalParams(p))`
 * produces identical `proposalHash` values at `request_review`, `record_review_decision`, and execution.
 */
export function canonicalizeApprovalParams(params: Record<string, unknown>): string {
  return JSON.stringify(canonicalizeValue(params));
}

/** Verifies that an ApprovalRequest is approved and matches the supplied ApprovalBinding. */
export function verifyApprovalBinding(
  approval: Pick<ApprovalRequest, 'id' | 'caseId' | 'action' | 'status' | 'proposalVersion' | 'proposalHash'>,
  expected: { caseId: string; action: ReviewableAction; binding: ApprovalBinding },
): ApprovalBindingCheckResult {
  if (approval.id !== expected.binding.approvalRequestId) {
    return { ok: false, code: 'wrong_approval_id', reason: 'approvalRequestId does not match the referenced approval' };
  }
  if (approval.caseId !== expected.caseId) {
    return { ok: false, code: 'wrong_case', reason: 'approval belongs to a different case' };
  }
  if (approval.action !== expected.action) {
    return { ok: false, code: 'wrong_action', reason: `approval action "${approval.action}" does not match "${expected.action}"` };
  }
  if (approval.status !== 'approved') {
    return { ok: false, code: 'not_approved', reason: `approval status is "${approval.status}", not "approved"` };
  }
  if (approval.proposalVersion !== expected.binding.proposalVersion) {
    return { ok: false, code: 'version_mismatch', reason: 'approval proposalVersion has changed since review' };
  }
  if (approval.proposalHash !== expected.binding.proposalHash) {
    return { ok: false, code: 'hash_mismatch', reason: 'approval proposalHash does not match' };
  }
  return { ok: true };
}

/**
 * Audit B3 guard: verifies that a `request_refund` execution matches the approved `ApprovalRequest`
 * on status, action, case, proposalVersion, proposalHash, AND exact (paymentRecordId, amountMinor, currency).
 */
export function verifyRefundApprovalBinding(
  approval: Pick<ApprovalRequest, 'id' | 'caseId' | 'action' | 'status' | 'proposalVersion' | 'proposalHash' | 'params'>,
  execution: {
    caseId: string;
    paymentRecordId: string;
    amountMinor: number;
    currency: string;
    approvalBinding: ApprovalBinding;
  },
): ApprovalBindingCheckResult {
  const base = verifyApprovalBinding(approval, {
    caseId: execution.caseId,
    action: 'request_refund',
    binding: execution.approvalBinding,
  });
  if (!base.ok) return base;

  const p = approval.params;
  const approvedPaymentRecordId = p['paymentRecordId'];
  const approvedAmountMinor = p['amountMinor'];
  const approvedCurrency = p['currency'];
  if (
    approvedPaymentRecordId !== execution.paymentRecordId ||
    approvedAmountMinor !== execution.amountMinor ||
    approvedCurrency !== execution.currency
  ) {
    return {
      ok: false,
      code: 'params_mismatch',
      reason: 'refund execution params (paymentRecordId, amountMinor, currency) do not match approved proposal',
    };
  }
  return { ok: true };
}

// ---------- Takeover (conversation control lease) ----------

export const ConversationControl = z.object({
  conversationId: Uuid,
  organizationId: Uuid,
  mode: z.enum(['agents', 'human']),
  ownerUserId: Uuid.nullable(),
  /** Increments on every take/release; in-flight agent publications with an older version are dropped. */
  controlVersion: z.number().int().nonnegative(),
  leaseExpiresAt: IsoDateTime.nullable(),
  /** Note left by the auditor when handing back (internal). */
  handbackSummary: z.string().max(2000).nullable(),
  updatedAt: IsoDateTime,
});
export type ConversationControl = z.infer<typeof ConversationControl>;
