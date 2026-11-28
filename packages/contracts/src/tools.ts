/**
 * Server-side tools (PRD §10). Agents and humans act ONLY through these; the backend enforces
 * permissions (AGENT_TOOL_PERMISSIONS / ROLE_TOOL_PERMISSIONS), organization scope, idempotency
 * and the case version. The prompt is not access control.
 */
import { z } from 'zod';
import { AgentId } from './agents.js';
import { CaseStatusSnapshot } from './projection.js';
import { Channel, CurrencyCode, IdempotencyKey, IsoDateTime, LanguageCode, Priority, Uuid } from './common.js';
import { ConfirmedSummary, IntakeCategory, ReportedUrgency, Slug } from './intake.js';
import { ApprovalBinding, ReviewDecisionInput, ReviewableAction } from './review.js';
import { DecisionCard, FollowUpKind, FollowUpOwner, ServiceKind } from './case.js';
import { CaseHandledPayload, PendingItem } from './events.js';
import { ExternalChannel, FollowUpEffect, SentinelDetector, SignalSource } from './signals.js';
import { HandlingClass } from './sla.js';
import {
  AvailabilityOption,
  DeviceStatus,
  FactReliability,
  StayChangeConsequence,
  StayChangeKind,
  StayChangeStatus,
  TurnoverWindow,
  UnitStatus,
} from './stays.js';
import { TriageDecision, TriageTrigger } from './triage.js';
import { PaymentRecord } from './compensation.js';
import type { Role } from './identity.js';

export const TOOL_NAMES = [
  'submit_guest_intake',
  'create_or_reuse_case',
  'triage_case',
  'get_case_context',
  'search_knowledge',
  'delegate_task',
  'request_service',
  'record_service_acceptance',
  'record_evidence',
  'lookup_payment_records',
  'propose_compensation',
  'verify_result',
  'request_review',
  'record_review_decision',
  'escalate_to_human',
  'take_conversation_control',
  'release_conversation_control',
  'issue_coupon',
  'request_refund',
  'publish_customer_update',
  'resolve_case',
  // --- v2 MINIMAL variant (PRD §27) ---
  /** Read: free units for a date range, ordered by HOW_WE_WORK §10. */
  'check_availability',
  /** Read: departure / cleaning / next arrival of a unit on a day. */
  'get_turnover_window',
  /** Read: lock / keybox battery, code window, door events (never the code). */
  'get_device_status',
  /** Read: equipment state, open jobs, inventory and resolved facts of a unit. */
  'get_unit_status',
  /** Read: open cases of the same reservation / unit / building. */
  'lookup_related_cases',
  /** Persisted server timer with an owner. */
  'set_followup_timer',
  /** Non-conversational entry (Sentinel detectors, mailbox, device and calendar feeds). */
  'ingest_signal',
  /** Attach a follow-up signal to an open case; may queue a re-triage. */
  'link_signal_to_case',
  /** System: deterministic first reply at 45 s / staff template at 60 s. */
  'send_template_reply',
  /** System: closes the 5-minute clock with class A / B / C. */
  'mark_case_handled',
  // --- v2 RECOMMENDED variant (not needed for the Sunday build) ---
  'propose_stay_change',
  'hold_unit',
  'set_access_window',
  'update_job',
  'create_payment_link',
  'upsert_fact',
  'flag_kb_conflict',
  'check_provider_status',
] as const;
export const ToolName = z.enum(TOOL_NAMES);
export type ToolName = z.infer<typeof ToolName>;

/** Tools of the recommended variant: schemas exist, the Sunday backend may answer `failed/not_implemented`. */
export const RECOMMENDED_ONLY_TOOLS = [
  'propose_stay_change',
  'hold_unit',
  'set_access_window',
  'update_job',
  'create_payment_link',
  'upsert_fact',
  'flag_kb_conflict',
  'check_provider_status',
] as const satisfies readonly ToolName[];

// ---------- Envelope + result ----------

export const ToolActor = z.discriminatedUnion('type', [
  z.object({ type: z.literal('agent'), agentId: AgentId, runId: Uuid }),
  z.object({ type: z.literal('user'), userId: Uuid }),
  z.object({ type: z.literal('system'), component: z.string().min(1) }),
]);
export type ToolActor = z.infer<typeof ToolActor>;

/** Every mutating call carries an idempotency key; case-scoped calls carry the expected case version. */
export const ToolCallEnvelope = z.object({
  tool: ToolName,
  idempotencyKey: IdempotencyKey,
  organizationId: Uuid,
  caseId: Uuid.nullable(),
  expectedCaseVersion: z.number().int().nonnegative().nullable(),
  actor: ToolActor,
  input: z.unknown(),
});
export type ToolCallEnvelope = z.infer<typeof ToolCallEnvelope>;

export const ToolResult = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    output: z.unknown(),
    caseVersion: z.number().int().nonnegative().nullable(),
    eventIds: z.array(Uuid),
    /** True when the idempotency key matched a previous confirmed call: no new effect (AC09). */
    replayed: z.boolean(),
  }),
  z.object({
    status: z.literal('pending_approval'),
    approvalRequestId: Uuid,
    caseVersion: z.number().int().nonnegative(),
  }),
  z.object({
    status: z.literal('conflict'),
    currentCaseVersion: z.number().int().nonnegative().nullable(),
    reason: z.string(),
  }),
  z.object({ status: z.literal('denied'), reason: z.string() }),
  z.object({ status: z.literal('invalid'), issues: z.array(z.string()) }),
  z.object({
    status: z.literal('failed'),
    errorCode: z.string(),
    message: z.string(),
    retryable: z.boolean(),
  }),
]);
export type ToolResult = z.infer<typeof ToolResult>;

// ---------- Per-tool I/O ----------

const CaseRef = z.object({ caseId: Uuid });

export const SubmitGuestIntakeInput = z.object({
  intakeId: Uuid,
  reservationId: Uuid,
  summary: ConfirmedSummary,
  reportedUrgency: ReportedUrgency,
  preferredLanguage: LanguageCode,
  channel: Channel,
});
export const SubmitGuestIntakeOutput = z.object({
  conversationId: Uuid,
  caseId: Uuid,
  caseReference: z.string(),
  created: z.boolean(),
});

export const CreateOrReuseCaseInput = z.object({
  conversationId: Uuid,
  category: IntakeCategory,
  subcategory: Slug.nullable(),
  priority: Priority,
});
export const CreateOrReuseCaseOutput = z.object({ caseId: Uuid, reference: z.string(), created: z.boolean() });

export const TriageCaseInput = CaseRef.extend({ trigger: TriageTrigger });
export const TriageCaseOutput = TriageDecision;

export const GetCaseContextInput = CaseRef;
/** Minimal, role-filtered context. Guest statements and verified facts are separate. */
export const GetCaseContextOutput = z.object({
  case: CaseStatusSnapshot,
  verified: z.record(z.string(), z.unknown()),
  guestStatements: z.record(z.string(), z.unknown()),
  openTasks: z.array(z.object({ taskId: Uuid, kind: z.string(), status: z.string(), title: z.string() })),
});

export const SearchKnowledgeInput = z.object({
  query: z.string().min(2).max(300),
  unitExternalRef: z.string().nullable(),
  limit: z.number().int().min(1).max(8).default(4),
});
export const SearchKnowledgeOutput = z.object({
  entries: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      excerpt: z.string(),
      /** Entries flagged stale/conflicting by the case-strategist must be presented as unverified. */
      reliability: z.enum(['trusted', 'stale', 'conflicting', 'unverified']),
      conflictsWith: z.array(z.string()),
    }),
  ),
});

/**
 * v2: issued by the playbook ENGINE (system actor) after triage. Concierge keeps the permission
 * only so v1 playbooks validate (deprecated: the Concierge no longer orchestrates).
 */
export const DelegateTaskInput = CaseRef.extend({
  toAgent: z.enum(['operations', 'stays', 'compensation', 'verifier']),
  kind: z.enum(['operational', 'stay', 'commercial', 'verification']),
  title: z.string().min(1).max(200),
  brief: z.string().min(1).max(2000),
  dependsOn: z.array(Uuid).max(5).default([]),
});
export const DelegateTaskOutput = z.object({ taskId: Uuid, delegationId: Uuid });

export const RequestServiceInput = CaseRef.extend({
  taskId: Uuid,
  kind: ServiceKind,
  providerRef: z.string().min(1),
  description: z.string().min(1).max(1000),
  priority: Priority,
});
export const RequestServiceOutput = z.object({ serviceRequestId: Uuid, status: z.literal('requested') });

/** Human operator or (labelled) simulated provider only — never an agent (AC07). */
export const RecordServiceAcceptanceInput = z.object({
  serviceRequestId: Uuid,
  outcome: z.enum(['accepted', 'declined', 'completed']),
  scheduledFor: IsoDateTime.nullable(),
  note: z.string().max(500).nullable(),
});
export const RecordServiceAcceptanceOutput = z.object({ serviceRequestId: Uuid, status: z.string() });

export const RecordEvidenceInput = CaseRef.extend({
  taskId: Uuid.nullable(),
  kind: z.enum(['operator_report', 'guest_confirmation', 'photo']),
  summary: z.string().min(1).max(500),
  storagePath: z.string().nullable(),
  guestVisible: z.boolean(),
});
export const RecordEvidenceOutput = z.object({ evidenceId: Uuid });

export const LookupPaymentRecordsInput = CaseRef.extend({ reservationId: Uuid });
export const LookupPaymentRecordsOutput = z.object({
  records: z.array(PaymentRecord),
  /** Deterministic analysis (not the model's): two succeeded captures for one obligation. */
  duplicateCaptureDetected: z.boolean(),
  pendingAuthorizations: z.number().int().nonnegative(),
});

export const ProposeCompensationInput = CaseRef.extend({
  ruleId: z.string().min(1),
  amountMinor: z.number().int().positive(),
  currency: CurrencyCode,
  rationale: z.string().min(1).max(500),
});
export const ProposeCompensationOutput = z.object({
  compensationId: Uuid,
  status: z.enum(['proposed', 'pending_approval', 'rejected']),
  blockedReason: z.string().nullable(),
});

export const VerifyTarget = z.object({
  /** v2: `handling` = gate before `mark_case_handled`; `stay_change` = gate before applying one. */
  type: z.enum(['compensation', 'service', 'refund', 'resolution', 'handling', 'stay_change']),
  id: Uuid,
});
export const VerifyResultInput = CaseRef.extend({
  target: VerifyTarget,
  checklist: z.array(z.object({ item: z.string().min(1), passed: z.boolean(), note: z.string().max(300).nullable() })).min(1),
});
export const VerifyResultOutput = z.object({ evidenceId: Uuid, passed: z.boolean() });

export const RequestReviewInput = CaseRef.extend({
  action: ReviewableAction,
  targetId: Uuid.nullable(),
  params: z.record(z.string(), z.unknown()),
  summary: z.string().min(1).max(500),
  evidenceIds: z.array(Uuid),
});
export const RequestReviewOutput = z.object({
  approvalRequestId: Uuid,
  proposalVersion: z.number().int().min(1),
  /** v2.1 (audit B3): canonical sha256 hash of `params` bound by this approval request. */
  proposalHash: z.string().min(16).optional(),
});

export const RecordReviewDecisionInput = ReviewDecisionInput;
export const RecordReviewDecisionOutput = z.object({
  requestStatus: z.string(),
  /** Whether the protected effect was executed as a consequence of an approval. */
  executed: z.boolean(),
  /** v2.1 (audit B3): version & hash that were decided on and bound into any execution. */
  proposalVersion: z.number().int().min(1).optional(),
  proposalHash: z.string().min(16).optional(),
  executedAction: ReviewableAction.nullable().optional(),
  executionRefId: Uuid.nullable().optional(),
});

export const EscalateToHumanInput = CaseRef.extend({
  reason: z.string().min(1).max(500),
  queue: z.string().min(1),
  /** v2: structured package for the person (facts with source, options, deadline). */
  decisionCard: DecisionCard.nullable().optional(),
});
export const EscalateToHumanOutput = z.object({ humanTaskId: Uuid });

export const TakeConversationControlInput = z.object({ conversationId: Uuid });
export const ReleaseConversationControlInput = z.object({
  conversationId: Uuid,
  handbackSummary: z.string().min(1).max(2000),
});
export const ConversationControlOutput = z.object({
  mode: z.enum(['agents', 'human']),
  controlVersion: z.number().int(),
  ownerUserId: Uuid.nullable(),
});

export const IssueCouponInput = z.object({
  compensationId: Uuid,
  /** v2.1 (audit B3): required when coupon exceeded L1 auto-issue limit and went through auditor approval. */
  approvalBinding: ApprovalBinding.optional(),
});
export const IssueCouponOutput = z.object({ compensationId: Uuid, code: z.string(), expiresAt: IsoDateTime });

export const RequestRefundInput = CaseRef.extend({
  paymentRecordId: Uuid,
  amountMinor: z.number().int().positive(),
  currency: CurrencyCode,
  /**
   * v2.1 (audit B3): binds execution to a specific approved ApprovalRequest (`approvalRequestId`,
   * `proposalVersion`, `proposalHash`). Server MUST reject execution if missing/mismatched once approved.
   */
  approvalBinding: ApprovalBinding.optional(),
});
export const RequestRefundOutput = z.object({
  refundRequestId: Uuid,
  status: z.enum(['pending_approval', 'requested', 'provider_accepted', 'failed']),
  providerRefundRef: z.string().nullable(),
  /** v2.1 (audit B3): approval record & version/hash that authorised execution, when executed. */
  approvalRequestId: Uuid.nullable().optional(),
  proposalVersion: z.number().int().min(1).nullable().optional(),
  proposalHash: z.string().min(16).nullable().optional(),
});

/**
 * The only way text reaches the guest from an agent. `factRefs` must point at persisted rows
 * backing every claim (ticket ref, coupon, service acceptance); the server rejects claims without them.
 */
export const PublishCustomerUpdateInput = CaseRef.extend({
  conversationId: Uuid,
  body: z.string().min(1).max(2000),
  language: LanguageCode,
  factRefs: z.array(
    z.object({
      type: z.enum([
        'case',
        'service_request',
        'compensation',
        'refund_request',
        'evidence',
        'triage',
        // v2
        'followup_timer',
        'human_task',
        'stay_change',
        'signal',
      ]),
      id: Uuid,
    }),
  ),
  /**
   * v2: `first_reply` must carry the triage outcome (what we understood, what happens next, who
   * handles it, when the guest hears again) and emits `case.first_reply_sent`. Omitted = `update`.
   */
  purpose: z.enum(['first_reply', 'update', 'handled', 'closing']).optional(),
  /**
   * v2: trusted facts the text relies on (ResolvedFact.sourceRef). The server rejects a `stale` or
   * `conflicting` fact stated as certain (AC35).
   */
  knowledgeRefs: z.array(z.string().min(1)).max(12).optional(),
});
export const PublishCustomerUpdateOutput = z.object({ messageId: Uuid, deliveryStatus: z.string() });

export const ResolveCaseInput = CaseRef.extend({
  evidenceIds: z.array(Uuid).min(1),
  guestInformedMessageId: Uuid,
});
export const ResolveCaseOutput = z.object({ status: z.literal('resolved') });

// ---------- v2 per-tool I/O ----------

export const CheckAvailabilityInput = z.object({
  /** Guest's current reservation (gives city, property, building and party size). */
  reservationId: Uuid,
  from: z.iso.date(),
  until: z.iso.date(),
  guests: z.number().int().positive().nullable(),
  /** Include the guest's own unit (extension) or only other units (relocation). */
  scope: z.enum(['extension', 'relocation']),
  limit: z.number().int().min(1).max(8).default(5),
});
export const CheckAvailabilityOutput = z.object({
  /** Ordered: same unit → same building → same property → same city (HOW_WE_WORK §10). */
  options: z.array(AvailabilityOption),
  /** Snapshot time: an option can disappear with the next booking. */
  asOf: IsoDateTime,
});

export const GetTurnoverWindowInput = z.object({ unitExternalRef: z.string().min(1), date: z.iso.date() });
export const GetTurnoverWindowOutput = TurnoverWindow;

export const GetDeviceStatusInput = z.object({
  /** Either a reservation (all devices on its access path) or one device. */
  reservationId: Uuid.nullable(),
  deviceRef: z.string().nullable(),
});
export const GetDeviceStatusOutput = z.object({ devices: z.array(DeviceStatus) });

export const GetUnitStatusInput = z.object({ unitExternalRef: z.string().min(1) });
export const GetUnitStatusOutput = UnitStatus;

export const LookupRelatedCasesInput = z.object({
  reservationId: Uuid.nullable(),
  unitExternalRef: z.string().nullable(),
  buildingExternalRef: z.string().nullable(),
  onlyOpen: z.boolean().default(true),
});
export const LookupRelatedCasesOutput = z.object({
  cases: z.array(
    z.object({
      caseId: Uuid,
      reference: z.string(),
      caseType: z.string().nullable(),
      operationalStatus: z.string(),
      relation: z.enum(['same_reservation', 'same_unit', 'same_building']),
      updatedAt: IsoDateTime,
    }),
  ),
});

export const SetFollowupTimerInput = CaseRef.extend({
  kind: FollowUpKind,
  dueAt: IsoDateTime,
  owner: FollowUpOwner,
  note: z.string().min(1).max(500),
});
export const SetFollowupTimerOutput = z.object({ timerId: Uuid, dueAt: IsoDateTime });

/** Opens the single entry queue. Idempotent on (organization, source, dedupeKey). */
export const IngestSignalInput = z.object({
  source: SignalSource,
  channel: ExternalChannel.nullable(),
  dedupeKey: IdempotencyKey,
  externalRef: z.string().nullable(),
  text: z.string().max(8000).nullable(),
  payload: z.record(z.string(), z.unknown()),
  reservationId: Uuid.nullable(),
  unitExternalRef: z.string().nullable(),
  buildingExternalRef: z.string().nullable(),
  detector: SentinelDetector.nullable(),
  occurredAt: IsoDateTime.nullable(),
});
export const IngestSignalOutput = z.object({
  signalId: Uuid,
  status: z.enum(['received', 'case_opened', 'case_linked', 'needs_person', 'ignored']),
  /** Case opened (proactive) or linked, if any. */
  caseId: Uuid.nullable(),
  created: z.boolean(),
});

export const LinkSignalToCaseInput = CaseRef.extend({
  signalId: Uuid,
  effect: FollowUpEffect,
});
export const LinkSignalToCaseOutput = z.object({
  linked: z.boolean(),
  /** True when the effect queued a new triage decision on the case. */
  retriageQueued: z.boolean(),
  /** For `confirmation`: the guest_confirmation evidence recorded. */
  evidenceId: Uuid.nullable(),
});

/** System only. Templates come from knowledge (FirstReplyTemplates), in the reservation's language. */
export const SendTemplateReplyInput = CaseRef.extend({
  conversationId: Uuid,
  kind: z.enum(['first_reply', 'failsafe', 'handling_missed', 'status']),
  templateId: z.string().min(1),
  language: LanguageCode,
});
export const SendTemplateReplyOutput = z.object({ messageId: Uuid, deliveryStatus: z.string() });

/** System only (playbook engine), after the Verifier gate for classes A and B. */
export const MarkCaseHandledInput = CaseRef.extend({
  handlingClass: HandlingClass,
  pending: z.array(PendingItem).max(12),
  followUpTimerId: Uuid.nullable(),
  humanTaskId: Uuid.nullable(),
  verificationEvidenceId: Uuid.nullable(),
  guestInformedMessageId: Uuid.nullable(),
});
export const MarkCaseHandledOutput = z.object({ handled: z.literal(true), event: CaseHandledPayload });

// --- recommended variant ---

export const ProposeStayChangeInput = CaseRef.extend({
  reservationId: Uuid,
  kind: StayChangeKind,
  requested: z.object({
    checkInAt: IsoDateTime.nullable(),
    checkOutAt: IsoDateTime.nullable(),
    arrivalDate: z.iso.date().nullable(),
    departureDate: z.iso.date().nullable(),
  }),
  targetUnitExternalRef: z.string().nullable(),
  consequences: z.array(StayChangeConsequence).max(8),
  rationale: z.string().min(1).max(500),
});
export const ProposeStayChangeOutput = z.object({
  stayChangeId: Uuid,
  status: StayChangeStatus,
  approvalRequestId: Uuid.nullable(),
});

/** Protected: needs an approved stay change. */
export const HoldUnitInput = CaseRef.extend({
  stayChangeId: Uuid,
  unitExternalRef: z.string().min(1),
  from: z.iso.date(),
  until: z.iso.date(),
});
export const HoldUnitOutput = z.object({ serviceRequestId: Uuid, status: z.enum(['pending_approval', 'requested']) });

/** Protected: extends / moves the reservation's code window. Never returns a code. */
export const SetAccessWindowInput = CaseRef.extend({
  reservationId: Uuid,
  deviceRef: z.string().min(1),
  validFrom: IsoDateTime.nullable(),
  validUntil: IsoDateTime,
  stayChangeId: Uuid.nullable(),
});
export const SetAccessWindowOutput = z.object({ status: z.enum(['pending_approval', 'requested', 'applied']) });

export const UpdateJobInput = CaseRef.extend({
  jobRef: z.string().min(1),
  newScheduledAt: IsoDateTime.nullable(),
  addNote: z.string().max(500).nullable(),
});
/** `requested` until the partner confirms: a moved clean is never announced as confirmed. */
export const UpdateJobOutput = z.object({ serviceRequestId: Uuid, status: z.literal('requested') });

export const CreatePaymentLinkInput = CaseRef.extend({
  reservationId: Uuid,
  amountMinor: z.number().int().positive(),
  currency: CurrencyCode,
  reason: z.string().min(1).max(200),
});
export const CreatePaymentLinkOutput = z.object({ paymentLinkId: Uuid, url: z.string().url(), simulated: z.literal(true) });

export const UpsertFactInput = z.object({
  key: z.string().min(1),
  value: z.string().min(1),
  appliesTo: z.array(z.string().min(1)).min(1),
  sourceRef: z.string().min(1),
  reliability: FactReliability,
  validFrom: IsoDateTime.nullable(),
  validUntil: IsoDateTime.nullable(),
});
export const UpsertFactOutput = z.object({ factId: z.string(), supersededIds: z.array(z.string()) });

export const FlagKbConflictInput = z.object({
  entryId: z.string().min(1),
  conflictsWith: z.array(z.string().min(1)).min(1),
  note: z.string().min(1).max(500),
});
export const FlagKbConflictOutput = z.object({ entryId: z.string(), reliability: z.literal('conflicting') });

export const CheckProviderStatusInput = z.object({ unitExternalRef: z.string().min(1), service: z.enum(['internet', 'heating', 'power', 'water']) });
export const CheckProviderStatusOutput = z.object({
  status: z.enum(['ok', 'outage', 'unknown']),
  detail: z.string().nullable(),
  asOf: IsoDateTime,
});

export const TOOL_SCHEMAS = {
  submit_guest_intake: { input: SubmitGuestIntakeInput, output: SubmitGuestIntakeOutput },
  create_or_reuse_case: { input: CreateOrReuseCaseInput, output: CreateOrReuseCaseOutput },
  triage_case: { input: TriageCaseInput, output: TriageCaseOutput },
  get_case_context: { input: GetCaseContextInput, output: GetCaseContextOutput },
  search_knowledge: { input: SearchKnowledgeInput, output: SearchKnowledgeOutput },
  delegate_task: { input: DelegateTaskInput, output: DelegateTaskOutput },
  request_service: { input: RequestServiceInput, output: RequestServiceOutput },
  record_service_acceptance: { input: RecordServiceAcceptanceInput, output: RecordServiceAcceptanceOutput },
  record_evidence: { input: RecordEvidenceInput, output: RecordEvidenceOutput },
  lookup_payment_records: { input: LookupPaymentRecordsInput, output: LookupPaymentRecordsOutput },
  propose_compensation: { input: ProposeCompensationInput, output: ProposeCompensationOutput },
  verify_result: { input: VerifyResultInput, output: VerifyResultOutput },
  request_review: { input: RequestReviewInput, output: RequestReviewOutput },
  record_review_decision: { input: RecordReviewDecisionInput, output: RecordReviewDecisionOutput },
  escalate_to_human: { input: EscalateToHumanInput, output: EscalateToHumanOutput },
  take_conversation_control: { input: TakeConversationControlInput, output: ConversationControlOutput },
  release_conversation_control: { input: ReleaseConversationControlInput, output: ConversationControlOutput },
  issue_coupon: { input: IssueCouponInput, output: IssueCouponOutput },
  request_refund: { input: RequestRefundInput, output: RequestRefundOutput },
  publish_customer_update: { input: PublishCustomerUpdateInput, output: PublishCustomerUpdateOutput },
  resolve_case: { input: ResolveCaseInput, output: ResolveCaseOutput },
  check_availability: { input: CheckAvailabilityInput, output: CheckAvailabilityOutput },
  get_turnover_window: { input: GetTurnoverWindowInput, output: GetTurnoverWindowOutput },
  get_device_status: { input: GetDeviceStatusInput, output: GetDeviceStatusOutput },
  get_unit_status: { input: GetUnitStatusInput, output: GetUnitStatusOutput },
  lookup_related_cases: { input: LookupRelatedCasesInput, output: LookupRelatedCasesOutput },
  set_followup_timer: { input: SetFollowupTimerInput, output: SetFollowupTimerOutput },
  ingest_signal: { input: IngestSignalInput, output: IngestSignalOutput },
  link_signal_to_case: { input: LinkSignalToCaseInput, output: LinkSignalToCaseOutput },
  send_template_reply: { input: SendTemplateReplyInput, output: SendTemplateReplyOutput },
  mark_case_handled: { input: MarkCaseHandledInput, output: MarkCaseHandledOutput },
  propose_stay_change: { input: ProposeStayChangeInput, output: ProposeStayChangeOutput },
  hold_unit: { input: HoldUnitInput, output: HoldUnitOutput },
  set_access_window: { input: SetAccessWindowInput, output: SetAccessWindowOutput },
  update_job: { input: UpdateJobInput, output: UpdateJobOutput },
  create_payment_link: { input: CreatePaymentLinkInput, output: CreatePaymentLinkOutput },
  upsert_fact: { input: UpsertFactInput, output: UpsertFactOutput },
  flag_kb_conflict: { input: FlagKbConflictInput, output: FlagKbConflictOutput },
  check_provider_status: { input: CheckProviderStatusInput, output: CheckProviderStatusOutput },
} as const satisfies Record<ToolName, { input: z.ZodType; output: z.ZodType }>;

// ---------- Permission matrix (enforced server-side) ----------

const READ_TOOLS = ['get_case_context', 'search_knowledge'] as const satisfies readonly ToolName[];
/** Deterministic lookups over calendar, devices and unit state (no side effects). */
const STATUS_READ_TOOLS = [
  'get_unit_status',
  'get_device_status',
  'check_availability',
  'get_turnover_window',
  'lookup_related_cases',
] as const satisfies readonly ToolName[];

/** Every tool without side effects. The executor may run these in parallel and skip idempotency. */
export const READ_ONLY_TOOLS: readonly ToolName[] = [...READ_TOOLS, ...STATUS_READ_TOOLS, 'lookup_payment_records', 'check_provider_status'];

/**
 * One list per agent of the registry. Rules that hold for every roster size (tested):
 *  - only Concierge may publish to the guest / resolve / escalate;
 *  - Triage and Sentinel never dispatch services, touch money or talk to the guest;
 *  - nobody but Compensation issues money; no agent records acceptance, decides reviews, takes
 *    control, or calls a system tool.
 */
export const AGENT_TOOL_PERMISSIONS: Readonly<Record<AgentId, readonly ToolName[]>> = {
  triage: [...READ_TOOLS, 'lookup_related_cases', 'link_signal_to_case'],
  concierge: [
    ...READ_TOOLS,
    'get_unit_status',
    /** Deprecated for Concierge in v2 (the engine creates cases and delegates); kept so v1 playbooks validate. */
    'create_or_reuse_case',
    'delegate_task',
    'escalate_to_human',
    'publish_customer_update',
    'resolve_case',
    'set_followup_timer',
  ],
  operations: [
    ...READ_TOOLS,
    ...STATUS_READ_TOOLS,
    'request_service',
    'lookup_payment_records',
    'request_review',
    'set_followup_timer',
    // recommended
    'update_job',
    'check_provider_status',
  ],
  stays: [
    ...READ_TOOLS,
    ...STATUS_READ_TOOLS,
    'request_service',
    'request_review',
    'set_followup_timer',
    // recommended
    'propose_stay_change',
    'hold_unit',
    'set_access_window',
    'update_job',
    'create_payment_link',
  ],
  compensation: [
    ...READ_TOOLS,
    'lookup_payment_records',
    'propose_compensation',
    'request_review',
    'issue_coupon',
    'request_refund',
    'set_followup_timer',
  ],
  verifier: [...READ_TOOLS, ...STATUS_READ_TOOLS, 'lookup_payment_records', 'verify_result', 'request_review'],
  sentinel: [
    ...READ_TOOLS,
    ...STATUS_READ_TOOLS,
    'ingest_signal',
    'set_followup_timer',
    // recommended
    'upsert_fact',
    'flag_kb_conflict',
  ],
};

export const ROLE_TOOL_PERMISSIONS: Readonly<Record<Role, readonly ToolName[]>> = {
  guest: ['submit_guest_intake'],
  auditor: [
    'record_review_decision',
    'escalate_to_human',
    'take_conversation_control',
    'release_conversation_control',
    'record_service_acceptance',
    'record_evidence',
  ],
  admin: [
    'record_review_decision',
    'escalate_to_human',
    'take_conversation_control',
    'release_conversation_control',
    'record_service_acceptance',
    'record_evidence',
  ],
};

/** Tools only the backend itself may call (system actor). */
export const SYSTEM_TOOLS: readonly ToolName[] = ['triage_case', 'send_template_reply', 'mark_case_handled'];

/**
 * Tools the playbook engine (system actor) calls on behalf of the flow in v2. Agents that also hold
 * the permission may still call them; the engine is the default caller.
 */
export const ENGINE_TOOLS: readonly ToolName[] = [
  ...SYSTEM_TOOLS,
  'create_or_reuse_case',
  'delegate_task',
  'ingest_signal',
  'link_signal_to_case',
  'set_followup_timer',
  'escalate_to_human',
];

export function agentMayUse(agentId: AgentId, tool: ToolName): boolean {
  return AGENT_TOOL_PERMISSIONS[agentId].includes(tool);
}
