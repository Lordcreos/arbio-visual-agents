import { z } from 'zod';
import { AgentId } from './agents.js';
import { CaseReference, CaseVersion, IsoDateTime, Priority, SimulatedMarker, Uuid } from './common.js';
import { IntakeCategory, Slug } from './intake.js';
import { CaseOrigin } from './signals.js';
import { HandlingClass } from './sla.js';
import { FactReliability } from './stays.js';
import { ResolutionMode } from './triage.js';

/**
 * Case types the engine itself relies on; knowledge/cases.yaml MUST define an entry for each
 * minimal one (ids are otherwise free slugs owned by ops-logic).
 */
export const INFO_REQUEST_CASE_TYPE = 'info_request';
export const RESERVED_CASE_TYPES = {
  /** Information / FAQ: the most frequent type and the only one 100 % closable in a minute (class A). */
  minimal: ['info_request'],
  /** Recommended variant only. */
  recommended: ['billing_request', 'damage_report', 'proactive_signal'],
} as const;

/** Operational (repair / service) status of a case (PRD §11). Independent from commercial status. */
export const OPERATIONAL_STATUSES = [
  'new',
  'reviewing',
  'in_progress',
  'waiting_provider',
  'waiting_customer',
  'awaiting_review',
  'waiting_human',
  'verifying',
  'resolved',
  'reopened',
] as const;
export const OperationalStatus = z.enum(OPERATIONAL_STATUSES);
export type OperationalStatus = z.infer<typeof OperationalStatus>;

/** Kanban columns on /audit (PRD §6). Waiting states keep their reason + owner on the card. */
export const KANBAN_COLUMNS = ['new', 'reviewing', 'in_progress', 'waiting', 'verifying', 'resolved'] as const;
export const KanbanColumn = z.enum(KANBAN_COLUMNS);
export type KanbanColumn = z.infer<typeof KanbanColumn>;

export function toKanbanColumn(status: OperationalStatus): KanbanColumn {
  switch (status) {
    case 'new':
      return 'new';
    case 'reviewing':
      return 'reviewing';
    case 'in_progress':
    case 'reopened':
      return 'in_progress';
    case 'waiting_provider':
    case 'waiting_customer':
    case 'awaiting_review':
    case 'waiting_human':
      return 'waiting';
    case 'verifying':
      return 'verifying';
    case 'resolved':
      return 'resolved';
  }
}

/** Commercial branch summary on the case. Details live in compensations / refund_requests. */
export const COMMERCIAL_STATUSES = [
  'not_assessed',
  'assessing',
  'not_eligible',
  'proposed',
  'pending_approval',
  'approved',
  'executed',
  'rejected',
  'cancelled',
] as const;
export const CommercialStatus = z.enum(COMMERCIAL_STATUSES);
export type CommercialStatus = z.infer<typeof CommercialStatus>;

/** Who currently holds the guest channel (AC16). */
export const CONTROL_MODES = ['agents', 'human'] as const;
export const ControlMode = z.enum(CONTROL_MODES);

/** "Case" = ticket (Arbio vocabulary). */
export const Case = z.object({
  id: Uuid,
  organizationId: Uuid,
  /** Human reference shown to guest + auditor, e.g. "ARB-1042" or org prefix "SOL-0001". */
  reference: CaseReference,
  conversationId: Uuid,
  reservationId: Uuid,
  intakeId: Uuid.nullable(),
  category: IntakeCategory,
  subcategory: Slug.nullable(),
  /** Matched entry in knowledge/cases.yaml (set by triage). */
  caseType: Slug.nullable(),
  playbookId: Slug.nullable(),
  playbookVersion: z.number().int().positive().nullable(),
  priority: Priority,
  triageMode: ResolutionMode.nullable(),
  operationalStatus: OperationalStatus,
  commercialStatus: CommercialStatus,
  controlMode: ControlMode,
  /** Why the case waits + who is responsible (shown on Kanban). */
  waitingReason: z.string().max(300).nullable(),
  waitingOn: z.string().max(120).nullable(),
  version: CaseVersion,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  resolvedAt: IsoDateTime.nullable(),
  // --- v2 (additive; optional so v1 rows and fixtures still parse) ---
  /**
   * `proactive` = opened by Sentinel before the guest wrote (AC32). A proactive case still belongs
   * to a reservation and its conversation; nothing is published to the guest until a playbook says so.
   * For free text / proactive cases `category` holds the triage label ('other' until labelled).
   */
  origin: CaseOrigin.optional(),
  /** Signal that opened the case; its receivedAt is T0 of the SLA clocks. */
  openedBySignalId: Uuid.nullable().optional(),
  /** T0 of the SLA clocks (signal persisted). Defaults to createdAt for v1 rows. */
  slaStartedAt: IsoDateTime.optional(),
  /** First guest-visible answer carrying the triage outcome (model or 45 s template). */
  firstReplyAt: IsoDateTime.nullable().optional(),
  /** Agent-side handling complete (`case.handled`). NOT the same as resolved. */
  handledAt: IsoDateTime.nullable().optional(),
  handlingClass: HandlingClass.nullable().optional(),
});
export type Case = z.infer<typeof Case>;

// ---------- Tasks ----------

export const TASK_KINDS = ['triage', 'operational', 'stay', 'commercial', 'verification', 'communication', 'human'] as const;
export const TaskKind = z.enum(TASK_KINDS);
export type TaskKind = z.infer<typeof TaskKind>;

export const TASK_STATUSES = ['pending', 'in_progress', 'waiting', 'blocked', 'done', 'failed', 'cancelled'] as const;
export const TaskStatus = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof TaskStatus>;

export const Task = z.object({
  id: Uuid,
  organizationId: Uuid,
  caseId: Uuid,
  kind: TaskKind,
  /** Exactly one of assignedAgent / assignedUserId (human task) is set. */
  assignedAgent: AgentId.nullable(),
  assignedUserId: Uuid.nullable(),
  /** Human queue / team when escalated (e.g. dataset team key "guest_experience"). */
  assignedQueue: z.string().nullable(),
  status: TaskStatus,
  title: z.string().min(1).max(200),
  waitingReason: z.string().max(300).nullable(),
  dependsOn: z.array(Uuid),
  attempts: z.number().int().nonnegative(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Task = z.infer<typeof Task>;

// ---------- Service requests (maintenance / cleaning) ----------

export const SERVICE_KINDS = [
  'maintenance',
  'housekeeping',
  'it_support',
  'other',
  // --- v2 ---
  /** Hausverwaltung: common areas and building systems. Never send a technician for these. */
  'building_management',
  /** External cleaning partner (move a clean, bring an item at turnover). */
  'cleaning_partner',
  'locksmith',
  'pest_control',
  /** Central Ops calendar hold on a unit (recommended variant). */
  'central_ops_hold',
] as const;
export const ServiceKind = z.enum(SERVICE_KINDS);

/** `requested` ≠ technician confirmed (AC07). Only `accepted`/`scheduled` allow announcing a time. */
export const SERVICE_STATUSES = ['requested', 'accepted', 'scheduled', 'completed', 'failed', 'cancelled'] as const;
export const ServiceStatus = z.enum(SERVICE_STATUSES);
export type ServiceStatus = z.infer<typeof ServiceStatus>;

export const ServiceRequest = z.object({
  id: Uuid,
  organizationId: Uuid,
  caseId: Uuid,
  taskId: Uuid,
  kind: ServiceKind,
  status: ServiceStatus,
  /** Team/person externalRef from people.json (routing.yaml decides). */
  providerRef: z.string().min(1),
  /** Optional human-readable provider label resolved from staff_members/routing (never raw 24-hex ObjectId). */
  providerName: z.string().min(1).optional(),
  description: z.string().max(1000),
  /** Present only after an acknowledged acceptance. */
  scheduledFor: IsoDateTime.nullable(),
  acceptedAt: IsoDateTime.nullable(),
  /** Set when the provider is the labelled simulated maintenance provider. */
  simulation: SimulatedMarker.nullable(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ServiceRequest = z.infer<typeof ServiceRequest>;

// ---------- Evidence ----------

export const EVIDENCE_KINDS = [
  'provider_acceptance',
  'operator_report',
  'guest_confirmation',
  'payment_record',
  'photo',
  'verification',
] as const;
export const EvidenceKind = z.enum(EVIDENCE_KINDS);

/**
 * Who produced evidence. Agent text is NEVER evidence of a physical/external success (PRD §11, AC11);
 * `verifier` evidence only records a check result.
 */
export const EvidenceSource = z.discriminatedUnion('type', [
  z.object({ type: z.literal('human'), userId: Uuid }),
  z.object({ type: z.literal('guest'), userId: Uuid }),
  z.object({ type: z.literal('integration'), provider: z.string().min(1) }),
  z.object({ type: z.literal('simulated_provider'), simulation: SimulatedMarker }),
  z.object({ type: z.literal('verifier'), runId: Uuid }),
]);
export type EvidenceSource = z.infer<typeof EvidenceSource>;

export const Evidence = z.object({
  id: Uuid,
  organizationId: Uuid,
  caseId: Uuid,
  taskId: Uuid.nullable(),
  kind: EvidenceKind,
  source: EvidenceSource,
  summary: z.string().max(500),
  /** Storage path in the private bucket, if any. */
  storagePath: z.string().nullable(),
  data: z.record(z.string(), z.unknown()),
  /** Shared with the guest in the public projection. */
  guestVisible: z.boolean(),
  recordedAt: IsoDateTime,
});
export type Evidence = z.infer<typeof Evidence>;

// ---------- Human escalation ----------

/**
 * Decision card of a class-C handoff: what the person needs to decide in one look. Filled by the
 * branch that holds the facts, not by a separate "handoff agent".
 */
export const DecisionCard = z.object({
  /** One-line question the person must answer. */
  decision: z.string().min(1).max(300),
  facts: z
    .array(z.object({ statement: z.string().min(1).max(300), sourceRef: z.string().min(1), reliability: FactReliability }))
    .max(12),
  options: z
    .array(z.object({ id: Slug, label: z.string().min(1).max(200), consequence: z.string().max(300).nullable() }))
    .max(6),
  recommendedOptionId: Slug.nullable(),
  /** When the decision is needed (guest-named deadline, option that expires, on-call window). */
  decideBy: IsoDateTime.nullable(),
  /** What the guest has already been told. */
  guestToldMessageId: Uuid.nullable(),
});
export type DecisionCard = z.infer<typeof DecisionCard>;

export const HUMAN_TASK_STATUSES = ['open', 'assigned', 'done', 'cancelled'] as const;
export const HumanTask = z.object({
  id: Uuid,
  organizationId: Uuid,
  caseId: Uuid,
  reason: z.string().min(1).max(500),
  queue: z.string().min(1),
  assigneeUserId: Uuid.nullable(),
  status: z.enum(HUMAN_TASK_STATUSES),
  createdByUserId: Uuid.nullable(),
  createdByAgent: AgentId.nullable(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  /** v2: structured package for the person (required by AC30 for class C, optional for v1 rows). */
  decisionCard: DecisionCard.nullable().optional(),
});
export type HumanTask = z.infer<typeof HumanTask>;

/**
 * A human queue the auditor can escalate to (GET /api/audit/queues). Derived server-side from
 * knowledge/routing.yaml + people.json; `id` is what EscalateRequest.queue / HumanTask.queue carry.
 */
export const EscalationQueue = z.object({
  id: z.string().min(1),
  /** i18n key, e.g. "queues.guest_experience". */
  labelKey: z.string().min(1),
  /** people.json team / person ref behind the queue. */
  ref: z.string().min(1),
  city: z.string().nullable(),
  /** Staffed right now according to the working hours in the data (nights / weekends differ). */
  availableNow: z.boolean(),
  openTasks: z.number().int().nonnegative(),
});
export type EscalationQueue = z.infer<typeof EscalationQueue>;

// ---------- Follow-up timers (server-side, persisted) ----------

export const FOLLOWUP_KINDS = [
  /** "Update the guest every 30 min", "check at the end of the announced outage window". */
  'guest_update',
  /** A promise made to the guest with a date (S12 was born from one nobody scheduled). */
  'promise',
  /** Waiting on a provider / partner answer. */
  'provider_check',
  /** Waiting on a person's decision before a guest-named deadline. */
  'decision_reminder',
] as const;
export const FollowUpKind = z.enum(FOLLOWUP_KINDS);
export type FollowUpKind = z.infer<typeof FollowUpKind>;

/** Who must act when the timer fires. */
export const FollowUpOwner = z.discriminatedUnion('type', [
  z.object({ type: z.literal('agent'), agentId: AgentId }),
  z.object({ type: z.literal('queue'), queue: z.string().min(1) }),
  z.object({ type: z.literal('user'), userId: Uuid }),
]);
export type FollowUpOwner = z.infer<typeof FollowUpOwner>;

export const FOLLOWUP_STATUSES = ['scheduled', 'fired', 'done', 'cancelled'] as const;

/** Persisted `followup_timers` row. Firing creates a `system_timer` signal on the same case. */
export const FollowUpTimer = z.object({
  id: Uuid,
  organizationId: Uuid,
  caseId: Uuid,
  kind: FollowUpKind,
  dueAt: IsoDateTime,
  owner: FollowUpOwner,
  /** What to check / say when it fires (internal). */
  note: z.string().min(1).max(500),
  status: z.enum(FOLLOWUP_STATUSES),
  createdByAgent: AgentId.nullable(),
  firedAt: IsoDateTime.nullable(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type FollowUpTimer = z.infer<typeof FollowUpTimer>;

/** RECOMMENDED variant: one problem, several reservations (same unit / same building). */
export const CaseLink = z.object({
  caseId: Uuid,
  relatedCaseId: Uuid,
  relation: z.enum(['same_unit', 'same_building', 'same_reservation', 'caused_by']),
  createdAt: IsoDateTime,
});
export type CaseLink = z.infer<typeof CaseLink>;
