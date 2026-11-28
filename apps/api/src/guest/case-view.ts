/**
 * Loads a guest-owned case and turns it into the PUBLIC projection (AC17).
 * Every query carries organization_id AND ownership (conversation.customer_user_id = session user):
 * the service connection bypasses RLS, so these predicates are the access control.
 * Raw rows never leave this module; only `toPublicCase` output does.
 */
import {
  toPublicCase,
  type Case,
  type Compensation,
  type InternalCaseView,
  type Message,
  type PublicCase,
  type RefundRequest,
  type ServiceRequest,
  type TriageDecision,
} from '@arbio/contracts';
import type postgres from 'postgres';

type Queryable = postgres.Sql | postgres.TransactionSql;

export interface GuestScope {
  userId: string;
  organizationId: string;
}

const iso = (d: Date | string): string => (d instanceof Date ? d : new Date(d)).toISOString();
const isoOrNull = (d: Date | string | null): string | null => (d === null ? null : iso(d));

interface CaseRow {
  id: string;
  organization_id: string;
  reference: string;
  conversation_id: string;
  reservation_id: string;
  intake_id: string | null;
  category: Case['category'];
  subcategory: string | null;
  case_type: string | null;
  playbook_id: string | null;
  playbook_version: number | null;
  priority: Case['priority'];
  triage_mode: Case['triageMode'];
  operational_status: Case['operationalStatus'];
  commercial_status: Case['commercialStatus'];
  control_mode: Case['controlMode'];
  waiting_reason: string | null;
  waiting_on: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  resolved_at: Date | null;
}

function toCase(r: CaseRow): Case {
  return {
    id: r.id,
    organizationId: r.organization_id,
    reference: r.reference,
    conversationId: r.conversation_id,
    reservationId: r.reservation_id,
    intakeId: r.intake_id,
    category: r.category,
    subcategory: r.subcategory,
    caseType: r.case_type,
    playbookId: r.playbook_id,
    playbookVersion: r.playbook_version,
    priority: r.priority,
    triageMode: r.triage_mode,
    operationalStatus: r.operational_status,
    commercialStatus: r.commercial_status,
    controlMode: r.control_mode,
    waitingReason: r.waiting_reason,
    waitingOn: r.waiting_on,
    version: Number(r.version),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    resolvedAt: isoOrNull(r.resolved_at),
  };
}

/** Owned case ids of the guest, newest first. */
export async function listOwnedCaseIds(sql: Queryable, scope: GuestScope): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    select c.id
    from public.cases c
    join public.conversations v
      on v.id = c.conversation_id and v.organization_id = c.organization_id
    where c.organization_id = ${scope.organizationId}::uuid
      and v.customer_user_id = ${scope.userId}::uuid
    order by c.created_at desc
    limit 100
  `;
  return rows.map((r) => r.id);
}

/** Returns null when the case does not exist OR belongs to someone else (caller answers 404). */
export async function loadOwnedCaseView(
  sql: Queryable,
  scope: GuestScope,
  caseId: string,
): Promise<InternalCaseView | null> {
  const caseRows = await sql<CaseRow[]>`
    select c.*
    from public.cases c
    join public.conversations v
      on v.id = c.conversation_id and v.organization_id = c.organization_id
    where c.id = ${caseId}::uuid
      and c.organization_id = ${scope.organizationId}::uuid
      and v.customer_user_id = ${scope.userId}::uuid
  `;
  const caseRow = caseRows[0];
  if (!caseRow) return null;
  const org = scope.organizationId;

  const [triageRows, serviceRows, compRows, refundRows, messageRows] = await Promise.all([
    sql<
      {
        id: string;
        trigger: TriageDecision['trigger'];
        decision: TriageDecision['decision'];
        reason: string;
        case_type: string | null;
        matched_rule_ids: string[];
        confidence: string;
        decided_by: TriageDecision['decidedBy'];
        started_at: Date;
        decided_at: Date;
        latency_ms: number;
        deadline_missed: boolean;
        case_version: number;
      }[]
    >`
      select id, trigger, decision, reason, case_type, matched_rule_ids, confidence::text, decided_by,
             started_at, decided_at, latency_ms, deadline_missed, case_version
      from public.triage_decisions
      where case_id = ${caseId}::uuid and organization_id = ${org}::uuid
    `,
    sql<
      {
        id: string;
        task_id: string;
        kind: ServiceRequest['kind'];
        status: ServiceRequest['status'];
        provider_ref: string;
        description: string;
        scheduled_for: Date | null;
        accepted_at: Date | null;
        simulation: ServiceRequest['simulation'];
        created_at: Date;
        updated_at: Date;
      }[]
    >`
      select id, task_id, kind, status, provider_ref, description, scheduled_for, accepted_at,
             simulation, created_at, updated_at
      from public.service_requests
      where case_id = ${caseId}::uuid and organization_id = ${org}::uuid
      order by created_at
    `,
    sql<
      {
        id: string;
        reservation_id: string;
        holder_user_id: string;
        kind: Compensation['kind'];
        value_minor: string;
        value_currency: string;
        policy_id: string;
        policy_version: number;
        rule_id: string;
        status: Compensation['status'];
        uniqueness_key: string;
        code: string | null;
        expires_at: Date | null;
        proposed_by: Compensation['proposedBy'];
        approval_request_id: string | null;
        blocked_reason: string | null;
        simulation: Compensation['simulation'];
        created_at: Date;
        updated_at: Date;
      }[]
    >`
      select id, reservation_id, holder_user_id, kind, value_minor::text, value_currency, policy_id,
             policy_version, rule_id, status, uniqueness_key, code, expires_at, proposed_by,
             approval_request_id, blocked_reason, simulation, created_at, updated_at
      from public.compensations
      where case_id = ${caseId}::uuid
        and organization_id = ${org}::uuid
        and holder_user_id = ${scope.userId}::uuid
      order by created_at
    `,
    sql<
      {
        id: string;
        reservation_id: string;
        payment_record_id: string;
        amount_minor: string;
        amount_currency: string;
        status: RefundRequest['status'];
        approval_request_id: string | null;
        provider_refund_ref: string | null;
        uniqueness_key: string;
        simulation: RefundRequest['simulation'];
        created_at: Date;
        updated_at: Date;
      }[]
    >`
      select id, reservation_id, payment_record_id, amount_minor::text, amount_currency, status,
             approval_request_id, provider_refund_ref, uniqueness_key, simulation, created_at, updated_at
      from public.refund_requests
      where case_id = ${caseId}::uuid
        and organization_id = ${org}::uuid
        and reservation_id = ${caseRow.reservation_id}::uuid
      order by created_at
    `,
    // Public messages only, of this conversation, for this case or not yet linked to any case.
    sql<
      {
        id: string;
        case_id: string | null;
        author_type: Message['authorType'];
        agent_id: Message['agentId'];
        author_user_id: string | null;
        channel: Message['channel'];
        body: string;
        client_message_id: string | null;
        delivery_status: Message['deliveryStatus'];
        seq: string;
        created_at: Date;
      }[]
    >`
      select id, case_id, author_type, agent_id, author_user_id, channel, body, client_message_id,
             delivery_status, seq::text, created_at
      from public.messages
      where conversation_id = ${caseRow.conversation_id}::uuid
        and organization_id = ${org}::uuid
        and visibility = 'public'
        and (case_id = ${caseId}::uuid or case_id is null)
      order by seq
      limit 500
    `,
  ]);

  const t = triageRows[0];
  const triage: TriageDecision | null = t
    ? {
        id: t.id,
        organizationId: org,
        caseId,
        trigger: t.trigger,
        decision: t.decision,
        reason: t.reason,
        caseType: t.case_type,
        matchedRuleIds: t.matched_rule_ids,
        confidence: Number(t.confidence),
        decidedBy: t.decided_by,
        startedAt: iso(t.started_at),
        decidedAt: iso(t.decided_at),
        latencyMs: Number(t.latency_ms),
        deadlineMissed: t.deadline_missed,
        caseVersion: Number(t.case_version),
      }
    : null;

  return {
    case: toCase(caseRow),
    triage,
    serviceRequests: serviceRows.map((s) => ({
      id: s.id,
      organizationId: org,
      caseId,
      taskId: s.task_id,
      kind: s.kind,
      status: s.status,
      providerRef: s.provider_ref,
      description: s.description,
      scheduledFor: isoOrNull(s.scheduled_for),
      acceptedAt: isoOrNull(s.accepted_at),
      simulation: s.simulation,
      createdAt: iso(s.created_at),
      updatedAt: iso(s.updated_at),
    })),
    compensations: compRows.map((c) => ({
      id: c.id,
      organizationId: org,
      caseId,
      reservationId: c.reservation_id,
      holderUserId: c.holder_user_id,
      kind: c.kind,
      value: { amountMinor: Number(c.value_minor), currency: c.value_currency },
      policyId: c.policy_id,
      policyVersion: Number(c.policy_version),
      ruleId: c.rule_id,
      status: c.status,
      uniquenessKey: c.uniqueness_key,
      code: c.code,
      expiresAt: isoOrNull(c.expires_at),
      proposedBy: c.proposed_by,
      approvalRequestId: c.approval_request_id,
      blockedReason: c.blocked_reason,
      simulation: c.simulation,
      createdAt: iso(c.created_at),
      updatedAt: iso(c.updated_at),
    })),
    refunds: refundRows.map((r) => ({
      id: r.id,
      organizationId: org,
      caseId,
      reservationId: r.reservation_id,
      paymentRecordId: r.payment_record_id,
      amount: { amountMinor: Number(r.amount_minor), currency: r.amount_currency },
      status: r.status,
      approvalRequestId: r.approval_request_id,
      providerRefundRef: r.provider_refund_ref,
      uniquenessKey: r.uniqueness_key,
      simulation: r.simulation,
      createdAt: iso(r.created_at),
      updatedAt: iso(r.updated_at),
    })),
    messages: messageRows.map((m) => ({
      id: m.id,
      organizationId: org,
      conversationId: caseRow.conversation_id,
      caseId: m.case_id,
      authorType: m.author_type,
      agentId: m.agent_id,
      authorUserId: m.author_user_id,
      channel: m.channel,
      visibility: 'public' as const,
      body: m.body,
      clientMessageId: m.client_message_id,
      deliveryStatus: m.delivery_status,
      seq: Number(m.seq),
      createdAt: iso(m.created_at),
    })),
  };
}

export async function loadOwnedPublicCase(
  sql: Queryable,
  scope: GuestScope,
  caseId: string,
): Promise<{ case: PublicCase; conversationId: string } | null> {
  const view = await loadOwnedCaseView(sql, scope, caseId);
  if (!view) return null;
  return { case: toPublicCase(view), conversationId: view.case.conversationId };
}
