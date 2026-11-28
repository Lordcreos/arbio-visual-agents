/**
 * Event catalog (PRD §10). action_events is append-only; the domain write and its event commit in
 * the SAME transaction. Realtime only distributes; clients rebuild state from snapshot + events
 * after `seq` and dedupe by `id` (AC13).
 */
import { z } from 'zod';
import { AgentId } from './agents.js';
import { Channel, IsoDateTime, Money, Uuid } from './common.js';
import { ResolutionMode, TriageDecidedBy } from './triage.js';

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
});

export const MessageSentPayload = z.object({ messageId: Uuid, channel: Channel });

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
