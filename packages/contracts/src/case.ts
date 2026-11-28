import { z } from 'zod';
import { AgentId } from './agents.js';
import { CaseVersion, IsoDateTime, Priority, SimulatedMarker, Uuid } from './common.js';
import { IntakeCategory, Slug } from './intake.js';
import { ResolutionMode } from './triage.js';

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
  /** Human reference shown to guest + auditor, e.g. "ARB-1042". */
  reference: z.string().regex(/^ARB-\d{4,}$/),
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
});
export type Case = z.infer<typeof Case>;

// ---------- Tasks ----------

export const TASK_KINDS = ['triage', 'operational', 'commercial', 'verification', 'communication', 'human'] as const;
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

export const SERVICE_KINDS = ['maintenance', 'housekeeping', 'it_support', 'other'] as const;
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
});
export type HumanTask = z.infer<typeof HumanTask>;
