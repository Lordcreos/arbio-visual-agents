import type { Money, PublicCase, PublicCaseStatus } from '@arbio/contracts';
import type { ChipTone } from '../../../components/ui/Chip';
import type { TrackStepState } from '../../../components/ui/StatusTrack';
import type { TranslationKey } from '../../../i18n';
import { isDelayed, serviceKindKey } from './status-model';

/**
 * Pure derivation of the guest's two status tracks from the public projection (AC17, DESIGN.md
 * › Honest-state rules). A step exists only when the projection says it happened; times come only
 * from persisted fields (decidedAt, scheduledFor); amounts only once a benefit is issued.
 */

export interface TrackText {
  readonly key: TranslationKey;
  /** Server-provided summary key (PublicTimelineItem.summary.key); `key` is the fallback. */
  readonly dynamicKey?: string;
  readonly params?: Readonly<Record<string, string | number>>;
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
  /** Count of consecutive identical steps merged into this row (default 1). */
  readonly repeatCount?: number;
}

/**
 * Collapses consecutive steps that resolve to the exact same visible label and state (e.g.
 * repeated "Case updated" timeline entries) into a single row with an honest `repeatCount`.
 * Preserves `simulated: true` if any step in the group was simulated, keeps the latest timestamp,
 * and never merges steps carrying distinct codes, expiries, or payment references.
 */
export function collapseRepeatedTrackSteps(
  steps: readonly TrackStepModel[],
  resolveLabel: (step: TrackStepModel) => string,
): Array<TrackStepModel & { readonly repeatCount: number; readonly resolvedText: string }> {
  const result: Array<TrackStepModel & { readonly repeatCount: number; readonly resolvedText: string }> = [];
  for (const step of steps) {
    const resolvedText = resolveLabel(step);
    const hasUniqueMeta = Boolean(step.code || step.expiresAt || step.reference);
    const prev = result[result.length - 1];
    const prevHasUniqueMeta = Boolean(prev && (prev.code || prev.expiresAt || prev.reference));
    if (
      prev &&
      !hasUniqueMeta &&
      !prevHasUniqueMeta &&
      prev.state === step.state &&
      prev.resolvedText === resolvedText
    ) {
      result[result.length - 1] = {
        ...prev,
        at: step.at ?? prev.at,
        simulated: Boolean(prev.simulated || step.simulated),
        repeatCount: prev.repeatCount + 1,
      };
      continue;
    }
    result.push({
      ...step,
      repeatCount: step.repeatCount ?? 1,
      resolvedText,
    });
  }
  return result;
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

function serviceSteps(c: PublicCase): TrackStepModel[] {
  const steps: TrackStepModel[] = [];
  c.services.forEach((service, index) => {
    const keyParams = { service: serviceKindKey(service.kind) };
    const id = `service-${index}`;
    switch (service.status) {
      case 'requested':
        // "Requested" never reads as confirmed: the time is when we asked, the visit time stays "—".
        steps.push({ id, state: 'current', at: service.requestedAt ?? null, simulated: service.simulated, text: { key: 'guest.track.step.service_requested', keyParams } });
        steps.push({ id: `${id}-schedule`, state: 'future', at: null, text: { key: 'guest.track.step.schedule_future' } });
        break;
      case 'confirmed':
        steps.push({
          id,
          state: 'done',
          at: service.updatedAt ?? null,
          simulated: service.simulated,
          text: service.scheduledFor
            ? { key: 'guest.track.step.service_confirmed', keyParams, dateTime: service.scheduledFor }
            : { key: 'guest.track.step.service_confirmed_no_time', keyParams },
        });
        break;
      case 'completed':
        steps.push({ id, state: 'done', at: service.updatedAt ?? null, simulated: service.simulated, text: { key: 'guest.track.step.service_completed', keyParams } });
        break;
      case 'unavailable':
        steps.push({ id, state: 'current', at: service.updatedAt ?? null, simulated: service.simulated, text: { key: 'guest.track.step.service_unavailable', keyParams } });
        break;
    }
  });
  return steps;
}

function closingSteps(c: PublicCase): TrackStepModel[] {
  const steps: TrackStepModel[] = [];
  const statusStep = STATUS_STEP[c.status];
  if (statusStep) {
    steps.push({ id: `status-${c.status}`, state: statusStep.state, at: null, text: { key: statusStep.key } });
  }
  if (c.status !== 'resolved') {
    steps.push({ id: 'fix', state: 'future', at: null, text: { key: 'guest.track.step.fix_future' } });
  }
  return steps;
}

/**
 * Repair / handling track. With a v2.1 `timeline`, every past step is a persisted public event
 * with its real time; otherwise the v2 timestamps (createdAt, decidedAt, requestedAt…) are used.
 * Future steps appear only as real closing conditions ("—"), never as invented progress.
 */
export function repairSteps(c: PublicCase): TrackStepModel[] {
  const timeline = (c.timeline ?? []).filter((item) => item.track !== 'compensation');
  if (timeline.length > 0) {
    const steps: TrackStepModel[] = timeline.map((item) => ({
      id: item.id,
      state: 'done',
      at: item.at,
      simulated: item.simulated,
      text: { key: 'guest.timeline.updated', dynamicKey: item.summary.key, params: item.summary.params },
    }));
    if (c.triage.state === 'pending') {
      steps.push({ id: 'triage', state: 'current', at: null, text: { key: 'guest.track.step.triage_pending' } });
    }
    for (const service of serviceSteps(c)) {
      // Current service states (requested / unavailable) and their closing condition are still live facts.
      if (service.state !== 'done') steps.push(service);
    }
    return [...steps, ...closingSteps(c)];
  }

  const steps: TrackStepModel[] = [
    { id: 'received', state: 'done', at: c.createdAt ?? null, text: { key: 'guest.track.step.received' } },
    c.triage.state === 'pending'
      ? { id: 'triage', state: 'current', at: null, text: { key: 'guest.track.step.triage_pending' } }
      : { id: 'triage', state: 'done', at: c.triage.decidedAt, text: { key: handledByKey(c) } },
    ...serviceSteps(c),
  ];
  return [...steps, ...closingSteps(c)];
}

/** success only once resolved; blocked on delay or unavailable provider; waiting otherwise (§3.4). */
export function repairTone(status: PublicCaseStatus): ChipTone {
  return status === 'resolved' ? 'success' : 'waiting';
}

export function repairToneForCase(c: PublicCase): ChipTone {
  if (isDelayed(c) || c.services.some((s) => s.status === 'unavailable')) return 'blocked';
  return repairTone(c.status);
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
      steps.push({ id, state: 'current', at: benefit.updatedAt ?? null, simulated: benefit.simulated, text: { key: 'guest.track.benefit.under_review' } });
      return;
    }
    const expired = benefit.status === 'expired';
    steps.push({
      id,
      state: 'done',
      at: benefit.issuedAt ?? benefit.updatedAt ?? null,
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
      at: refund.updatedAt ?? null,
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
