/**
 * Server-side domain tool handlers registered onto `ToolRegistry` (WP-B5 / WP-B6 / WP-B8 + v2).
 *
 * Security & honesty invariants (ARCH_VALIDATION B3, I2, I3, I5):
 * - `request_refund`: strictly verifies `approval_requests` status='approved', `proposal_hash`,
 *   and exact approved `amountMinor` / `currency` / `paymentRecordId` before executing (B3).
 * - `propose_compensation` / `request_refund`: NEVER overwrite already approved/issued/accepted rows.
 * - `publish_customer_update`:
 *   * Takeover guard (`conversation_controls.mode === 'human'` -> dropped)
 *   * Real `factRefs` existence check in same organization
 *   * `knowledgeRefs` check against `stale` / `conflicting` KB entries (AC35, I2)
 *   * Multilingual (`en/de/es/it/fr`) unconfirmed claim guard (technician time, refund paid, unissued coupon) (I2)
 *   * When `purpose === 'first_reply'`: stamps `cases.first_reply_at` and emits `case.first_reply_sent` (I3)
 * - `get_case_context`: redacts `openJobs[].notes` before returning (I5).
 * - v2 tools: `set_followup_timer`, `send_template_reply`, `mark_case_handled`, `check_availability`,
 *   `get_turnover_window`, `lookup_related_cases`, plus `escalate_to_human` with `decisionCard`.
 */
import { createHash } from 'node:crypto';
import type postgres from 'postgres';
import {
  CaseHandledPayload,
  FIRST_REPLY_DEADLINE_MS,
  HANDLING_DEADLINE_MS,
  type PaymentRecord,
} from '@arbio/contracts';
import {
  deduplicateSafetyMessage,
  detectGuestLanguage,
  detectSafetyOrVulnerabilityOverride,
  normalizeGuestNoteInterpolation,
} from '../agents/service-standards.js';
import {
  guardOutgoingGuestMessage,
  isGuestSafeKbEntry,
  isKbEntryTopicallyRelevantToCase,
} from '../agents/step-executors.js';
import { evaluateCompensationPolicy } from '../providers/compensation-calc.js';
import { SIMULATED_MAINTENANCE_MARKER } from '../providers/maintenance.sim.js';
import {
  analyzePaymentRecords,
  generateSimulatedCouponCode,
  SIMULATED_PAYMENT_MARKER,
} from '../providers/payments.sim.js';
import { canonicalJson } from '../tools/executor.js';
import type { ToolHandler, ToolRegistry } from '../tools/types.js';
import {
  detectSafetyHazardText,
  filterRelevantKbEntries,
  loadCaseContextInOneRoundTrip,
  loadOrgKnowledge,
  redactSensitiveText,
} from '../triage/context-loader.js';
import {
  composeFirstReply,
  resolveHumanTeamLabel,
} from '../triage/first-reply.js';
import { formatHumanRefLabel } from './ref-labels.js';

/**
 * Multilingual claim-honesty patterns (en / de / es / it / fr) — I2.
 * Any match requires backing persisted state in the DB (service.accepted, refund completed, or coupon issued).
 */
const MULTILINGUAL_CLAIM_GUARDS: readonly { pattern: RegExp; check: 'service' | 'refund' | 'coupon' }[] = [
  // Unconfirmed technician / cleaner confirmation or arrival time
  {
    pattern:
      /\b(?:technician|cleaner|plumber|engineer)\b[^.!?\n]{0,40}\b(?:is\s+confirmed|will\s+(?:arrive|come)\s+(?:\w+\s+)?at|is\s+on\s+the\s+way\s+at)\b/i,
    check: 'service',
  },
  {
    pattern:
      /\b(?:techniker|klempner|reinigungskraft)\b[^.!?\n]{0,40}\b(?:ist\s+bestätigt|kommt\s+(?:heute\s+|morgen\s+)?um|ist\s+unterwegs\s+für)\b/i,
    check: 'service',
  },
  {
    pattern:
      /(?:técnico|tecnico|limpiador|fontanero)\b[^.!?\n]{0,40}\b(?:está\s+confirmado|llegar[aá]\s+(?:hoy\s+|mañana\s+)?a\s+las|viene\s+(?:hoy\s+|mañana\s+)?a\s+las)\b/i,
    check: 'service',
  },
  {
    pattern:
      /\b(?:tecnico|idraulico|addetto)\b[^.!?\n]{0,40}\b(?:è\s+confermato|arriver[aà]\s+(?:oggi\s+|domani\s+)?alle|verr[aà]\s+(?:oggi\s+|domani\s+)?alle)\b/i,
    check: 'service',
  },
  {
    pattern:
      /\b(?:technicien|plombier)\b[^.!?\n]{0,40}\b(?:est\s+confirmé|arrivera\s+(?:aujourd'hui\s+|demain\s+)?à|viendra\s+(?:aujourd'hui\s+|demain\s+)?à)\b/i,
    check: 'service',
  },
  // Unconfirmed refund already paid / in account
  {
    pattern:
      /\b(?:money|refund)\b[^.!?\n]{0,40}\b(?:is\s+already\s+in\s+your\s+account|has\s+been\s+paid\s+out|has\s+been\s+credited|was\s+sent\s+to\s+your\s+bank)\b/i,
    check: 'refund',
  },
  {
    pattern:
      /(?:rückerstattung|erstattung|geld)\b[^.!?\n]{0,40}\b(?:ist\s+bereits\s+auf\s+ihrem\s+konto|wurde\s+bereits\s+ausgezahlt|wurde\s+gutgeschrieben|bereits\s+erstattet)\b/i,
    check: 'refund',
  },
  {
    pattern:
      /\b(?:reembolso|dinero)\b[^.!?\n]{0,40}\b(?:ya\s+está\s+en\s+tu\s+cuenta|ha\s+sido\s+pagado|ya\s+se\s+abonó|ya\s+fue\s+reembolsado)\b/i,
    check: 'refund',
  },
  {
    pattern:
      /\b(?:rimborso|denaro)\b[^.!?\n]{0,40}\b(?:è\s+già\s+sul\s+tuo\s+conto|è\s+stato\s+pagato|è\s+stato\s+accreditato)\b/i,
    check: 'refund',
  },
  {
    pattern:
      /\b(?:remboursement|argent)\b[^.!?\n]{0,40}\b(?:est\s+déjà\s+sur\s+votre\s+compte|a\s+été\s+versé|a\s+été\s+crédité)\b/i,
    check: 'refund',
  },
  // Claiming a coupon code when none is issued (tenant-agnostic pattern)
  {
    pattern: /\b[A-Z]{2,12}-(?:TEST|COUPON)-[A-Z0-9]{4}-[A-Z0-9]{4}\b/,
    check: 'coupon',
  },
];

export const getCaseContextHandler: ToolHandler<'get_case_context'> = async (ctx) => {
  const full = await loadCaseContextInOneRoundTrip(ctx.tx, ctx.organizationId, ctx.input.caseId);
  if (!full) {
    return { kind: 'denied', reason: 'Case not found in organization' };
  }

  return {
    kind: 'ok',
    output: {
      case: {
        id: full.caseData.id,
        reference: full.caseData.reference,
        category: full.caseData.category,
        subcategory: full.caseData.subcategory,
        caseType: full.caseData.caseType,
        priority: full.caseData.priority,
        triageMode: full.caseData.triageMode,
        operationalStatus: full.caseData.operationalStatus,
        commercialStatus: full.caseData.commercialStatus,
        controlMode: full.caseData.controlMode,
        waitingReason: full.caseData.waitingReason,
        version: full.caseData.version,
        updatedAt: new Date(full.caseData.updatedAt).toISOString(),
      },
      verified: {
        reservationExternalRef: full.reservation.externalRef,
        channelName: full.reservation.channelName,
        lifecycleState: full.reservation.lifecycleState,
        paymentState: full.reservation.paymentState,
        arrivalDate: full.reservation.arrivalDate,
        departureDate: full.reservation.departureDate,
        nights: full.reservation.nights,
        totalPriceMinor: full.reservation.totalPriceMinor,
        estimatedNightlyMinor: full.reservation.estimatedNightlyMinor,
        currency: full.reservation.totalPriceCurrency,
        preferredLanguage: full.reservation.preferredLanguage,
        composition: full.reservation.composition,
        unitExternalRef: full.unit.externalRef,
        unitName: full.unit.name,
        city: full.city,
        buildingExternalRef: full.buildingExternalRef,
        propertyExternalRef: full.propertyExternalRef,
        technical: full.unit.technical,
        wifiSsid: full.unit.wifiSsid,
        wifiRouterLocation: full.unit.wifiRouterLocation,
        // I5: redact secrets/codes in openJobs.notes before returning to agents
        openJobs: full.openJobs.slice(0, 10).map((j) => ({
          ...j,
          notes: j.notes ? redactSensitiveText(j.notes) : null,
        })),
        serviceRequests: full.serviceRequests,
        compensations: full.compensations,
        approvalRequests: full.approvalRequests,
      },
      guestStatements: {
        intakeSummary: full.intake?.summary ?? null,
        recentGuestMessages: full.recentMessages
          .filter((m) => m.authorType === 'guest')
          .map((m) => ({ seq: m.seq, body: m.body, createdAt: m.createdAt })),
      },
      openTasks: full.tasks
        .filter((t) => t.status !== 'done' && t.status !== 'cancelled')
        .map((t) => ({
          taskId: t.id,
          kind: t.kind,
          status: t.status,
          title: t.title,
        })),
    },
  };
};

export const searchKnowledgeHandler: ToolHandler<'search_knowledge'> = async (ctx) => {
  const knowledge = await loadOrgKnowledge(ctx.tx, ctx.organizationId);
  const refs = ctx.input.unitExternalRef ? [ctx.input.unitExternalRef] : [];
  const matches = filterRelevantKbEntries(knowledge.kbEntries, {
    refs,
    category: null,
    subcategory: null,
    text: ctx.input.query,
    limit: ctx.input.limit,
  });

  return {
    kind: 'ok',
    output: {
      entries: matches.map((entry) => ({
        id: entry.id,
        title: entry.title,
        excerpt: redactSensitiveText(entry.body).slice(0, 450),
        reliability: entry.reliability,
        conflictsWith: entry.conflictsWith,
      })),
    },
  };
};

export const delegateTaskHandler: ToolHandler<'delegate_task'> = async (ctx) => {
  const actor = ctx.envelope.actor;
  if (actor.type !== 'agent') {
    return { kind: 'denied', reason: 'Only an agent may delegate tasks' };
  }

  const insertedTasks = await ctx.tx<{ id: string }[]>`
    insert into public.tasks (
      organization_id, case_id, kind, assigned_agent, status, title
    )
    values (
      ${ctx.organizationId}::uuid,
      ${ctx.input.caseId}::uuid,
      ${ctx.input.kind},
      ${ctx.input.toAgent},
      'pending',
      ${ctx.input.title}
    )
    returning id
  `;
  const taskId = insertedTasks[0]?.id;
  if (!taskId) {
    return { kind: 'failed', errorCode: 'task_insert_failed', message: 'Failed to create task', retryable: true };
  }

  for (const depId of ctx.input.dependsOn) {
    await ctx.tx`
      insert into public.task_dependencies (organization_id, task_id, depends_on_task_id)
      values (${ctx.organizationId}::uuid, ${taskId}::uuid, ${depId}::uuid)
      on conflict do nothing
    `;
  }

  const insertedDel = await ctx.tx<{ id: string }[]>`
    insert into public.delegations (
      organization_id, case_id, task_id, from_agent, to_agent, from_run_id, brief
    )
    values (
      ${ctx.organizationId}::uuid,
      ${ctx.input.caseId}::uuid,
      ${taskId}::uuid,
      ${actor.agentId},
      ${ctx.input.toAgent},
      ${actor.runId}::uuid,
      ${ctx.input.brief}
    )
    returning id
  `;
  const delegationId = insertedDel[0]?.id;
  if (!delegationId) {
    return { kind: 'failed', errorCode: 'delegation_insert_failed', message: 'Failed to create delegation', retryable: true };
  }

  ctx.emitEvent({
    type: 'task.delegated',
    taskId,
    targetRef: `task:${taskId}`,
    payload: {
      delegationId,
      fromAgent: actor.agentId,
      toAgent: ctx.input.toAgent,
      taskKind: ctx.input.kind,
      title: ctx.input.title,
    },
  });

  return { kind: 'ok', output: { taskId, delegationId } };
};

export const requestServiceHandler: ToolHandler<'request_service'> = async (ctx) => {
  const simJson = ctx.tx.json(SIMULATED_MAINTENANCE_MARKER as unknown as postgres.JSONValue);

  const staffLookupRows = await ctx.tx<{ external_ref: string; name: string }[]>`
    select external_ref, name
    from public.staff_members
    where organization_id = ${ctx.organizationId}::uuid
      and external_ref = ${ctx.input.providerRef}
    limit 1
  `.catch(() => [] as { external_ref: string; name: string }[]);
  const staffMap = new Map(staffLookupRows.map((r) => [r.external_ref, r.name]));
  const providerLabel =
    formatHumanRefLabel(ctx.input.providerRef, staffMap, ctx.input.kind) ?? ctx.input.providerRef;

  const inserted = await ctx.tx<{ id: string }[]>`
    insert into public.service_requests (
      organization_id, case_id, task_id, kind, status, provider_ref, description, simulation
    )
    values (
      ${ctx.organizationId}::uuid,
      ${ctx.input.caseId}::uuid,
      ${ctx.input.taskId}::uuid,
      ${ctx.input.kind},
      'requested',
      ${ctx.input.providerRef},
      ${redactSensitiveText(ctx.input.description).slice(0, 1000)},
      ${simJson}
    )
    returning id
  `;
  const serviceRequestId = inserted[0]?.id;
  if (!serviceRequestId) {
    return { kind: 'failed', errorCode: 'service_request_failed', message: 'Insert failed', retryable: true };
  }

  await ctx.tx`
    update public.cases
    set operational_status = case
          when operational_status in ('new', 'reviewing', 'in_progress', 'reopened') then 'waiting_provider'
          else operational_status
        end,
        waiting_reason = ${`Awaiting provider confirmation (${providerLabel})`.slice(0, 300)},
        waiting_on = ${providerLabel.slice(0, 120)}
    where id = ${ctx.input.caseId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
  `;

  ctx.emitEvent({
    type: 'service.requested',
    taskId: ctx.input.taskId,
    targetRef: `service:${serviceRequestId}`,
    status: 'waiting',
    publicSummary: {
      key: 'guest.updates.service_requested',
      params: { kind: ctx.input.kind },
    },
    payload: {
      serviceRequestId,
      kind: ctx.input.kind,
      providerRef: ctx.input.providerRef,
      priority: ctx.input.priority,
      simulated: true,
    },
  });

  ctx.enqueueOutbox({
    caseId: ctx.input.caseId,
    destination: 'maintenance_provider',
    dedupeKey: `srv-dispatch:${serviceRequestId}`,
    payload: {
      serviceRequestId,
      providerRef: ctx.input.providerRef,
      kind: ctx.input.kind,
      priority: ctx.input.priority,
      simulation: SIMULATED_MAINTENANCE_MARKER,
    },
  });

  return { kind: 'ok', output: { serviceRequestId, status: 'requested' as const } };
};

export const recordServiceAcceptanceHandler: ToolHandler<'record_service_acceptance'> = async (ctx) => {
  const rows = await ctx.tx<{ id: string; case_id: string; task_id: string; provider_ref: string }[]>`
    select id, case_id, task_id, provider_ref
    from public.service_requests
    where id = ${ctx.input.serviceRequestId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
    for update
  `;
  const row = rows[0];
  if (!row) {
    return { kind: 'denied', reason: 'Service request not found in organization' };
  }

  const nextStatus =
    ctx.input.outcome === 'accepted'
      ? ctx.input.scheduledFor
        ? 'scheduled'
        : 'accepted'
      : ctx.input.outcome === 'completed'
        ? 'completed'
        : 'failed';

  await ctx.tx`
    update public.service_requests
    set status = ${nextStatus},
        accepted_at = coalesce(accepted_at, case when ${ctx.input.outcome} in ('accepted', 'completed') then now() else null end),
        scheduled_for = ${ctx.input.scheduledFor ? ctx.input.scheduledFor : null}::timestamptz
    where id = ${row.id}::uuid
      and organization_id = ${ctx.organizationId}::uuid
  `;

  const sourceJson = ctx.tx.json(
    (ctx.envelope.actor.type === 'user'
      ? { type: 'human', userId: ctx.envelope.actor.userId }
      : { type: 'simulated_provider', simulation: SIMULATED_MAINTENANCE_MARKER }) as unknown as postgres.JSONValue,
  );
  const dataJson = ctx.tx.json({
    serviceRequestId: row.id,
    outcome: ctx.input.outcome,
    scheduledFor: ctx.input.scheduledFor,
    note: ctx.input.note,
  } as unknown as postgres.JSONValue);

  await ctx.tx`
    insert into public.evidence (
      organization_id, case_id, task_id, kind, source, summary, data, guest_visible
    )
    values (
      ${ctx.organizationId}::uuid,
      ${row.case_id}::uuid,
      ${row.task_id}::uuid,
      'provider_acceptance',
      ${sourceJson},
      ${ctx.input.note ?? `Service ${ctx.input.outcome} by ${row.provider_ref}`},
      ${dataJson},
      true
    )
  `;

  if (ctx.input.outcome === 'accepted') {
    ctx.emitEvent({
      type: 'service.accepted',
      caseId: row.case_id,
      taskId: row.task_id,
      targetRef: `service:${row.id}`,
      payload: {
        serviceRequestId: row.id,
        providerRef: row.provider_ref,
        scheduledFor: ctx.input.scheduledFor,
        simulated: ctx.envelope.actor.type !== 'user',
      },
    });
  } else if (ctx.input.outcome === 'completed') {
    ctx.emitEvent({
      type: 'service.completed',
      caseId: row.case_id,
      taskId: row.task_id,
      targetRef: `service:${row.id}`,
      payload: { serviceRequestId: row.id, providerRef: row.provider_ref },
    });
  } else {
    ctx.emitEvent({
      type: 'service.failed',
      caseId: row.case_id,
      taskId: row.task_id,
      targetRef: `service:${row.id}`,
      status: 'failed',
      payload: { serviceRequestId: row.id, note: ctx.input.note },
    });
  }

  return { kind: 'ok', output: { serviceRequestId: row.id, status: nextStatus }, caseId: row.case_id };
};

export const recordEvidenceHandler: ToolHandler<'record_evidence'> = async (ctx) => {
  const sourceJson = ctx.tx.json(
    (ctx.envelope.actor.type === 'user'
      ? { type: 'human', userId: ctx.envelope.actor.userId }
      : { type: 'integration', provider: 'server' }) as unknown as postgres.JSONValue,
  );
  const inserted = await ctx.tx<{ id: string }[]>`
    insert into public.evidence (
      organization_id, case_id, task_id, kind, source, summary, storage_path, guest_visible
    )
    values (
      ${ctx.organizationId}::uuid,
      ${ctx.input.caseId}::uuid,
      ${ctx.input.taskId}::uuid,
      ${ctx.input.kind},
      ${sourceJson},
      ${ctx.input.summary},
      ${ctx.input.storagePath},
      ${ctx.input.guestVisible}
    )
    returning id
  `;
  const evidenceId = inserted[0]?.id;
  if (!evidenceId) {
    return { kind: 'failed', errorCode: 'evidence_insert_failed', message: 'Insert failed', retryable: true };
  }
  ctx.emitEvent({
    type: 'evidence.recorded',
    taskId: ctx.input.taskId,
    targetRef: `evidence:${evidenceId}`,
    payload: { evidenceId, kind: ctx.input.kind },
  });
  return { kind: 'ok', output: { evidenceId } };
};

export const lookupPaymentRecordsHandler: ToolHandler<'lookup_payment_records'> = async (ctx) => {
  const rows = await ctx.tx<
    {
      id: string;
      organization_id: string;
      reservation_id: string;
      kind: 'capture' | 'authorization' | 'refund';
      amount_minor: string;
      amount_currency: string;
      provider_ref: string;
      instrument_masked: string;
      status: 'succeeded' | 'pending' | 'voided' | 'failed';
      occurred_at: Date;
      simulation: PaymentRecord['simulation'];
    }[]
  >`
    select id, organization_id, reservation_id, kind, amount_minor::text, amount_currency,
           provider_ref, instrument_masked, status, occurred_at, simulation
    from public.payment_records
    where reservation_id = ${ctx.input.reservationId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
    order by occurred_at asc
  `;

  const records: PaymentRecord[] = rows.map((r) => ({
    id: r.id,
    organizationId: r.organization_id,
    reservationId: r.reservation_id,
    kind: r.kind,
    amount: { amountMinor: Number(r.amount_minor), currency: r.amount_currency },
    providerRef: r.provider_ref,
    instrumentMasked: r.instrument_masked,
    status: r.status,
    occurredAt: new Date(r.occurred_at).toISOString(),
    simulation: r.simulation,
  }));

  const analysis = analyzePaymentRecords(records);

  return {
    kind: 'ok',
    output: {
      records: analysis.records,
      duplicateCaptureDetected: analysis.duplicateCaptureDetected,
      pendingAuthorizations: analysis.pendingAuthorizations,
    },
  };
};

export const proposeCompensationHandler: ToolHandler<'propose_compensation'> = async (ctx) => {
  const actor = ctx.envelope.actor;
  if (actor.type !== 'agent') {
    return { kind: 'denied', reason: 'Only Compensation agent may propose compensation' };
  }

  const knowledge = await loadOrgKnowledge(ctx.tx, ctx.organizationId);
  const policy = knowledge.compensationPolicy;
  const rule = policy.rules.find((r) => r.id === ctx.input.ruleId);
  if (!rule) {
    return {
      kind: 'invalid',
      issues: [`Unknown compensation ruleId "${ctx.input.ruleId}" in policy ${policy.id} v${policy.version}`],
    };
  }

  const rows = await ctx.tx<
    {
      reservation_id: string;
      case_type: string | null;
      customer_user_id: string;
      channel_name: string;
      payment_state: string;
      total_price_minor: string;
      total_price_currency: string;
      arrival_date: string;
      departure_date: string;
    }[]
  >`
    select
      c.reservation_id,
      c.case_type,
      v.customer_user_id,
      r.channel_name,
      r.payment_state,
      r.total_price_minor::text,
      r.total_price_currency,
      r.arrival_date::text as arrival_date,
      r.departure_date::text as departure_date
    from public.cases c
    join public.conversations v on v.id = c.conversation_id and v.organization_id = c.organization_id
    join public.reservations r on r.id = c.reservation_id and r.organization_id = c.organization_id
    where c.id = ${ctx.input.caseId}::uuid
      and c.organization_id = ${ctx.organizationId}::uuid
    limit 1
  `;
  const meta = rows[0];
  if (!meta) {
    return { kind: 'denied', reason: 'Case not found in organization' };
  }

  const totalMinor = Number(meta.total_price_minor);
  const nights = Math.max(
    1,
    Math.round((Date.parse(meta.departure_date) - Date.parse(meta.arrival_date)) / 86_400_000),
  );
  const evalCaseType =
    meta.case_type && rule.caseTypes.includes(meta.case_type)
      ? meta.case_type
      : (rule.caseTypes[0] ?? meta.case_type ?? 'other');
  const assessment = evaluateCompensationPolicy({
    policy,
    caseType: evalCaseType,
    preferredRuleId: rule.id,
    accommodationMinor: totalMinor,
    nightlyRateMinor: Math.round(totalMinor / nights),
    currency: ctx.input.currency,
    channelName: meta.channel_name,
    paymentState: meta.payment_state,
  });

  const boundedMinor = Math.min(ctx.input.amountMinor, rule.maxAmountMinor);
  const status: 'proposed' | 'pending_approval' =
    assessment.requiresApproval || boundedMinor > policy.autoIssueMaxAmountMinor
      ? 'pending_approval'
      : 'proposed';
  const uniquenessKey = `${ctx.input.caseId}:${rule.id}`;
  const simJson = ctx.tx.json(policy.simulation as unknown as postgres.JSONValue);

  // Never mutate an already approved/issued/delivered compensation on uniqueness conflict
  const existing = await ctx.tx<{ id: string; status: string }[]>`
    select id, status
    from public.compensations
    where organization_id = ${ctx.organizationId}::uuid
      and uniqueness_key = ${uniquenessKey}
    for update
  `;
  if (existing[0]) {
    const existingStatus = existing[0].status;
    if (existingStatus === 'approved' || existingStatus === 'issued' || existingStatus === 'delivered') {
      return {
        kind: 'conflict',
        currentCaseVersion: ctx.lockedCase?.version ?? null,
        reason: `Compensation "${uniquenessKey}" is already ${existingStatus} and cannot be mutated`,
      };
    }
    return {
      kind: 'ok',
      output: {
        compensationId: existing[0].id,
        status: existingStatus === 'rejected' ? 'rejected' : existingStatus === 'pending_approval' ? 'pending_approval' : 'proposed',
        blockedReason: assessment.blockedReason,
      },
    };
  }

  const inserted = await ctx.tx<{ id: string; status: string }[]>`
    insert into public.compensations (
      organization_id, case_id, reservation_id, holder_user_id, kind,
      value_minor, value_currency, policy_id, policy_version, rule_id,
      status, uniqueness_key, proposed_by, blocked_reason, simulation
    )
    values (
      ${ctx.organizationId}::uuid,
      ${ctx.input.caseId}::uuid,
      ${meta.reservation_id}::uuid,
      ${meta.customer_user_id}::uuid,
      ${rule.kind},
      ${boundedMinor},
      ${ctx.input.currency},
      ${policy.id},
      ${policy.version},
      ${rule.id},
      ${status},
      ${uniquenessKey},
      ${actor.agentId},
      ${assessment.blockedReason},
      ${simJson}
    )
    returning id, status
  `;
  const compRow = inserted[0];
  if (!compRow) {
    return { kind: 'failed', errorCode: 'compensation_insert_failed', message: 'Insert failed', retryable: true };
  }

  await ctx.tx`
    update public.cases
    set commercial_status = ${status === 'pending_approval' ? 'pending_approval' : 'proposed'}
    where id = ${ctx.input.caseId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
  `;

  ctx.emitEvent({
    type: 'compensation.proposed',
    targetRef: `compensation:${compRow.id}`,
    status: status === 'pending_approval' ? 'pending' : 'ok',
    payload: {
      compensationId: compRow.id,
      ruleId: rule.id,
      policyId: policy.id,
      policyVersion: policy.version,
      amountMinor: boundedMinor,
      currency: ctx.input.currency,
      requiresApproval: status === 'pending_approval',
      blockedReason: assessment.blockedReason,
      simulated: true,
    },
  });

  return {
    kind: 'ok',
    output: {
      compensationId: compRow.id,
      status,
      blockedReason: assessment.blockedReason,
    },
  };
};

export const verifyResultHandler: ToolHandler<'verify_result'> = async (ctx) => {
  const actor = ctx.envelope.actor;
  if (actor.type !== 'agent' || actor.agentId !== 'verifier') {
    return { kind: 'denied', reason: 'Only Verifier agent may call verify_result' };
  }

  const passed = ctx.input.checklist.every((item) => item.passed);
  const failedItems = ctx.input.checklist.filter((item) => !item.passed).map((i) => i.item);
  const summary = passed
    ? `Verification passed for ${ctx.input.target.type} (${ctx.input.checklist.length} checks).`
    : `Verification failed for ${ctx.input.target.type}: ${failedItems.join('; ')}`.slice(0, 500);

  const sourceJson = ctx.tx.json({ type: 'verifier', runId: actor.runId } as unknown as postgres.JSONValue);
  const dataJson = ctx.tx.json({
    target: ctx.input.target,
    passed,
    checklist: ctx.input.checklist,
  } as unknown as postgres.JSONValue);

  const inserted = await ctx.tx<{ id: string }[]>`
    insert into public.evidence (
      organization_id, case_id, kind, source, summary, data, guest_visible
    )
    values (
      ${ctx.organizationId}::uuid,
      ${ctx.input.caseId}::uuid,
      'verification',
      ${sourceJson},
      ${summary},
      ${dataJson},
      false
    )
    returning id
  `;
  const evidenceId = inserted[0]?.id;
  if (!evidenceId) {
    return { kind: 'failed', errorCode: 'evidence_insert_failed', message: 'Insert failed', retryable: true };
  }

  ctx.emitEvent({
    type: passed ? 'verification.passed' : 'verification.failed',
    targetRef: `evidence:${evidenceId}`,
    status: passed ? 'ok' : 'blocked',
    payload: {
      evidenceId,
      target: ctx.input.target,
      passed,
      failedItems,
    },
  });

  return { kind: 'ok', output: { evidenceId, passed } };
};

export const requestReviewHandler: ToolHandler<'request_review'> = async (ctx) => {
  const actor = ctx.envelope.actor;
  if (actor.type !== 'agent') {
    return { kind: 'denied', reason: 'Only agents call request_review' };
  }

  // F-01: Refund approval proposals MUST carry exact binding fields upfront so the auditor can approve them cleanly.
  if (ctx.input.action === 'request_refund') {
    const paymentRecordId = ctx.input.params['paymentRecordId'];
    const amountMinor = ctx.input.params['amountMinor'];
    const currency = ctx.input.params['currency'];
    if (
      typeof paymentRecordId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(paymentRecordId) ||
      typeof amountMinor !== 'number' ||
      !Number.isInteger(amountMinor) ||
      amountMinor <= 0 ||
      typeof currency !== 'string' ||
      currency.trim().length === 0
    ) {
      return {
        kind: 'invalid',
        issues: ['Refund approval proposal is missing exact amountMinor, currency, or paymentRecordId'],
      };
    }
  }

  const proposalHash = createHash('sha256').update(canonicalJson(ctx.input.params)).digest('hex');

  const priorRows = await ctx.tx<{ max_ver: number | null }[]>`
    select max(proposal_version) as max_ver
    from public.approval_requests
    where case_id = ${ctx.input.caseId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
      and action = ${ctx.input.action}
  `;
  const proposalVersion = Number(priorRows[0]?.max_ver ?? 0) + 1;

  const knowledge = await loadOrgKnowledge(ctx.tx, ctx.organizationId);
  const paramsJson = ctx.tx.json(ctx.input.params as unknown as postgres.JSONValue);

  const verRows = await ctx.tx<{ data: { passed?: boolean; checklist?: { item: string; passed: boolean }[] } }[]>`
    select data
    from public.evidence
    where case_id = ${ctx.input.caseId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
      and kind = 'verification'
    order by recorded_at desc
    limit 1
  `;
  const verData = verRows[0]?.data;
  const verifierResultJson = verData
    ? ctx.tx.json({
        passed: Boolean(verData.passed),
        reasons: (verData.checklist ?? []).map((c) => `${c.passed ? 'OK' : 'FAIL'}: ${c.item}`),
      } as unknown as postgres.JSONValue)
    : null;

  const inserted = await ctx.tx<{ id: string }[]>`
    insert into public.approval_requests (
      organization_id, case_id, run_id, requested_by_agent, action,
      params, summary, proposal_hash, proposal_version,
      policy_id, policy_version, evidence_ids, verifier_result, status
    )
    values (
      ${ctx.organizationId}::uuid,
      ${ctx.input.caseId}::uuid,
      ${actor.runId}::uuid,
      ${actor.agentId},
      ${ctx.input.action},
      ${paramsJson},
      ${ctx.input.summary.slice(0, 500)},
      ${proposalHash},
      ${proposalVersion},
      ${knowledge.compensationPolicy.id},
      ${knowledge.compensationPolicy.version},
      ${ctx.input.evidenceIds}::uuid[],
      ${verifierResultJson},
      'pending'
    )
    returning id
  `;
  const approvalRequestId = inserted[0]?.id;
  if (!approvalRequestId) {
    return { kind: 'failed', errorCode: 'approval_insert_failed', message: 'Insert failed', retryable: true };
  }

  if (ctx.input.targetId) {
    await ctx.tx`
      update public.compensations
      set approval_request_id = ${approvalRequestId}::uuid,
          status = 'pending_approval'
      where id = ${ctx.input.targetId}::uuid
        and organization_id = ${ctx.organizationId}::uuid
        and status in ('proposed', 'pending_approval')
    `;
  }

  await ctx.tx`
    update public.cases
    set operational_status = case
          when operational_status in ('new', 'reviewing', 'in_progress') then 'awaiting_review'
          else operational_status
        end,
        commercial_status = case
          when ${ctx.input.action} in ('issue_coupon', 'request_refund') then 'pending_approval'
          else commercial_status
        end,
        waiting_reason = ${`Awaiting auditor review: ${ctx.input.action}`},
        waiting_on = 'auditor'
    where id = ${ctx.input.caseId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
  `;

  ctx.emitEvent({
    type: 'approval.requested',
    targetRef: `review:${approvalRequestId}`,
    status: 'pending',
    publicSummary: {
      key: 'guest.updates.approval_requested',
      params: { action: ctx.input.action },
    },
    payload: {
      approvalRequestId,
      action: ctx.input.action,
      proposalVersion,
      proposalHash,
      summary: ctx.input.summary,
    },
  });

  return { kind: 'ok', output: { approvalRequestId, proposalVersion, proposalHash } };
};

export const issueCouponHandler: ToolHandler<'issue_coupon'> = async (ctx) => {
  const rows = await ctx.tx<
    {
      id: string;
      case_id: string;
      reservation_id: string;
      value_minor: string;
      value_currency: string;
      policy_id: string;
      policy_version: number;
      rule_id: string;
      status: string;
      code: string | null;
      expires_at: Date | null;
      approval_request_id: string | null;
      channel_name: string;
      payment_state: string;
      total_price_minor: string;
    }[]
  >`
    select
      comp.id, comp.case_id, comp.reservation_id, comp.value_minor::text, comp.value_currency,
      comp.policy_id, comp.policy_version, comp.rule_id, comp.status, comp.code, comp.expires_at,
      comp.approval_request_id, r.channel_name, r.payment_state, r.total_price_minor::text
    from public.compensations comp
    join public.reservations r on r.id = comp.reservation_id and r.organization_id = comp.organization_id
    where comp.id = ${ctx.input.compensationId}::uuid
      and comp.organization_id = ${ctx.organizationId}::uuid
    for update
  `;
  const comp = rows[0];
  if (!comp) {
    return { kind: 'denied', reason: 'Compensation not found in organization' };
  }

  if (comp.status === 'issued' && comp.code && comp.expires_at) {
    return {
      kind: 'ok',
      output: {
        compensationId: comp.id,
        code: comp.code,
        expiresAt: new Date(comp.expires_at).toISOString(),
      },
      caseId: comp.case_id,
    };
  }

  const knowledge = await loadOrgKnowledge(ctx.tx, ctx.organizationId);
  const policy = knowledge.compensationPolicy;
  const amountMinor = Number(comp.value_minor);
  const totalMinor = Number(comp.total_price_minor);
  const isDirect = comp.channel_name.toLowerCase() === 'direct';
  const paymentEligible = comp.payment_state === 'paid' || comp.payment_state === 'partially_refunded';

  // Use policy-driven tier check (delegated to evaluateCompensationPolicy, no hardcoded % here)
  const policyCheck = evaluateCompensationPolicy({
    policy,
    caseType: policy.rules.find((r) => r.id === comp.rule_id)?.caseTypes[0] ?? 'other',
    preferredRuleId: comp.rule_id,
    accommodationMinor: totalMinor,
    nightlyRateMinor: totalMinor,
    currency: comp.value_currency,
    channelName: comp.channel_name,
    paymentState: comp.payment_state,
  });

  const auditorApproved = comp.status === 'approved';
  if (auditorApproved) {
    if (!comp.approval_request_id) {
      return {
        kind: 'conflict',
        currentCaseVersion: ctx.lockedCase?.version ?? null,
        reason: 'Approved compensation is missing its approval_request_id binding',
      };
    }
    const approvalRows = await ctx.tx<
      {
        id: string;
        status: string;
        action: string;
        params: Record<string, unknown>;
        proposal_hash: string;
        proposal_version: number;
      }[]
    >`
      select id, status, action, params, proposal_hash, proposal_version
      from public.approval_requests
      where id = ${comp.approval_request_id}::uuid
        and case_id = ${comp.case_id}::uuid
        and organization_id = ${ctx.organizationId}::uuid
      for update
    `;
    const approval = approvalRows[0];
    if (!approval || approval.status !== 'approved' || approval.action !== 'issue_coupon') {
      return {
        kind: 'conflict',
        currentCaseVersion: ctx.lockedCase?.version ?? null,
        reason: 'Compensation approval request is missing or not approved',
      };
    }
    const maxVerRows = await ctx.tx<{ max_ver: number | null }[]>`
      select max(proposal_version) as max_ver
      from public.approval_requests
      where case_id = ${comp.case_id}::uuid
        and organization_id = ${ctx.organizationId}::uuid
        and action = 'issue_coupon'
    `;
    if (Number(approval.proposal_version) < Number(maxVerRows[0]?.max_ver ?? approval.proposal_version)) {
      return {
        kind: 'conflict',
        currentCaseVersion: ctx.lockedCase?.version ?? null,
        reason: 'Compensation approval request was superseded by a newer proposal_version',
      };
    }
    const canonicalDigest = createHash('sha256').update(canonicalJson(approval.params ?? {})).digest('hex');
    const rawDigest = createHash('sha256').update(JSON.stringify(approval.params ?? {})).digest('hex');
    const storedHash = approval.proposal_hash.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(storedHash) || (storedHash !== canonicalDigest && storedHash !== rawDigest)) {
      return {
        kind: 'conflict',
        currentCaseVersion: ctx.lockedCase?.version ?? null,
        reason: 'Compensation approval proposal_hash does not match stored params',
      };
    }
    if (
      (typeof approval.params['amountMinor'] === 'number' && approval.params['amountMinor'] !== amountMinor) ||
      (typeof approval.params['currency'] === 'string' && approval.params['currency'] !== comp.value_currency) ||
      (typeof approval.params['compensationId'] === 'string' && approval.params['compensationId'] !== comp.id)
    ) {
      return {
        kind: 'conflict',
        currentCaseVersion: ctx.lockedCase?.version ?? null,
        reason: 'Compensation record does not match the approved proposal parameters',
      };
    }
  } else {
    if (!paymentEligible) {
      return { kind: 'denied', reason: `Cannot auto-issue coupon when paymentState is "${comp.payment_state}"` };
    }
    if (!isDirect) {
      return { kind: 'denied', reason: `Channel booking (${comp.channel_name}) cannot auto-issue coupon; requires auditor approval` };
    }
    if (!policyCheck.canAutoIssueCoupon || amountMinor > policy.autoIssueMaxAmountMinor) {
      return { kind: 'denied', reason: 'Compensation exceeds L1 auto-issue cap; auditor approval required' };
    }

    const verRows = await ctx.tx<{ id: string }[]>`
      select id
      from public.evidence
      where case_id = ${comp.case_id}::uuid
        and organization_id = ${ctx.organizationId}::uuid
        and kind = 'verification'
        and (data ->> 'passed') = 'true'
      limit 1
    `;
    if (verRows.length === 0) {
      return { kind: 'denied', reason: 'Verifier check must pass before issuing coupon' };
    }
  }

  const rule = policy.rules.find((r) => r.id === comp.rule_id);
  const validityDays = rule?.validityDays ?? 90;
  const code = generateSimulatedCouponCode();
  const expiresAt = new Date(Date.now() + validityDays * 86_400_000);

  await ctx.tx`
    update public.compensations
    set status = 'issued',
        code = ${code},
        expires_at = ${expiresAt.toISOString()}::timestamptz
    where id = ${comp.id}::uuid
      and organization_id = ${ctx.organizationId}::uuid
  `;

  await ctx.tx`
    update public.cases
    set commercial_status = 'executed'
    where id = ${comp.case_id}::uuid
      and organization_id = ${ctx.organizationId}::uuid
  `;

  ctx.emitEvent({
    type: 'compensation.issued',
    caseId: comp.case_id,
    targetRef: `compensation:${comp.id}`,
    publicSummary: {
      key: 'guest.updates.compensation_issued',
      params: { amount: (amountMinor / 100).toFixed(2), currency: comp.value_currency },
    },
    payload: {
      compensationId: comp.id,
      value: { amountMinor, currency: comp.value_currency },
      policyId: comp.policy_id,
      policyVersion: comp.policy_version,
      approvalRequestId: comp.approval_request_id,
    },
  });

  return {
    kind: 'ok',
    output: {
      compensationId: comp.id,
      code,
      expiresAt: expiresAt.toISOString(),
    },
    caseId: comp.case_id,
  };
};

/**
 * B3 fix: verifies exact approval binding (`status='approved'`, `proposal_hash`, `amountMinor`,
 * `currency`, `paymentRecordId`, latest `proposal_version`) before executing any refund.
 */
export const requestRefundHandler: ToolHandler<'request_refund'> = async (ctx) => {
  const currentCaseVersion = ctx.lockedCase?.version ?? null;
  const caseRows = await ctx.tx<{ reservation_id: string }[]>`
    select reservation_id
    from public.cases
    where id = ${ctx.input.caseId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
    limit 1
  `;
  const reservationId = caseRows[0]?.reservation_id;
  if (!reservationId) {
    return { kind: 'denied', reason: 'Case not found in organization' };
  }

  // Verify referenced payment record belongs to this reservation in this org and covers the refund.
  const payRows = await ctx.tx<{ amount_minor: string; amount_currency: string }[]>`
    select amount_minor::text, amount_currency
    from public.payment_records
    where id = ${ctx.input.paymentRecordId}::uuid
      and reservation_id = ${reservationId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
    limit 1
  `;
  const payRec = payRows[0];
  if (!payRec) {
    return { kind: 'denied', reason: 'Payment record not found on case reservation' };
  }
  if (
    payRec.amount_currency !== ctx.input.currency ||
    ctx.input.amountMinor > Number(payRec.amount_minor)
  ) {
    return {
      kind: 'invalid',
      issues: ['Refund amount/currency exceeds or disagrees with the payment record'],
    };
  }

  const uniquenessKey = `${ctx.input.caseId}:${ctx.input.paymentRecordId}`;
  const simJson = ctx.tx.json(SIMULATED_PAYMENT_MARKER as unknown as postgres.JSONValue);

  // Never mutate an already accepted/completed refund; reject if parameters diverge.
  const existingRows = await ctx.tx<
    {
      id: string;
      amount_minor: string;
      amount_currency: string;
      status: string;
      provider_refund_ref: string | null;
    }[]
  >`
    select id, amount_minor::text, amount_currency, status, provider_refund_ref
    from public.refund_requests
    where organization_id = ${ctx.organizationId}::uuid
      and uniqueness_key = ${uniquenessKey}
    for update
  `;
  const existingRefund = existingRows[0];
  if (
    existingRefund &&
    (existingRefund.status === 'requested' ||
      existingRefund.status === 'provider_accepted' ||
      existingRefund.status === 'completed')
  ) {
    if (
      Number(existingRefund.amount_minor) !== ctx.input.amountMinor ||
      existingRefund.amount_currency !== ctx.input.currency
    ) {
      return {
        kind: 'conflict',
        currentCaseVersion,
        reason: 'Refund already executed for this paymentRecordId with different amount or currency',
      };
    }
    return {
      kind: 'ok',
      output: {
        refundRequestId: existingRefund.id,
        status: existingRefund.status === 'requested' ? ('requested' as const) : ('provider_accepted' as const),
        providerRefundRef: existingRefund.provider_refund_ref,
      },
    };
  }

  // B3: inspect the LATEST proposal_version for (case, request_refund) so superseded approvals cannot be reused.
  const latestApprovals = await ctx.tx<
    {
      id: string;
      status: string;
      params: Record<string, unknown>;
      proposal_hash: string;
      proposal_version: number;
    }[]
  >`
    select id, status, params, proposal_hash, proposal_version
    from public.approval_requests
    where case_id = ${ctx.input.caseId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
      and action = 'request_refund'
    order by proposal_version desc, created_at desc
    limit 1
    for update
  `;
  const latestApproval = latestApprovals[0] ?? null;

  if (!latestApproval || latestApproval.status === 'pending') {
    if (existingRefund) {
      return {
        kind: 'ok',
        output: {
          refundRequestId: existingRefund.id,
          status: 'pending_approval' as const,
          providerRefundRef: null,
        },
      };
    }
    const inserted = await ctx.tx<{ id: string }[]>`
      insert into public.refund_requests (
        organization_id, case_id, reservation_id, payment_record_id,
        amount_minor, amount_currency, status, uniqueness_key, simulation
      )
      values (
        ${ctx.organizationId}::uuid,
        ${ctx.input.caseId}::uuid,
        ${reservationId}::uuid,
        ${ctx.input.paymentRecordId}::uuid,
        ${ctx.input.amountMinor},
        ${ctx.input.currency},
        'pending_approval',
        ${uniquenessKey},
        ${simJson}
      )
      on conflict (organization_id, uniqueness_key) do nothing
      returning id
    `;
    const refundRequestId = inserted[0]?.id;
    if (!refundRequestId) {
      return { kind: 'conflict', currentCaseVersion, reason: 'Concurrent refund proposal conflict' };
    }
    return {
      kind: 'ok',
      output: {
        refundRequestId,
        status: 'pending_approval' as const,
        providerRefundRef: null,
      },
    };
  }

  if (latestApproval.status !== 'approved') {
    return {
      kind: 'conflict',
      currentCaseVersion,
      reason: `Latest refund proposal (v${latestApproval.proposal_version}) is "${latestApproval.status}", not approved`,
    };
  }

  // B3 integrity check: verify stored proposal_hash AND exact approved amountMinor, currency, paymentRecordId.
  const canonicalDigest = createHash('sha256')
    .update(canonicalJson(latestApproval.params ?? {}))
    .digest('hex');
  const rawDigest = createHash('sha256')
    .update(JSON.stringify(latestApproval.params ?? {}))
    .digest('hex');
  const storedHash = latestApproval.proposal_hash.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(storedHash) || (storedHash !== canonicalDigest && storedHash !== rawDigest)) {
    return {
      kind: 'conflict',
      currentCaseVersion,
      reason: 'Approved proposal hash integrity mismatch; refusing to execute refund',
    };
  }

  const approvedAmount = latestApproval.params['amountMinor'];
  const approvedCurrency = latestApproval.params['currency'];
  const approvedPaymentRecordId = latestApproval.params['paymentRecordId'];
  if (
    approvedAmount !== ctx.input.amountMinor ||
    approvedCurrency !== ctx.input.currency ||
    approvedPaymentRecordId !== ctx.input.paymentRecordId
  ) {
    return {
      kind: 'conflict',
      currentCaseVersion,
      reason: `Refund request (${ctx.input.paymentRecordId}, ${ctx.input.amountMinor} ${ctx.input.currency}) does not match approved proposal v${latestApproval.proposal_version}`,
    };
  }

  // Prevent reusing one approval across a second refund row.
  const consumedRows = await ctx.tx<{ id: string }[]>`
    select id
    from public.refund_requests
    where organization_id = ${ctx.organizationId}::uuid
      and approval_request_id = ${latestApproval.id}::uuid
      and uniqueness_key <> ${uniquenessKey}
    limit 1
  `;
  if (consumedRows.length > 0) {
    return {
      kind: 'conflict',
      currentCaseVersion,
      reason: 'Approved refund proposal has already been consumed by another refund',
    };
  }

  let refundRequestId: string;
  let providerRefundRef: string;
  if (existingRefund) {
    if (
      Number(existingRefund.amount_minor) !== ctx.input.amountMinor ||
      existingRefund.amount_currency !== ctx.input.currency
    ) {
      return {
        kind: 'conflict',
        currentCaseVersion,
        reason: 'Pending refund row disagrees with approved proposal parameters',
      };
    }
    refundRequestId = existingRefund.id;
    providerRefundRef = `sim_ref_${refundRequestId.replace(/-/g, '').slice(0, 10)}`;
    await ctx.tx`
      update public.refund_requests
      set status = 'provider_accepted',
          approval_request_id = ${latestApproval.id}::uuid,
          provider_refund_ref = ${providerRefundRef}
      where id = ${refundRequestId}::uuid
        and organization_id = ${ctx.organizationId}::uuid
    `;
  } else {
    providerRefundRef = `sim_ref_${ctx.input.caseId.replace(/-/g, '').slice(0, 10)}`;
    const inserted = await ctx.tx<{ id: string }[]>`
      insert into public.refund_requests (
        organization_id, case_id, reservation_id, payment_record_id,
        amount_minor, amount_currency, status, approval_request_id,
        provider_refund_ref, uniqueness_key, simulation
      )
      values (
        ${ctx.organizationId}::uuid,
        ${ctx.input.caseId}::uuid,
        ${reservationId}::uuid,
        ${ctx.input.paymentRecordId}::uuid,
        ${ctx.input.amountMinor},
        ${ctx.input.currency},
        'provider_accepted',
        ${latestApproval.id}::uuid,
        ${providerRefundRef},
        ${uniquenessKey},
        ${simJson}
      )
      on conflict (organization_id, uniqueness_key) do nothing
      returning id
    `;
    const id = inserted[0]?.id;
    if (!id) {
      return { kind: 'conflict', currentCaseVersion, reason: 'Concurrent refund creation conflict' };
    }
    refundRequestId = id;
  }

  ctx.emitEvent({
    type: 'refund.requested',
    targetRef: `refund:${refundRequestId}`,
    publicSummary: {
      key: 'guest.updates.refund_requested',
      params: { amount: (ctx.input.amountMinor / 100).toFixed(2), currency: ctx.input.currency },
    },
    payload: {
      refundRequestId,
      amount: { amountMinor: ctx.input.amountMinor, currency: ctx.input.currency },
      providerRefundRef,
      simulated: true as const,
    },
  });
  ctx.emitEvent({
    type: 'refund.accepted',
    targetRef: `refund:${refundRequestId}`,
    payload: {
      refundRequestId,
      amount: { amountMinor: ctx.input.amountMinor, currency: ctx.input.currency },
      providerRefundRef,
      simulated: true as const,
    },
  });

  return {
    kind: 'ok',
    output: {
      refundRequestId,
      status: 'provider_accepted' as const,
      providerRefundRef,
    },
  };
};

export const escalateToHumanHandler: ToolHandler<'escalate_to_human'> = async (ctx) => {
  const actor = ctx.envelope.actor;
  const createdByAgent = actor.type === 'agent' ? actor.agentId : null;
  const createdByUser = actor.type === 'user' ? actor.userId : null;
  const decisionCardJson = ctx.input.decisionCard
    ? ctx.tx.json(ctx.input.decisionCard as unknown as postgres.JSONValue)
    : null;

  const inserted = await ctx.tx<{ id: string }[]>`
    insert into public.human_tasks (
      organization_id, case_id, reason, queue, created_by_agent, created_by_user_id, decision_card
    )
    values (
      ${ctx.organizationId}::uuid,
      ${ctx.input.caseId}::uuid,
      ${ctx.input.reason.slice(0, 500)},
      ${ctx.input.queue},
      ${createdByAgent},
      ${createdByUser}::uuid,
      ${decisionCardJson}
    )
    returning id
  `;
  const humanTaskId = inserted[0]?.id;
  if (!humanTaskId) {
    return { kind: 'failed', errorCode: 'human_task_insert_failed', message: 'Insert failed', retryable: true };
  }

  const queueStaffRows = await ctx.tx<{ external_ref: string; name: string }[]>`
    select external_ref, name
    from public.staff_members
    where organization_id = ${ctx.organizationId}::uuid
      and external_ref = ${ctx.input.queue}
    limit 1
  `.catch(() => [] as { external_ref: string; name: string }[]);
  const queueStaffMap = new Map(queueStaffRows.map((r) => [r.external_ref, r.name]));
  const waitingOnLabel =
    formatHumanRefLabel(ctx.input.queue, queueStaffMap, 'queue') ?? ctx.input.queue;

  await ctx.tx`
    update public.cases
    set operational_status = 'waiting_human',
        waiting_reason = ${ctx.input.reason.slice(0, 300)},
        waiting_on = ${waitingOnLabel.slice(0, 120)}
    where id = ${ctx.input.caseId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
  `;

  ctx.emitEvent({
    type: 'human.escalated',
    targetRef: `case:${ctx.input.caseId}`,
    status: 'waiting',
    publicSummary: {
      key: 'guest.updates.escalated_to_team',
      params: {},
    },
    payload: {
      humanTaskId,
      queue: ctx.input.queue,
      reason: ctx.input.reason,
      ...(ctx.input.decisionCard ? { decisionCard: ctx.input.decisionCard } : {}),
    },
  });

  ctx.enqueueOutbox({
    caseId: ctx.input.caseId,
    destination: 'staff_notification',
    dedupeKey: `human-task:${humanTaskId}`,
    payload: {
      humanTaskId,
      caseId: ctx.input.caseId,
      queue: ctx.input.queue,
      reason: ctx.input.reason,
    },
  });

  return { kind: 'ok', output: { humanTaskId } };
};

export const publishCustomerUpdateHandler: ToolHandler<'publish_customer_update'> = async (ctx) => {
  const actor = ctx.envelope.actor;
  if (actor.type !== 'agent' || actor.agentId !== 'concierge') {
    return { kind: 'denied', reason: 'Only Concierge may publish messages to the guest' };
  }

  // 1. Per-case takeover guard (AC16) + F-03 unconditional life-safety override:
  //    - Life-safety emergency guidance (112 / evacuation / immediate danger) MUST ALWAYS publish
  //      regardless of human takeover so a guest reporting gas/fire/CO/violence is NEVER left in silence.
  //    - Non-safety agent publications check THIS case's `control_mode` (so taking over one case does
  //      not lock out a brand-new unrelated case opened later on the same conversation).
  const caseControlRows = await ctx.tx<
    { control_mode: string; priority: string; triage_reason: string | null }[]
  >`
    select
      c.control_mode,
      c.priority,
      (select td.reason from public.triage_decisions td
       where td.case_id = c.id and td.organization_id = c.organization_id
       order by td.decided_at desc limit 1) as triage_reason
    from public.cases c
    where c.id = ${ctx.input.caseId}::uuid
      and c.organization_id = ${ctx.organizationId}::uuid
    limit 1
  `;
  const caseCtrl = caseControlRows[0];

  const isSafetyGuidanceBody =
    detectSafetyOrVulnerabilityOverride({ text: ctx.input.body }).isImmediateDanger ||
    /\b(?:112|911|999)\b[\s\S]{0,160}\b(?:evacuate|leave\s+the\s+(?:building|apartment)|verlassen\s+sie|sal\s+de|salga\s+de|esca\s+dal|quittez|emergency|notfall|emergencia|emergenza|urgence)\b/iu.test(
      ctx.input.body,
    ) ||
    /\b(?:evacuate|leave\s+the\s+(?:building|apartment)|verlassen\s+sie|sal\s+de|salga\s+de|esca\s+dal|quittez)\b[\s\S]{0,160}\b(?:112|911|999|emergency|notfall|emergencia|emergenza|urgence)\b/iu.test(
      ctx.input.body,
    );

  let isSafetyEmergencyCase =
    isSafetyGuidanceBody || /\bsafety\s+override\b/i.test(caseCtrl?.triage_reason ?? '');
  if (!isSafetyEmergencyCase && caseCtrl?.priority === 'urgent') {
    const guestMsgs = await ctx.tx<{ body: string }[]>`
      select body from public.messages
      where case_id = ${ctx.input.caseId}::uuid
        and organization_id = ${ctx.organizationId}::uuid
        and author_type = 'guest'
      order by seq desc
      limit 3
    `;
    if (
      guestMsgs.some(
        (m) =>
          detectSafetyOrVulnerabilityOverride({ text: m.body }).isImmediateDanger ||
          detectSafetyHazardText(m.body),
      )
    ) {
      isSafetyEmergencyCase = true;
    }
  }

  if (!isSafetyEmergencyCase) {
    if (caseCtrl) {
      if (caseCtrl.control_mode === 'human') {
        return {
          kind: 'conflict',
          currentCaseVersion: ctx.lockedCase?.version ?? null,
          reason: 'Case is currently under human takeover; agent publication dropped.',
        };
      }
    } else {
      const ctrlRows = await ctx.tx<{ mode: string; control_version: number }[]>`
        select mode, control_version
        from public.conversation_controls
        where conversation_id = ${ctx.input.conversationId}::uuid
          and organization_id = ${ctx.organizationId}::uuid
        limit 1
      `;
      const ctrl = ctrlRows[0];
      if (ctrl && ctrl.mode === 'human') {
        return {
          kind: 'conflict',
          currentCaseVersion: ctx.lockedCase?.version ?? null,
          reason: 'Conversation is currently under human takeover; agent publication dropped.',
        };
      }
    }
  }

  // 2. Validate knowledgeRefs against stale/conflicting, internal-audience, or off-topic KB entries (AC35, I2, D-03)
  if (ctx.input.knowledgeRefs && ctx.input.knowledgeRefs.length > 0) {
    const knowledge = await loadOrgKnowledge(ctx.tx, ctx.organizationId);
    const caseTopicRows = await ctx.tx<
      { category: string | null; subcategory: string | null; guest_text: string | null }[]
    >`
      select
        c.category,
        c.subcategory,
        coalesce(
          (select gi.summary ->> 'freeText' from public.guest_intakes gi
           where gi.id = c.intake_id and gi.organization_id = c.organization_id limit 1),
          (select m.body from public.messages m
           where m.case_id = c.id and m.organization_id = c.organization_id and m.author_type = 'guest'
           order by m.seq asc limit 1)
        ) as guest_text
      from public.cases c
      where c.id = ${ctx.input.caseId}::uuid
        and c.organization_id = ${ctx.organizationId}::uuid
      limit 1
    `;
    const topicRow = caseTopicRows[0];
    const unsafeRefs: string[] = [];
    for (const ref of ctx.input.knowledgeRefs) {
      const entry = knowledge.kbEntries.find((e) => e.id === ref || e.sourceRef === ref);
      if (!entry) continue;
      if (entry.reliability === 'stale' || entry.reliability === 'conflicting') {
        unsafeRefs.push(`${entry.id}(${entry.reliability})`);
      } else if (!isGuestSafeKbEntry(entry)) {
        unsafeRefs.push(`${entry.id}(internal_audience)`);
      } else if (
        topicRow &&
        !isKbEntryTopicallyRelevantToCase(entry, {
          category: topicRow.category,
          subcategory: topicRow.subcategory,
          guestText: topicRow.guest_text,
        })
      ) {
        unsafeRefs.push(`${entry.id}(off_topic)`);
      }
    }
    if (unsafeRefs.length > 0) {
      return {
        kind: 'invalid',
        issues: [`Blocked unsafe/internal/off-topic KB entries in guest reply (AC35/D-03): ${unsafeRefs.join(', ')}`],
      };
    }
  }

  // 3. Verify all factRefs point to real persisted rows in this organization
  for (const ref of ctx.input.factRefs) {
    let exists = false;
    if (ref.type === 'case') {
      const r = await ctx.tx<{ ok: number }[]>`
        select 1 as ok from public.cases where id = ${ref.id}::uuid and organization_id = ${ctx.organizationId}::uuid
      `;
      exists = r.length > 0;
    } else if (ref.type === 'triage') {
      const r = await ctx.tx<{ ok: number }[]>`
        select 1 as ok from public.triage_decisions where id = ${ref.id}::uuid and organization_id = ${ctx.organizationId}::uuid
      `;
      exists = r.length > 0;
    } else if (ref.type === 'service_request') {
      const r = await ctx.tx<{ ok: number }[]>`
        select 1 as ok from public.service_requests where id = ${ref.id}::uuid and organization_id = ${ctx.organizationId}::uuid
      `;
      exists = r.length > 0;
    } else if (ref.type === 'compensation') {
      const r = await ctx.tx<{ ok: number }[]>`
        select 1 as ok from public.compensations where id = ${ref.id}::uuid and organization_id = ${ctx.organizationId}::uuid
      `;
      exists = r.length > 0;
    } else if (ref.type === 'refund_request') {
      const r = await ctx.tx<{ ok: number }[]>`
        select 1 as ok from public.refund_requests where id = ${ref.id}::uuid and organization_id = ${ctx.organizationId}::uuid
      `;
      exists = r.length > 0;
    } else if (ref.type === 'evidence') {
      const r = await ctx.tx<{ ok: number }[]>`
        select 1 as ok from public.evidence where id = ${ref.id}::uuid and organization_id = ${ctx.organizationId}::uuid
      `;
      exists = r.length > 0;
    } else if (ref.type === 'followup_timer') {
      const r = await ctx.tx<{ ok: number }[]>`
        select 1 as ok from public.followup_timers where id = ${ref.id}::uuid and organization_id = ${ctx.organizationId}::uuid
      `;
      exists = r.length > 0;
    } else if (ref.type === 'human_task') {
      const r = await ctx.tx<{ ok: number }[]>`
        select 1 as ok from public.human_tasks where id = ${ref.id}::uuid and organization_id = ${ctx.organizationId}::uuid
      `;
      exists = r.length > 0;
    } else if (ref.type === 'signal') {
      const r = await ctx.tx<{ ok: number }[]>`
        select 1 as ok from public.signals where id = ${ref.id}::uuid and organization_id = ${ctx.organizationId}::uuid
      `;
      exists = r.length > 0;
    } else {
      exists = true;
    }
    if (!exists) {
      return { kind: 'invalid', issues: [`factRef ${ref.type}:${ref.id} does not exist in organization`] };
    }
  }

  // 4. Unified pre-publish code gate: guardOutgoingGuestMessage (EU AI Act Art. 50, banned phrases,
  //    multilingual claim honesty EN/DE/ES/IT/FR, privacy, stale KB) + legacy claim regexes (I2)
  //    D-05: Deduplicate overlapping safety instructions/alerts on emergency messages (zero latency).
  const redactedBody = normalizeGuestNoteInterpolation(redactSensitiveText(ctx.input.body));
  const safeBody = isSafetyEmergencyCase ? deduplicateSafetyMessage(redactedBody) : redactedBody;
  let orgKnowledge: Awaited<ReturnType<typeof loadOrgKnowledge>> | null = null;
  try {
    orgKnowledge = await loadOrgKnowledge(ctx.tx, ctx.organizationId);
  } catch {
    orgKnowledge = null;
  }

  const [acceptedSrvRows, completedRefRows, issuedCompRows, approvedCompRows, priorConvAgentRows] =
    await Promise.all([
      ctx.tx<{ ok: number }[]>`
        select 1 as ok from public.service_requests
        where case_id = ${ctx.input.caseId}::uuid
          and organization_id = ${ctx.organizationId}::uuid
          and status in ('accepted', 'scheduled', 'completed')
        limit 1
      `,
      ctx.tx<{ ok: number }[]>`
        select 1 as ok from public.refund_requests
        where case_id = ${ctx.input.caseId}::uuid
          and organization_id = ${ctx.organizationId}::uuid
          and status in ('provider_accepted', 'completed')
        limit 1
      `,
      ctx.tx<{ value_minor: string }[]>`
        select value_minor from public.compensations
        where case_id = ${ctx.input.caseId}::uuid
          and organization_id = ${ctx.organizationId}::uuid
          and status in ('issued', 'delivered')
        limit 1
      `,
      ctx.tx<{ value_minor: string }[]>`
        select value_minor from public.compensations
        where case_id = ${ctx.input.caseId}::uuid
          and organization_id = ${ctx.organizationId}::uuid
          and status in ('approved', 'issued', 'delivered')
        order by created_at desc
        limit 1
      `,
      ctx.tx<{ ok: number }[]>`
        select 1 as ok from public.messages
        where case_id = ${ctx.input.caseId}::uuid
          and organization_id = ${ctx.organizationId}::uuid
          and author_type = 'agent'
          and visibility = 'public'
        limit 1
      `,
    ]);

  const hasAcceptedService = acceptedSrvRows.length > 0;
  const hasConfirmedRefund = completedRefRows.length > 0;
  const hasIssuedCoupon = issuedCompRows.length > 0;
  const approvedAmountMinor = approvedCompRows[0] ? Number(approvedCompRows[0].value_minor) : null;
  const isFirstAgentInCase = priorConvAgentRows.length === 0;

  const unifiedGuard = guardOutgoingGuestMessage({
    text: safeBody,
    language: ctx.input.language,
    // Enforce EU AI Act Art. 50 AI disclosure ONCE per case (on the first public agent message of this case)
    isFirstReply: ctx.input.purpose === 'first_reply' && isFirstAgentInCase,
    serviceStandards: orgKnowledge?.serviceStandards ?? null,
    kbEntries: orgKnowledge?.kbEntries ?? [],
    knowledgeRefs: ctx.input.knowledgeRefs,
    hasAcceptedService,
    hasConfirmedRefund,
    hasIssuedCoupon,
    approvedAmountMinor,
  });
  if (!unifiedGuard.allowed) {
    return {
      kind: 'invalid',
      issues: unifiedGuard.reasons,
    };
  }

  for (const rule of MULTILINGUAL_CLAIM_GUARDS) {
    if (!rule.pattern.test(safeBody)) continue;
    if (rule.check === 'service' && !hasAcceptedService) {
      return {
        kind: 'invalid',
        issues: ['Blocked unconfirmed technician/service claim without recorded service.accepted'],
      };
    }
    if (rule.check === 'refund' && !hasConfirmedRefund) {
      return {
        kind: 'invalid',
        issues: ['Blocked unconfirmed refund-paid claim without completed refund record'],
      };
    }
    if (rule.check === 'coupon' && !hasIssuedCoupon) {
      return {
        kind: 'invalid',
        issues: ['Blocked unissued coupon code mention without persisted compensation.issued'],
      };
    }
  }

  // 5. Persist public message
  const inserted = await ctx.tx<{ id: string; created_at: Date }[]>`
    insert into public.messages (
      organization_id, conversation_id, case_id, author_type, agent_id,
      channel, visibility, body, delivery_status, origin, seq
    )
    values (
      ${ctx.organizationId}::uuid,
      ${ctx.input.conversationId}::uuid,
      ${ctx.input.caseId}::uuid,
      'agent',
      'concierge',
      'chat',
      'public',
      ${safeBody},
      'sent',
      ${ctx.input.purpose === 'first_reply' ? 'template' : 'model'},
      0
    )
    returning id, created_at
  `;
  const msg = inserted[0];
  if (!msg) {
    return { kind: 'failed', errorCode: 'message_insert_failed', message: 'Insert failed', retryable: true };
  }

  ctx.emitEvent({
    type: 'message.sent',
    conversationId: ctx.input.conversationId,
    targetRef: `case:${ctx.input.caseId}`,
    payload: { messageId: msg.id, channel: 'chat', visibility: 'public' },
  });

  // 6. v2 SLA clock: stamp `cases.first_reply_at` and emit `case.first_reply_sent` on first reply (I3)
  if (ctx.input.purpose === 'first_reply') {
    const caseTimingRows = await ctx.tx<
      {
        created_at: Date;
        sla_started_at: Date | null;
        first_reply_at: Date | null;
        triage_mode: 'autonomous' | 'auditor_approval' | 'human_escalation' | null;
      }[]
    >`
      select created_at, sla_started_at, first_reply_at, triage_mode
      from public.cases
      where id = ${ctx.input.caseId}::uuid
        and organization_id = ${ctx.organizationId}::uuid
      limit 1
    `;
    const ct = caseTimingRows[0];
    if (ct && !ct.first_reply_at) {
      await ctx.tx`
        update public.cases
        set first_reply_at = now(),
            sla_started_at = coalesce(sla_started_at, created_at),
            first_reply_deadline_at = coalesce(first_reply_deadline_at, coalesce(sla_started_at, created_at) + interval '60 seconds'),
            handling_deadline_at = coalesce(handling_deadline_at, coalesce(sla_started_at, created_at) + interval '300 seconds')
        where id = ${ctx.input.caseId}::uuid
          and organization_id = ${ctx.organizationId}::uuid
      `;
      const t0 = new Date(ct.sla_started_at ?? ct.created_at).getTime();
      const latencyMs = Math.max(0, Math.round(new Date(msg.created_at).getTime() - t0));
      const triageRef = ctx.input.factRefs.find((r) => r.type === 'triage')?.id ?? null;

      ctx.emitEvent({
        type: 'case.first_reply_sent',
        conversationId: ctx.input.conversationId,
        targetRef: `case:${ctx.input.caseId}`,
        publicSummary: {
          key: 'guest.updates.first_reply_sent',
          params: {},
        },
        payload: {
          messageId: msg.id,
          triageId: triageRef,
          mode: ct.triage_mode ?? 'human_escalation',
          kind: 'template',
          language: ctx.input.language,
          latencyMs,
          withinDeadline: latencyMs <= FIRST_REPLY_DEADLINE_MS,
        },
      });
    }
  }

  return { kind: 'ok', output: { messageId: msg.id, deliveryStatus: 'sent' } };
};

export const resolveCaseHandler: ToolHandler<'resolve_case'> = async (ctx) => {
  const evRows = await ctx.tx<{ id: string }[]>`
    select id
    from public.evidence
    where case_id = ${ctx.input.caseId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
      and id = any(${ctx.input.evidenceIds}::uuid[])
  `;
  if (evRows.length < ctx.input.evidenceIds.length) {
    return { kind: 'invalid', issues: ['All evidenceIds must exist for this case before resolving'] };
  }

  const msgRows = await ctx.tx<{ id: string }[]>`
    select m.id
    from public.messages m
    join public.cases c on c.conversation_id = m.conversation_id and c.organization_id = m.organization_id
    where m.id = ${ctx.input.guestInformedMessageId}::uuid
      and c.id = ${ctx.input.caseId}::uuid
      and c.organization_id = ${ctx.organizationId}::uuid
      and m.visibility = 'public'
    limit 1
  `;
  if (msgRows.length === 0) {
    return { kind: 'invalid', issues: ['guestInformedMessageId must reference a public message in this case'] };
  }

  await ctx.tx`
    update public.cases
    set operational_status = 'resolved',
        control_mode = 'agents',
        waiting_reason = null,
        waiting_on = null,
        resolved_at = now()
    where id = ${ctx.input.caseId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
  `;

  // Release conversation human lease when no other open case on the conversation remains in human control (W1-B2).
  await ctx.tx`
    update public.conversation_controls cc
    set mode = 'agents',
        owner_user_id = null,
        lease_expires_at = null,
        control_version = cc.control_version + 1
    where cc.organization_id = ${ctx.organizationId}::uuid
      and cc.mode = 'human'
      and cc.conversation_id = (
        select c.conversation_id
        from public.cases c
        where c.id = ${ctx.input.caseId}::uuid
          and c.organization_id = ${ctx.organizationId}::uuid
      )
      and not exists (
        select 1
        from public.cases c2
        where c2.conversation_id = cc.conversation_id
          and c2.organization_id = cc.organization_id
          and c2.id <> ${ctx.input.caseId}::uuid
          and c2.operational_status <> 'resolved'
          and c2.control_mode = 'human'
      )
  `;

  ctx.emitEvent({
    type: 'case.resolved',
    targetRef: `case:${ctx.input.caseId}`,
    publicSummary: { key: 'guest.updates.case_resolved', params: {} },
    payload: {
      evidenceIds: ctx.input.evidenceIds,
      guestInformedMessageId: ctx.input.guestInformedMessageId,
    },
  });

  return { kind: 'ok', output: { status: 'resolved' as const } };
};

// ---------- v2 Tools (I3 + Stays + Follow-up Timers) ----------

export const setFollowupTimerHandler: ToolHandler<'set_followup_timer'> = async (ctx) => {
  const actor = ctx.envelope.actor;
  const createdByAgent = actor.type === 'agent' ? actor.agentId : null;
  const ownerJson = ctx.tx.json(ctx.input.owner as unknown as postgres.JSONValue);

  const inserted = await ctx.tx<{ id: string; due_at: Date }[]>`
    insert into public.followup_timers (
      organization_id, case_id, kind, due_at, owner, note, created_by_agent
    )
    values (
      ${ctx.organizationId}::uuid,
      ${ctx.input.caseId}::uuid,
      ${ctx.input.kind},
      ${ctx.input.dueAt}::timestamptz,
      ${ownerJson},
      ${ctx.input.note.slice(0, 500)},
      ${createdByAgent}
    )
    returning id, due_at
  `;
  const row = inserted[0];
  if (!row) {
    return { kind: 'failed', errorCode: 'followup_timer_failed', message: 'Insert failed', retryable: true };
  }
  const dueAtIso = new Date(row.due_at).toISOString();

  ctx.emitEvent({
    type: 'followup.scheduled',
    targetRef: `case:${ctx.input.caseId}`,
    publicSummary: {
      key: 'guest.updates.next_update_scheduled',
      params: { nextUpdateBy: dueAtIso },
    },
    payload: {
      timerId: row.id,
      kind: ctx.input.kind,
      dueAt: dueAtIso,
      owner: ctx.input.owner,
    },
  });

  return { kind: 'ok', output: { timerId: row.id, dueAt: dueAtIso } };
};

export const markCaseHandledHandler: ToolHandler<'mark_case_handled'> = async (ctx) => {
  const caseRows = await ctx.tx<
    { created_at: Date; sla_started_at: Date | null; conversation_id: string; operational_status?: string }[]
  >`
    select created_at, sla_started_at, conversation_id, operational_status
    from public.cases
    where id = ${ctx.input.caseId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
    limit 1
  `;
  const caseRow = caseRows[0];
  if (!caseRow) {
    return { kind: 'denied', reason: 'Case not found in organization' };
  }

  let followUp: {
    timerId: string;
    kind: 'guest_update' | 'promise' | 'provider_check' | 'decision_reminder';
    dueAt: string;
    owner: { type: 'agent'; agentId: 'triage' | 'concierge' | 'operations' | 'stays' | 'compensation' | 'verifier' | 'sentinel' } | { type: 'queue'; queue: string } | { type: 'user'; userId: string };
  } | null = null;

  if (ctx.input.followUpTimerId) {
    const tRows = await ctx.tx<{ id: string; kind: string; due_at: Date; owner: unknown }[]>`
      select id, kind, due_at, owner
      from public.followup_timers
      where id = ${ctx.input.followUpTimerId}::uuid
        and organization_id = ${ctx.organizationId}::uuid
      limit 1
    `;
    const tr = tRows[0];
    if (tr) {
      followUp = {
        timerId: tr.id,
        kind: tr.kind as 'guest_update' | 'promise' | 'provider_check' | 'decision_reminder',
        dueAt: new Date(tr.due_at).toISOString(),
        owner: tr.owner as typeof followUp extends null ? never : NonNullable<typeof followUp>['owner'],
      };
    }
  }

  const t0 = new Date(caseRow.sla_started_at ?? caseRow.created_at).getTime();
  const latencyMs = Math.max(0, Math.round(Date.now() - t0));

  const eventPayload = CaseHandledPayload.parse({
    handlingClass: ctx.input.handlingClass,
    latencyMs,
    withinDeadline: latencyMs <= HANDLING_DEADLINE_MS,
    pending: ctx.input.pending,
    followUp,
    humanTaskId: ctx.input.humanTaskId,
    verificationEvidenceId: ctx.input.verificationEvidenceId,
    guestInformedMessageId: ctx.input.guestInformedMessageId,
  });

  // D-07: Keep operational_status strictly consistent with handling_class:
  // - A_closed => operational_status = 'resolved' (never "Class A · Closed" while still in_progress!)
  // - C_needs_person => at least 'waiting_human' if still triaging/in_progress
  // - B_handled_fix_pending => at least 'waiting_provider' if still triaging/in_progress
  const currentOpStatus = caseRow.operational_status ?? 'in_progress';
  if (ctx.input.handlingClass === 'A_closed') {
    await ctx.tx`
      update public.cases
      set handled_at = coalesce(handled_at, now()),
          handling_class = ${ctx.input.handlingClass},
          operational_status = 'resolved',
          resolved_at = coalesce(resolved_at, now()),
          waiting_reason = null,
          waiting_on = null,
          sla_started_at = coalesce(sla_started_at, created_at),
          handling_deadline_at = coalesce(handling_deadline_at, coalesce(sla_started_at, created_at) + interval '300 seconds')
      where id = ${ctx.input.caseId}::uuid
        and organization_id = ${ctx.organizationId}::uuid
    `;
  } else if (
    ctx.input.handlingClass === 'C_needs_person' &&
    (currentOpStatus === 'triaging' || currentOpStatus === 'in_progress')
  ) {
    await ctx.tx`
      update public.cases
      set handled_at = coalesce(handled_at, now()),
          handling_class = ${ctx.input.handlingClass},
          operational_status = 'waiting_human',
          sla_started_at = coalesce(sla_started_at, created_at),
          handling_deadline_at = coalesce(handling_deadline_at, coalesce(sla_started_at, created_at) + interval '300 seconds')
      where id = ${ctx.input.caseId}::uuid
        and organization_id = ${ctx.organizationId}::uuid
    `;
  } else if (
    ctx.input.handlingClass === 'B_handled_fix_pending' &&
    (currentOpStatus === 'triaging' || currentOpStatus === 'in_progress')
  ) {
    await ctx.tx`
      update public.cases
      set handled_at = coalesce(handled_at, now()),
          handling_class = ${ctx.input.handlingClass},
          operational_status = 'waiting_provider',
          sla_started_at = coalesce(sla_started_at, created_at),
          handling_deadline_at = coalesce(handling_deadline_at, coalesce(sla_started_at, created_at) + interval '300 seconds')
      where id = ${ctx.input.caseId}::uuid
        and organization_id = ${ctx.organizationId}::uuid
    `;
  } else {
    await ctx.tx`
      update public.cases
      set handled_at = coalesce(handled_at, now()),
          handling_class = ${ctx.input.handlingClass},
          sla_started_at = coalesce(sla_started_at, created_at),
          handling_deadline_at = coalesce(handling_deadline_at, coalesce(sla_started_at, created_at) + interval '300 seconds')
      where id = ${ctx.input.caseId}::uuid
        and organization_id = ${ctx.organizationId}::uuid
    `;
  }

  ctx.emitEvent({
    type: 'case.handled',
    conversationId: caseRow.conversation_id,
    targetRef: `case:${ctx.input.caseId}`,
    publicSummary: {
      key: `guest.updates.handled_${ctx.input.handlingClass}`,
      params: followUp ? { nextUpdateBy: followUp.dueAt } : {},
    },
    payload: eventPayload as unknown as Record<string, unknown>,
  });

  return { kind: 'ok', output: { handled: true as const, event: eventPayload } };
};

export const sendTemplateReplyHandler: ToolHandler<'send_template_reply'> = async (ctx) => {
  const ctrlRows = await ctx.tx<{ mode: string }[]>`
    select mode
    from public.conversation_controls
    where conversation_id = ${ctx.input.conversationId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
    limit 1
  `;
  if (ctrlRows[0]?.mode === 'human') {
    return {
      kind: 'conflict',
      currentCaseVersion: ctx.lockedCase?.version ?? null,
      reason: 'Human holds conversation control; template reply dropped',
    };
  }

  const caseRows = await ctx.tx<
    {
      reference: string;
      category: string | null;
      subcategory: string | null;
      case_type: string | null;
      triage_mode: 'autonomous' | 'auditor_approval' | 'human_escalation' | null;
      created_at: Date;
      sla_started_at: Date | null;
      first_reply_at: Date | null;
      guest_first_name: string | null;
    }[]
  >`
    select
      c.reference, c.category, c.subcategory, c.case_type, c.triage_mode, c.created_at, c.sla_started_at, c.first_reply_at,
      coalesce(r.guest ->> 'firstName', split_part(coalesce(r.guest ->> 'fullName', 'Guest'), ' ', 1)) as guest_first_name
    from public.cases c
    join public.reservations r on r.id = c.reservation_id and r.organization_id = c.organization_id
    where c.id = ${ctx.input.caseId}::uuid
      and c.organization_id = ${ctx.organizationId}::uuid
    limit 1
  `;
  const row = caseRows[0];
  if (!row) {
    return { kind: 'denied', reason: 'Case not found in organization' };
  }

  // Unified pre-publish guard inputs (EU AI Act Art. 50 + honesty + privacy)
  let tplOrgKnowledge: Awaited<ReturnType<typeof loadOrgKnowledge>> | null = null;
  try {
    tplOrgKnowledge = await loadOrgKnowledge(ctx.tx, ctx.organizationId);
  } catch {
    tplOrgKnowledge = null;
  }

  // AG-B1: the 45 s / 60 s template must still carry line-1 life-safety instructions when the guest
  // reported an immediate danger (gas/fire/CO/sparks/flooding, medical, violence).
  const guestRows = await ctx.tx<{ body: string }[]>`
    select body
    from public.messages
    where case_id = ${ctx.input.caseId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
      and author_type = 'guest'
    order by seq desc
    limit 10
  `;
  const latestGuestText = guestRows[0]?.body ?? '';
  const guestText = guestRows.map((r) => r.body).join('\n');
  const effectiveTemplateLang = detectGuestLanguage(latestGuestText || guestText, ctx.input.language);
  const safety = detectSafetyOrVulnerabilityOverride({ text: guestText });
  const isSafetyEmergency = safety.isImmediateDanger || detectSafetyHazardText(guestText);

  const priorTplAgentRows = await ctx.tx<{ ok: number }[]>`
    select 1 as ok
    from public.messages
    where case_id = ${ctx.input.caseId}::uuid
      and organization_id = ${ctx.organizationId}::uuid
      and author_type = 'agent'
      and visibility = 'public'
    limit 1
  `;
  const alreadyDisclosedInCase = priorTplAgentRows.length > 0;

  const tzRows = await ctx.tx<{ timezone: string | null; country: string | null }[]>`
    select pn.timezone, pn.country
    from public.cases c
    join public.reservations r on r.id = c.reservation_id and r.organization_id = c.organization_id
    join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
    left join public.property_nodes pn on pn.organization_id = u.organization_id and pn.pms_id = u.parent_pms_id
    where c.id = ${ctx.input.caseId}::uuid
      and c.organization_id = ${ctx.organizationId}::uuid
    limit 1
  `;

  // AG-B3: localized, data-driven template with AI assistant disclosure ONCE per case and concrete guest issue summary.
  const effectiveDecision = row.triage_mode ?? 'human_escalation';
  const composed = composeFirstReply({
    language: effectiveTemplateLang,
    decision: effectiveDecision,
    templateKind:
      ctx.input.kind === 'failsafe' || ctx.input.kind === 'handling_missed'
        ? ctx.input.kind
        : undefined,
    caseReference: row.reference,
    caseType: row.case_type,
    category: row.category,
    subcategory: row.subcategory,
    isSafetyEmergency,
    safetyTriggerId: isSafetyEmergency ? (safety.triggerId ?? 'SO-FIRE-GAS-CO') : null,
    guestFirstName: row.guest_first_name || 'Guest',
    guestText: latestGuestText || guestText,
    catalogSummaryPhrases: tplOrgKnowledge?.catalogSummaryPhrases ?? null,
    ownerTeamLabel: resolveHumanTeamLabel(effectiveDecision, effectiveTemplateLang),
    templates: tplOrgKnowledge?.firstReplyTemplates ?? null,
    serviceStandards: tplOrgKnowledge?.serviceStandards ?? null,
    timezone: tzRows[0]?.timezone ?? null,
    country: tzRows[0]?.country ?? null,
    emergencyNumbersByCountry: tplOrgKnowledge?.emergencyNumbersByCountry ?? null,
    alreadyDisclosedInConversation: alreadyDisclosedInCase,
  });
  const rawRendered = normalizeGuestNoteInterpolation(redactSensitiveText(composed.body));
  const rendered = isSafetyEmergency ? deduplicateSafetyMessage(rawRendered) : rawRendered;

  const tplGuard = guardOutgoingGuestMessage({
    text: rendered,
    language: effectiveTemplateLang,
    isFirstReply:
      (ctx.input.kind === 'first_reply' || ctx.input.kind === 'failsafe') &&
      !row.first_reply_at &&
      !alreadyDisclosedInCase,
    serviceStandards: tplOrgKnowledge?.serviceStandards ?? null,
    kbEntries: tplOrgKnowledge?.kbEntries ?? [],
    hasAcceptedService: false,
    hasConfirmedRefund: false,
    hasIssuedCoupon: false,
  });
  if (!tplGuard.allowed) {
    return { kind: 'invalid', issues: tplGuard.reasons };
  }

  const inserted = await ctx.tx<{ id: string; created_at: Date }[]>`
    insert into public.messages (
      organization_id, conversation_id, case_id, author_type, agent_id,
      channel, visibility, body, delivery_status, origin, seq
    )
    values (
      ${ctx.organizationId}::uuid,
      ${ctx.input.conversationId}::uuid,
      ${ctx.input.caseId}::uuid,
      'agent',
      'concierge',
      'chat',
      'public',
      ${rendered},
      'sent',
      'template',
      0
    )
    returning id, created_at
  `;
  const msg = inserted[0];
  if (!msg) {
    return { kind: 'failed', errorCode: 'message_insert_failed', message: 'Insert failed', retryable: true };
  }

  ctx.emitEvent({
    type: 'message.sent',
    conversationId: ctx.input.conversationId,
    targetRef: `case:${ctx.input.caseId}`,
    payload: { messageId: msg.id, channel: 'chat', visibility: 'public' },
  });

  if ((ctx.input.kind === 'first_reply' || ctx.input.kind === 'failsafe') && !row.first_reply_at) {
    await ctx.tx`
      update public.cases
      set first_reply_at = now(),
          sla_started_at = coalesce(sla_started_at, created_at)
      where id = ${ctx.input.caseId}::uuid
        and organization_id = ${ctx.organizationId}::uuid
    `;
    const t0 = new Date(row.sla_started_at ?? row.created_at).getTime();
    const latencyMs = Math.max(0, Math.round(new Date(msg.created_at).getTime() - t0));

    ctx.emitEvent({
      type: 'case.first_reply_sent',
      conversationId: ctx.input.conversationId,
      targetRef: `case:${ctx.input.caseId}`,
      payload: {
        messageId: msg.id,
        triageId: null,
        mode: row.triage_mode ?? 'human_escalation',
        kind: ctx.input.kind === 'failsafe' ? 'failsafe_template' : 'template',
        language: ctx.input.language,
        latencyMs,
        withinDeadline: latencyMs <= FIRST_REPLY_DEADLINE_MS,
      },
    });
  }

  return { kind: 'ok', output: { messageId: msg.id, deliveryStatus: 'sent' } };
};

export const checkAvailabilityHandler: ToolHandler<'check_availability'> = async (ctx) => {
  const rsvRows = await ctx.tx<
    {
      unit_id: string;
      parent_pms_id: string | null;
      city: string | null;
      guests: number;
    }[]
  >`
    select
      r.unit_id,
      u.parent_pms_id,
      pn.city,
      coalesce((r.guest -> 'composition' ->> 'numberOfGuests')::int, 1) as guests
    from public.reservations r
    join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
    left join public.property_nodes pn on pn.organization_id = u.organization_id and pn.pms_id = u.parent_pms_id
    where r.id = ${ctx.input.reservationId}::uuid
      and r.organization_id = ${ctx.organizationId}::uuid
    limit 1
  `;
  const rsv = rsvRows[0];
  if (!rsv) {
    return { kind: 'denied', reason: 'Reservation not found in organization' };
  }

  const minGuests = ctx.input.guests ?? rsv.guests;
  const rows = await ctx.tx<
    {
      external_ref: string;
      name: string;
      unit_type: string | null;
      max_occupancy: number;
      max_pets_allowed: number | null;
      parent_pms_id: string | null;
      city: string | null;
      same_unit: boolean;
    }[]
  >`
    select
      u.external_ref, u.name, u.unit_type, u.max_occupancy, u.max_pets_allowed,
      u.parent_pms_id, pn.city, (u.id = ${rsv.unit_id}::uuid) as same_unit
    from public.units u
    left join public.property_nodes pn on pn.organization_id = u.organization_id and pn.pms_id = u.parent_pms_id
    where u.organization_id = ${ctx.organizationId}::uuid
      and u.max_occupancy >= ${minGuests}
      and (${ctx.input.scope} = 'extension' or u.id <> ${rsv.unit_id}::uuid)
      and (${rsv.city}::text is null or pn.city = ${rsv.city}::text or pn.name = ${rsv.city}::text)
      and not exists (
        select 1 from public.reservations other
        where other.organization_id = u.organization_id
          and other.unit_id = u.id
          and other.id <> ${ctx.input.reservationId}::uuid
          and other.lifecycle_state in ('confirmed', 'during_stay', 'pre_checkin')
          and other.arrival_date < ${ctx.input.until}::date
          and other.departure_date > ${ctx.input.from}::date
      )
    order by (u.id = ${rsv.unit_id}::uuid) desc, (u.parent_pms_id = ${rsv.parent_pms_id}) desc, u.name asc
    limit ${ctx.input.limit}
  `;

  return {
    kind: 'ok',
    output: {
      options: rows.map((u) => ({
        unitExternalRef: u.external_ref,
        unitName: u.name,
        rank: u.same_unit
          ? ('same_unit' as const)
          : u.parent_pms_id && u.parent_pms_id === rsv.parent_pms_id
            ? ('same_building' as const)
            : ('same_city' as const),
        maxOccupancy: u.max_occupancy,
        freeFrom: ctx.input.from,
        freeUntil: ctx.input.until,
        coversRequest: true,
        blockedByReservationRef: null,
        petsAllowed: u.max_pets_allowed === null ? null : u.max_pets_allowed > 0,
      })),
      asOf: new Date().toISOString(),
    },
  };
};

export const lookupRelatedCasesHandler: ToolHandler<'lookup_related_cases'> = async (ctx) => {
  const rows = await ctx.tx<
    {
      id: string;
      reference: string;
      case_type: string | null;
      operational_status: string;
      updated_at: Date;
      reservation_id: string;
      unit_ref: string;
    }[]
  >`
    select c.id, c.reference, c.case_type, c.operational_status, c.updated_at,
           c.reservation_id, u.external_ref as unit_ref
    from public.cases c
    join public.reservations r on r.id = c.reservation_id and r.organization_id = c.organization_id
    join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
    where c.organization_id = ${ctx.organizationId}::uuid
      and (${!ctx.input.onlyOpen}::boolean or c.operational_status <> 'resolved')
      and (
        (${ctx.input.reservationId}::uuid is not null and c.reservation_id = ${ctx.input.reservationId}::uuid)
        or (${ctx.input.unitExternalRef}::text is not null and u.external_ref = ${ctx.input.unitExternalRef}::text)
      )
    order by c.updated_at desc
    limit 10
  `;

  return {
    kind: 'ok',
    output: {
      cases: rows.map((r) => ({
        caseId: r.id,
        reference: r.reference,
        caseType: r.case_type,
        operationalStatus: r.operational_status,
        relation:
          ctx.input.reservationId && r.reservation_id === ctx.input.reservationId
            ? ('same_reservation' as const)
            : ('same_unit' as const),
        updatedAt: new Date(r.updated_at).toISOString(),
      })),
    },
  };
};

/**
 * Registers resolution-engine tool handlers onto `ToolRegistry`.
 * Preserves any handlers already registered by `audit` (WP-B7) or `guest` (WP-B4).
 */
export function registerResolutionToolHandlers(registry: ToolRegistry): void {
  const registerIfMissing = <T extends Parameters<ToolRegistry['register']>[0]>(
    tool: T,
    handler: ToolHandler<T>,
  ) => {
    if (!registry.get(tool)) {
      registry.register(tool, handler);
    }
  };

  registerIfMissing('get_case_context', getCaseContextHandler);
  registerIfMissing('search_knowledge', searchKnowledgeHandler);
  registerIfMissing('delegate_task', delegateTaskHandler);
  registerIfMissing('request_service', requestServiceHandler);
  registerIfMissing('record_service_acceptance', recordServiceAcceptanceHandler);
  registerIfMissing('record_evidence', recordEvidenceHandler);
  registerIfMissing('lookup_payment_records', lookupPaymentRecordsHandler);
  registerIfMissing('propose_compensation', proposeCompensationHandler);
  registerIfMissing('verify_result', verifyResultHandler);
  registerIfMissing('request_review', requestReviewHandler);
  registerIfMissing('issue_coupon', issueCouponHandler);
  registerIfMissing('request_refund', requestRefundHandler);
  registerIfMissing('escalate_to_human', escalateToHumanHandler);
  registerIfMissing('publish_customer_update', publishCustomerUpdateHandler);
  registerIfMissing('resolve_case', resolveCaseHandler);
  // v2 tools
  registerIfMissing('set_followup_timer', setFollowupTimerHandler);
  registerIfMissing('mark_case_handled', markCaseHandledHandler);
  registerIfMissing('send_template_reply', sendTemplateReplyHandler);
  registerIfMissing('check_availability', checkAvailabilityHandler);
  registerIfMissing('lookup_related_cases', lookupRelatedCasesHandler);
}
