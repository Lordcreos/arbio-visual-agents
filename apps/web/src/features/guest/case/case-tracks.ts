import type { Money, PublicCase, PublicCaseStatus } from '@arbio/contracts';
import type { ChipTone } from '../../../components/ui/Chip';
import type { TrackStepState } from '../../../components/ui/StatusTrack';
import type { TranslationKey } from '../../../i18n';

/**
 * Pure derivation of the guest's two status tracks from the public projection (AC17, DESIGN.md
 * › Honest-state rules). A step exists only when the projection says it happened; times come only
 * from persisted fields (decidedAt, scheduledFor); amounts only once a benefit is issued.
 */

export interface TrackText {
  readonly key: TranslationKey;
  /** Translation keys used as params ({{service}}, {{kind}}). */
  readonly keyParams?: Readonly<Record<string, TranslationKey>>;
  /** Formatted by the view as {{amount}} via Intl. */
  readonly money?: Money;
  /** Formatted by the view as {{time}} (date + time) via Intl. */
  readonly dateTime?: string;
}

export interface TrackStepModel {
  readonly id: string;
  readonly state: TrackStepState;
  /** ISO timestamp from a record, or null ("—"). */
  readonly at: string | null;
  readonly text: TrackText;
  readonly simulated?: boolean;
  readonly code?: string | null;
  readonly expiresAt?: string | null;
  readonly reference?: string | null;
}

const SERVICE_KIND_KEYS: Readonly<Record<string, TranslationKey>> = {
  maintenance: 'guest.service.kind.maintenance',
  housekeeping: 'guest.service.kind.housekeeping',
  it_support: 'guest.service.kind.it_support',
};

function serviceKindKey(kind: string): TranslationKey {
  return SERVICE_KIND_KEYS[kind] ?? 'guest.service.kind.other';
}

const STATUS_STEP: Partial<Record<PublicCaseStatus, { key: TranslationKey; state: TrackStepState }>> = {
  waiting_on_you: { key: 'guest.track.step.waiting_on_you', state: 'current' },
  awaiting_staff_review: { key: 'guest.track.step.staff_review', state: 'current' },
  escalated_to_team: { key: 'guest.track.step.escalated', state: 'current' },
  human_agent: { key: 'guest.track.step.human_agent', state: 'current' },
  verifying: { key: 'guest.track.step.verifying', state: 'current' },
  reopened: { key: 'guest.track.step.reopened', state: 'current' },
  resolved: { key: 'guest.track.step.resolved', state: 'done' },
};

const HANDLED_BY_KEYS = {
  assistant: 'guest.triage.assistant',
  assistant_with_staff_review: 'guest.triage.assistant_with_staff_review',
  staff_team: 'guest.triage.staff_team',
} as const satisfies Record<string, TranslationKey>;

/** Triage as the guest may see it: pending, or who handles it. Never reasons or confidence. */
export function handledByKey(c: PublicCase): TranslationKey {
  if (c.triage.state === 'pending' || !c.triage.handledBy) return 'guest.triage.pending';
  return HANDLED_BY_KEYS[c.triage.handledBy];
}

export function repairSteps(c: PublicCase): TrackStepModel[] {
  const steps: TrackStepModel[] = [
    { id: 'received', state: 'done', at: null, text: { key: 'guest.track.step.received' } },
    c.triage.state === 'pending'
      ? { id: 'triage', state: 'current', at: null, text: { key: 'guest.track.step.triage_pending' } }
      : { id: 'triage', state: 'done', at: c.triage.decidedAt, text: { key: handledByKey(c) } },
  ];

  c.services.forEach((service, index) => {
    const keyParams = { service: serviceKindKey(service.kind) };
    const id = `service-${index}`;
    switch (service.status) {
      case 'requested':
        // "Requested" never reads as confirmed: no time, still the current step.
        steps.push({ id, state: 'current', at: null, simulated: service.simulated, text: { key: 'guest.track.step.service_requested', keyParams } });
        break;
      case 'confirmed':
        steps.push({
          id,
          state: 'done',
          at: null,
          simulated: service.simulated,
          text: service.scheduledFor
            ? { key: 'guest.track.step.service_confirmed', keyParams, dateTime: service.scheduledFor }
            : { key: 'guest.track.step.service_confirmed_no_time', keyParams },
        });
        break;
      case 'completed':
        steps.push({ id, state: 'done', at: null, simulated: service.simulated, text: { key: 'guest.track.step.service_completed', keyParams } });
        break;
      case 'unavailable':
        steps.push({ id, state: 'current', at: null, simulated: service.simulated, text: { key: 'guest.track.step.service_unavailable', keyParams } });
        break;
    }
  });

  const statusStep = STATUS_STEP[c.status];
  if (statusStep) {
    steps.push({ id: `status-${c.status}`, state: statusStep.state, at: null, text: { key: statusStep.key } });
  }
  if (c.status !== 'resolved') {
    steps.push({ id: 'fix', state: 'future', at: null, text: { key: 'guest.track.step.fix_future' } });
  }
  return steps;
}

/** success only once resolved; a confirmed visit is still a wait (DESIGN.md › Status tracks). */
export function repairTone(status: PublicCaseStatus): ChipTone {
  return status === 'resolved' ? 'success' : 'waiting';
}

export type CompensationSummary = 'none' | 'in_progress' | 'issued' | 'declined';

const BENEFIT_KIND_KEYS = {
  coupon: 'guest.track.benefit.kind.coupon',
  discount: 'guest.track.benefit.kind.discount',
} as const satisfies Record<string, TranslationKey>;

const BENEFIT_KEYS = {
  issued: 'guest.track.benefit.issued',
  delivered: 'guest.track.benefit.delivered',
  redeemed: 'guest.track.benefit.redeemed',
  expired: 'guest.track.benefit.expired',
} as const satisfies Record<string, TranslationKey>;

const REFUND_KEYS = {
  under_review: 'guest.track.refund.under_review',
  requested: 'guest.track.refund.requested',
  processing: 'guest.track.refund.processing',
  completed: 'guest.track.refund.completed',
  declined: 'guest.track.refund.declined',
} as const satisfies Record<string, TranslationKey>;

export function compensationSteps(c: PublicCase): TrackStepModel[] {
  const steps: TrackStepModel[] = [];
  c.benefits.forEach((benefit, index) => {
    const id = `benefit-${index}`;
    if (benefit.status === 'under_review' || !benefit.value) {
      // Never an amount, code or expiry before issuance.
      steps.push({ id, state: 'current', at: null, simulated: benefit.simulated, text: { key: 'guest.track.benefit.under_review' } });
      return;
    }
    const expired = benefit.status === 'expired';
    steps.push({
      id,
      state: 'done',
      at: null,
      simulated: benefit.simulated,
      text: { key: BENEFIT_KEYS[benefit.status], keyParams: { kind: BENEFIT_KIND_KEYS[benefit.kind] }, money: benefit.value },
      code: expired ? null : benefit.code,
      expiresAt: expired ? null : benefit.expiresAt,
    });
  });
  c.refunds.forEach((refund, index) => {
    steps.push({
      id: `refund-${index}`,
      // "completed" only when the provider confirmed it; everything else is still in flight.
      state: refund.status === 'completed' || refund.status === 'declined' ? 'done' : 'current',
      at: null,
      simulated: refund.simulated,
      reference: refund.reference,
      text: { key: REFUND_KEYS[refund.status], money: refund.amount },
    });
  });
  return steps;
}

export function compensationSummary(c: PublicCase): CompensationSummary {
  const inProgress =
    c.benefits.some((b) => b.status === 'under_review') ||
    c.refunds.some((r) => r.status === 'under_review' || r.status === 'requested' || r.status === 'processing');
  if (inProgress) return 'in_progress';
  const issued = c.benefits.length > 0 || c.refunds.some((r) => r.status === 'completed');
  if (issued) return 'issued';
  if (c.refunds.length > 0) return 'declined';
  return 'none';
}

export const COMPENSATION_CHIP_KEYS: Readonly<Record<CompensationSummary, TranslationKey>> = {
  none: 'guest.track.chip.comp_none',
  in_progress: 'guest.track.chip.comp_in_progress',
  issued: 'guest.track.chip.comp_issued',
  declined: 'guest.track.chip.comp_declined',
};

export const COMPENSATION_TONES: Readonly<Record<CompensationSummary, ChipTone>> = {
  none: 'neutral',
  in_progress: 'neutral',
  issued: 'success',
  declined: 'neutral',
};
