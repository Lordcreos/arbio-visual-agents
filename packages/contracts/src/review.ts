import { z } from 'zod';
import { AgentId } from './agents.js';
import { IdempotencyKey, IsoDateTime, Uuid } from './common.js';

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
    idempotencyKey: IdempotencyKey,
  })
  .refine((v) => v.decision === 'approve' || (v.reason !== null && v.reason.length > 0), {
    message: 'reason is required unless approving',
    path: ['reason'],
  });
export type ReviewDecisionInput = z.infer<typeof ReviewDecisionInput>;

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
