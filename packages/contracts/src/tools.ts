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
import { ReviewDecisionInput, ReviewableAction } from './review.js';
import { ServiceKind } from './case.js';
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
] as const;
export const ToolName = z.enum(TOOL_NAMES);
export type ToolName = z.infer<typeof ToolName>;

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

export const DelegateTaskInput = CaseRef.extend({
  toAgent: z.enum(['operations', 'compensation', 'verifier']),
  kind: z.enum(['operational', 'commercial', 'verification']),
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
  type: z.enum(['compensation', 'service', 'refund', 'resolution']),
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
export const RequestReviewOutput = z.object({ approvalRequestId: Uuid, proposalVersion: z.number().int().min(1) });

export const RecordReviewDecisionInput = ReviewDecisionInput;
export const RecordReviewDecisionOutput = z.object({
  requestStatus: z.string(),
  /** Whether the protected effect was executed as a consequence of an approval. */
  executed: z.boolean(),
});

export const EscalateToHumanInput = CaseRef.extend({
  reason: z.string().min(1).max(500),
  queue: z.string().min(1),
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

export const IssueCouponInput = z.object({ compensationId: Uuid });
export const IssueCouponOutput = z.object({ compensationId: Uuid, code: z.string(), expiresAt: IsoDateTime });

export const RequestRefundInput = CaseRef.extend({
  paymentRecordId: Uuid,
  amountMinor: z.number().int().positive(),
  currency: CurrencyCode,
});
export const RequestRefundOutput = z.object({
  refundRequestId: Uuid,
  status: z.enum(['pending_approval', 'requested', 'provider_accepted', 'failed']),
  providerRefundRef: z.string().nullable(),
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
      type: z.enum(['case', 'service_request', 'compensation', 'refund_request', 'evidence', 'triage']),
      id: Uuid,
    }),
  ),
});
export const PublishCustomerUpdateOutput = z.object({ messageId: Uuid, deliveryStatus: z.string() });

export const ResolveCaseInput = CaseRef.extend({
  evidenceIds: z.array(Uuid).min(1),
  guestInformedMessageId: Uuid,
});
export const ResolveCaseOutput = z.object({ status: z.literal('resolved') });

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
} as const satisfies Record<ToolName, { input: z.ZodType; output: z.ZodType }>;

// ---------- Permission matrix (enforced server-side) ----------

const READ_TOOLS = ['get_case_context', 'search_knowledge'] as const satisfies readonly ToolName[];

export const AGENT_TOOL_PERMISSIONS: Readonly<Record<AgentId, readonly ToolName[]>> = {
  concierge: [
    ...READ_TOOLS,
    'create_or_reuse_case',
    'delegate_task',
    'escalate_to_human',
    'publish_customer_update',
    'resolve_case',
  ],
  operations: [...READ_TOOLS, 'request_service', 'lookup_payment_records', 'request_review'],
  compensation: [...READ_TOOLS, 'propose_compensation', 'request_review', 'issue_coupon', 'request_refund'],
  verifier: [...READ_TOOLS, 'verify_result', 'request_review'],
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
export const SYSTEM_TOOLS: readonly ToolName[] = ['triage_case'];

export function agentMayUse(agentId: AgentId, tool: ToolName): boolean {
  return AGENT_TOOL_PERMISSIONS[agentId].includes(tool);
}
