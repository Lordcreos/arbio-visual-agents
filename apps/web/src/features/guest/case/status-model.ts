import type { PublicCase, PublicOwnerKind, PublicWaitingOn } from '@arbio/contracts';
import type { ChipTone } from '../../../components/ui/Chip';
import type { TranslationKey } from '../../../i18n';

/**
 * Pure derivations for the guest StatusHero (docs/GUEST_STATUS_UX.md §3.3, §3.9). Every value
 * comes from the persisted PublicCase projection; nothing here invents a time, a person or an
 * amount. When a v2.1 field is missing (older API), we fall back to v2 fields, never to guesses.
 */

export const SERVICE_KIND_KEYS: Readonly<Record<string, TranslationKey>> = {
  maintenance: 'guest.service.kind.maintenance',
  housekeeping: 'guest.service.kind.housekeeping',
  it_support: 'guest.service.kind.it_support',
  building_management: 'guest.service.kind.building_management',
  cleaning_partner: 'guest.service.kind.cleaning_partner',
  locksmith: 'guest.service.kind.locksmith',
  pest_control: 'guest.service.kind.pest_control',
  central_ops_hold: 'guest.service.kind.central_ops_hold',
};

export function serviceKindKey(kind: string): TranslationKey {
  return SERVICE_KIND_KEYS[kind] ?? 'guest.service.kind.other';
}

const OPEN_ESCALATED = new Set(['escalated_to_team', 'awaiting_staff_review', 'human_agent']);

export function isDelayed(c: PublicCase): boolean {
  return c.handling?.handlingDelayed === true && c.status !== 'resolved';
}

/** Present-tense sentence: what is happening right now. */
export interface HeroSentence {
  readonly key: TranslationKey;
  readonly serviceKey?: TranslationKey;
  /** ISO time of a confirmed visit (only when persisted). */
  readonly scheduledFor?: string;
  /** Public owner label during a human takeover (never a private roster name). */
  readonly name?: string;
}

export function heroSentence(c: PublicCase): HeroSentence {
  if (isDelayed(c)) return { key: 'guest.hero.status.delayed_failsafe' };
  switch (c.status) {
    case 'received':
    case 'triaging':
      return { key: 'guest.hero.status.triaging' };
    case 'being_handled':
      return { key: 'guest.hero.status.being_handled' };
    case 'service_requested': {
      const service = c.services.find((s) => s.status === 'requested') ?? c.services[0];
      if (service?.status === 'unavailable') {
        return { key: 'guest.hero.status.service_unavailable', serviceKey: serviceKindKey(service.kind) };
      }
      return { key: 'guest.hero.status.service_requested', serviceKey: serviceKindKey(service?.kind ?? 'other') };
    }
    case 'service_confirmed': {
      const service = c.services.find((s) => s.status === 'confirmed') ?? c.services[0];
      const serviceKey = serviceKindKey(service?.kind ?? 'other');
      return service?.scheduledFor
        ? { key: 'guest.hero.status.service_confirmed', serviceKey, scheduledFor: service.scheduledFor }
        : { key: 'guest.hero.status.service_confirmed_no_time', serviceKey };
    }
    case 'waiting_on_you':
      return { key: 'guest.hero.status.waiting_on_you' };
    case 'awaiting_staff_review':
      return { key: 'guest.hero.status.awaiting_staff_review' };
    case 'escalated_to_team':
      return { key: 'guest.hero.status.escalated_to_team' };
    case 'human_agent': {
      const name = c.handling?.ownerDisplayName?.trim();
      return name ? { key: 'guest.hero.status.human_agent', name } : { key: 'guest.hero.status.human_agent_unnamed' };
    }
    case 'verifying':
      return { key: 'guest.hero.status.verifying' };
    case 'resolved':
      return { key: 'guest.hero.status.resolved' };
    case 'reopened':
      return { key: 'guest.hero.status.reopened' };
  }
}

/** Chip label: the honest status, or "Handled · waiting on a third party" once our side is done. */
export function heroChipKey(c: PublicCase): TranslationKey {
  if (isDelayed(c)) return 'guest.hero.chip.delayed';
  if (
    c.handling?.state === 'handled' &&
    (c.status === 'service_requested' || c.status === 'service_confirmed' || c.status === 'being_handled')
  ) {
    return 'guest.hero.chip.handled_pending';
  }
  return `guest.status.${c.status}`;
}

/** success only once resolved; blocked for delays and unavailable providers; never `changed` here. */
export function heroTone(c: PublicCase): ChipTone {
  if (isDelayed(c) || c.services.some((s) => s.status === 'unavailable')) return 'blocked';
  return c.status === 'resolved' ? 'success' : 'waiting';
}

/** Owner category: v2.1 `handling.ownerKind`, else derived from v2 triage + control. */
export function ownerKindOf(c: PublicCase): PublicOwnerKind {
  if (c.handling?.ownerKind) return c.handling.ownerKind;
  if (c.humanInControl) return 'human_person';
  if (c.triage.state === 'pending' || !c.triage.handledBy) return 'pending';
  return c.triage.handledBy;
}

export interface OwnerLabel {
  readonly key: TranslationKey;
  readonly name?: string;
  /** Avatar mark: assistant (Concierge colour), person (human colour) or none yet. */
  readonly mark: 'assistant' | 'person' | 'pending';
}

export function ownerLabel(c: PublicCase): OwnerLabel {
  const kind = ownerKindOf(c);
  switch (kind) {
    case 'pending':
      return { key: 'guest.hero.owner.pending', mark: 'pending' };
    case 'assistant':
      return { key: 'guest.hero.owner.assistant', mark: 'assistant' };
    case 'assistant_with_staff_review':
      return { key: 'guest.hero.owner.assistant_with_staff_review', mark: 'assistant' };
    case 'staff_team':
      return { key: 'guest.hero.owner.staff_team', mark: 'person' };
    case 'human_person': {
      const name = c.handling?.ownerDisplayName?.trim();
      return name
        ? { key: 'guest.hero.owner.human_named', name, mark: 'person' }
        : { key: 'guest.hero.owner.human_unnamed', mark: 'person' };
    }
  }
}

/** Who we are waiting on: v2.1 `handling.waitingOn`, else derived from the v2 status. */
export function waitingOnOf(c: PublicCase): PublicWaitingOn | null {
  if (c.status === 'resolved') return null;
  if (c.handling && c.handling.waitingOn !== undefined) return c.handling.waitingOn;
  if (c.status === 'waiting_on_you') return 'you';
  if (c.status === 'awaiting_staff_review' || c.status === 'escalated_to_team') return 'staff_review';
  if (c.status === 'service_requested' || c.status === 'service_confirmed') {
    const kind = c.services.find((s) => s.status === 'requested' || s.status === 'confirmed')?.kind;
    if (kind === 'building_management') return 'building_management';
    if (kind === 'maintenance' || kind === 'locksmith' || kind === 'pest_control') return 'maintenance_provider';
    if (kind === 'housekeeping' || kind === 'cleaning_partner') return 'cleaning_partner';
    if (kind === 'it_support') return 'internet_provider';
    return 'other';
  }
  return null;
}

export const WAITING_OWNED_KEYS: Readonly<Record<PublicWaitingOn, TranslationKey>> = {
  building_management: 'guest.hero.waiting_owned.building_management',
  maintenance_provider: 'guest.hero.waiting_owned.maintenance_provider',
  cleaning_partner: 'guest.hero.waiting_owned.cleaning_partner',
  internet_provider: 'guest.hero.waiting_owned.internet_provider',
  staff_review: 'guest.hero.waiting_owned.staff_review',
  you: 'guest.hero.waiting_owned.you',
  other: 'guest.hero.waiting_owned.other',
};

/** Same, for when no nextUpdateBy is scheduled (no {{time}} promise we can't back). */
export const WAITING_OWNED_NO_TIME_KEYS: Readonly<Record<PublicWaitingOn, TranslationKey>> = {
  building_management: 'guest.hero.waiting_owned_no_time.building_management',
  maintenance_provider: 'guest.hero.waiting_owned_no_time.maintenance_provider',
  cleaning_partner: 'guest.hero.waiting_owned_no_time.cleaning_partner',
  internet_provider: 'guest.hero.waiting_owned_no_time.internet_provider',
  staff_review: 'guest.hero.waiting_owned_no_time.staff_review',
  you: 'guest.hero.waiting_owned.you',
  other: 'guest.hero.waiting_owned_no_time.other',
};

/** Last real action: a persisted summary ref (dynamic key) or a v2 timestamp with a known key. */
export interface LastAction {
  readonly at: string;
  /** Server-provided i18n key (`PublicSummaryRef.key`); translated with a safe fallback. */
  readonly dynamicKey?: string;
  readonly params?: Readonly<Record<string, string | number>>;
  readonly key?: TranslationKey;
}

export function lastActionOf(c: PublicCase): LastAction | null {
  const h = c.handling;
  if (h?.lastAction && h.lastActionAt) return { at: h.lastActionAt, dynamicKey: h.lastAction.key, params: h.lastAction.params };
  const latest = c.timeline && c.timeline.length > 0 ? c.timeline[c.timeline.length - 1] : undefined;
  if (latest) return { at: latest.at, dynamicKey: latest.summary.key, params: latest.summary.params };

  // v2 fallback: the latest persisted milestone we can name honestly.
  const candidates: Array<{ at: string | null | undefined; key: TranslationKey }> = [
    { at: c.createdAt, key: 'guest.hero.last_action.created' },
    { at: c.triage.decidedAt, key: 'guest.hero.last_action.assigned' },
    { at: h?.firstReplyAt, key: 'guest.hero.last_action.first_reply' },
    { at: h?.handledAt, key: 'guest.hero.last_action.handled' },
    ...c.services.map((s) => ({ at: s.requestedAt, key: 'guest.hero.last_action.service_requested' as TranslationKey })),
  ];
  let best: { at: string; key: TranslationKey } | null = null;
  for (const candidate of candidates) {
    if (!candidate.at) continue;
    if (!best || Date.parse(candidate.at) >= Date.parse(best.at)) best = { at: candidate.at, key: candidate.key };
  }
  if (best) return best;
  if (h?.lastActionAt) return { at: h.lastActionAt, key: 'guest.hero.last_action.updated' };
  return null;
}

// ---------- next update promise (§3.3 state machine; never "00:00") ----------

export const NEXT_UPDATE_GRACE_MS = 120_000;
/** While nextUpdateBy is still null this long after creation, we say "as soon as there's news". */
export const NEXT_UPDATE_PENDING_MS = 20_000;

export type NextUpdatePhase =
  | { readonly kind: 'hidden' }
  | { readonly kind: 'calculating' }
  | { readonly kind: 'on_news' }
  | { readonly kind: 'later'; readonly at: string; readonly minutes: number }
  | { readonly kind: 'soon'; readonly at: string; readonly minutes: number }
  | { readonly kind: 'under_minute'; readonly at: string }
  | { readonly kind: 'checking'; readonly at: string }
  | { readonly kind: 'overdue'; readonly at: string };

/**
 * @param serverNowMs `Date.now() + clockOffsetMs` — the server's clock, immune to a skewed phone clock.
 */
export function nextUpdatePhase(c: PublicCase, serverNowMs: number): NextUpdatePhase {
  if (c.status === 'resolved') return { kind: 'hidden' };
  const at = c.handling?.nextUpdateBy ?? null;
  if (!at) {
    const created = c.createdAt ? Date.parse(c.createdAt) : Number.NaN;
    return Number.isFinite(created) && serverNowMs - created <= NEXT_UPDATE_PENDING_MS ? { kind: 'calculating' } : { kind: 'on_news' };
  }
  const delta = Date.parse(at) - serverNowMs;
  if (!Number.isFinite(delta)) return { kind: 'on_news' };
  if (delta < -NEXT_UPDATE_GRACE_MS) return { kind: 'overdue', at };
  if (delta <= 0) return { kind: 'checking', at };
  if (delta <= 60_000) return { kind: 'under_minute', at };
  const minutes = Math.ceil(delta / 60_000);
  return delta <= 5 * 60_000 ? { kind: 'soon', at, minutes } : { kind: 'later', at, minutes };
}

/** Tick faster near the deadline so "checking" and "delayed" appear on time. */
export function nextUpdateTickMs(phase: NextUpdatePhase, serverNowMs: number): number {
  if (phase.kind === 'hidden' || phase.kind === 'on_news') return 15_000;
  if (phase.kind === 'calculating') return 5_000;
  const delta = Date.parse(phase.at) - serverNowMs;
  return Math.abs(delta) <= NEXT_UPDATE_GRACE_MS + 60_000 ? 5_000 : 15_000;
}

// ---------- guest actions availability (v2.1 flags, v2 fallback) ----------

export function canRequestHuman(c: PublicCase): boolean {
  if (c.status === 'resolved') return false;
  if (c.canRequestHuman !== undefined) return c.canRequestHuman;
  return !OPEN_ESCALATED.has(c.status);
}

export function alreadyWithPerson(c: PublicCase): boolean {
  return OPEN_ESCALATED.has(c.status) || (c.handling?.state === 'with_staff' && c.status !== 'resolved');
}

export function canConfirmResolution(c: PublicCase): boolean {
  if (c.canConfirmResolution !== undefined) return c.canConfirmResolution;
  return c.status === 'verifying' || c.status === 'service_confirmed' || c.status === 'resolved';
}

export function canReopen(c: PublicCase): boolean {
  if (c.canReopen !== undefined) return c.canReopen;
  return c.status === 'verifying' || c.status === 'resolved';
}
