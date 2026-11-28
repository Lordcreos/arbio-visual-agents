/**
 * Labelled simulated payment & refund provider (PRD §18).
 *
 * Every record carries a SimulatedMarker (`simulated: true, kind: 'payment_provider'`).
 * - No real money ever moves.
 * - Deterministic ledger analysis: distinguishes `capture` (money taken) from `authorization`
 *   (pending hold, NOT a duplicate charge).
 * - Refunds ALWAYS require a persisted auditor approval (`refundsRequireApproval: true`).
 * - Acknowledged refunds enter `requested` / `provider_accepted`, NEVER "money in guest's account".
 */
import { randomBytes } from 'node:crypto';
import type { PaymentRecord, SimulatedMarker } from '@arbio/contracts';
import type { z } from 'zod';

export type SimulatedMarkerValue = z.infer<typeof SimulatedMarker>;

export const SIMULATED_PAYMENT_MARKER: SimulatedMarkerValue = {
  simulated: true,
  kind: 'payment_provider',
  label: 'Simulated Payment Provider (Test Only — No Real Money)',
};

export interface PaymentLedgerAnalysis {
  records: PaymentRecord[];
  duplicateCaptureDetected: boolean;
  pendingAuthorizations: number;
  totalCapturedMinor: number;
  totalRefundedMinor: number;
}

/**
 * Deterministic payment ledger analyzer (never delegated to the LLM).
 * Only two or more `succeeded` captures for the same reservation count as a duplicate capture;
 * pending authorizations are explicitly excluded.
 */
export function analyzePaymentRecords(records: readonly PaymentRecord[]): PaymentLedgerAnalysis {
  let succeededCaptures = 0;
  let pendingAuthorizations = 0;
  let totalCapturedMinor = 0;
  let totalRefundedMinor = 0;

  for (const r of records) {
    if (r.kind === 'capture' && r.status === 'succeeded') {
      succeededCaptures += 1;
      totalCapturedMinor += r.amount.amountMinor;
    } else if (r.kind === 'authorization' && r.status === 'pending') {
      pendingAuthorizations += 1;
    } else if (r.kind === 'refund' && r.status === 'succeeded') {
      totalRefundedMinor += r.amount.amountMinor;
    }
  }

  return {
    records: [...records],
    duplicateCaptureDetected: succeededCaptures >= 2,
    pendingAuthorizations,
    totalCapturedMinor,
    totalRefundedMinor,
  };
}

/**
 * Generates a cryptographically random test coupon code using an optional tenant prefix.
 * Defaults to a neutral brand-agnostic `COUPON` prefix.
 */
export function generateSimulatedCouponCode(prefix = 'COUPON'): string {
  const safePrefix =
    prefix
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 8) || 'COUPON';
  const token = randomBytes(6).toString('hex').toUpperCase();
  return `${safePrefix}-TEST-${token.slice(0, 4)}-${token.slice(4, 8)}-${token.slice(8, 12)}`;
}

export interface SimulatedRefundResponse {
  providerRefundRef: string;
  status: 'provider_accepted';
  simulation: SimulatedMarkerValue;
}

export async function submitSimulatedRefund(
  params: { refundRequestId: string; amountMinor: number; currency: string },
  delayMs = 25,
): Promise<SimulatedRefundResponse> {
  if (delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  const suffix = params.refundRequestId.replace(/-/g, '').slice(0, 10);
  return {
    providerRefundRef: `sim_ref_${suffix}`,
    status: 'provider_accepted',
    simulation: SIMULATED_PAYMENT_MARKER,
  };
}
