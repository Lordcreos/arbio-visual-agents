/**
 * Server-side read models for WP-B7 auditor endpoints:
 * - AuditBoardResponse (registry-ordered AgentCards, server-computed SLA/slaDueAt, per-auditor seen, queues, serverTime)
 * - AuditCaseResponse (full transcript, control lease, serviceRequests, compensations, refunds, evidence, humanTasks, triageHistory, followUps, signals)
 * - EventsPageResponse (cursor pagination by seq)
 * - AuditSignalsResponse (signal inbox)
 * - CaseSeenMarker upsert
 *
 * Security: service connection bypasses RLS, so EVERY query enforces `organization_id = scope.organizationId`.
 */
import {
  AGENT_IDS,
  ActionEvent,
  AgentCard,
  ApprovalRequest,
  AuditBoardResponse,
  AuditCaseResponse,
  AuditSignalsResponse,
  Case,
  CaseCard,
  CaseSeenMarker,
  Compensation,
  ConversationControl,
  EventsPageResponse,
  Evidence,
  FollowUpTimer,
  HumanTask,
  Message,
  RefundRequest,
  ServiceRequest,
  Signal,
  Task,
  TriageDecision,
  computeCaseSla,
  slaDueAt,
  toKanbanColumn,
  type AgentId,
  type AgentStatus,
  type SignalStatus,
} from '@arbio/contracts';
import type { z } from 'zod';
import type postgres from 'postgres';
import { AppError } from '../errors.js';
import {
  buildStructuredServiceDescription,
  formatHumanRefLabel,
  isPlaybookDirectiveText,
  isRawTechnicalRef,
  replaceRawRefsInText,
} from '../engine/ref-labels.js';
import { enrichAuditEvidenceWithSignedUrls } from '../media/service.js';
import type { MediaStorageAdapter } from '../media/storage.js';
import { loadEscalationQueues } from './queues.js';
import { detectV2Schema, type V2SchemaCapabilities } from './schema-caps.js';

type EventsPageResponseData = z.infer<typeof EventsPageResponse>;
type AuditSignalsResponseData = z.infer<typeof AuditSignalsResponse>;

type Queryable = postgres.Sql | postgres.TransactionSql;

export interface AuditScope {
  organizationId: string;
  auditorUserId: string;
}

const iso = (d: Date | string): string => (d instanceof Date ? d : new Date(d)).toISOString();
const isoOrNull = (d: Date | string | null | undefined): string | null =>
  d === null || d === undefined ? null : iso(d);

interface RawCaseJoinRow {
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
  // Optional v2 columns on cases
  origin?: Case['origin'];
  opened_by_signal_id?: string | null;
  sla_started_at?: Date | null;
  first_reply_at?: Date | null;
  handled_at?: Date | null;
  handling_class?: Case['handlingClass'];
  // Joined fields
  unit_name: string;
  guest_json: { fullName?: unknown; firstName?: unknown; lastName?: unknown } | null;
}

interface RawTriageRow {
  id: string;
  organization_id: string;
  case_id: string;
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
  // Optional v2 columns
  sequence?: number;
  supersedes_triage_id?: string | null;
  signal_id?: string | null;
  label_source?: TriageDecision['labelSource'];
  category?: TriageDecision['category'];
  subcategory?: string | null;
  language?: string | null;
  expected_handling_class?: TriageDecision['expectedHandlingClass'];
  decision_budget_missed?: boolean;
}

interface RawTaskRow {
  id: string;
  organization_id: string;
  case_id: string;
  kind: Task['kind'];
  assigned_agent: Task['assignedAgent'];
  assigned_user_id: string | null;
  assigned_queue: string | null;
  status: Task['status'];
  title: string;
  waiting_reason: string | null;
  attempts: number;
  created_at: Date;
  updated_at: Date;
}

interface RawApprovalRow {
  id: string;
  organization_id: string;
  case_id: string;
  case_reference?: string | null;
  task_id: string | null;
  run_id: string | null;
  requested_by_agent: ApprovalRequest['requestedByAgent'];
  action: ApprovalRequest['action'];
  params: Record<string, unknown>;
  summary: string;
  proposal_hash: string;
  proposal_version: number;
  policy_id: string | null;
  policy_version: number | null;
  evidence_ids: string[];
  verifier_result: ApprovalRequest['verifierResult'];
  status: ApprovalRequest['status'];
  created_at: Date;
  decided_at: Date | null;
}

interface RawEventRow {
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
}

interface RawSeenRow {
  case_id: string;
  auditor_user_id: string;
  seen_case_version: number;
  seen_event_seq: string;
  seen_at: Date;
}

interface RawFollowUpRow {
  id: string;
  organization_id: string;
  case_id: string;
  kind: FollowUpTimer['kind'];
  due_at: Date;
  owner: FollowUpTimer['owner'];
  note: string;
  status: FollowUpTimer['status'];
  created_by_agent: FollowUpTimer['createdByAgent'];
  fired_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface RawSignalRow {
  id: string;
  organization_id: string;
  source: Signal['source'];
  channel: Signal['channel'];
  dedupe_key: string;
  external_ref: string | null;
  text: string | null;
  language: string | null;
  payload: Record<string, unknown>;
  reservation_id: string | null;
  unit_external_ref: string | null;
  building_external_ref: string | null;
  conversation_id: string | null;
  message_id: string | null;
  case_id: string | null;
  status: Signal['status'];
  produced_by_agent: Signal['producedByAgent'];
  detector: Signal['detector'];
  occurred_at: Date | null;
  received_at: Date;
  created_at: Date;
}

function extractGuestName(guest: RawCaseJoinRow['guest_json']): string {
  if (!guest) return 'Guest';
  if (typeof guest.fullName === 'string' && guest.fullName.trim().length > 0) {
    return guest.fullName.trim();
  }
  const first = typeof guest.firstName === 'string' ? guest.firstName.trim() : '';
  const last = typeof guest.lastName === 'string' ? guest.lastName.trim() : '';
  const combined = `${first} ${last}`.trim();
  return combined.length > 0 ? combined : 'Guest';
}

async function loadStaffDirectory(
  sql: Queryable,
  organizationId: string,
): Promise<Map<string, string>> {
  const rows = await sql<{ external_ref: string; name: string }[]>`
    select external_ref, name
    from public.staff_members
    where organization_id = ${organizationId}::uuid
  `.catch(() => [] as { external_ref: string; name: string }[]);
  return new Map(rows.map((r) => [r.external_ref, r.name]));
}

function mapCase(r: RawCaseJoinRow, staffDir: ReadonlyMap<string, string>): Case {
  const waitingOn = formatHumanRefLabel(r.waiting_on, staffDir, 'queue');
  const waitingReason = replaceRawRefsInText(r.waiting_reason, staffDir, 'queue');
  return Case.parse({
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
    playbookVersion: r.playbook_version === null ? null : Number(r.playbook_version),
    priority: r.priority,
    triageMode: r.triage_mode,
    operationalStatus: r.operational_status,
    commercialStatus: r.commercial_status,
    controlMode: r.control_mode,
    waitingReason: waitingReason ? waitingReason.slice(0, 300) : null,
    waitingOn: waitingOn ? waitingOn.slice(0, 120) : null,
    version: Number(r.version),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    resolvedAt: isoOrNull(r.resolved_at),
    ...(r.origin != null ? { origin: r.origin } : {}),
    ...(r.opened_by_signal_id !== undefined ? { openedBySignalId: r.opened_by_signal_id } : {}),
    ...(r.sla_started_at != null ? { slaStartedAt: iso(r.sla_started_at) } : {}),
    ...(r.first_reply_at !== undefined ? { firstReplyAt: isoOrNull(r.first_reply_at) } : {}),
    ...(r.handled_at !== undefined ? { handledAt: isoOrNull(r.handled_at) } : {}),
    ...(r.handling_class !== undefined ? { handlingClass: r.handling_class } : {}),
  });
}

function mapTriage(r: RawTriageRow): TriageDecision {
  return TriageDecision.parse({
    id: r.id,
    organizationId: r.organization_id,
    caseId: r.case_id,
    trigger: r.trigger,
    decision: r.decision,
    reason: r.reason,
    caseType: r.case_type,
    matchedRuleIds: r.matched_rule_ids ?? [],
    confidence: Number(r.confidence),
    decidedBy: r.decided_by,
    startedAt: iso(r.started_at),
    decidedAt: iso(r.decided_at),
    latencyMs: Number(r.latency_ms),
    deadlineMissed: r.deadline_missed,
    caseVersion: Number(r.case_version),
    ...(r.sequence != null ? { sequence: Number(r.sequence) } : {}),
    ...(r.supersedes_triage_id !== undefined ? { supersedesTriageId: r.supersedes_triage_id } : {}),
    ...(r.signal_id !== undefined ? { signalId: r.signal_id } : {}),
    ...(r.label_source != null ? { labelSource: r.label_source } : {}),
    ...(r.category !== undefined ? { category: r.category } : {}),
    ...(r.subcategory !== undefined ? { subcategory: r.subcategory } : {}),
    ...(r.language !== undefined ? { language: r.language } : {}),
    ...(r.expected_handling_class !== undefined
      ? { expectedHandlingClass: r.expected_handling_class }
      : {}),
    ...(r.decision_budget_missed != null ? { decisionBudgetMissed: r.decision_budget_missed } : {}),
  });
}

function mapApproval(r: RawApprovalRow): ApprovalRequest {
  return ApprovalRequest.parse({
    id: r.id,
    organizationId: r.organization_id,
    caseId: r.case_id,
    ...(r.case_reference ? { caseReference: r.case_reference } : {}),
    taskId: r.task_id,
    runId: r.run_id,
    requestedByAgent: r.requested_by_agent,
    action: r.action,
    params: r.params ?? {},
    summary: r.summary,
    proposalHash: r.proposal_hash,
    proposalVersion: Number(r.proposal_version),
    policyId: r.policy_id,
    policyVersion: r.policy_version === null ? null : Number(r.policy_version),
    evidenceIds: r.evidence_ids ?? [],
    verifierResult: r.verifier_result,
    status: r.status,
    createdAt: iso(r.created_at),
    decidedAt: isoOrNull(r.decided_at),
  });
}

export function mapActionEvent(r: RawEventRow): ActionEvent {
  return ActionEvent.parse({
    id: r.id,
    seq: Number(r.seq),
    organizationId: r.organization_id,
    conversationId: r.conversation_id,
    caseId: r.case_id,
    taskId: r.task_id,
    runId: r.run_id,
    parentRunId: r.parent_run_id,
    actor: r.actor,
    type: r.type,
    targetRef: r.target_ref,
    tool: r.tool,
    status: r.status,
    publicSummary: r.public_summary,
    payload: r.payload ?? {},
    caseVersion: r.case_version === null ? null : Number(r.case_version),
    createdAt: iso(r.created_at),
  });
}

function mapFollowUp(r: RawFollowUpRow): FollowUpTimer {
  return FollowUpTimer.parse({
    id: r.id,
    organizationId: r.organization_id,
    caseId: r.case_id,
    kind: r.kind,
    dueAt: iso(r.due_at),
    owner: r.owner,
    note: r.note,
    status: r.status,
    createdByAgent: r.created_by_agent,
    firedAt: isoOrNull(r.fired_at),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  });
}

function mapSignal(r: RawSignalRow): Signal {
  return Signal.parse({
    id: r.id,
    organizationId: r.organization_id,
    source: r.source,
    channel: r.channel,
    dedupeKey: r.dedupe_key,
    externalRef: r.external_ref,
    text: r.text,
    language: r.language,
    payload: r.payload ?? {},
    reservationId: r.reservation_id,
    unitExternalRef: r.unit_external_ref,
    buildingExternalRef: r.building_external_ref,
    conversationId: r.conversation_id,
    messageId: r.message_id,
    caseId: r.case_id,
    status: r.status,
    producedByAgent: r.produced_by_agent,
    detector: r.detector,
    occurredAt: isoOrNull(r.occurred_at),
    receivedAt: iso(r.received_at),
    createdAt: iso(r.created_at),
  });
}

function mapSeen(r: RawSeenRow): CaseSeenMarker {
  return CaseSeenMarker.parse({
    caseId: r.case_id,
    auditorUserId: r.auditor_user_id,
    seenCaseVersion: Number(r.seen_case_version),
    seenEventSeq: Number(r.seen_event_seq),
    seenAt: iso(r.seen_at),
  });
}

function mapRunStatusToAgentStatus(status: string): AgentStatus {
  switch (status) {
    case 'queued':
    case 'running':
      return 'working';
    case 'waiting':
      return 'waiting';
    case 'failed':
      return 'error';
    case 'succeeded':
      return 'done';
    default:
      return 'idle';
  }
}

async function loadAgentCards(
  sql: Queryable,
  organizationId: string,
  pendingReviews: readonly ApprovalRequest[],
  serverTime: string,
  staffDir: ReadonlyMap<string, string>,
): Promise<AgentCard[]> {
  const latestRuns = await sql<
    {
      agent_id: string;
      case_id: string;
      task_id: string | null;
      status: string;
      summary: string | null;
      started_at: Date | null;
      finished_at: Date | null;
      created_at: Date;
    }[]
  >`
    select distinct on (agent_id)
      agent_id, case_id, task_id, status, summary, started_at, finished_at, created_at
    from public.agent_runs
    where organization_id = ${organizationId}::uuid
    order by agent_id, created_at desc
  `;

  const runByAgent = new Map(latestRuns.map((r) => [r.agent_id, r]));
  const reviewByAgent = new Map<AgentId, ApprovalRequest>();
  for (const rev of pendingReviews) {
    if (!reviewByAgent.has(rev.requestedByAgent)) {
      reviewByAgent.set(rev.requestedByAgent, rev);
    }
  }

  return AGENT_IDS.map((agentId) => {
    const run = runByAgent.get(agentId);
    const pendingReview = reviewByAgent.get(agentId);

    if (!run && !pendingReview) {
      return AgentCard.parse({
        agentId,
        status: 'idle',
        currentCaseId: null,
        currentTaskId: null,
        currentAction: null,
        targetRef: null,
        updatedAt: serverTime,
      });
    }

    let status: AgentStatus = run ? mapRunStatusToAgentStatus(run.status) : 'idle';
    if (pendingReview && status !== 'working') {
      status = 'awaiting_review';
    }

    const currentCaseId = run?.case_id ?? pendingReview?.caseId ?? null;
    const currentTaskId = run?.task_id ?? pendingReview?.taskId ?? null;
    const rawCurrentAction =
      status === 'awaiting_review' && pendingReview
        ? pendingReview.summary
        : (run?.summary ?? null);
    const currentAction = replaceRawRefsInText(rawCurrentAction, staffDir);
    const targetRef =
      status === 'awaiting_review' && pendingReview
        ? `review:${pendingReview.id}`
        : currentCaseId && currentTaskId
          ? `case:${currentCaseId}:task:${currentTaskId}`
          : currentCaseId
            ? `case:${currentCaseId}`
            : null;
    const updatedAt = run
      ? iso(run.finished_at ?? run.started_at ?? run.created_at)
      : (pendingReview?.createdAt ?? serverTime);

    return AgentCard.parse({
      agentId,
      status,
      currentCaseId,
      currentTaskId,
      currentAction,
      targetRef,
      updatedAt,
    });
  });
}

async function buildCaseCards(
  sql: Queryable,
  scope: AuditScope,
  caseRows: readonly RawCaseJoinRow[],
  caps: V2SchemaCapabilities,
  serverTime: string,
  staffDir: ReadonlyMap<string, string>,
): Promise<CaseCard[]> {
  if (caseRows.length === 0) return [];
  const caseIds = caseRows.map((c) => c.id);
  const org = scope.organizationId;

  const [triageRows, taskRows, depRows, pendingApprovalRows, seenRows, followUpRows, firstReplyEvents] =
    await Promise.all([
      sql<RawTriageRow[]>`
        select *
        from public.triage_decisions
        where organization_id = ${org}::uuid
          and case_id = any(${caseIds}::uuid[])
        order by decided_at desc
      `,
      sql<RawTaskRow[]>`
        select
          id, organization_id, case_id, kind, assigned_agent, assigned_user_id, assigned_queue,
          status, title, waiting_reason, attempts, created_at, updated_at
        from public.tasks
        where organization_id = ${org}::uuid
          and case_id = any(${caseIds}::uuid[])
          and status not in ('done', 'cancelled')
        order by created_at asc
      `,
      sql<{ task_id: string; depends_on_task_id: string }[]>`
        select td.task_id, td.depends_on_task_id
        from public.task_dependencies td
        join public.tasks t on t.id = td.task_id and t.organization_id = td.organization_id
        where td.organization_id = ${org}::uuid
          and t.case_id = any(${caseIds}::uuid[])
      `,
      sql<{ id: string; case_id: string }[]>`
        select id, case_id
        from public.approval_requests
        where organization_id = ${org}::uuid
          and case_id = any(${caseIds}::uuid[])
          and status = 'pending'
        order by created_at asc
      `,
      caps.hasCaseSeen
        ? sql<RawSeenRow[]>`
            select case_id, auditor_user_id, seen_case_version, seen_event_seq::text, seen_at
            from public.case_seen
            where auditor_user_id = ${scope.auditorUserId}::uuid
              and case_id = any(${caseIds}::uuid[])
          `
        : Promise.resolve([] as RawSeenRow[]),
      caps.hasFollowUpTimers
        ? sql<{ case_id: string; due_at: Date }[]>`
            select case_id, min(due_at) as due_at
            from public.followup_timers
            where organization_id = ${org}::uuid
              and case_id = any(${caseIds}::uuid[])
              and status = 'scheduled'
            group by case_id
          `
        : Promise.resolve([] as { case_id: string; due_at: Date }[]),
      sql<{ case_id: string; payload: Record<string, unknown>; created_at: Date }[]>`
        select distinct on (case_id) case_id, payload, created_at
        from public.action_events
        where organization_id = ${org}::uuid
          and case_id = any(${caseIds}::uuid[])
          and type = 'case.first_reply_sent'
        order by case_id, seq asc
      `,
    ]);

  // Index triage (latest per case by sequence desc if present, else decided_at desc)
  const latestTriageByCase = new Map<string, TriageDecision>();
  for (const row of triageRows) {
    const mapped = mapTriage(row);
    const prev = latestTriageByCase.get(mapped.caseId);
    if (!prev || (mapped.sequence ?? 0) > (prev.sequence ?? 0)) {
      latestTriageByCase.set(mapped.caseId, mapped);
    }
  }

  // Index task dependencies
  const depsByTask = new Map<string, string[]>();
  for (const d of depRows) {
    const list = depsByTask.get(d.task_id);
    if (list) list.push(d.depends_on_task_id);
    else depsByTask.set(d.task_id, [d.depends_on_task_id]);
  }

  // Index open tasks per case
  const tasksByCase = new Map<string, Task[]>();
  for (const t of taskRows) {
    const task = Task.parse({
      id: t.id,
      organizationId: t.organization_id,
      caseId: t.case_id,
      kind: t.kind,
      assignedAgent: t.assigned_agent,
      assignedUserId: t.assigned_user_id,
      assignedQueue: t.assigned_queue,
      status: t.status,
      title: t.title,
      waitingReason: t.waiting_reason,
      dependsOn: depsByTask.get(t.id) ?? [],
      attempts: Number(t.attempts),
      createdAt: iso(t.created_at),
      updatedAt: iso(t.updated_at),
    });
    const list = tasksByCase.get(t.case_id);
    if (list) list.push(task);
    else tasksByCase.set(t.case_id, [task]);
  }

  // Index pending review ids per case
  const reviewsByCase = new Map<string, string[]>();
  for (const r of pendingApprovalRows) {
    const list = reviewsByCase.get(r.case_id);
    if (list) list.push(r.id);
    else reviewsByCase.set(r.case_id, [r.id]);
  }

  const seenByCase = new Map<string, CaseSeenMarker>();
  for (const s of seenRows) {
    seenByCase.set(s.case_id, mapSeen(s));
  }

  const nextFollowUpByCase = new Map<string, string>();
  for (const f of followUpRows) {
    nextFollowUpByCase.set(f.case_id, iso(f.due_at));
  }

  const firstReplyByCase = new Map<string, { at: string; byTemplate: boolean | null }>();
  for (const ev of firstReplyEvents) {
    const kind = ev.payload?.['kind'];
    firstReplyByCase.set(ev.case_id, {
      at: iso(ev.created_at),
      byTemplate:
        kind === 'template' || kind === 'failsafe_template'
          ? true
          : kind === 'model'
            ? false
            : null,
    });
  }

  return caseRows.map((row) => {
    const mappedCase = mapCase(row, staffDir);
    const triage = latestTriageByCase.get(mappedCase.id) ?? null;
    const firstReplyEv = firstReplyByCase.get(mappedCase.id);
    const sla = computeCaseSla({
      startedAt: mappedCase.slaStartedAt ?? mappedCase.createdAt,
      triagedAt: triage?.decidedAt ?? null,
      firstReplyAt: mappedCase.firstReplyAt ?? firstReplyEv?.at ?? null,
      firstReplyByTemplate: firstReplyEv?.byTemplate ?? null,
      handledAt: mappedCase.handledAt ?? null,
      handlingClass: mappedCase.handlingClass ?? null,
      nextFollowUpAt: nextFollowUpByCase.get(mappedCase.id) ?? null,
      now: serverTime,
    });

    return CaseCard.parse({
      case: mappedCase,
      column: toKanbanColumn(mappedCase.operationalStatus),
      triage,
      openTasks: tasksByCase.get(mappedCase.id) ?? [],
      pendingReviewIds: reviewsByCase.get(mappedCase.id) ?? [],
      guestName: extractGuestName(row.guest_json),
      unitName: row.unit_name,
      slaDueAt: slaDueAt(sla),
      sla,
      seen: seenByCase.get(mappedCase.id) ?? null,
    });
  });
}

export async function loadAuditBoard(
  sql: Queryable,
  scope: AuditScope,
): Promise<AuditBoardResponse> {
  const now = new Date();
  const serverTime = now.toISOString();
  const org = scope.organizationId;

  const [caps, caseRows, pendingApprovalRows, maxSeqRows, queues, staffDir] = await Promise.all([
    detectV2Schema(sql),
    sql<RawCaseJoinRow[]>`
      select c.*, u.name as unit_name, r.guest as guest_json
      from public.cases c
      join public.reservations r on r.id = c.reservation_id and r.organization_id = c.organization_id
      join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
      where c.organization_id = ${org}::uuid
      order by c.updated_at desc
      limit 200
    `,
    // W2-B4: Newest pending reviews first + join public.cases for caseReference so ReviewQueue never shows blank refs.
    sql<RawApprovalRow[]>`
      select
        ar.id, ar.organization_id, ar.case_id, c.reference as case_reference, ar.task_id, ar.run_id,
        ar.requested_by_agent, ar.action, ar.params, ar.summary, ar.proposal_hash, ar.proposal_version,
        ar.policy_id, ar.policy_version, ar.evidence_ids, ar.verifier_result, ar.status,
        ar.created_at, ar.decided_at
      from public.approval_requests ar
      join public.cases c
        on c.id = ar.case_id and c.organization_id = ar.organization_id
      where ar.organization_id = ${org}::uuid
        and ar.status = 'pending'
      order by ar.created_at desc
      limit 100
    `,
    sql<{ max_seq: string | null }[]>`
      select max(seq)::text as max_seq
      from public.action_events
      where organization_id = ${org}::uuid
    `,
    loadEscalationQueues(sql, org, now),
    loadStaffDirectory(sql, org),
  ]);

  // W2-B4: Ensure every case that has a pending review is included in `cases` even if outside the top-200 updated window.
  const loadedCaseIds = new Set(caseRows.map((c) => c.id));
  const missingReviewCaseIds = Array.from(
    new Set(pendingApprovalRows.map((r) => r.case_id).filter((id) => !loadedCaseIds.has(id))),
  );
  const extraReviewCaseRows =
    missingReviewCaseIds.length > 0
      ? await sql<RawCaseJoinRow[]>`
          select c.*, u.name as unit_name, r.guest as guest_json
          from public.cases c
          join public.reservations r on r.id = c.reservation_id and r.organization_id = c.organization_id
          join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
          where c.organization_id = ${org}::uuid
            and c.id = any(${missingReviewCaseIds}::uuid[])
        `
      : [];
  const allCaseRows = extraReviewCaseRows.length > 0 ? [...caseRows, ...extraReviewCaseRows] : caseRows;

  const pendingReviews = pendingApprovalRows.map(mapApproval);
  const [agents, cases] = await Promise.all([
    loadAgentCards(sql, org, pendingReviews, serverTime, staffDir),
    buildCaseCards(sql, scope, allCaseRows, caps, serverTime, staffDir),
  ]);

  const lastEventSeq = maxSeqRows[0]?.max_seq ? Number(maxSeqRows[0].max_seq) : 0;

  return AuditBoardResponse.parse({
    agents,
    cases,
    pendingReviews,
    lastEventSeq,
    queues,
    serverTime,
  });
}

export async function loadAuditCase(
  sql: Queryable,
  scope: AuditScope,
  caseId: string,
  options?: { mediaStorage?: MediaStorageAdapter },
): Promise<AuditCaseResponse | null> {
  const serverTime = new Date().toISOString();
  const org = scope.organizationId;

  const caseRows = await sql<RawCaseJoinRow[]>`
    select c.*, u.name as unit_name, r.guest as guest_json
    from public.cases c
    join public.reservations r on r.id = c.reservation_id and r.organization_id = c.organization_id
    join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
    where c.id = ${caseId}::uuid
      and c.organization_id = ${org}::uuid
    limit 1
  `;
  const caseRow = caseRows[0];
  if (!caseRow) return null;

  const [caps, staffDir] = await Promise.all([detectV2Schema(sql), loadStaffDirectory(sql, org)]);
  const [cards, eventRows, reviewRows, messageRows, controlRows, serviceRows, compRows, refundRows, evidenceRows, humanTaskRows, triageRows, followUpRows, signalRows] =
    await Promise.all([
      buildCaseCards(sql, scope, [caseRow], caps, serverTime, staffDir),
      sql<RawEventRow[]>`
        select
          id, seq::text, organization_id, conversation_id, case_id, task_id, run_id, parent_run_id,
          actor, type, target_ref, tool, status, public_summary, payload, case_version, created_at
        from public.action_events
        where organization_id = ${org}::uuid
          and case_id = ${caseId}::uuid
        order by seq asc
        limit 500
      `,
      sql<RawApprovalRow[]>`
        select
          ar.id, ar.organization_id, ar.case_id, ${caseRow.reference} as case_reference, ar.task_id, ar.run_id,
          ar.requested_by_agent, ar.action, ar.params, ar.summary, ar.proposal_hash, ar.proposal_version,
          ar.policy_id, ar.policy_version, ar.evidence_ids, ar.verifier_result, ar.status,
          ar.created_at, ar.decided_at
        from public.approval_requests ar
        where ar.organization_id = ${org}::uuid
          and ar.case_id = ${caseId}::uuid
        order by ar.created_at desc
      `,
      sql<
        {
          id: string;
          organization_id: string;
          conversation_id: string;
          case_id: string | null;
          author_type: Message['authorType'];
          agent_id: Message['agentId'];
          author_user_id: string | null;
          channel: Message['channel'];
          visibility: Message['visibility'];
          body: string;
          client_message_id: string | null;
          delivery_status: Message['deliveryStatus'];
          seq: string;
          created_at: Date;
          origin?: Message['origin'];
          signal_id?: string | null;
        }[]
      >`
        select *
        from public.messages
        where organization_id = ${org}::uuid
          and conversation_id = ${caseRow.conversation_id}::uuid
          and (case_id = ${caseId}::uuid or case_id is null)
        order by seq asc
        limit 500
      `,
      sql<
        {
          conversation_id: string;
          organization_id: string;
          mode: ConversationControl['mode'];
          owner_user_id: string | null;
          control_version: number;
          lease_expires_at: Date | null;
          handback_summary: string | null;
          updated_at: Date;
        }[]
      >`
        select
          conversation_id, organization_id, mode, owner_user_id,
          control_version, lease_expires_at, handback_summary, updated_at
        from public.conversation_controls
        where organization_id = ${org}::uuid
          and conversation_id = ${caseRow.conversation_id}::uuid
        limit 1
      `,
      sql<
        {
          id: string;
          organization_id: string;
          case_id: string;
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
        select
          id, organization_id, case_id, task_id, kind, status, provider_ref, description,
          scheduled_for, accepted_at, simulation, created_at, updated_at
        from public.service_requests
        where organization_id = ${org}::uuid
          and case_id = ${caseId}::uuid
        order by created_at asc
      `,
      sql<
        {
          id: string;
          organization_id: string;
          case_id: string;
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
        select
          id, organization_id, case_id, reservation_id, holder_user_id, kind,
          value_minor::text, value_currency, policy_id, policy_version, rule_id, status,
          uniqueness_key, code, expires_at, proposed_by, approval_request_id, blocked_reason,
          simulation, created_at, updated_at
        from public.compensations
        where organization_id = ${org}::uuid
          and case_id = ${caseId}::uuid
        order by created_at asc
      `,
      sql<
        {
          id: string;
          organization_id: string;
          case_id: string;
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
        select
          id, organization_id, case_id, reservation_id, payment_record_id,
          amount_minor::text, amount_currency, status, approval_request_id,
          provider_refund_ref, uniqueness_key, simulation, created_at, updated_at
        from public.refund_requests
        where organization_id = ${org}::uuid
          and case_id = ${caseId}::uuid
        order by created_at asc
      `,
      sql<
        {
          id: string;
          organization_id: string;
          case_id: string;
          task_id: string | null;
          kind: Evidence['kind'];
          source: Evidence['source'];
          summary: string;
          storage_path: string | null;
          data: Record<string, unknown>;
          guest_visible: boolean;
          recorded_at: Date;
        }[]
      >`
        select
          id, organization_id, case_id, task_id, kind, source, summary, storage_path,
          data, guest_visible, recorded_at
        from public.evidence
        where organization_id = ${org}::uuid
          and case_id = ${caseId}::uuid
        order by recorded_at asc
      `,
      sql<
        {
          id: string;
          organization_id: string;
          case_id: string;
          reason: string;
          queue: string;
          assignee_user_id: string | null;
          status: HumanTask['status'];
          created_by_user_id: string | null;
          created_by_agent: HumanTask['createdByAgent'];
          created_at: Date;
          updated_at: Date;
          decision_card?: HumanTask['decisionCard'];
        }[]
      >`
        select *
        from public.human_tasks
        where organization_id = ${org}::uuid
          and case_id = ${caseId}::uuid
        order by created_at asc
      `,
      sql<RawTriageRow[]>`
        select *
        from public.triage_decisions
        where organization_id = ${org}::uuid
          and case_id = ${caseId}::uuid
        order by decided_at asc
      `,
      caps.hasFollowUpTimers
        ? sql<RawFollowUpRow[]>`
            select
              id, organization_id, case_id, kind, due_at, owner, note, status,
              created_by_agent, fired_at, created_at, updated_at
            from public.followup_timers
            where organization_id = ${org}::uuid
              and case_id = ${caseId}::uuid
            order by due_at asc
          `
        : Promise.resolve([] as RawFollowUpRow[]),
      caps.hasSignals
        ? sql<RawSignalRow[]>`
            select
              id, organization_id, source, channel, dedupe_key, external_ref, text, language,
              payload, reservation_id, unit_external_ref, building_external_ref, conversation_id,
              message_id, case_id, status, produced_by_agent, detector, occurred_at, received_at,
              created_at
            from public.signals
            where organization_id = ${org}::uuid
              and case_id = ${caseId}::uuid
            order by received_at asc
          `
        : Promise.resolve([] as RawSignalRow[]),
    ]);

  const card = cards[0];
  if (!card) return null;

  const ctrlRow = controlRows[0];
  const control = ConversationControl.parse(
    ctrlRow
      ? {
          conversationId: ctrlRow.conversation_id,
          organizationId: ctrlRow.organization_id,
          mode: ctrlRow.mode,
          ownerUserId: ctrlRow.owner_user_id,
          controlVersion: Number(ctrlRow.control_version),
          leaseExpiresAt: isoOrNull(ctrlRow.lease_expires_at),
          handbackSummary: ctrlRow.handback_summary,
          updatedAt: iso(ctrlRow.updated_at),
        }
      : {
          conversationId: caseRow.conversation_id,
          organizationId: org,
          mode: 'agents',
          ownerUserId: null,
          controlVersion: 0,
          leaseExpiresAt: null,
          handbackSummary: null,
          updatedAt: card.case.updatedAt,
        },
  );

  const parsedEvidence = evidenceRows.map((e) =>
    Evidence.parse({
      id: e.id,
      organizationId: e.organization_id,
      caseId: e.case_id,
      taskId: e.task_id,
      kind: e.kind,
      source: e.source,
      summary: e.summary,
      storagePath: e.storage_path,
      data: e.data ?? {},
      guestVisible: e.guest_visible,
      recordedAt: iso(e.recorded_at),
    }),
  );
  const enrichedEvidence = await enrichAuditEvidenceWithSignedUrls(
    parsedEvidence,
    options?.mediaStorage,
  );

  return AuditCaseResponse.parse({
    card,
    events: eventRows.map(mapActionEvent),
    reviews: reviewRows.map(mapApproval),
    messages: messageRows.map((m) =>
      Message.parse({
        id: m.id,
        organizationId: m.organization_id,
        conversationId: m.conversation_id,
        caseId: m.case_id,
        authorType: m.author_type,
        agentId: m.agent_id,
        authorUserId: m.author_user_id,
        channel: m.channel,
        visibility: m.visibility,
        body: m.body,
        clientMessageId: m.client_message_id,
        deliveryStatus: m.delivery_status,
        seq: Number(m.seq),
        createdAt: iso(m.created_at),
        ...(m.origin != null ? { origin: m.origin } : {}),
        ...(m.signal_id !== undefined ? { signalId: m.signal_id } : {}),
      }),
    ),
    control,
    serviceRequests: serviceRows.map((s) => {
      const resolvedProviderName =
        formatHumanRefLabel(s.provider_ref, staffDir, s.kind) ?? s.provider_ref;
      const displayProviderRef = isRawTechnicalRef(s.provider_ref)
        ? resolvedProviderName
        : s.provider_ref;
      const cleanDescription = isPlaybookDirectiveText(s.description)
        ? buildStructuredServiceDescription({
            category: caseRow.category,
            subcategory: caseRow.subcategory,
            caseType: caseRow.case_type,
            unitName: caseRow.unit_name,
            caseReference: caseRow.reference,
            priority: caseRow.priority,
          })
        : (replaceRawRefsInText(s.description, staffDir, s.kind) ?? s.description);
      return ServiceRequest.parse({
        id: s.id,
        organizationId: s.organization_id,
        caseId: s.case_id,
        taskId: s.task_id,
        kind: s.kind,
        status: s.status,
        providerRef: displayProviderRef,
        providerName: resolvedProviderName,
        description: cleanDescription.slice(0, 1000),
        scheduledFor: isoOrNull(s.scheduled_for),
        acceptedAt: isoOrNull(s.accepted_at),
        simulation: s.simulation,
        createdAt: iso(s.created_at),
        updatedAt: iso(s.updated_at),
      });
    }),
    compensations: compRows.map((c) =>
      Compensation.parse({
        id: c.id,
        organizationId: c.organization_id,
        caseId: c.case_id,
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
      }),
    ),
    refunds: refundRows.map((r) =>
      RefundRequest.parse({
        id: r.id,
        organizationId: r.organization_id,
        caseId: r.case_id,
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
      }),
    ),
    evidence: enrichedEvidence,
    humanTasks: humanTaskRows.map((h) =>
      HumanTask.parse({
        id: h.id,
        organizationId: h.organization_id,
        caseId: h.case_id,
        reason: h.reason,
        queue: h.queue,
        assigneeUserId: h.assignee_user_id,
        status: h.status,
        createdByUserId: h.created_by_user_id,
        createdByAgent: h.created_by_agent,
        createdAt: iso(h.created_at),
        updatedAt: iso(h.updated_at),
        ...(h.decision_card !== undefined ? { decisionCard: h.decision_card } : {}),
      }),
    ),
    triageHistory: triageRows.map(mapTriage),
    followUps: followUpRows.map(mapFollowUp),
    signals: signalRows.map(mapSignal),
  });
}

export async function loadAuditEventsPage(
  sql: Queryable,
  params: { organizationId: string; afterSeq: number; caseId?: string; limit: number },
): Promise<EventsPageResponseData> {
  const rows = params.caseId
    ? await sql<RawEventRow[]>`
        select
          id, seq::text, organization_id, conversation_id, case_id, task_id, run_id, parent_run_id,
          actor, type, target_ref, tool, status, public_summary, payload, case_version, created_at
        from public.action_events
        where organization_id = ${params.organizationId}::uuid
          and case_id = ${params.caseId}::uuid
          and seq > ${params.afterSeq}
        order by seq asc
        limit ${params.limit}
      `
    : await sql<RawEventRow[]>`
        select
          id, seq::text, organization_id, conversation_id, case_id, task_id, run_id, parent_run_id,
          actor, type, target_ref, tool, status, public_summary, payload, case_version, created_at
        from public.action_events
        where organization_id = ${params.organizationId}::uuid
          and seq > ${params.afterSeq}
        order by seq asc
        limit ${params.limit}
      `;

  const events = rows.map(mapActionEvent);
  const last = events.at(-1);
  return EventsPageResponse.parse({
    events,
    nextAfterSeq: last ? last.seq : params.afterSeq,
  });
}

export async function loadAuditSignals(
  sql: Queryable,
  params: { organizationId: string; status?: SignalStatus },
): Promise<AuditSignalsResponseData> {
  const caps = await detectV2Schema(sql);
  if (!caps.hasSignals) {
    return AuditSignalsResponse.parse({ signals: [] });
  }

  const rows = params.status
    ? await sql<RawSignalRow[]>`
        select
          id, organization_id, source, channel, dedupe_key, external_ref, text, language,
          payload, reservation_id, unit_external_ref, building_external_ref, conversation_id,
          message_id, case_id, status, produced_by_agent, detector, occurred_at, received_at,
          created_at
        from public.signals
        where organization_id = ${params.organizationId}::uuid
          and status = ${params.status}
        order by received_at desc
        limit 200
      `
    : await sql<RawSignalRow[]>`
        select
          id, organization_id, source, channel, dedupe_key, external_ref, text, language,
          payload, reservation_id, unit_external_ref, building_external_ref, conversation_id,
          message_id, case_id, status, produced_by_agent, detector, occurred_at, received_at,
          created_at
        from public.signals
        where organization_id = ${params.organizationId}::uuid
        order by received_at desc
        limit 200
      `;

  return AuditSignalsResponse.parse({ signals: rows.map(mapSignal) });
}

export async function upsertCaseSeen(
  sql: Queryable,
  params: {
    organizationId: string;
    auditorUserId: string;
    caseId: string;
    seenCaseVersion: number;
    seenEventSeq: number;
  },
): Promise<CaseSeenMarker | null> {
  // Always verify case ownership in org first (foreign org => 404).
  const exists = await sql<{ id: string }[]>`
    select id
    from public.cases
    where id = ${params.caseId}::uuid
      and organization_id = ${params.organizationId}::uuid
    limit 1
  `;
  if (exists.length === 0) return null;

  const caps = await detectV2Schema(sql);
  if (!caps.hasCaseSeen) {
    throw new AppError({
      code: 'internal',
      status: 503,
      messageKey: 'errors.internal',
      detail: 'case_seen table is not yet migrated',
    });
  }

  const rows = caps.caseSeenHasOrgId
    ? await sql<RawSeenRow[]>`
        insert into public.case_seen (
          organization_id, auditor_user_id, case_id, seen_case_version, seen_event_seq, seen_at
        )
        values (
          ${params.organizationId}::uuid,
          ${params.auditorUserId}::uuid,
          ${params.caseId}::uuid,
          ${params.seenCaseVersion},
          ${params.seenEventSeq},
          now()
        )
        on conflict (auditor_user_id, case_id) do update
          set seen_case_version = greatest(public.case_seen.seen_case_version, excluded.seen_case_version),
              seen_event_seq = greatest(public.case_seen.seen_event_seq, excluded.seen_event_seq),
              seen_at = now()
        returning case_id, auditor_user_id, seen_case_version, seen_event_seq::text, seen_at
      `
    : await sql<RawSeenRow[]>`
        insert into public.case_seen (
          auditor_user_id, case_id, seen_case_version, seen_event_seq, seen_at
        )
        values (
          ${params.auditorUserId}::uuid,
          ${params.caseId}::uuid,
          ${params.seenCaseVersion},
          ${params.seenEventSeq},
          now()
        )
        on conflict (auditor_user_id, case_id) do update
          set seen_case_version = greatest(public.case_seen.seen_case_version, excluded.seen_case_version),
              seen_event_seq = greatest(public.case_seen.seen_event_seq, excluded.seen_event_seq),
              seen_at = now()
        returning case_id, auditor_user_id, seen_case_version, seen_event_seq::text, seen_at
      `;

  const row = rows[0];
  if (!row) {
    throw new AppError({ code: 'internal', messageKey: 'errors.internal' });
  }
  return mapSeen(row);
}
