/**
 * Server-side deadline schedulers (AC29 60s triage failsafe + 5-min handling SLA watchdog).
 *
 * Persisted in Postgres (`triage_jobs.deadline_at`, `cases.created_at`) so deadlines fire
 * reliably even if the API process crashed or restarted mid-case.
 * Escalation queues, first-reply templates, and EU AI Act Art. 50 disclosures are loaded strictly
 * from the organization's knowledge documents (zero hardcoded staff IDs or demo facts).
 */
import {
  HANDLING_DEADLINE_MS,
  TRIAGE_DEADLINE_MS,
  type FirstReplyTemplates,
  type ServiceStandards,
  type TriageTrigger,
} from '@arbio/contracts';
import { detectGuestLanguage } from '../agents/service-standards.js';
import type { DatabaseSql } from '../db.js';
import type { Logger } from '../logger.js';
import {
  FALLBACK_HUMAN_QUEUE_REF,
  resolveDefaultQueueRef,
} from '../providers/routing-resolver.js';
import type { ToolExecutor } from '../tools/types.js';
import { loadOrgKnowledge, type CatalogSummaryPhraseMap } from './context-loader.js';
import { persistTriageDecisionAtomic } from './engine.js';
import { composeFirstReply, resolveHumanTeamLabel } from './first-reply.js';

export interface ExpiredTriageJobRow {
  id: string;
  organization_id: string;
  case_id: string;
  trigger: TriageTrigger;
  started_at: Date;
  deadline_at: Date;
  conversation_id: string;
  reference: string;
  priority: 'urgent' | 'high' | 'medium' | 'low';
  guest_language: string;
  guest_first_name: string;
  organization_name?: string | null;
}

export interface FailsafeSweepResult {
  escalatedCaseIds: string[];
  slaBreachedCaseIds: string[];
}

async function resolveOrgFailsafeConfig(
  sql: DatabaseSql,
  organizationId: string,
): Promise<{
  defaultQueue: string;
  templates: FirstReplyTemplates | null;
  serviceStandards: ServiceStandards | null;
  catalogSummaryPhrases: CatalogSummaryPhraseMap | null;
}> {
  try {
    const knowledge = await loadOrgKnowledge(sql, organizationId);
    return {
      defaultQueue: resolveDefaultQueueRef(knowledge.routing),
      templates: knowledge.firstReplyTemplates,
      serviceStandards: knowledge.serviceStandards ?? null,
      catalogSummaryPhrases: knowledge.catalogSummaryPhrases ?? null,
    };
  } catch {
    return {
      defaultQueue: FALLBACK_HUMAN_QUEUE_REF,
      templates: null,
      serviceStandards: null,
      catalogSummaryPhrases: null,
    };
  }
}

/**
 * Scans `public.triage_jobs` for expired undecided rows (`decided_at is null and deadline_at <= now()`).
 * Forces `human_escalation` (`decidedBy = 'timeout_failsafe'`), creates a human task in the
 * organization's configured default escalation queue, and posts an honest failsafe reply with
 * mandatory EU AI Act Art. 50 disclosure and concrete next-update time.
 */
export async function sweepExpiredTriageJobs(params: {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  logger: Logger;
  now?: Date;
}): Promise<string[]> {
  const now = params.now ?? new Date();
  const expired = await params.sql<ExpiredTriageJobRow[]>`
    select
      tj.id,
      tj.organization_id,
      tj.case_id,
      tj.trigger,
      tj.started_at,
      tj.deadline_at,
      c.conversation_id,
      c.reference,
      c.priority,
      coalesce(v.language, 'en') as guest_language,
      coalesce(r.guest ->> 'firstName', split_part(coalesce(r.guest ->> 'fullName', 'Guest'), ' ', 1)) as guest_first_name,
      o.name as organization_name
    from public.triage_jobs tj
    join public.cases c on c.id = tj.case_id and c.organization_id = tj.organization_id
    join public.conversations v on v.id = c.conversation_id and v.organization_id = c.organization_id
    join public.reservations r on r.id = c.reservation_id and r.organization_id = c.organization_id
    left join public.organizations o on o.id = tj.organization_id
    where tj.decided_at is null
      and tj.deadline_at <= ${now.toISOString()}::timestamptz
    order by tj.deadline_at asc
    limit 50
  `;

  const escalatedCaseIds: string[] = [];

  for (const job of expired) {
    const startedAt = new Date(job.started_at);
    const latencyMs = Math.max(TRIAGE_DEADLINE_MS, Math.round(now.getTime() - startedAt.getTime()));

    const persisted = await persistTriageDecisionAtomic(params.sql, {
      organizationId: job.organization_id,
      caseId: job.case_id,
      conversationId: job.conversation_id,
      trigger: job.trigger,
      decision: 'human_escalation',
      reason: '60s triage deadline expired without decision; server failsafe escalated to human team.',
      caseType: null,
      matchedRuleIds: [],
      confidence: 0,
      decidedBy: 'timeout_failsafe',
      decisionPath: 'timeout_failsafe',
      startedAt,
      decidedAt: now,
      latencyMs,
      deadlineMissed: true,
      playbookId: 'human_handoff_generic',
      playbookVersion: 1,
      priority: job.priority,
      language: job.guest_language.slice(0, 2),
    });

    if (persisted.replayed) continue;

    escalatedCaseIds.push(job.case_id);
    params.logger.warn('triage.failsafe_triggered', {
      caseId: job.case_id,
      organizationId: job.organization_id,
      latencyMs,
    });

    const { defaultQueue, templates, serviceStandards, catalogSummaryPhrases } =
      await resolveOrgFailsafeConfig(params.sql, job.organization_id);

    const runRows = await params.sql<{ id: string }[]>`
      insert into public.agent_runs (
        organization_id, case_id, agent_id, status, model, summary, started_at
      )
      values (
        ${job.organization_id}::uuid,
        ${job.case_id}::uuid,
        'concierge',
        'running',
        'triage-failsafe',
        '60s triage timeout failsafe escalation',
        now()
      )
      returning id
    `;
    const runId = runRows[0]?.id;
    if (!runId) continue;

    let currentVersion = persisted.caseVersion;

    const escRes = await params.toolExecutor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: `triage-failsafe-escalate:${job.case_id}`,
      organizationId: job.organization_id,
      caseId: job.case_id,
      expectedCaseVersion: currentVersion,
      actor: { type: 'agent', agentId: 'concierge', runId },
      input: {
        caseId: job.case_id,
        reason: 'Triage 60s deadline expired (timeout_failsafe); immediate human takeover required.',
        queue: defaultQueue,
      },
    });
    if (escRes.status === 'ok' && escRes.caseVersion !== null) {
      currentVersion = escRes.caseVersion;
    }

    // Do not send a duplicate ack if this case already received a public agent reply (e.g. 45 s template)
    const existingCaseReplies = await params.sql<{ id: string }[]>`
      select id from public.messages
      where case_id = ${job.case_id}::uuid
        and organization_id = ${job.organization_id}::uuid
        and author_type = 'agent'
        and visibility = 'public'
      limit 1
    `;
    if (existingCaseReplies.length === 0) {
      const tzRows = await params.sql<{ timezone: string | null; country: string | null; guest_text: string | null }[]>`
        select
          coalesce(u.timezone, pn.timezone, o.default_timezone) as timezone,
          coalesce(u.country, pn.country, o.default_country) as country,
          coalesce(
            (select gi.summary ->> 'freeText' from public.guest_intakes gi
             where gi.id = c.intake_id and gi.organization_id = c.organization_id limit 1),
            (select m.body from public.messages m
             where m.case_id = c.id and m.organization_id = c.organization_id and m.author_type = 'guest'
             order by m.seq asc limit 1)
          ) as guest_text
        from public.cases c
        join public.reservations r on r.id = c.reservation_id and r.organization_id = c.organization_id
        join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
        left join public.property_nodes pn on pn.organization_id = u.organization_id and pn.pms_id = u.parent_pms_id
        left join public.organizations o on o.id = c.organization_id
        where c.id = ${job.case_id}::uuid and c.organization_id = ${job.organization_id}::uuid
        limit 1
      `;
      const guestText = tzRows[0]?.guest_text ?? null;
      const effectiveLang = detectGuestLanguage(guestText, job.guest_language);
      const composed = composeFirstReply({
        language: effectiveLang,
        decision: 'human_escalation',
        templateKind: 'failsafe',
        caseReference: job.reference,
        caseType: null,
        isSafetyEmergency: false,
        guestFirstName: job.guest_first_name || 'Guest',
        guestText,
        catalogSummaryPhrases,
        ownerTeamLabel: resolveHumanTeamLabel('human_escalation', effectiveLang, defaultQueue),
        organizationName: job.organization_name,
        templates,
        serviceStandards,
        timezone: tzRows[0]?.timezone ?? null,
        country: tzRows[0]?.country ?? null,
        alreadyDisclosedInConversation: false,
        now,
      });

      const pubRes = await params.toolExecutor.executeTool({
        tool: 'publish_customer_update',
        idempotencyKey: `first-reply:${job.case_id}`,
        organizationId: job.organization_id,
        caseId: job.case_id,
        expectedCaseVersion: currentVersion,
        actor: { type: 'agent', agentId: 'concierge', runId },
        input: {
          caseId: job.case_id,
          conversationId: job.conversation_id,
          body: composed.body,
          language: composed.language,
          purpose: 'first_reply',
          factRefs: [
            { type: 'triage', id: persisted.decision.id },
            { type: 'case', id: job.case_id },
          ],
        },
      });
      if (pubRes.status === 'ok' && pubRes.caseVersion !== null) {
        currentVersion = pubRes.caseVersion;
      }

      await params.toolExecutor.executeTool({
        tool: 'set_followup_timer',
        idempotencyKey: `first-reply-followup:${job.case_id}`,
        organizationId: job.organization_id,
        caseId: job.case_id,
        expectedCaseVersion: currentVersion,
        actor: { type: 'agent', agentId: 'concierge', runId },
        input: {
          caseId: job.case_id,
          kind: 'guest_update',
          dueAt: composed.nextUpdateDueAt,
          owner: { type: 'queue', queue: defaultQueue },
          note: `Promised failsafe follow-up update by ${composed.nextUpdateBy}`,
        },
      });
    }

    await params.sql`
      update public.agent_runs
      set status = 'succeeded', finished_at = now()
      where id = ${runId}::uuid and organization_id = ${job.organization_id}::uuid
    `;
  }

  return escalatedCaseIds;
}

/**
 * Server-side 5-minute handling deadline watchdog (AC30).
 * Finds open cases past `HANDLING_DEADLINE_MS` (300 s) that are still in `new` / `reviewing` / `in_progress`
 * with no human escalation or handled marker yet, and escalates them to the organization's default queue.
 */
export async function sweepHandlingSlaBreaches(params: {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  logger: Logger;
  now?: Date;
  deadlineMs?: number;
}): Promise<string[]> {
  const now = params.now ?? new Date();
  const deadlineMs = params.deadlineMs ?? HANDLING_DEADLINE_MS;
  const cutoff = new Date(now.getTime() - deadlineMs);

  const overdue = await params.sql<
    {
      id: string;
      organization_id: string;
      conversation_id: string;
      reference: string;
      version: number;
    }[]
  >`
    select c.id, c.organization_id, c.conversation_id, c.reference, c.version
    from public.cases c
    where c.operational_status in ('new', 'reviewing', 'in_progress')
      and c.created_at <= ${cutoff.toISOString()}::timestamptz
      and not exists (
        select 1 from public.human_tasks ht
        where ht.case_id = c.id
          and ht.organization_id = c.organization_id
          and ht.status in ('open', 'assigned')
      )
      and not exists (
        select 1 from public.approval_requests ar
        where ar.case_id = c.id
          and ar.organization_id = c.organization_id
          and ar.status = 'pending'
      )
      and not exists (
        select 1 from public.action_events ev
        where ev.case_id = c.id
          and ev.organization_id = c.organization_id
          and ev.type in ('case.handled', 'case.status_changed')
          and (ev.type = 'case.handled' or (ev.payload ->> 'handled') = 'true')
      )
    order by c.created_at asc
    limit 50
  `;

  const breachedIds: string[] = [];

  for (const row of overdue) {
    const { defaultQueue } = await resolveOrgFailsafeConfig(params.sql, row.organization_id);

    const runRows = await params.sql<{ id: string }[]>`
      insert into public.agent_runs (
        organization_id, case_id, agent_id, status, model, summary, started_at
      )
      values (
        ${row.organization_id}::uuid,
        ${row.id}::uuid,
        'concierge',
        'running',
        'sla-watchdog',
        '5-minute handling deadline escalation',
        now()
      )
      returning id
    `;
    const runId = runRows[0]?.id;
    if (!runId) continue;

    const escRes = await params.toolExecutor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: `sla-5m-breach:${row.id}`,
      organizationId: row.organization_id,
      caseId: row.id,
      expectedCaseVersion: Number(row.version),
      actor: { type: 'agent', agentId: 'concierge', runId },
      input: {
        caseId: row.id,
        reason: '5-minute handling SLA reached before autonomous completion; escalated to human queue.',
        queue: defaultQueue,
      },
    });

    await params.sql`
      update public.agent_runs
      set status = ${escRes.status === 'ok' ? 'succeeded' : 'failed'}, finished_at = now()
      where id = ${runId}::uuid and organization_id = ${row.organization_id}::uuid
    `;

    if (escRes.status === 'ok') {
      breachedIds.push(row.id);
      params.logger.warn('sla.5m_breach_escalated', {
        caseId: row.id,
        reference: row.reference,
      });
    }
  }

  return breachedIds;
}

export interface DeadlineScheduler {
  start(): void;
  stop(): void;
  runOnce(): Promise<FailsafeSweepResult>;
}

/**
 * Periodic server-side scheduler for 60s triage failsafe + 5-min handling SLA watchdog.
 */
export function createDeadlineScheduler(params: {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  logger: Logger;
  intervalMs?: number;
}): DeadlineScheduler {
  const intervalMs = params.intervalMs ?? 5_000;
  let timer: NodeJS.Timeout | null = null;
  let running = false;

  async function runOnce(): Promise<FailsafeSweepResult> {
    if (running) return { escalatedCaseIds: [], slaBreachedCaseIds: [] };
    running = true;
    try {
      const [escalatedCaseIds, slaBreachedCaseIds] = await Promise.all([
        sweepExpiredTriageJobs({
          sql: params.sql,
          toolExecutor: params.toolExecutor,
          logger: params.logger,
        }),
        sweepHandlingSlaBreaches({
          sql: params.sql,
          toolExecutor: params.toolExecutor,
          logger: params.logger,
        }),
      ]);
      return { escalatedCaseIds, slaBreachedCaseIds };
    } finally {
      running = false;
    }
  }

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => {
        void runOnce().catch((err) => {
          params.logger.error('scheduler.sweep_failed', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }, intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    runOnce,
  };
}
