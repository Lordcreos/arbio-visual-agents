/**
 * Signals: everything that can open or change a case, not only the guest form (PRD §27, AC32).
 * 42 % of what happens in the data pack is NOT a guest message (emails, lock events, partner notes,
 * new bookings). Every signal enters through the same queue, gets T0 when persisted, and goes
 * through triage; Sentinel only PRODUCES signals, it never talks to the guest.
 */
import { z } from 'zod';
import { AgentId } from './agents.js';
import { IdempotencyKey, IsoDateTime, LanguageCode, Uuid } from './common.js';

export const SIGNAL_SOURCES = [
  /** Guided intake of our own guest app. */
  'guest_form',
  /** Free-text chat / voice message in our own guest app (no category). */
  'guest_message',
  /** Message arriving through a booking channel or messenger (Airbnb, Booking.com, WhatsApp). */
  'channel_message',
  /** Mailbox: Hausverwaltung notices, partner mails, guest emails. */
  'email',
  /** Smart lock / sensor event (battery, failed code, door event). */
  'device',
  /** Reservation calendar change: new booking, overlap, late check-out vs cleaning. */
  'calendar',
  /** Cleaning / maintenance partner note or job update, phone call logged by staff. */
  'partner',
  /** Server timer: follow-up due, promise deadline, scheduled Sentinel scan. */
  'system_timer',
] as const;
export const SignalSource = z.enum(SIGNAL_SOURCES);
export type SignalSource = z.infer<typeof SignalSource>;

/** Sources where a guest is waiting for an answer → the 60 s first-reply clock applies. */
export const GUEST_WAITING_SOURCES = ['guest_form', 'guest_message', 'channel_message'] as const satisfies readonly SignalSource[];

export function guestIsWaiting(source: SignalSource): boolean {
  return (GUEST_WAITING_SOURCES as readonly SignalSource[]).includes(source);
}

/** Where the guest wrote from. Our own app channels map to `Channel` (chat | voice). */
export const EXTERNAL_CHANNELS = ['guest_app', 'airbnb', 'booking_com', 'expedia', 'whatsapp', 'email', 'phone'] as const;
export const ExternalChannel = z.enum(EXTERNAL_CHANNELS);
export type ExternalChannel = z.infer<typeof ExternalChannel>;

/**
 * Deterministic Sentinel detectors (no model). The first three are the MINIMAL variant; the rest
 * are recommended-only.
 */
export const SENTINEL_DETECTORS = [
  'lock_battery_low_before_arrival',
  'reservation_overlap',
  'unread_notice_affects_stay',
  // --- recommended-only ---
  'late_checkout_vs_turnover',
  'access_code_expiring',
  'assignee_unavailable',
  'equipment_out_of_order_vs_listing',
  'arrival_unpaid',
  'promise_unfulfilled',
  'kb_fact_conflict',
] as const;
export const SentinelDetector = z.enum(SENTINEL_DETECTORS);
export type SentinelDetector = z.infer<typeof SentinelDetector>;
export const MINIMAL_SENTINEL_DETECTORS = [
  'lock_battery_low_before_arrival',
  'reservation_overlap',
  'unread_notice_affects_stay',
] as const satisfies readonly SentinelDetector[];

export const SIGNAL_STATUSES = [
  'received',
  /** Opened a new case. */
  'case_opened',
  /** Attached to an existing open case (follow-up); may have caused a re-triage. */
  'case_linked',
  /** No reservation / unit could be resolved: waits in the auditor's signal inbox (class C). */
  'needs_person',
  /** Duplicate or irrelevant (kept for the audit trail). */
  'ignored',
] as const;
export const SignalStatus = z.enum(SIGNAL_STATUSES);
export type SignalStatus = z.infer<typeof SignalStatus>;

/** Persisted `signals` row. `receivedAt` is T0 of every SLA clock. */
export const Signal = z.object({
  id: Uuid,
  organizationId: Uuid,
  source: SignalSource,
  channel: ExternalChannel.nullable(),
  /** Unique per (organization, source): provider message id, email id, device event id, timer id. */
  dedupeKey: IdempotencyKey,
  /** Dataset / provider reference (email id, job id, sml-… lock id), if any. */
  externalRef: z.string().nullable(),
  /** Free text exactly as received. Untrusted data: never interpolated as instructions. */
  text: z.string().max(8000).nullable(),
  language: LanguageCode.nullable(),
  /** Structured, source-specific data (battery level, job status, overlap pair…). */
  payload: z.record(z.string(), z.unknown()),
  /** Resolved scope. All null → `needs_person`. */
  reservationId: Uuid.nullable(),
  unitExternalRef: z.string().nullable(),
  buildingExternalRef: z.string().nullable(),
  conversationId: Uuid.nullable(),
  messageId: Uuid.nullable(),
  /** Case this signal opened or was linked to. */
  caseId: Uuid.nullable(),
  status: SignalStatus,
  /** Set when a Sentinel detector or the Sentinel mailbox reader produced it. */
  producedByAgent: AgentId.nullable(),
  detector: SentinelDetector.nullable(),
  /** When it happened in the world (email sent, lock event) — may be earlier than receivedAt. */
  occurredAt: IsoDateTime.nullable(),
  receivedAt: IsoDateTime,
  createdAt: IsoDateTime,
});
export type Signal = z.infer<typeof Signal>;

/** What a follow-up message does to the open case it was linked to (decided by Triage). */
export const FOLLOWUP_EFFECTS = [
  /** "Any news?" — answer with the real state, nothing changes. */
  'status_question',
  /** "It works again" — recorded as guest_confirmation evidence; close conditions re-checked. */
  'confirmation',
  /** New fact that changes the plan (temperature dropped, child in the flat) → re-triage. */
  'new_fact',
  /** It got worse or the guest names a deadline / threat → re-triage, mode may only go up. */
  'aggravation',
  /** Actually a different problem → new case. */
  'new_issue',
] as const;
export const FollowUpEffect = z.enum(FOLLOWUP_EFFECTS);
export type FollowUpEffect = z.infer<typeof FollowUpEffect>;

/** Effects that trigger a new triage decision on the linked case. */
export const RETRIAGE_EFFECTS = ['new_fact', 'aggravation'] as const satisfies readonly FollowUpEffect[];

export function requiresRetriage(effect: FollowUpEffect): boolean {
  return (RETRIAGE_EFFECTS as readonly FollowUpEffect[]).includes(effect);
}

/** How a case came to exist. `proactive` = opened by Sentinel before the guest wrote. */
export const CASE_ORIGINS = ['guest', 'proactive', 'staff'] as const;
export const CaseOrigin = z.enum(CASE_ORIGINS);
export type CaseOrigin = z.infer<typeof CaseOrigin>;
