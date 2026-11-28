import { z } from 'zod';
import { AgentId } from './agents.js';
import { IsoDateTime, Money, SimulatedMarker, Uuid } from './common.js';

/** Compensation (coupon/discount) lifecycle (PRD §11). issued ≠ delivered ≠ redeemed. */
export const COMPENSATION_STATUSES = [
  'proposed',
  'pending_approval',
  'approved',
  'issued',
  'delivered',
  'redeemed',
  'expired',
  'rejected',
  'cancelled',
] as const;
export const CompensationStatus = z.enum(COMPENSATION_STATUSES);
export type CompensationStatus = z.infer<typeof CompensationStatus>;

export const COMPENSATION_KINDS = ['coupon', 'discount'] as const;

export const Compensation = z.object({
  id: Uuid,
  organizationId: Uuid,
  caseId: Uuid,
  reservationId: Uuid,
  /** Holder = the guest of the reservation. */
  holderUserId: Uuid,
  kind: z.enum(COMPENSATION_KINDS),
  value: Money,
  policyId: z.string().min(1),
  policyVersion: z.number().int().positive(),
  ruleId: z.string().min(1),
  status: CompensationStatus,
  /** Unique per (case, benefit) → one coupon per incident even across retries/channels (AC09). */
  uniquenessKey: z.string().min(1),
  /** Only set once status ≥ issued. */
  code: z.string().nullable(),
  expiresAt: IsoDateTime.nullable(),
  proposedBy: AgentId,
  approvalRequestId: Uuid.nullable(),
  blockedReason: z.string().nullable(),
  /** Demo policy is labelled simulated (commercial_policy). */
  simulation: SimulatedMarker.nullable(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Compensation = z.infer<typeof Compensation>;

// ---------- Payments (fixture / simulated provider) ----------

/** capture = money taken; authorization = pending hold, NOT a second charge (AC27). */
export const PAYMENT_RECORD_KINDS = ['capture', 'authorization', 'refund'] as const;
export const PaymentRecordKind = z.enum(PAYMENT_RECORD_KINDS);

export const PaymentRecord = z.object({
  id: Uuid,
  organizationId: Uuid,
  reservationId: Uuid,
  kind: PaymentRecordKind,
  amount: Money,
  /** Provider reference, e.g. "sim_pay_…". */
  providerRef: z.string().min(1),
  /** Masked instrument, e.g. "•••• 4242". Never full PAN. */
  instrumentMasked: z.string().regex(/^[•*]{4} \d{4}$/),
  status: z.enum(['succeeded', 'pending', 'voided', 'failed']),
  occurredAt: IsoDateTime,
  simulation: SimulatedMarker,
});
export type PaymentRecord = z.infer<typeof PaymentRecord>;

/** requested → provider_accepted (refund_pending) → completed. "Requested" is never "money returned". */
export const REFUND_STATUSES = ['proposed', 'pending_approval', 'requested', 'provider_accepted', 'completed', 'failed', 'rejected', 'cancelled'] as const;
export const RefundStatus = z.enum(REFUND_STATUSES);
export type RefundStatus = z.infer<typeof RefundStatus>;

export const RefundRequest = z.object({
  id: Uuid,
  organizationId: Uuid,
  caseId: Uuid,
  reservationId: Uuid,
  paymentRecordId: Uuid,
  amount: Money,
  status: RefundStatus,
  approvalRequestId: Uuid.nullable(),
  /** Provider's refund reference once accepted. */
  providerRefundRef: z.string().nullable(),
  uniquenessKey: z.string().min(1),
  simulation: SimulatedMarker,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type RefundRequest = z.infer<typeof RefundRequest>;
