/**
 * Loads a guest-owned case and turns it into the PUBLIC projection (AC17, v2.1).
 * Every query carries organization_id AND ownership (conversation.customer_user_id = session user):
 * the service connection bypasses RLS, so these predicates are the access control.
 * Raw rows never leave this module; only `toPublicCase` output does.
 */
import {
  ActionEvent,
  GUEST_VISIBLE_EVENT_TYPES,
  toPublicCase,
  type Case,
  type Compensation,
  type InternalCaseView,
  type Message,
  type PublicCase,
  type PublicNextUpdateReason,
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
const isoOrNull = (d: Date | string | null | undefined): string | null =>
  d === null || d === undefined ? null : iso(d);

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
  // v2 SLA & origin columns
  origin?: Case['origin'] | null;
  opened_by_signal_id?: string | null;
  sla_started_at?: Date | null;
  first_reply_deadline_at?: Date | null;
  first_reply_at?: Date | null;
  handling_deadline_at?: Date | null;
  handled_at?: Date | null;
  handling_class?: Case['handlingClass'] | null;
  // Joined guest-safe unit name
  unit_name?: string | null;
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
    ...(r.origin ? { origin: r.origin } : {}),
    ...(r.opened_by_signal_id !== undefined ? { openedBySignalId: r.opened_by_signal_id } : {}),
    ...(r.sla_started_at ? { slaStartedAt: iso(r.sla_started_at) } : {}),
    ...(r.first_reply_deadline_at ? { firstReplyDeadlineAt: iso(r.first_reply_deadline_at) } : {}),
    ...(r.first_reply_at !== undefined ? { firstReplyAt: isoOrNull(r.first_reply_at) } : {}),
    ...(r.handling_deadline_at ? { handlingDeadlineAt: iso(r.handling_deadline_at) } : {}),
    ...(r.handled_at !== undefined ? { handledAt: isoOrNull(r.handled_at) } : {}),
    ...(r.handling_class ? { handlingClass: r.handling_class } : {}),
  };
}

function mapFollowUpReason(
  timerKind: string,
  hasFirstReply: boolean,
): PublicNextUpdateReason {
  switch (timerKind) {
    case 'provider_check':
      return 'provider_followup';
    case 'decision_reminder':
      return 'staff_review';
    case 'promise':
      return 'window_check';
    case 'guest_update':
    default:
      return hasFirstReply ? 'handling_update' : 'first_reply';
  }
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
    select c.*, u.name as unit_name
    from public.cases c
    join public.conversations v
      on v.id = c.conversation_id and v.organization_id = c.organization_id
    join public.reservations r
      on r.id = c.reservation_id and r.organization_id = c.organization_id
    join public.units u
      on u.id = r.unit_id and u.organization_id = r.organization_id
    where c.id = ${caseId}::uuid
      and c.organization_id = ${scope.organizationId}::uuid
      and v.customer_user_id = ${scope.userId}::uuid
  `;
  const caseRow = caseRows[0];
  if (!caseRow) return null;
  const org = scope.organizationId;

  const candidateTimelineEventTypes: string[] = [
    ...GUEST_VISIBLE_EVENT_TYPES,
    'followup.due',
    'case.first_reply_deadline_missed',
    'case.handling_deadline_missed',
  ];

  const [triageRows, serviceRows, compRows, refundRows, messageRows, followUpRows, eventRows, confirmationRows] =
    await Promise.all([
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
        order by sequence desc, decided_at desc
        limit 1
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
      // Earliest scheduled follow-up timer drives `handling.nextUpdateBy` & `nextUpdateReason`.
      sql<{ due_at: Date; kind: string }[]>`
        select due_at, kind
        from public.followup_timers
        where case_id = ${caseId}::uuid
          and organization_id = ${org}::uuid
          and status = 'scheduled'
        order by due_at asc
        limit 1
      `,
      // Candidate public events strictly filtered by toPublicTimeline inside toPublicCase (AC17).
      sql<
        {
          id: string;
          seq: string;
          organization_id: string;
          conversation_id: string | null;
          case_id: string | null;
          task_id: string | null;
          run_id: string | null;
          parent_run_id: string | null;
          actor: unknown;
          type: string;
          target_ref: string | null;
          tool: string | null;
          status: string;
          public_summary: unknown;
          payload: unknown;
          case_version: number | null;
          created_at: Date;
        }[]
      >`
        select
          id, seq::text, organization_id, conversation_id, case_id, task_id, run_id, parent_run_id,
          actor, type, target_ref, tool, status, public_summary, payload, case_version, created_at
        from public.action_events
        where case_id = ${caseId}::uuid
          and organization_id = ${org}::uuid
          and type = any(${candidateTimelineEventTypes})
        order by seq asc
        limit 200
      `,
      // Latest guest_confirmation evidence for persisted resolution confirmation + rating (W1-B3, W1-I3).
      sql<
        {
          id: string;
          recorded_at: Date;
          data: Record<string, unknown> | null;
        }[]
      >`
        select id, recorded_at, data
        from public.evidence
        where case_id = ${caseId}::uuid
          and organization_id = ${org}::uuid
          and kind = 'guest_confirmation'
        order by recorded_at desc
        limit 1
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

  const events: ActionEvent[] = [];
  for (const row of eventRows) {
    const parsed = ActionEvent.safeParse({
      id: row.id,
      seq: Number(row.seq),
      organizationId: row.organization_id,
      conversationId: row.conversation_id,
      caseId: row.case_id,
      taskId: row.task_id,
      runId: row.run_id,
      parentRunId: row.parent_run_id,
      actor: row.actor,
      type: row.type,
      targetRef: row.target_ref,
      tool: row.tool,
      status: row.status,
      publicSummary: row.public_summary,
      payload: row.payload ?? {},
      caseVersion: row.case_version === null ? null : Number(row.case_version),
      createdAt: iso(row.created_at),
    });
    if (parsed.success) events.push(parsed.data);
  }

  const nextTimer = followUpRows[0];
  const hasFirstReply = Boolean(caseRow.first_reply_at);
  let nextFollowUpAt: string | null = null;
  let nextUpdateReason: PublicNextUpdateReason | null = null;

  if (caseRow.operational_status !== 'resolved') {
    if (nextTimer) {
      nextFollowUpAt = iso(nextTimer.due_at);
      nextUpdateReason = mapFollowUpReason(nextTimer.kind, hasFirstReply);
    } else if (!hasFirstReply && caseRow.first_reply_deadline_at) {
      nextFollowUpAt = iso(caseRow.first_reply_deadline_at);
      nextUpdateReason = 'first_reply';
    }
  }

  // Public role label ONLY when human takeover is active (never expose personal staff names/PII).
  const humanOwnerLabel =
    caseRow.control_mode === 'human' && caseRow.operational_status !== 'resolved'
      ? 'Support specialist'
      : null;

  // W1-B3 + W1-I3: Derive persisted confirmation + 1-5 rating for the CURRENT resolution cycle.
  // Handles both flows:
  //   1. Auditor resolved first -> guest confirmed afterwards (recorded_at >= resolvedAt)
  //   2. Case in verifying -> guest confirmed -> double-confirmation auto-closed via resolve_case citing guestEvId
  // Resets automatically when a subsequent `case.reopened` event occurs after the confirmation.
  let resolutionConfirmedAt: string | null = null;
  let resolutionRating: number | null = null;
  const latestConfirm = confirmationRows[0];
  if (latestConfirm) {
    const confirmIso = iso(latestConfirm.recorded_at);
    const confirmMs = Date.parse(confirmIso);

    let latestReopenMs = -Infinity;
    let latestResolvedEv: ActionEvent | null = null;
    for (const ev of events) {
      if (ev.type === 'case.reopened') {
        const ms = Date.parse(ev.createdAt);
        if (Number.isFinite(ms) && ms > latestReopenMs) latestReopenMs = ms;
      } else if (ev.type === 'case.resolved') {
        latestResolvedEv = ev;
      }
    }

    const afterLastReopen = !Number.isFinite(latestReopenMs) || confirmMs > latestReopenMs;
    if (afterLastReopen) {
      let validForCurrentCycle = true;
      if (latestResolvedEv) {
        const resolvedEvIds = Array.isArray(latestResolvedEv.payload['evidenceIds'])
          ? latestResolvedEv.payload['evidenceIds']
          : [];
        const citedByResolve = resolvedEvIds.includes(latestConfirm.id);
        const resolvedMs = Date.parse(latestResolvedEv.createdAt);
        validForCurrentCycle = citedByResolve || confirmMs >= resolvedMs;
      } else if (caseRow.resolved_at) {
        const resolvedMs = Date.parse(iso(caseRow.resolved_at));
        validForCurrentCycle = confirmMs >= resolvedMs;
      }

      if (validForCurrentCycle) {
        resolutionConfirmedAt = confirmIso;
        const rawRating = latestConfirm.data?.['rating'];
        resolutionRating =
          typeof rawRating === 'number' && Number.isInteger(rawRating) && rawRating >= 1 && rawRating <= 5
            ? rawRating
            : null;
      }
    }
  }

  // D-06 defense-in-depth: if an approved/processing/completed refund already exists on this case,
  // suppress any parallel non-issued compensation row still sitting in `pending_approval`/`approved`
  // so the guest Compensation chip reflects the refund rather than staying stuck on "Being assessed".
  const hasExecutedRefund = refundRows.some(
    (r) => r.status === 'requested' || r.status === 'provider_accepted' || r.status === 'completed',
  );
  const executedRefundApprovalIds = new Set(
    refundRows
      .filter((r) => r.status === 'requested' || r.status === 'provider_accepted' || r.status === 'completed')
      .map((r) => r.approval_request_id)
      .filter((id): id is string => Boolean(id)),
  );
  const visibleCompRows = hasExecutedRefund
    ? compRows.filter((c) => {
        if (c.status !== 'pending_approval' && c.status !== 'approved') return true;
        if (c.approval_request_id && executedRefundApprovalIds.has(c.approval_request_id)) return false;
        if (caseRow.commercial_status === 'executed') return false;
        return true;
      })
    : compRows;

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
    compensations: visibleCompRows.map((c) => ({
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
    nextFollowUpAt,
    nextUpdateReason,
    unitName: caseRow.unit_name ?? null,
    events,
    humanOwnerLabel,
    resolutionConfirmedAt,
    resolutionRating,
  };
}

export async function loadOwnedPublicCase(
  sql: Queryable,
  scope: GuestScope,
  caseId: string,
): Promise<{ case: PublicCase; conversationId: string; serverTime: string } | null> {
  const view = await loadOwnedCaseView(sql, scope, caseId);
  if (!view) return null;
  return {
    case: toPublicCase(view),
    conversationId: view.case.conversationId,
    serverTime: new Date().toISOString(),
  };
}
