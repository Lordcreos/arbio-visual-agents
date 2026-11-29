/**
 * HTTP contract between apps/web and apps/api. All routes require `Authorization: Bearer <supabase
 * access token>`; the API verifies it and resolves SessionContext (org + role) from
 * organization_memberships. Bodies never carry userId / organizationId / role / agentId.
 */
import { z } from 'zod';
import { AgentCard, matchesAgentRegistry } from './agents.js';
import { ApprovalRequest, ConversationControl } from './review.js';
import { Case, EscalationQueue, Evidence, FollowUpTimer, HumanTask, KanbanColumn, ServiceRequest, Task } from './case.js';
import { Channel, IdempotencyKey, IsoDateTime, LanguageCode, Money, Uuid } from './common.js';
import { Compensation, PaymentRecordKind, RefundRequest } from './compensation.js';
import { Message } from './conversation.js';
import { ActionEvent } from './events.js';
import { Role } from './identity.js';
import { ConfirmedSummary, ReportedUrgency } from './intake.js';
import { PublicCase, PublicMessage, PublicUpdate } from './projection.js';
import { ExternalChannel, SentinelDetector, Signal, SignalSource } from './signals.js';
import { CaseSla } from './sla.js';
import { StayChangeProposal } from './stays.js';
import { TriageDecision } from './triage.js';

export const API_ERROR_CODES = [
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'invalid',
  'rate_limited',
  /** v2 (OTP login): wrong or expired 6-digit code. */
  'otp_invalid',
  /** v2 (OTP login): too many wrong codes for this email; see `retryAfterSeconds`. */
  'otp_locked',
  'config_missing',
  'upstream_failed',
  'internal',
] as const;
export const ApiError = z.object({
  error: z.object({
    code: z.enum(API_ERROR_CODES),
    /** i18n key for the UI, e.g. "errors.conflict". */
    messageKey: z.string(),
    detail: z.string().nullable(),
    currentVersion: z.number().int().nullable().optional(),
    /** v2: for rate_limited / otp_locked. */
    retryAfterSeconds: z.number().int().positive().nullable().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;

/** Route table (method + path). Paths are relative to API base (VITE_API_URL). */
export const API_ROUTES = {
  /** v2: public (no bearer). Always answers the same, registered or not. */
  otpRequest: 'POST /api/auth/otp/request',
  /** v2: public (no bearer). Errors: otp_invalid | otp_locked | rate_limited. */
  otpVerify: 'POST /api/auth/otp/verify',
  me: 'GET /api/me',
  guestReservations: 'GET /api/guest/reservations',
  /** Returns GuestCatalog (knowledge/guest_catalog.yaml as loaded by the seed). */
  guestCatalog: 'GET /api/guest/catalog',
  saveIntakeDraft: 'PUT /api/guest/intakes/:intakeId',
  submitIntake: 'POST /api/guest/intakes/:intakeId/submit',
  guestCase: 'GET /api/guest/cases/:caseId',
  guestCases: 'GET /api/guest/cases',
  sendGuestMessage: 'POST /api/guest/conversations/:conversationId/messages',
  /** v2: returns GuestUpdatesResponse (PublicUpdate[]), never ActionEvent (AC17). */
  guestUpdates: 'GET /api/guest/cases/:caseId/updates?afterSeq=',
  /** v2.1: guest asks to speak with a person on an open case (idempotent; GUEST_STATUS_UX §5.5). */
  guestRequestHuman: 'POST /api/guest/cases/:caseId/request-human',
  /** v2.1: guest confirms resolution or reopens the same case (idempotent; GUEST_STATUS_UX §5.4). */
  guestResolutionFeedback: 'POST /api/guest/cases/:caseId/resolution-feedback',
  /** v2: free text without the guided form. Creates / reuses conversation + case and starts triage. */
  startGuestConversation: 'POST /api/guest/reservations/:reservationId/messages',
  /** v2: options for `charge_select` questions (own reservation only). */
  guestCharges: 'GET /api/guest/reservations/:reservationId/charges',
  voiceSession: 'POST /api/guest/conversations/:conversationId/voice-session',
  auditBoard: 'GET /api/audit/board',
  auditCase: 'GET /api/audit/cases/:caseId',
  auditEvents: 'GET /api/audit/events?afterSeq=',
  reviewDecision: 'POST /api/audit/reviews/:requestId/decision',
  escalate: 'POST /api/audit/cases/:caseId/escalate',
  takeover: 'POST /api/audit/conversations/:conversationId/takeover',
  release: 'POST /api/audit/conversations/:conversationId/release',
  auditorMessage: 'POST /api/audit/conversations/:conversationId/messages',
  serviceAcceptance: 'POST /api/audit/service-requests/:serviceRequestId/acceptance',
  /** v2: per-auditor "seen" marker, stored server-side. */
  markCaseSeen: 'PUT /api/audit/cases/:caseId/seen',
  /** v2: queues the auditor may escalate to. */
  auditQueues: 'GET /api/audit/queues',
  /** v2: signal inbox (incl. signals that could not be linked to a reservation). */
  auditSignals: 'GET /api/audit/signals?status=',
  /** v2: non-conversational entry. Staff session (auditor/admin) or the server's own integrations. */
  ingestSignal: 'POST /api/signals',
} as const;

// ---------- v2: OTP login (email code, no password) ----------

export const OtpEmail = z.string().trim().toLowerCase().email().max(254);

export const OtpRequestBody = z.object({ email: OtpEmail });
export type OtpRequestBody = z.infer<typeof OtpRequestBody>;
/** Identical for registered and unregistered emails (no account enumeration). */
export const OtpRequestResponse = z.object({
  ok: z.literal(true),
  messageKey: z.literal('auth.otp.sent_if_registered'),
});
export type OtpRequestResponse = z.infer<typeof OtpRequestResponse>;

export const OtpVerifyBody = z.object({
  email: OtpEmail,
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'code must be a 6-digit code'),
});
export type OtpVerifyBody = z.infer<typeof OtpVerifyBody>;

export const MeResponse = z.object({
  userId: Uuid,
  organizationId: Uuid,
  role: Role,
  displayName: z.string(),
  uiLocale: z.string(),
  home: z.string(),
});

export const OtpVerifyResponse = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  /** Unix seconds. */
  expiresAt: z.number().int().nullable(),
  expiresIn: z.number().int().positive(),
  tokenType: z.literal('bearer'),
  user: MeResponse,
});
export type OtpVerifyResponse = z.infer<typeof OtpVerifyResponse>;
/** Error codes the OTP routes may answer with (subset of API_ERROR_CODES). */
export const OTP_ERROR_CODES = ['otp_invalid', 'otp_locked', 'rate_limited', 'invalid', 'upstream_failed', 'forbidden'] as const satisfies readonly (typeof API_ERROR_CODES)[number][];

/** Guest-safe reservation card (own reservations only). */
export const GuestReservationCard = z.object({
  reservationId: Uuid,
  unitName: z.string(),
  city: z.string().nullable(),
  arrivalDate: z.string(),
  departureDate: z.string(),
  lifecycleState: z.string(),
  openCaseIds: z.array(Uuid),
  /** v2: verified first name from the reservation (the pass shows it). */
  guestFirstName: z.string().optional(),
});
export const GuestReservationsResponse = z.object({ reservations: z.array(GuestReservationCard) });

export const SaveIntakeDraftRequest = z.object({
  reservationId: Uuid,
  summary: ConfirmedSummary,
  reportedUrgency: ReportedUrgency,
  preferredLanguage: LanguageCode,
  /** Optimistic version of the draft. */
  intakeVersion: z.number().int().min(0),
});
export const SaveIntakeDraftResponse = z.object({ intakeId: Uuid, intakeVersion: z.number().int() });

/** Confirm summary + choose channel. Idempotent on intakeId + clientRequestId (AC23). */
export const SubmitIntakeRequest = z.object({
  channel: Channel,
  intakeVersion: z.number().int().min(1),
  clientRequestId: IdempotencyKey,
});
export const SubmitIntakeResponse = z.object({
  intakeId: Uuid,
  conversationId: Uuid,
  caseId: Uuid,
  caseReference: z.string(),
  replayed: z.boolean(),
});

export const GuestCaseResponse = z.object({
  case: PublicCase,
  conversationId: Uuid,
  /** v2.1 (GUEST_STATUS_UX §4.1): server clock for clock-skew-safe nextUpdateBy countdowns. */
  serverTime: IsoDateTime.optional(),
});
export type GuestCaseResponse = z.infer<typeof GuestCaseResponse>;

export const SendMessageRequest = z.object({
  body: z.string().trim().min(1).max(4000),
  channel: Channel,
  clientMessageId: IdempotencyKey,
  /** Case the sender is in. Required in practice when a conversation has several open cases. */
  caseId: Uuid.optional(),
});
export type SendMessageRequest = z.infer<typeof SendMessageRequest>;
export const SendMessageResponse = z.object({
  message: PublicMessage,
  replayed: z.boolean(),
  /** v2: open case the message was linked to (follow-up), or the new case it opened. */
  caseId: Uuid.nullable().optional(),
  /** v2: true when the message changed the case enough to queue a new triage decision. */
  retriageQueued: z.boolean().optional(),
});
export type SendMessageResponse = z.infer<typeof SendMessageResponse>;

/** v2 / v2.1 (audit I1): free text without the guided form (category is NOT required; triage labels it). */
export const StartGuestConversationRequest = z.object({
  body: z.string().trim().min(1).max(4000),
  channel: Channel,
  preferredLanguage: LanguageCode.nullable().optional(),
  clientMessageId: IdempotencyKey,
  /** v2.1: optional guest urgency hint on free-text entry (claim only, never verified priority). */
  reportedUrgency: ReportedUrgency.optional(),
});
export type StartGuestConversationRequest = z.infer<typeof StartGuestConversationRequest>;
export const StartGuestConversationResponse = z.object({
  conversationId: Uuid,
  caseId: Uuid,
  caseReference: z.string(),
  message: PublicMessage,
  replayed: z.boolean(),
  /** v2.1 (audit I1): persisted signal id (T0) and follow-up linking flags. */
  signalId: Uuid.optional(),
  linkedExistingCase: z.boolean().optional(),
  retriageQueued: z.boolean().optional(),
});
export type StartGuestConversationResponse = z.infer<typeof StartGuestConversationResponse>;

// ---------- v2.1: Guest status actions (GUEST_STATUS_UX §3.6, §5.4–§5.5) ----------

/** Idempotent request from the guest on /guest/case/:id to escalate to a person without repeating context. */
export const GuestRequestHumanRequest = z.object({
  note: z.string().trim().max(500).nullable().optional(),
  idempotencyKey: IdempotencyKey,
});
export type GuestRequestHumanRequest = z.infer<typeof GuestRequestHumanRequest>;

export const GuestRequestHumanResponse = z.object({
  case: PublicCase,
  humanTaskId: Uuid,
  replayed: z.boolean(),
  serverTime: IsoDateTime,
});
export type GuestRequestHumanResponse = z.infer<typeof GuestRequestHumanResponse>;

export const RESOLUTION_FEEDBACK_OUTCOMES = ['confirmed', 'still_broken'] as const;
export const ResolutionFeedbackOutcome = z.enum(RESOLUTION_FEEDBACK_OUTCOMES);
export type ResolutionFeedbackOutcome = z.infer<typeof ResolutionFeedbackOutcome>;

/** Idempotent resolution confirmation (`guest_confirmation` evidence) or reopen (`still_broken`). */
export const GuestResolutionFeedbackRequest = z.object({
  outcome: ResolutionFeedbackOutcome,
  note: z.string().trim().max(500).nullable().optional(),
  /** Guest satisfaction with how the case was handled, 1 (worst) to 5 (best). */
  rating: z.number().int().min(1).max(5).nullable().optional(),
  idempotencyKey: IdempotencyKey,
});
export type GuestResolutionFeedbackRequest = z.infer<typeof GuestResolutionFeedbackRequest>;

export const GuestResolutionFeedbackResponse = z.object({
  case: PublicCase,
  outcome: ResolutionFeedbackOutcome,
  /** Recorded `guest_confirmation` evidence id when outcome === 'confirmed'. */
  evidenceId: Uuid.nullable(),
  /** True when outcome === 'still_broken' reopened the same case and queued re-triage. */
  reopened: z.boolean(),
  replayed: z.boolean(),
  serverTime: IsoDateTime,
});
export type GuestResolutionFeedbackResponse = z.infer<typeof GuestResolutionFeedbackResponse>;

/** v2: guest updates feed — public projection only. */
export const GuestUpdatesResponse = z.strictObject({
  updates: z.array(PublicUpdate),
  nextAfterSeq: z.number().int().nonnegative(),
});
export type GuestUpdatesResponse = z.infer<typeof GuestUpdatesResponse>;

/** v2: a charge the guest can pick in a `charge_select` question. Own reservation only. */
export const GuestCharge = z.strictObject({
  paymentRecordId: Uuid,
  kind: PaymentRecordKind,
  amount: Money,
  status: z.enum(['succeeded', 'pending', 'voided', 'failed']),
  instrumentMasked: z.string(),
  occurredAt: IsoDateTime,
  simulated: z.boolean(),
});
export const GuestChargesResponse = z.strictObject({ charges: z.array(GuestCharge) });

export const VoiceSessionResponse = z.object({
  callSessionId: Uuid,
  provider: z.string(),
  /** Short-lived WS URL to OUR server proxy (provider secrets stay server-side). */
  websocketUrl: z.string().url(),
  expiresAt: IsoDateTime,
});

/** v2: what this auditor has already looked at (server-side, per auditor and case). */
export const CaseSeenMarker = z.object({
  caseId: Uuid,
  auditorUserId: Uuid,
  seenCaseVersion: z.number().int().nonnegative(),
  seenEventSeq: z.number().int().nonnegative(),
  seenAt: IsoDateTime,
});
export type CaseSeenMarker = z.infer<typeof CaseSeenMarker>;
export const MarkCaseSeenRequest = z.object({
  seenCaseVersion: z.number().int().nonnegative(),
  seenEventSeq: z.number().int().nonnegative(),
});
export const MarkCaseSeenResponse = z.object({ seen: CaseSeenMarker });

export const CaseCard = z.object({
  case: Case,
  column: KanbanColumn,
  triage: TriageDecision.nullable(),
  openTasks: z.array(Task),
  pendingReviewIds: z.array(Uuid),
  guestName: z.string(),
  unitName: z.string(),
  // --- v2: computed SERVER-side (never in the browser) ---
  /** Single "due" time the board sorts by: first reply → 5-min handling → next follow-up. See `slaDueAt()`. */
  slaDueAt: IsoDateTime.nullable(),
  /** Full clock (`computeCaseSla`). */
  sla: CaseSla,
  /** The requesting auditor's marker; null = never opened. Changed since = case.version > seenCaseVersion. */
  seen: CaseSeenMarker.nullable(),
});
export type CaseCard = z.infer<typeof CaseCard>;

export const AuditBoardResponse = z.object({
  /** One card per agent of the registry, in registry order (AC05). No fixed count. */
  agents: z.array(AgentCard).refine((cards) => matchesAgentRegistry(cards.map((c) => c.agentId)), {
    message: 'agents must match the AGENT_IDS registry (one card per agent, registry order)',
  }),
  cases: z.array(CaseCard),
  pendingReviews: z.array(ApprovalRequest),
  lastEventSeq: z.number().int().nonnegative(),
  /** v2: queues available for escalation. */
  queues: z.array(EscalationQueue),
  /** v2: server clock, so SLA countdowns do not depend on the browser clock. */
  serverTime: IsoDateTime,
});
export type AuditBoardResponse = z.infer<typeof AuditBoardResponse>;

export const AuditCaseResponse = z.object({
  card: CaseCard,
  events: z.array(ActionEvent),
  reviews: z.array(ApprovalRequest),
  /** Full transcript including internal messages. v2: typed (was a loose record). */
  messages: z.array(Message),
  // --- v2 ---
  /** Who holds the guest channel (owner + lease) — needed for takeover / release UI. */
  control: ConversationControl,
  serviceRequests: z.array(ServiceRequest),
  compensations: z.array(Compensation),
  refunds: z.array(RefundRequest),
  /** Optional detail blocks (present once the backend implements them). */
  evidence: z.array(Evidence).optional(),
  humanTasks: z.array(HumanTask).optional(),
  followUps: z.array(FollowUpTimer).optional(),
  signals: z.array(Signal).optional(),
  /** Every triage decision of the case, oldest first (re-triage history). */
  triageHistory: z.array(TriageDecision).optional(),
  stayChanges: z.array(StayChangeProposal).optional(),
});
export type AuditCaseResponse = z.infer<typeof AuditCaseResponse>;

export const EscalationQueuesResponse = z.object({ queues: z.array(EscalationQueue) });

export const AuditSignalsResponse = z.object({ signals: z.array(Signal) });

/** v2 / v2.1 (audit I1): body of POST /api/signals (tool `ingest_signal`). organizationId comes from the session. */
export const IngestSignalRequest = z.object({
  source: SignalSource,
  channel: ExternalChannel.nullable().optional(),
  dedupeKey: IdempotencyKey,
  externalRef: z.string().nullable().optional(),
  text: z.string().max(8000).nullable().optional(),
  /** v2.1: optional language hint for non-form channel messages / emails. */
  language: LanguageCode.nullable().optional(),
  payload: z.record(z.string(), z.unknown()).default({}),
  /** Dataset / PMS refs; the server resolves them and never trusts ids of another organization. */
  reservationExternalRef: z.string().nullable().optional(),
  unitExternalRef: z.string().nullable().optional(),
  buildingExternalRef: z.string().nullable().optional(),
  /** v2.1: optional Sentinel detector id when submitted by a detector or adapter. */
  detector: SentinelDetector.nullable().optional(),
  occurredAt: IsoDateTime.nullable().optional(),
});
export type IngestSignalRequest = z.infer<typeof IngestSignalRequest>;
export const IngestSignalResponse = z.object({
  signalId: Uuid,
  status: z.enum(['received', 'case_opened', 'case_linked', 'needs_person', 'ignored']),
  caseId: Uuid.nullable(),
  replayed: z.boolean(),
  /** v2.1 (audit I1): true when a linked follow-up signal queued a re-triage (sequence + 1). */
  retriageQueued: z.boolean().optional(),
});
export type IngestSignalResponse = z.infer<typeof IngestSignalResponse>;

/** Audit feed only. The guest feed is GuestUpdatesResponse. */
export const EventsPageResponse = z.object({
  events: z.array(ActionEvent),
  nextAfterSeq: z.number().int().nonnegative(),
});

export const EscalateRequest = z.object({
  reason: z.string().trim().min(1).max(500),
  /** v2: an `EscalationQueue.id` from GET /api/audit/queues. */
  queue: z.string().min(1),
  expectedCaseVersion: z.number().int().nonnegative(),
  idempotencyKey: IdempotencyKey,
});

export const TakeoverRequest = z.object({ idempotencyKey: IdempotencyKey, caseId: Uuid.optional() });
export const ReleaseRequest = z.object({
  handbackSummary: z.string().trim().min(1).max(2000),
  idempotencyKey: IdempotencyKey,
  caseId: Uuid.optional(),
});

export const ServiceAcceptanceRequest = z.object({
  outcome: z.enum(['accepted', 'declined', 'completed']),
  scheduledFor: IsoDateTime.nullable(),
  note: z.string().max(500).nullable(),
  idempotencyKey: IdempotencyKey,
});
