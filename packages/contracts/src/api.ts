/**
 * HTTP contract between apps/web and apps/api. All routes require `Authorization: Bearer <supabase
 * access token>`; the API verifies it and resolves SessionContext (org + role) from
 * organization_memberships. Bodies never carry userId / organizationId / role / agentId.
 */
import { z } from 'zod';
import { AgentCard } from './agents.js';
import { ApprovalRequest } from './review.js';
import { Case, KanbanColumn, Task } from './case.js';
import { Channel, IdempotencyKey, IsoDateTime, LanguageCode, Uuid } from './common.js';
import { ActionEvent } from './events.js';
import { Role } from './identity.js';
import { ConfirmedSummary, ReportedUrgency } from './intake.js';
import { PublicCase, PublicMessage } from './projection.js';
import { TriageDecision } from './triage.js';

export const API_ERROR_CODES = [
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'invalid',
  'rate_limited',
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
  }),
});
export type ApiError = z.infer<typeof ApiError>;

/** Route table (method + path). Paths are relative to API base (VITE_API_URL). */
export const API_ROUTES = {
  me: 'GET /api/me',
  guestReservations: 'GET /api/guest/reservations',
  /** Returns GuestCatalog (knowledge/guest_catalog.yaml as loaded by the seed). */
  guestCatalog: 'GET /api/guest/catalog',
  saveIntakeDraft: 'PUT /api/guest/intakes/:intakeId',
  submitIntake: 'POST /api/guest/intakes/:intakeId/submit',
  guestCase: 'GET /api/guest/cases/:caseId',
  guestCases: 'GET /api/guest/cases',
  sendGuestMessage: 'POST /api/guest/conversations/:conversationId/messages',
  guestUpdates: 'GET /api/guest/cases/:caseId/updates?afterSeq=',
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
} as const;

export const MeResponse = z.object({
  userId: Uuid,
  organizationId: Uuid,
  role: Role,
  displayName: z.string(),
  uiLocale: z.string(),
  home: z.string(),
});

/** Guest-safe reservation card (own reservations only). */
export const GuestReservationCard = z.object({
  reservationId: Uuid,
  unitName: z.string(),
  city: z.string().nullable(),
  arrivalDate: z.string(),
  departureDate: z.string(),
  lifecycleState: z.string(),
  openCaseIds: z.array(Uuid),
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

export const GuestCaseResponse = z.object({ case: PublicCase, conversationId: Uuid });

export const SendMessageRequest = z.object({
  body: z.string().trim().min(1).max(4000),
  channel: Channel,
  clientMessageId: IdempotencyKey,
});
export const SendMessageResponse = z.object({ message: PublicMessage, replayed: z.boolean() });

export const VoiceSessionResponse = z.object({
  callSessionId: Uuid,
  provider: z.string(),
  /** Short-lived WS URL to OUR server proxy (provider secrets stay server-side). */
  websocketUrl: z.string().url(),
  expiresAt: IsoDateTime,
});

export const CaseCard = z.object({
  case: Case,
  column: KanbanColumn,
  triage: TriageDecision.nullable(),
  openTasks: z.array(Task),
  pendingReviewIds: z.array(Uuid),
  guestName: z.string(),
  unitName: z.string(),
});
export type CaseCard = z.infer<typeof CaseCard>;

export const AuditBoardResponse = z.object({
  agents: z.array(AgentCard).length(4),
  cases: z.array(CaseCard),
  pendingReviews: z.array(ApprovalRequest),
  lastEventSeq: z.number().int().nonnegative(),
});
export type AuditBoardResponse = z.infer<typeof AuditBoardResponse>;

export const AuditCaseResponse = z.object({
  card: CaseCard,
  events: z.array(ActionEvent),
  reviews: z.array(ApprovalRequest),
  /** Full transcript including internal messages. */
  messages: z.array(z.record(z.string(), z.unknown())),
});

export const EventsPageResponse = z.object({
  events: z.array(ActionEvent),
  nextAfterSeq: z.number().int().nonnegative(),
});

export const EscalateRequest = z.object({
  reason: z.string().trim().min(1).max(500),
  queue: z.string().min(1),
  expectedCaseVersion: z.number().int().nonnegative(),
  idempotencyKey: IdempotencyKey,
});

export const TakeoverRequest = z.object({ idempotencyKey: IdempotencyKey });
export const ReleaseRequest = z.object({
  handbackSummary: z.string().trim().min(1).max(2000),
  idempotencyKey: IdempotencyKey,
});

export const ServiceAcceptanceRequest = z.object({
  outcome: z.enum(['accepted', 'declined', 'completed']),
  scheduledFor: IsoDateTime.nullable(),
  note: z.string().max(500).nullable(),
  idempotencyKey: IdempotencyKey,
});
