/**
 * Public projection for the guest (AC17). The guest API and guest Realtime channels expose ONLY
 * these shapes. Internal notes, tool payloads, specialist results, triage reasons/confidence,
 * other guests' data and private reasoning never appear here.
 */
import { z } from 'zod';
import { Case, ServiceRequest } from './case.js';
import { CaseReference, Channel, IsoDateTime, Money, SimulationKind, Uuid } from './common.js';
import { Compensation, RefundRequest } from './compensation.js';
import { Message } from './conversation.js';
import { ActionEvent, type EventType } from './events.js';
import { IntakeCategory, Slug } from './intake.js';
import { TriageDecision } from './triage.js';

/** Compact case status used by tools and the auditor board. */
export const CaseStatusSnapshot = Case.pick({
  id: true,
  reference: true,
  category: true,
  subcategory: true,
  caseType: true,
  priority: true,
  triageMode: true,
  operationalStatus: true,
  commercialStatus: true,
  controlMode: true,
  waitingReason: true,
  version: true,
  updatedAt: true,
});
export type CaseStatusSnapshot = z.infer<typeof CaseStatusSnapshot>;

/** Honest guest-facing status. Each maps to an i18n key `guest.status.<value>`. */
export const PUBLIC_CASE_STATUSES = [
  'received',
  'triaging',
  'being_handled',
  'awaiting_staff_review',
  'escalated_to_team',
  'human_agent',
  'waiting_on_you',
  'service_requested',
  'service_confirmed',
  'verifying',
  'resolved',
  'reopened',
] as const;
export const PublicCaseStatus = z.enum(PUBLIC_CASE_STATUSES);
export type PublicCaseStatus = z.infer<typeof PublicCaseStatus>;

/** Triage as the guest may see it: who handles it, never why/how confident. */
export const PublicTriage = z.strictObject({
  state: z.enum(['pending', 'decided']),
  handledBy: z.enum(['assistant', 'assistant_with_staff_review', 'staff_team']).nullable(),
  decidedAt: IsoDateTime.nullable(),
});

export const PublicService = z.strictObject({
  kind: z.string(),
  status: z.enum(['requested', 'confirmed', 'completed', 'unavailable']),
  /** Only present once a real acceptance is recorded (AC07). */
  scheduledFor: IsoDateTime.nullable(),
  simulated: z.boolean(),
  /** v2: when the request was dispatched / last changed (guest timeline). */
  requestedAt: IsoDateTime.optional(),
  updatedAt: IsoDateTime.optional(),
});

// ---------- v2.1: guest status UX types (GUEST_STATUS_UX §4.2, §3.11) ----------

/** Fine-grained honest step shown in the guest StatusHero. */
export const PUBLIC_HANDLING_STEPS = [
  'received',
  'routing',
  'preparing_reply',
  'coordinating',
  'waiting_third_party',
  'waiting_guest',
  'staff_reviewing',
  'human_active',
  'verifying',
  'resolved',
] as const;
export const PublicHandlingStep = z.enum(PUBLIC_HANDLING_STEPS);
export type PublicHandlingStep = z.infer<typeof PublicHandlingStep>;

/** Canonical guest-safe owner category (never exposes internal agent names or private staff rosters). */
export const PUBLIC_OWNER_KINDS = [
  'pending',
  'assistant',
  'assistant_with_staff_review',
  'staff_team',
  'human_person',
] as const;
export const PublicOwnerKind = z.enum(PUBLIC_OWNER_KINDS);
export type PublicOwnerKind = z.infer<typeof PublicOwnerKind>;

/** Closed guest-safe enum of who we are waiting on (never raw vendor/staff names or internal notes). */
export const PUBLIC_WAITING_ON = [
  'building_management',
  'maintenance_provider',
  'cleaning_partner',
  'internet_provider',
  'staff_review',
  'you',
  'other',
] as const;
export const PublicWaitingOn = z.enum(PUBLIC_WAITING_ON);
export type PublicWaitingOn = z.infer<typeof PublicWaitingOn>;

export const PUBLIC_NEXT_UPDATE_REASONS = [
  'first_reply',
  'handling_update',
  'provider_followup',
  'staff_review',
  'window_check',
] as const;
export const PublicNextUpdateReason = z.enum(PUBLIC_NEXT_UPDATE_REASONS);
export type PublicNextUpdateReason = z.infer<typeof PublicNextUpdateReason>;

/** Guest-safe i18n summary reference (key + primitive params; never raw internal notes or lock codes). */
export const PublicSummaryRef = z.strictObject({
  key: z.string().min(1),
  params: z.record(z.string(), z.union([z.string(), z.number()])),
});
export type PublicSummaryRef = z.infer<typeof PublicSummaryRef>;

export const PUBLIC_TIMELINE_TRACKS = ['repair', 'compensation', 'general'] as const;
export const PublicTimelineTrack = z.enum(PUBLIC_TIMELINE_TRACKS);
export type PublicTimelineTrack = z.infer<typeof PublicTimelineTrack>;

/** Persisted guest-safe milestone rendered in the StatusTrack / CasePass timeline. */
export const PublicTimelineItem = z.strictObject({
  id: Uuid,
  seq: z.number().int().nonnegative(),
  track: PublicTimelineTrack,
  at: IsoDateTime,
  summary: PublicSummaryRef,
  simulated: z.boolean().optional(),
});
export type PublicTimelineItem = z.infer<typeof PublicTimelineItem>;

/** Proactive guest notification kinds (GUEST_STATUS_UX §3.11). Internal agent noise never notifies. */
export const GUEST_NOTIFICATION_KINDS = [
  'first_reply',
  'service_confirmed',
  'waiting_on_guest',
  'human_joined',
  'benefit_issued',
  'refund_updated',
  'heartbeat_update',
  'resolution_check',
  'case_resolved',
  'handling_delayed',
] as const;
export const GuestNotificationKind = z.enum(GUEST_NOTIFICATION_KINDS);
export type GuestNotificationKind = z.infer<typeof GuestNotificationKind>;

export const GUEST_NOTIFICATION_PRIORITIES = ['normal', 'high'] as const;
export const GuestNotificationPriority = z.enum(GUEST_NOTIFICATION_PRIORITIES);
export type GuestNotificationPriority = z.infer<typeof GuestNotificationPriority>;

/**
 * Guest-safe proactive notification envelope (push / email / external channel / in-app).
 * Never carries lock codes, coupon codes, card details, internal notes, or staff personal info.
 */
export const GuestNotification = z.strictObject({
  id: Uuid,
  caseId: Uuid,
  caseReference: CaseReference,
  kind: GuestNotificationKind,
  priority: GuestNotificationPriority,
  summary: PublicSummaryRef,
  /** True when the notification may bypass quiet hours (23:00–07:00 local) for urgent incidents. */
  urgentBypassQuietHours: z.boolean(),
  at: IsoDateTime,
});
export type GuestNotification = z.infer<typeof GuestNotification>;

/**
 * v2 / v2.1: the 60 s / 5 min promise and live operational transparency as the guest may see it —
 * never the internal handling class, failure reason, internal agent id, staff personal info or lock codes.
 * `handled` = everything on our side is done and requested; it is NOT "fixed".
 */
export const PublicHandling = z.strictObject({
  state: z.enum(['in_progress', 'handled', 'with_staff']),
  firstReplyAt: IsoDateTime.nullable(),
  handledAt: IsoDateTime.nullable(),
  /** Next time the guest hears from us (follow-up timer), if one is scheduled. */
  nextUpdateBy: IsoDateTime.nullable(),
  // --- v2.1 (additive; optional so v2 payloads parse) ---
  nextUpdateReason: PublicNextUpdateReason.nullable().optional(),
  currentStep: PublicHandlingStep.optional(),
  ownerKind: PublicOwnerKind.optional(),
  /** Safe public role label ONLY during active human takeover; null otherwise (never full staff names). */
  ownerDisplayName: z.string().max(80).nullable().optional(),
  /** Closed guest-safe category of who we wait on; never raw internal vendor/staff strings. */
  waitingOn: PublicWaitingOn.nullable().optional(),
  lastActionAt: IsoDateTime.nullable().optional(),
  lastAction: PublicSummaryRef.nullable().optional(),
  /** True when a 60 s or 300 s failsafe was applied; never exposes internal DeadlineMissReason or agentId. */
  handlingDelayed: z.boolean().optional(),
});
export type PublicHandling = z.infer<typeof PublicHandling>;

export const PublicBenefit = z.strictObject({
  kind: z.enum(['coupon', 'discount']),
  status: z.enum(['under_review', 'issued', 'delivered', 'redeemed', 'expired']),
  /** Amount and code only once actually issued (PRD §5 step 9). */
  value: Money.nullable(),
  code: z.string().nullable(),
  expiresAt: IsoDateTime.nullable(),
  simulated: z.boolean(),
  /** v2.1: persisted timestamps for the Compensation track. */
  issuedAt: IsoDateTime.nullable().optional(),
  updatedAt: IsoDateTime.optional(),
});

export const PublicRefund = z.strictObject({
  amount: Money,
  /** "requested"/"processing" — never "money returned" until provider completion. */
  status: z.enum(['under_review', 'requested', 'processing', 'completed', 'declined']),
  reference: z.string().nullable(),
  simulated: z.boolean(),
  /** v2.1: persisted timestamp for the Compensation track. */
  updatedAt: IsoDateTime.optional(),
});

export const PublicMessage = z.strictObject({
  id: Uuid,
  author: z.enum(['guest', 'assistant', 'staff', 'system']),
  channel: Channel,
  body: z.string(),
  seq: z.number().int().nonnegative(),
  createdAt: IsoDateTime,
});
export type PublicMessage = z.infer<typeof PublicMessage>;

export const PublicCase = z.strictObject({
  id: Uuid,
  reference: z.string(),
  category: IntakeCategory,
  subcategory: Slug.nullable(),
  status: PublicCaseStatus,
  triage: PublicTriage,
  services: z.array(PublicService),
  benefits: z.array(PublicBenefit),
  refunds: z.array(PublicRefund),
  humanInControl: z.boolean(),
  messages: z.array(PublicMessage),
  simulatedLabels: z.array(SimulationKind),
  version: z.number().int().nonnegative(),
  updatedAt: IsoDateTime,
  /** v2 (optional so v1 payloads parse; `toPublicCase` always sets them). */
  createdAt: IsoDateTime.optional(),
  handling: PublicHandling.optional(),
  // --- v2.1 (additive; optional so v1/v2 payloads parse) ---
  unitName: z.string().min(1).optional(),
  timeline: z.array(PublicTimelineItem).optional(),
  canRequestHuman: z.boolean().optional(),
  canConfirmResolution: z.boolean().optional(),
  canReopen: z.boolean().optional(),
  /** v2.2: persisted confirmation timestamp for the current resolution cycle (null if not yet confirmed). */
  resolutionConfirmedAt: IsoDateTime.nullable().optional(),
  /** v2.2: persisted 1-5 star rating submitted with the current resolution confirmation. */
  resolutionRating: z.number().int().min(1).max(5).nullable().optional(),
});
export type PublicCase = z.infer<typeof PublicCase>;

export interface InternalCaseView {
  case: Case;
  triage: TriageDecision | null;
  serviceRequests: ServiceRequest[];
  compensations: Compensation[];
  refunds: RefundRequest[];
  messages: Message[];
  /** v2: due time of the next scheduled follow-up timer, if any. */
  nextFollowUpAt?: string | null;
  // --- v2.1 (all optional for backwards compatibility) ---
  /** Guest-safe unit name (e.g. "Balcony 21"). */
  unitName?: string | null;
  /** Persisted case events; projected into PublicCase.timeline via toPublicTimeline. */
  events?: ActionEvent[];
  /** True when a 60 s or 300 s failsafe was applied on this case. */
  handlingDelayed?: boolean;
  /** Public role label (never full personal staff name) ONLY when humanInControl is true. */
  humanOwnerLabel?: string | null;
  /** Reason for the scheduled nextUpdateBy timer, if known. */
  nextUpdateReason?: PublicNextUpdateReason | null;
  /** Explicit guest-safe waiting category override (else derived from serviceRequests / status). */
  waitingOnCategory?: PublicWaitingOn | null;
  /** v2.2: persisted guest confirmation timestamp for the current resolution cycle (null if not confirmed). */
  resolutionConfirmedAt?: string | null;
  /** v2.2: persisted 1-5 star satisfaction rating for the current resolution cycle. */
  resolutionRating?: number | null;
}

function deriveCurrentStep(view: InternalCaseView, status: PublicCaseStatus): PublicHandlingStep {
  switch (status) {
    case 'resolved':
      return 'resolved';
    case 'verifying':
      return 'verifying';
    case 'human_agent':
      return 'human_active';
    case 'waiting_on_you':
      return 'waiting_guest';
    case 'awaiting_staff_review':
    case 'escalated_to_team':
      return 'staff_reviewing';
    case 'service_requested':
    case 'service_confirmed':
      return 'waiting_third_party';
    case 'triaging':
      return 'routing';
    case 'received':
      return !view.triage ? 'received' : !view.case.firstReplyAt ? 'preparing_reply' : 'coordinating';
    case 'being_handled':
    case 'reopened':
      return !view.case.firstReplyAt ? 'preparing_reply' : 'coordinating';
  }
}

function deriveOwnerKind(view: InternalCaseView): PublicOwnerKind {
  const c = view.case;
  if (c.controlMode === 'human' && c.operationalStatus !== 'resolved') return 'human_person';
  if (!view.triage) return 'pending';
  if (c.operationalStatus === 'waiting_human' || c.handlingClass === 'C_needs_person' || view.triage.decision === 'human_escalation') {
    return 'staff_team';
  }
  if (c.operationalStatus === 'awaiting_review' || view.triage.decision === 'auditor_approval') {
    return 'assistant_with_staff_review';
  }
  return 'assistant';
}

function deriveWaitingOn(view: InternalCaseView, status: PublicCaseStatus): PublicWaitingOn | null {
  if (view.waitingOnCategory !== undefined) return view.waitingOnCategory;
  if (status === 'waiting_on_you') return 'you';
  if (status === 'awaiting_staff_review' || status === 'escalated_to_team') return 'staff_review';
  if (status === 'service_requested' || status === 'service_confirmed') {
    const active = view.serviceRequests.find((s) => s.status === 'requested' || s.status === 'accepted' || s.status === 'scheduled');
    if (!active) return 'other';
    switch (active.kind) {
      case 'building_management':
        return 'building_management';
      case 'cleaning_partner':
      case 'housekeeping':
        return 'cleaning_partner';
      case 'it_support':
        return 'internet_provider';
      case 'maintenance':
      case 'locksmith':
      case 'pest_control':
        return 'maintenance_provider';
      default:
        return 'other';
    }
  }
  return null;
}

function deriveLastActionAt(view: InternalCaseView, timeline: PublicTimelineItem[]): string | null {
  if (timeline.length > 0) return timeline[timeline.length - 1]!.at;
  const candidates = [view.case.handledAt, view.case.firstReplyAt, view.triage?.decidedAt, view.case.createdAt].filter(
    (iso): iso is string => typeof iso === 'string' && iso.length > 0,
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => Date.parse(a) - Date.parse(b));
  return candidates[candidates.length - 1]!;
}

function publicHandling(
  view: InternalCaseView,
  status: PublicCaseStatus,
  timeline: PublicTimelineItem[],
): PublicHandling {
  const c = view.case;
  const handled = c.handledAt ?? null;
  const activeHumanControl = c.controlMode === 'human' && status !== 'resolved';
  const withStaff = activeHumanControl || c.handlingClass === 'C_needs_person' || view.triage?.decision === 'human_escalation';
  const delayedFromEvents =
    view.events?.some((e) => e.type === 'case.handling_deadline_missed' || e.type === 'case.first_reply_deadline_missed') ?? false;
  const ownerDisplayName =
    activeHumanControl && view.humanOwnerLabel && view.humanOwnerLabel.trim().length > 0
      ? view.humanOwnerLabel.trim().slice(0, 80)
      : null;
  const latestItem = timeline.length > 0 ? timeline[timeline.length - 1]! : null;
  const handling: PublicHandling = {
    state: withStaff ? 'with_staff' : handled ? 'handled' : 'in_progress',
    firstReplyAt: c.firstReplyAt ?? null,
    handledAt: handled,
    nextUpdateBy: view.nextFollowUpAt ?? null,
    currentStep: deriveCurrentStep(view, status),
    ownerKind: deriveOwnerKind(view),
    ownerDisplayName,
    waitingOn: deriveWaitingOn(view, status),
    lastActionAt: deriveLastActionAt(view, timeline),
    lastAction: latestItem ? latestItem.summary : null,
    handlingDelayed: view.handlingDelayed ?? delayedFromEvents,
  };
  if (view.nextUpdateReason !== undefined) {
    handling.nextUpdateReason = view.nextUpdateReason;
  }
  return handling;
}

function publicStatus(view: InternalCaseView): PublicCaseStatus {
  const c = view.case;
  if (c.operationalStatus === 'resolved') return 'resolved';
  if (c.operationalStatus === 'reopened') return 'reopened';
  if (c.controlMode === 'human') return 'human_agent';
  if (!view.triage) return c.operationalStatus === 'new' ? 'triaging' : 'received';
  switch (c.operationalStatus) {
    case 'new':
    case 'reviewing':
      return 'received';
    case 'in_progress':
      return 'being_handled';
    case 'waiting_provider': {
      const confirmed = view.serviceRequests.some((s) => s.status === 'accepted' || s.status === 'scheduled');
      return confirmed ? 'service_confirmed' : 'service_requested';
    }
    case 'waiting_customer':
      return 'waiting_on_you';
    case 'awaiting_review':
      return 'awaiting_staff_review';
    case 'waiting_human':
      return 'escalated_to_team';
    case 'verifying':
      return 'verifying';
  }
}

const HANDLED_BY = {
  autonomous: 'assistant',
  auditor_approval: 'assistant_with_staff_review',
  human_escalation: 'staff_team',
} as const;

function publicService(s: ServiceRequest): z.infer<typeof PublicService> {
  const confirmed = s.status === 'accepted' || s.status === 'scheduled';
  const status =
    s.status === 'completed'
      ? 'completed'
      : confirmed
        ? 'confirmed'
        : s.status === 'requested'
          ? 'requested'
          : 'unavailable';
  return {
    kind: s.kind,
    status,
    scheduledFor: confirmed || s.status === 'completed' ? s.scheduledFor : null,
    simulated: s.simulation !== null,
    requestedAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

const ISSUED = new Set(['issued', 'delivered', 'redeemed', 'expired']);

function publicBenefit(c: Compensation): z.infer<typeof PublicBenefit> | null {
  if (c.status === 'pending_approval' || c.status === 'approved') {
    return {
      kind: c.kind,
      status: 'under_review',
      value: null,
      code: null,
      expiresAt: null,
      simulated: c.simulation !== null,
      issuedAt: null,
      updatedAt: c.updatedAt,
    };
  }
  if (!ISSUED.has(c.status)) return null; // proposed / rejected / cancelled stay internal
  return {
    kind: c.kind,
    status: c.status as 'issued' | 'delivered' | 'redeemed' | 'expired',
    value: c.value,
    code: c.code,
    expiresAt: c.expiresAt,
    simulated: c.simulation !== null,
    issuedAt: c.updatedAt,
    updatedAt: c.updatedAt,
  };
}

function publicRefund(r: RefundRequest): z.infer<typeof PublicRefund> | null {
  const map = {
    proposed: null,
    pending_approval: 'under_review',
    requested: 'requested',
    provider_accepted: 'processing',
    completed: 'completed',
    failed: 'declined',
    rejected: 'declined',
    cancelled: null,
  } as const;
  const status = map[r.status];
  if (!status) return null;
  return { amount: r.amount, status, reference: r.providerRefundRef, simulated: true, updatedAt: r.updatedAt };
}

function publicMessage(m: Message): z.infer<typeof PublicMessage> | null {
  if (m.visibility !== 'public') return null;
  const author =
    m.authorType === 'guest' ? 'guest' : m.authorType === 'agent' ? 'assistant' : m.authorType === 'auditor' ? 'staff' : 'system';
  return { id: m.id, author, channel: m.channel, body: m.body, seq: m.seq, createdAt: m.createdAt };
}

function parseRatingOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5) {
    return value;
  }
  return null;
}

function deriveResolutionConfirmation(
  view: InternalCaseView,
): { confirmedAt: string | null; rating: number | null } {
  if (view.resolutionConfirmedAt !== undefined) {
    return {
      confirmedAt: view.resolutionConfirmedAt,
      rating: parseRatingOrNull(view.resolutionRating),
    };
  }
  if (!view.events || view.events.length === 0) {
    return { confirmedAt: null, rating: null };
  }

  const ordered = [...view.events].sort((a, b) => a.seq - b.seq);
  let latestReopen: ActionEvent | null = null;
  let latestResolved: ActionEvent | null = null;
  let latestConfirmed: ActionEvent | null = null;

  for (const ev of ordered) {
    if (ev.type === 'case.reopened') {
      latestReopen = ev;
    } else if (ev.type === 'case.resolved') {
      latestResolved = ev;
    } else if (ev.type === 'guest.resolution_feedback' && ev.payload['outcome'] === 'confirmed') {
      latestConfirmed = ev;
    }
  }

  if (!latestConfirmed) return { confirmedAt: null, rating: null };
  if (latestReopen && latestConfirmed.seq <= latestReopen.seq) {
    return { confirmedAt: null, rating: null };
  }

  if (latestResolved) {
    const resolvedEvIds = Array.isArray(latestResolved.payload['evidenceIds'])
      ? latestResolved.payload['evidenceIds']
      : [];
    const confirmedEvId =
      typeof latestConfirmed.payload['evidenceId'] === 'string'
        ? latestConfirmed.payload['evidenceId']
        : null;
    const citedByResolve = confirmedEvId !== null && resolvedEvIds.includes(confirmedEvId);
    const afterResolvedSeq = latestConfirmed.seq >= latestResolved.seq;
    const afterResolvedAt = Date.parse(latestConfirmed.createdAt) >= Date.parse(latestResolved.createdAt);
    if (!citedByResolve && !afterResolvedSeq && !afterResolvedAt) {
      return { confirmedAt: null, rating: null };
    }
  } else if (view.case.resolvedAt) {
    if (Date.parse(latestConfirmed.createdAt) < Date.parse(view.case.resolvedAt)) {
      return { confirmedAt: null, rating: null };
    }
  }

  return {
    confirmedAt: latestConfirmed.createdAt,
    rating: parseRatingOrNull(latestConfirmed.payload['rating']),
  };
}

/** Pure projection. The API must return `PublicCase.parse(toPublicCase(view))`. */
export function toPublicCase(view: InternalCaseView): PublicCase {
  const services = view.serviceRequests.map(publicService);
  const benefits = view.compensations.map(publicBenefit).filter((b) => b !== null);
  const refunds = view.refunds.map(publicRefund).filter((r) => r !== null);
  const simulated = new Set<z.infer<typeof SimulationKind>>();
  for (const s of view.serviceRequests) if (s.simulation) simulated.add(s.simulation.kind);
  for (const c of view.compensations) if (c.simulation && ISSUED.has(c.status)) simulated.add(c.simulation.kind);
  for (const r of view.refunds) if (publicRefund(r)) simulated.add(r.simulation.kind);

  const status = publicStatus(view);
  const timeline = view.events ? toPublicTimeline(view.events) : undefined;
  const handling = publicHandling(view, status, timeline ?? []);
  const alreadyEscalated =
    status === 'escalated_to_team' || status === 'awaiting_staff_review' || status === 'human_agent' || status === 'resolved';
  const confirmation = deriveResolutionConfirmation(view);
  const alreadyConfirmed = confirmation.confirmedAt !== null;

  const result: Record<string, unknown> = {
    id: view.case.id,
    reference: view.case.reference,
    category: view.case.category,
    subcategory: view.case.subcategory,
    status,
    triage: view.triage
      ? { state: 'decided', handledBy: HANDLED_BY[view.triage.decision], decidedAt: view.triage.decidedAt }
      : { state: 'pending', handledBy: null, decidedAt: null },
    services,
    benefits,
    refunds,
    humanInControl: view.case.controlMode === 'human' && status !== 'resolved',
    messages: view.messages
      .map(publicMessage)
      .filter((m) => m !== null)
      .sort((a, b) => a.seq - b.seq),
    simulatedLabels: [...simulated].sort(),
    version: view.case.version,
    updatedAt: view.case.updatedAt,
    createdAt: view.case.createdAt,
    handling,
    canRequestHuman: !alreadyEscalated,
    canConfirmResolution:
      !alreadyConfirmed && (status === 'verifying' || status === 'service_confirmed' || status === 'resolved'),
    canReopen: status === 'verifying' || status === 'resolved',
    resolutionConfirmedAt: confirmation.confirmedAt,
    resolutionRating: confirmation.rating,
  };
  if (view.unitName && view.unitName.trim().length > 0) {
    result['unitName'] = view.unitName.trim();
  }
  if (timeline !== undefined) {
    result['timeline'] = timeline;
  }

  return PublicCase.parse(result);
}

// ---------- v2 / v2.1: guest updates feed, timeline, notifications + guest Realtime (AC17) ----------

/**
 * The ONLY shape the guest updates endpoint and the guest Realtime channel carry. It says "something
 * changed, refetch" — never an ActionEvent (no actor, run ids, tool, payload, internal notes).
 * `seq` is an opaque resume cursor.
 */
export const PUBLIC_UPDATE_KINDS = ['case_changed', 'message'] as const;
export const PublicUpdate = z.strictObject({
  id: Uuid,
  seq: z.number().int().nonnegative(),
  kind: z.enum(PUBLIC_UPDATE_KINDS),
  at: IsoDateTime,
  /** v2.1: optional proactive notification kind when this update represents a guest-notifiable milestone. */
  notificationKind: GuestNotificationKind.optional(),
});
export type PublicUpdate = z.infer<typeof PublicUpdate>;

/** Events that change something the guest can see in PublicCase. Everything else is dropped. */
export const GUEST_VISIBLE_EVENT_TYPES = [
  'case.created',
  'case.triaged',
  'case.retriaged',
  'case.status_changed',
  'case.reopened',
  'case.resolved',
  'case.first_reply_sent',
  'case.handled',
  'service.requested',
  'service.accepted',
  'service.failed',
  'service.completed',
  'compensation.issued',
  'compensation.delivered',
  'approval.requested',
  'human.escalated',
  'conversation.takeover_started',
  'conversation.takeover_ended',
  'refund.requested',
  'refund.accepted',
  'refund.failed',
  'followup.scheduled',
  // --- v2.1 ---
  'guest.human_requested',
  'guest.resolution_feedback',
] as const satisfies readonly EventType[];

function timelineTrackForEvent(type: EventType): PublicTimelineTrack {
  if (
    type === 'compensation.issued' ||
    type === 'compensation.delivered' ||
    type === 'refund.requested' ||
    type === 'refund.accepted' ||
    type === 'refund.failed'
  ) {
    return 'compensation';
  }
  if (
    type === 'service.requested' ||
    type === 'service.accepted' ||
    type === 'service.failed' ||
    type === 'service.completed' ||
    type === 'case.reopened' ||
    type === 'case.resolved' ||
    type === 'guest.resolution_feedback'
  ) {
    return 'repair';
  }
  return 'general';
}

/**
 * Pure projection of persisted `ActionEvent[]` into `PublicTimelineItem[]` for `PublicCase.timeline`.
 * Only guest-visible events with a structured `publicSummary` are included — internal notes, raw
 * payloads, actors, tools, and unapproved proposals never leak (AC17).
 */
export function toPublicTimeline(events: readonly ActionEvent[]): PublicTimelineItem[] {
  const allowed = new Set<EventType>([...GUEST_VISIBLE_EVENT_TYPES, 'followup.due']);
  const items: PublicTimelineItem[] = [];
  for (const event of events) {
    if (!event.caseId || !event.publicSummary) continue;
    if (!allowed.has(event.type)) continue;
    const item: Record<string, unknown> = {
      id: event.id,
      seq: event.seq,
      track: timelineTrackForEvent(event.type),
      at: event.createdAt,
      summary: event.publicSummary,
    };
    if (event.payload['simulated'] === true) {
      item['simulated'] = true;
    }
    items.push(PublicTimelineItem.parse(item));
  }
  return items.sort((a, b) => a.seq - b.seq);
}

/**
 * Pure mapping from an internal ActionEvent to a proactive `GuestNotificationKind` (GUEST_STATUS_UX §3.11).
 * Returns null for all internal agent activity (triage, delegations, runs, verifications, proposals).
 */
export function notificationKindForEvent(event: ActionEvent): GuestNotificationKind | null {
  if (!event.caseId) return null;
  switch (event.type) {
    case 'case.first_reply_sent':
      return 'first_reply';
    case 'service.accepted':
      return 'service_confirmed';
    case 'case.status_changed': {
      const next = event.payload['operationalStatus'] ?? event.payload['status'];
      if (next === 'waiting_customer' || next === 'waiting_on_you') return 'waiting_on_guest';
      if (next === 'verifying') return 'resolution_check';
      if (next === 'resolved') return 'case_resolved';
      return null;
    }
    case 'conversation.takeover_started':
      return 'human_joined';
    case 'conversation.takeover_ended':
      return 'heartbeat_update';
    case 'compensation.issued':
    case 'compensation.delivered':
      return 'benefit_issued';
    case 'refund.requested':
    case 'refund.accepted':
      return 'refund_updated';
    case 'followup.due':
      return event.publicSummary ? 'heartbeat_update' : null;
    case 'case.resolved':
      return 'case_resolved';
    case 'case.handling_deadline_missed':
    case 'case.first_reply_deadline_missed':
      return 'handling_delayed';
    default:
      return null;
  }
}

/**
 * Pure projection of an internal event for the guest of that case. Returns null for anything the
 * guest must not even learn happened (internal messages, runs, delegations, verification, proposals).
 * `message.sent` is forwarded only when its payload says `visibility: 'public'` (fails closed).
 * The caller must already have checked that `event.caseId` belongs to the guest.
 */
export function toPublicUpdate(event: ActionEvent): PublicUpdate | null {
  if (!event.caseId) return null;
  if (event.type === 'message.sent') {
    if (event.payload['visibility'] !== 'public') return null;
    return { id: event.id, seq: event.seq, kind: 'message', at: event.createdAt };
  }
  if (!(GUEST_VISIBLE_EVENT_TYPES as readonly EventType[]).includes(event.type)) return null;
  const notificationKind = notificationKindForEvent(event);
  return notificationKind
    ? { id: event.id, seq: event.seq, kind: 'case_changed', at: event.createdAt, notificationKind }
    : { id: event.id, seq: event.seq, kind: 'case_changed', at: event.createdAt };
}

/**
 * Guest Realtime: one PRIVATE broadcast topic per case, carrying PublicUpdate only. Authorization is
 * a Realtime RLS policy on `realtime.messages` (topic's case belongs to auth.uid()); guests are never
 * subscribed to postgres_changes of internal tables.
 */
export const GUEST_REALTIME = {
  topicPrefix: 'guest:case:',
  event: 'public_update',
  private: true,
} as const;
export function guestCaseTopic(caseId: string): string {
  return `${GUEST_REALTIME.topicPrefix}${caseId}`;
}
/**
 * Auditor Realtime topic per organization, carrying ActionEvent. Optional: the auditor may instead
 * keep postgres_changes on action_events (staff RLS); guests may NOT.
 */
export const AUDIT_REALTIME = {
  topicPrefix: 'audit:org:',
  event: 'action_event',
  private: true,
} as const;
export function auditOrgTopic(organizationId: string): string {
  return `${AUDIT_REALTIME.topicPrefix}${organizationId}`;
}
