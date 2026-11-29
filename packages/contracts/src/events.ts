/**
 * Event catalog (PRD §10). action_events is append-only; the domain write and its event commit in
 * the SAME transaction. Realtime only distributes; clients rebuild state from snapshot + events
 * after `seq` and dedupe by `id` (AC13).
 */
import { z } from 'zod';
import { AgentId } from './agents.js';
import { FollowUpKind, FollowUpOwner } from './case.js';
import { Channel, IsoDateTime, LanguageCode, Money, Uuid } from './common.js';
import { FollowUpEffect, SentinelDetector, SignalSource } from './signals.js';
import { HandlingClass } from './sla.js';
import { StayChangeKind } from './stays.js';
import { ResolutionMode, TriageDecidedBy, TriageLabelSource, TriageTrigger } from './triage.js';

export const EVENT_TYPES = [
  'intake.submitted',
  'case.created',
  'case.triaged',
  'case.status_changed',
  'case.reopened',
  'case.resolved',
  'task.delegated',
  'task.started',
  'task.waiting',
  'task.completed',
  'task.failed',
  'run.started',
  'run.completed',
  'run.failed',
  'service.requested',
  'service.accepted',
  'service.failed',
  'service.completed',
  'evidence.recorded',
  'verification.passed',
  'verification.failed',
  'compensation.proposed',
  'compensation.approved',
  'compensation.issued',
  'compensation.delivered',
  'compensation.blocked',
  'approval.requested',
  'review.approved',
  'review.changes_requested',
  'review.rejected',
  'review.conflict',
  'human.escalated',
  'conversation.takeover_started',
  'conversation.takeover_ended',
  'refund.requested',
  'refund.accepted',
  'refund.failed',
  'message.sent',
  'message.delivery_unknown',
  'call.started',
  'call.ended',
  // --- v2: signals, SLA clocks, follow-ups (PRD §27) ---
  'signal.received',
  /** Follow-up signal attached to an open case (no new case). */
  'case.signal_linked',
  /** New triage decision on an existing case (mode may only go up). */
  'case.retriaged',
  /** First guest-visible answer carrying the triage outcome (model or 45 s template) — AC31. */
  'case.first_reply_sent',
  /** 60 s passed without `case.first_reply_sent` → human_escalation + staff template. */
  'case.first_reply_deadline_missed',
  /** Agent-side handling complete, with class A / B / C — AC30. NOT `case.resolved`. */
  'case.handled',
  /** 300 s passed without `case.handled` → task to the auditor with the reason. */
  'case.handling_deadline_missed',
  /** A model step or a whole branch hit its budget (AGENT_RUN_LIMITS). */
  'run.timed_out',
  'followup.scheduled',
  'followup.due',
  'followup.cancelled',
  // --- recommended variant ---
  'stay_change.proposed',
  'stay_change.applied',
  'unit.hold_requested',
  'fact.updated',
  'kb.conflict_flagged',
  // --- v2.1: guest status actions (GUEST_STATUS_UX §5.2–§5.5) ---
  'guest.human_requested',
  'guest.resolution_feedback',
] as const;
export const EventType = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof EventType>;

/** Actor that caused the event. Agents never pick their organization from guest text. */
export const EventActor = z.discriminatedUnion('type', [
  z.object({ type: z.literal('agent'), agentId: AgentId, runId: Uuid }),
  z.object({ type: z.literal('user'), userId: Uuid, role: z.enum(['guest', 'auditor', 'admin']) }),
  z.object({ type: z.literal('system'), component: z.string().min(1) }),
  z.object({ type: z.literal('provider'), provider: z.string().min(1), simulated: z.boolean() }),
]);
export type EventActor = z.infer<typeof EventActor>;

export const EventStatus = z.enum(['ok', 'pending', 'waiting', 'blocked', 'failed', 'conflict']);

export const ActionEvent = z.object({
  id: Uuid,
  /** Monotonic bigint per organization (bigserial), used as resume cursor. */
  seq: z.number().int().nonnegative(),
  organizationId: Uuid,
  conversationId: Uuid.nullable(),
  caseId: Uuid.nullable(),
  taskId: Uuid.nullable(),
  runId: Uuid.nullable(),
  parentRunId: Uuid.nullable(),
  actor: EventActor,
  type: EventType,
  /** UI anchor for agent focus/cursor, e.g. "case:<id>" | "task:<id>" | "review:<id>". */
  targetRef: z.string().nullable(),
  /** Tool that produced the event, if any. */
  tool: z.string().nullable(),
  status: EventStatus,
  /** Guest-safe one-liner (i18n key + params) — null means not guest-visible. */
  publicSummary: z
    .object({ key: z.string().min(1), params: z.record(z.string(), z.union([z.string(), z.number()])) })
    .nullable(),
  /** Internal payload (auditor only). Shape per type in EVENT_PAYLOADS when defined. */
  payload: z.record(z.string(), z.unknown()),
  caseVersion: z.number().int().nonnegative().nullable(),
  createdAt: IsoDateTime,
});
export type ActionEvent = z.infer<typeof ActionEvent>;

// ---------- Typed payloads for the events the UI and evals depend on ----------

export const CaseTriagedPayload = z.object({
  triageId: Uuid,
  startedAt: IsoDateTime,
  decidedAt: IsoDateTime,
  latencyMs: z.number().int().nonnegative(),
  decision: ResolutionMode,
  reason: z.string(),
  caseType: z.string().nullable(),
  confidence: z.number().min(0).max(1),
  decidedBy: TriageDecidedBy,
  deadlineMissed: z.boolean(),
  // --- v2 (optional: v1 payloads still parse). Same payload for `case.retriaged`. ---
  trigger: TriageTrigger.optional(),
  sequence: z.number().int().min(1).optional(),
  signalId: Uuid.nullable().optional(),
  labelSource: TriageLabelSource.optional(),
  category: z.string().nullable().optional(),
  subcategory: z.string().nullable().optional(),
  expectedHandlingClass: HandlingClass.nullable().optional(),
  decisionBudgetMissed: z.boolean().optional(),
});

export const TaskDelegatedPayload = z.object({
  delegationId: Uuid,
  fromAgent: AgentId,
  toAgent: AgentId,
  taskKind: z.string(),
  title: z.string(),
});

export const ServiceAcceptedPayload = z.object({
  serviceRequestId: Uuid,
  providerRef: z.string(),
  scheduledFor: IsoDateTime.nullable(),
  simulated: z.boolean(),
});

export const CompensationIssuedPayload = z.object({
  compensationId: Uuid,
  value: Money,
  policyId: z.string(),
  policyVersion: z.number().int(),
  approvalRequestId: Uuid.nullable(),
});

export const ReviewDecidedPayload = z.object({
  requestId: Uuid,
  decisionId: Uuid,
  auditorUserId: Uuid,
  proposalVersion: z.number().int(),
  /** v2.1 (audit B3): sha256 proposalHash bound by this review decision. */
  proposalHash: z.string().min(16).optional(),
  reason: z.string().nullable(),
});

export const TakeoverPayload = z.object({
  auditorUserId: Uuid,
  controlVersion: z.number().int(),
  summary: z.string().nullable(),
});

export const RefundPayload = z.object({
  refundRequestId: Uuid,
  amount: Money,
  providerRefundRef: z.string().nullable(),
  simulated: z.literal(true),
  /** v2.1 (audit B3): exact approved payment record & binding proof. */
  paymentRecordId: Uuid.optional(),
  approvalRequestId: Uuid.nullable().optional(),
  proposalHash: z.string().min(16).optional(),
  proposalVersion: z.number().int().min(1).optional(),
});

export const MessageSentPayload = z.object({
  messageId: Uuid,
  channel: Channel,
  /** v2: REQUIRED in practice — `toPublicUpdate` only forwards messages marked `public` to the guest. */
  visibility: z.enum(['public', 'internal']).optional(),
});

// ---------- v2 payloads ----------

export const SignalReceivedPayload = z.object({
  signalId: Uuid,
  source: SignalSource,
  detector: SentinelDetector.nullable(),
  /** T0 of the SLA clocks. */
  receivedAt: IsoDateTime,
  reservationResolved: z.boolean(),
});

export const CaseSignalLinkedPayload = z.object({
  signalId: Uuid,
  source: SignalSource,
  effect: FollowUpEffect,
  /** True when the effect caused a new triage decision (`case.retriaged` follows). */
  retriage: z.boolean(),
});

export const FIRST_REPLY_KINDS = ['model', 'template', 'failsafe_template'] as const;
export const FirstReplySentPayload = z.object({
  messageId: Uuid,
  triageId: Uuid.nullable(),
  /** The triage outcome the guest was told about. */
  mode: ResolutionMode,
  /** model = Concierge wrote it; template = 45 s deterministic template; failsafe_template = 60 s "a person takes over". */
  kind: z.enum(FIRST_REPLY_KINDS),
  language: LanguageCode,
  /** ms from T0 to the persisted, delivered message. */
  latencyMs: z.number().int().nonnegative(),
  withinDeadline: z.boolean(),
});

/** What is still open after handling, and on whom. */
export const PendingItem = z.object({
  what: z.string().min(1).max(200),
  kind: z.enum(['service', 'compensation', 'refund', 'stay_change', 'decision', 'guest_answer', 'other']),
  /** Persisted row behind it (service_request, approval_request, human_task…), if any. */
  targetRef: z.string().nullable(),
  waitingOn: z.discriminatedUnion('type', [
    z.object({ type: z.literal('provider'), ref: z.string().min(1) }),
    z.object({ type: z.literal('partner'), ref: z.string().min(1) }),
    z.object({ type: z.literal('queue'), queue: z.string().min(1) }),
    z.object({ type: z.literal('auditor') }),
    z.object({ type: z.literal('guest') }),
  ]),
});
export type PendingItem = z.infer<typeof PendingItem>;

/**
 * `case.handled`: everything that depends on the agents is done, requested and communicated.
 *  - A_closed: nothing pending.
 *  - B_handled_fix_pending: ≥1 pending item AND a follow-up timer with an owner.
 *  - C_needs_person: ≥1 pending item waiting on a queue / auditor AND the human task with its decision card.
 */
export const CaseHandledPayload = z
  .object({
    handlingClass: HandlingClass,
    /** ms from T0. */
    latencyMs: z.number().int().nonnegative(),
    withinDeadline: z.boolean(),
    pending: z.array(PendingItem).max(12),
    followUp: z.object({ timerId: Uuid, kind: FollowUpKind, dueAt: IsoDateTime, owner: FollowUpOwner }).nullable(),
    humanTaskId: Uuid.nullable(),
    /** Verifier gate before "handled" (null only for class C handoffs and template-only paths). */
    verificationEvidenceId: Uuid.nullable(),
    /** Message that told the guest the real state. */
    guestInformedMessageId: Uuid.nullable(),
  })
  .superRefine((p, ctx) => {
    if (p.handlingClass === 'A_closed' && p.pending.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['pending'], message: 'A_closed cannot have pending items' });
    }
    if (p.handlingClass !== 'A_closed' && p.pending.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['pending'], message: 'B / C must say what is pending and on whom' });
    }
    if (p.handlingClass === 'B_handled_fix_pending' && !p.followUp) {
      ctx.addIssue({ code: 'custom', path: ['followUp'], message: 'B_handled_fix_pending needs a follow-up timer with an owner' });
    }
    if (p.handlingClass === 'C_needs_person' && !p.humanTaskId) {
      ctx.addIssue({ code: 'custom', path: ['humanTaskId'], message: 'C_needs_person needs the human task holding the decision card' });
    }
  });
export type CaseHandledPayload = z.infer<typeof CaseHandledPayload>;

export const DEADLINE_MISS_REASONS = [
  'triage_timeout',
  'first_reply_timeout',
  'branch_timeout',
  'verifier_timeout',
  'verification_failed',
  'model_provider_down',
  'tool_failed',
  'retries_exhausted',
  'conflict',
  'unknown',
] as const;
export const DeadlineMissReason = z.enum(DEADLINE_MISS_REASONS);

/** `case.first_reply_deadline_missed` and `case.handling_deadline_missed` → task to the auditor. */
export const DeadlineMissedPayload = z.object({
  deadline: z.enum(['first_reply', 'handling']),
  elapsedMs: z.number().int().nonnegative(),
  reason: DeadlineMissReason,
  /** Branch that failed or was still running, if one can be named. */
  failedAgent: AgentId.nullable(),
  failedRunId: Uuid.nullable(),
  failedStepId: z.string().nullable(),
  /** Task created for the auditor with the reason. Always present. */
  humanTaskId: Uuid,
  /** Honest message to the guest, if one could be sent. */
  guestInformedMessageId: Uuid.nullable(),
});
export type DeadlineMissedPayload = z.infer<typeof DeadlineMissedPayload>;

export const RunTimedOutPayload = z.object({
  agentId: AgentId,
  scope: z.enum(['step', 'branch']),
  budgetMs: z.number().int().positive(),
  elapsedMs: z.number().int().nonnegative(),
  attempt: z.number().int().min(1),
  willRetry: z.boolean(),
});

export const FollowUpPayload = z.object({
  timerId: Uuid,
  kind: FollowUpKind,
  dueAt: IsoDateTime,
  owner: FollowUpOwner,
});

export const StayChangePayload = z.object({
  stayChangeId: Uuid,
  kind: StayChangeKind,
  status: z.string(),
  approvalRequestId: Uuid.nullable(),
});

// ---------- v2.1 payloads (GUEST_STATUS_UX §5.2–§5.5) ----------

export const GuestHumanRequestedPayload = z.object({
  humanTaskId: Uuid,
  queue: z.string().min(1),
  noteProvided: z.boolean(),
});
export type GuestHumanRequestedPayload = z.infer<typeof GuestHumanRequestedPayload>;

export const GuestResolutionFeedbackPayload = z.object({
  outcome: z.enum(['confirmed', 'still_broken']),
  evidenceId: Uuid.nullable(),
  reopened: z.boolean(),
  rating: z.number().int().min(1).max(5).nullable().optional(),
});
export type GuestResolutionFeedbackPayload = z.infer<typeof GuestResolutionFeedbackPayload>;

export const EVENT_PAYLOADS = {
  'case.triaged': CaseTriagedPayload,
  'task.delegated': TaskDelegatedPayload,
  'service.accepted': ServiceAcceptedPayload,
  'compensation.issued': CompensationIssuedPayload,
  'review.approved': ReviewDecidedPayload,
  'review.changes_requested': ReviewDecidedPayload,
  'review.rejected': ReviewDecidedPayload,
  'conversation.takeover_started': TakeoverPayload,
  'conversation.takeover_ended': TakeoverPayload,
  'refund.requested': RefundPayload,
  'refund.accepted': RefundPayload,
  'message.sent': MessageSentPayload,
  'signal.received': SignalReceivedPayload,
  'case.signal_linked': CaseSignalLinkedPayload,
  'case.retriaged': CaseTriagedPayload,
  'case.first_reply_sent': FirstReplySentPayload,
  'case.first_reply_deadline_missed': DeadlineMissedPayload,
  'case.handled': CaseHandledPayload,
  'case.handling_deadline_missed': DeadlineMissedPayload,
  'run.timed_out': RunTimedOutPayload,
  'followup.scheduled': FollowUpPayload,
  'followup.due': FollowUpPayload,
  'followup.cancelled': FollowUpPayload,
  'stay_change.proposed': StayChangePayload,
  'stay_change.applied': StayChangePayload,
  'guest.human_requested': GuestHumanRequestedPayload,
  'guest.resolution_feedback': GuestResolutionFeedbackPayload,
} as const satisfies Partial<Record<EventType, z.ZodType>>;

/** Validates payload for typed events; passes through untyped ones. */
export function parseEventPayload(type: EventType, payload: unknown): Record<string, unknown> {
  const schema = (EVENT_PAYLOADS as Partial<Record<EventType, z.ZodType>>)[type];
  if (!schema) return z.record(z.string(), z.unknown()).parse(payload);
  return schema.parse(payload) as Record<string, unknown>;
}

// ---------- Outbox (external delivery: voice TTS, provider calls, notifications) ----------

export const OUTBOX_STATUSES = ['pending', 'in_flight', 'delivered', 'unknown', 'failed', 'dropped'] as const;
export const OutboxMessage = z.object({
  id: Uuid,
  organizationId: Uuid,
  caseId: Uuid.nullable(),
  /** Destination adapter: guest_chat | guest_voice | maintenance_provider | payment_provider. */
  destination: z.string().min(1),
  dedupeKey: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  status: z.enum(OUTBOX_STATUSES),
  attempts: z.number().int().nonnegative(),
  /** Takeover drops pending agent publications whose controlVersion is stale (AC16). */
  controlVersion: z.number().int().nonnegative().nullable(),
  nextAttemptAt: IsoDateTime.nullable(),
  lastError: z.string().nullable(),
  createdAt: IsoDateTime,
});
export type OutboxMessage = z.infer<typeof OutboxMessage>;
