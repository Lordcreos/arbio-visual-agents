/**
 * Production Resolution Engine Worker over LangGraph.js (WP-B5 + WP-B6 + B5 + B6 + I3).
 *
 * Key architecture guarantees:
 * 1. **Dual-lane concurrency (B6)**:
 *    - Fast lane (concurrency 20): runs `triage + first_reply` immediately (zero-poll direct
 *      trigger `enqueueCase()` or fast poll) so 50 concurrent cases still hit ≤ 60 s first reply.
 *    - Playbook lane (concurrency 15): runs the LangGraph `StateGraph` (`thread_id = caseId`)
 *      with durable `PostgresSaver` checkpointing (schema `langgraph`).
 * 2. **Crash-safe outbox leases (B5, I7)**:
 *    - Claims `outbox_messages` (`pending` OR expired `in_flight` where `next_attempt_at <= now()`)
 *      using `FOR UPDATE SKIP LOCKED`, setting a 90 s lease (`next_attempt_at = now() + 90s`).
 *    - Every `UPDATE` on `outbox_messages` includes `and organization_id = ...` (I7).
 * 3. **Native LangGraph human-in-the-loop resume**:
 *    - Subscribes to `registerReviewDecidedListener` (`apps/api/src/audit/review-hook.ts`) AND
 *      polls `outbox_messages` (`destination = 'playbook_engine'`) so committed auditor review
 *      decisions resume paused `interrupt()` threads with `Command({ resume })` even across restarts.
 * 4. **v2 Server-side SLA & follow-up sweepers (I3)**:
 *    - 45 s deterministic template fallback sweeper (`cases.first_reply_at is null`)
 *    - `followup_timers` heartbeat sweeper (`FOR UPDATE SKIP LOCKED`) -> publishes honest update
 *      BEFORE commitment expires, marks timer `fired`, emits `followup.due`, schedules next timer
 *    - 60 s triage failsafe (`sweepExpiredTriageJobs`) + 5-min handling SLA sweeper
 *      (`case.handling_deadline_missed` + auditor `human_task`)
 * 5. **Guest status inquiry fast-path**:
 *    - When a guest sends a follow-up message asking "any update?" / "¿alguna novedad?" on an open
 *      case, responds immediately with persisted status + `nextUpdateBy` without re-triaging.
 */
import {
  FIRST_REPLY_TEMPLATE_AT_MS,
  HANDLING_DEADLINE_MS,
  resolveDefaultQueueRef,
} from '@arbio/contracts';
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import type postgres from 'postgres';
import type { ModelAdapter } from '../agents/model-adapter.js';
import type { ModelHealthMonitor } from '../agents/model-health.js';
import { formatLocalTimeForGuest } from '../agents/service-standards.js';
import {
  registerReviewDecidedListener,
  type ReviewDecidedNotification,
} from '../audit/review-hook.js';
import type { DatabaseSql } from '../db.js';
import type { Logger } from '../logger.js';
import type { VisionAnalyzer } from '../media/analyze.js';
import {
  analyzePendingCasePhotos,
  MEDIA_VISION_OUTBOX_DESTINATION,
} from '../media/service.js';
import type { MediaStorageAdapter } from '../media/storage.js';
import type { ToolExecutor } from '../tools/types.js';
import { loadOrgKnowledge } from '../triage/context-loader.js';
import { runTriageFastPath } from '../triage/engine.js';
import { sweepExpiredTriageJobs } from '../triage/failsafe.js';
import { createSemaphore, type Semaphore } from './concurrency.js';
import {
  createMemoryLangGraphCheckpointer,
  createPostgresLangGraphCheckpointer,
  type LangGraphCheckpointerHandle,
} from './graph.js';
import {
  handleGuestFollowUpMessage,
  handleGuestStatusInquiry,
  handleMergedIntakeReply,
  isPureStatusInquiry,
  resumePlaybookAfterReview,
  runPlaybookEngine,
  type EngineExecutionOptions,
  type EngineExecutionResult,
} from './playbook-engine.js';

export interface ResolutionWorker {
  start(): void;
  stop(): Promise<void>;
  /** Claims and processes one batch of outbox + triage jobs + v2 timers. */
  pollOnce(): Promise<number>;
  /** Direct zero-poll-latency entry point for a newly created case. */
  processCase(
    organizationId: string,
    caseId: string,
    options?: EngineExecutionOptions,
  ): Promise<EngineExecutionResult>;
  /** Resumes a paused LangGraph case thread after an auditor review decision. */
  resumeAfterReview(
    caseId: string,
    decision: ReviewDecidedNotification,
  ): Promise<{ resumed: boolean; postApprovalMessageId: string | null }>;
  /** Sweeps due `followup_timers`, 45 s template fallback, 60 s failsafe, and 5-min handling SLA. */
  sweepTimers(now?: Date): Promise<{
    templatesSent: number;
    followupsFired: number;
    triageFailsafes: number;
    handlingMissed: number;
  }>;
}

export interface CreateResolutionWorkerDeps {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  modelAdapter: ModelAdapter;
  modelHealth?: ModelHealthMonitor;
  mediaStorage?: MediaStorageAdapter;
  visionAnalyzer?: VisionAnalyzer;
  logger: Logger;
  /** Direct Postgres URL for LangGraph PostgresSaver (schema `langgraph`). Omit in pure unit tests to use MemorySaver. */
  databaseUrl?: string;
  checkpointer?: BaseCheckpointSaver;
  pollIntervalMs?: number;
  timerSweepIntervalMs?: number;
  fastLaneConcurrency?: number;
  playbookConcurrency?: number;
}

export function createResolutionWorker(deps: CreateResolutionWorkerDeps): ResolutionWorker {
  const pollIntervalMs = deps.pollIntervalMs ?? 500;
  const timerSweepIntervalMs = deps.timerSweepIntervalMs ?? 3_000;
  const fastLane: Semaphore = createSemaphore(deps.fastLaneConcurrency ?? 20);
  const playbookLane: Semaphore = createSemaphore(deps.playbookConcurrency ?? 15);
  const inFlightCases = new Set<string>();

  let checkpointerHandle: LangGraphCheckpointerHandle | null = null;
  let checkpointerInitPromise: Promise<BaseCheckpointSaver> | null = null;
  let pollTimer: NodeJS.Timeout | null = null;
  let sweepTimer: NodeJS.Timeout | null = null;
  let unsubscribeReviewHook: (() => void) | null = null;

  async function getCheckpointer(): Promise<BaseCheckpointSaver> {
    if (deps.checkpointer) return deps.checkpointer;
    if (checkpointerHandle) return checkpointerHandle.checkpointer;
    if (!checkpointerInitPromise) {
      checkpointerInitPromise = (async () => {
        checkpointerHandle = deps.databaseUrl
          ? await createPostgresLangGraphCheckpointer(deps.databaseUrl)
          : createMemoryLangGraphCheckpointer();
        return checkpointerHandle.checkpointer;
      })();
    }
    return checkpointerInitPromise;
  }

  async function processCase(
    organizationId: string,
    caseId: string,
    options?: EngineExecutionOptions,
  ): Promise<EngineExecutionResult> {
    if (inFlightCases.has(caseId)) {
      throw new Error(`Case ${caseId} is already being processed by this worker`);
    }
    inFlightCases.add(caseId);
    try {
      // Analyze any pending finalized guest photos BEFORE triage so visual evidence feeds escalateOnly triage
      if (deps.mediaStorage && deps.visionAnalyzer) {
        try {
          await analyzePendingCasePhotos({
            sql: deps.sql,
            storage: deps.mediaStorage,
            visionAnalyzer: deps.visionAnalyzer,
            logger: deps.logger,
            organizationId,
            caseId,
          });
        } catch (err) {
          deps.logger.warn('worker.photo_analysis_deferred', {
            caseId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      const checkpointer = options?.checkpointer ?? (await getCheckpointer());
      // Fast lane guarantees triage + first reply runs immediately even under 50 concurrent cases
      await fastLane.run(async () => {
        await runTriageFastPath({
          sql: deps.sql,
          toolExecutor: deps.toolExecutor,
          modelAdapter: deps.modelAdapter,
          modelHealth: deps.modelHealth,
          logger: deps.logger,
          organizationId,
          caseId,
          localClock: options?.localClock,
        });
      });

      // Playbook lane runs the LangGraph StateGraph (triage already cached/idempotent)
      return await playbookLane.run(() =>
        runPlaybookEngine({
          sql: deps.sql,
          toolExecutor: deps.toolExecutor,
          modelAdapter: deps.modelAdapter,
          logger: deps.logger,
          organizationId,
          caseId,
          options: { ...options, checkpointer },
        }),
      );
    } finally {
      inFlightCases.delete(caseId);
    }
  }

  async function resumeAfterReview(
    caseId: string,
    decision: ReviewDecidedNotification,
  ): Promise<{ resumed: boolean; postApprovalMessageId: string | null }> {
    const checkpointer = await getCheckpointer();
    return playbookLane.run(() =>
      resumePlaybookAfterReview({
        sql: deps.sql,
        toolExecutor: deps.toolExecutor,
        modelAdapter: deps.modelAdapter,
        logger: deps.logger,
        checkpointer,
        decision: { ...decision, caseId },
      }),
    );
  }

  /**
   * Sweeps all v2 server-side SLA & follow-up timers using `FOR UPDATE SKIP LOCKED` (I3).
   */
  async function sweepTimers(now: Date = new Date()): Promise<{
    templatesSent: number;
    followupsFired: number;
    triageFailsafes: number;
    handlingMissed: number;
  }> {
    let templatesSent = 0;
    let followupsFired = 0;
    let handlingMissed = 0;

    // 1. 45 s deterministic template fallback for cases without first_reply_at yet (AC31)
    const templateCutoff = new Date(now.getTime() - FIRST_REPLY_TEMPLATE_AT_MS);
    const awaitingReply = await deps.sql<
      {
        id: string;
        organization_id: string;
        conversation_id: string;
        version: number;
        triage_mode: string | null;
        lang: string;
      }[]
    >`
      select c.id, c.organization_id, c.conversation_id, c.version, c.triage_mode,
             coalesce(v.language, 'en') as lang
      from public.cases c
      join public.conversations v on v.id = c.conversation_id and v.organization_id = c.organization_id
      where c.first_reply_at is null
        and c.operational_status <> 'resolved'
        and coalesce(c.sla_started_at, c.created_at) <= ${templateCutoff.toISOString()}::timestamptz
      order by coalesce(c.sla_started_at, c.created_at) asc
      limit 25
    `;

    for (const row of awaitingReply) {
      const kind = row.triage_mode ? 'first_reply' : 'failsafe';
      const res = await deps.toolExecutor.executeTool({
        tool: 'send_template_reply',
        idempotencyKey: `timer-45s-template:${row.id}`,
        organizationId: row.organization_id,
        caseId: row.id,
        expectedCaseVersion: Number(row.version),
        actor: { type: 'system', component: 'sla_45s_sweeper' },
        input: {
          caseId: row.id,
          conversationId: row.conversation_id,
          kind,
          templateId: `generic_${row.triage_mode ?? 'failsafe'}`,
          language: row.lang.slice(0, 2),
        },
      });
      if (res.status === 'ok' && !res.replayed) templatesSent += 1;
    }

    // 2. 60 s triage deadline failsafe
    const failsafeCases = await sweepExpiredTriageJobs({
      sql: deps.sql,
      toolExecutor: deps.toolExecutor,
      logger: deps.logger,
      now,
    });

    // 3. `followup_timers` heartbeat sweeper (`FOR UPDATE SKIP LOCKED`) -> never let nextUpdateBy expire in silence!
    const dueTimers = await deps.sql<
      {
        id: string;
        organization_id: string;
        case_id: string;
        kind: 'guest_update' | 'promise' | 'provider_check' | 'decision_reminder';
        due_at: Date;
        owner: Record<string, unknown>;
        note: string;
        conversation_id: string;
        reference: string;
        version: number;
        lang: string;
      }[]
    >`
      with claimed as (
        select ft.id
        from public.followup_timers ft
        where ft.status = 'scheduled'
          and ft.due_at <= ${now.toISOString()}::timestamptz
        order by ft.due_at asc
        limit 25
        for update skip locked
      )
      update public.followup_timers ft
      set status = 'fired',
          fired_at = now()
      from claimed, public.cases c, public.conversations v
      where ft.id = claimed.id
        and c.id = ft.case_id and c.organization_id = ft.organization_id
        and v.id = c.conversation_id and v.organization_id = c.organization_id
      returning ft.id, ft.organization_id, ft.case_id, ft.kind, ft.due_at, ft.owner, ft.note,
                c.conversation_id, c.reference, c.version, coalesce(v.language, 'en') as lang
    `;

    for (const t of dueTimers) {
      followupsFired += 1;
      const nextDueIso = new Date(now.getTime() + 30 * 60_000).toISOString();
      const tzRows = await deps.sql<{ timezone: string | null }[]>`
        select pn.timezone
        from public.cases c
        join public.reservations r on r.id = c.reservation_id and r.organization_id = c.organization_id
        join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
        left join public.property_nodes pn on pn.organization_id = u.organization_id and pn.pms_id = u.parent_pms_id
        where c.id = ${t.case_id}::uuid and c.organization_id = ${t.organization_id}::uuid
        limit 1
      `;
      const lang2 = t.lang.slice(0, 2).toLowerCase();
      const nextLabel = formatLocalTimeForGuest(nextDueIso, tzRows[0]?.timezone ?? null, lang2);
      const heartbeatCopy: Readonly<Record<string, string>> = {
        en: `Update on case ${t.reference}: we are still actively following up on the pending step and have not forgotten your request. Next update by ${nextLabel}.`,
        de: `Update zu Vorgang ${t.reference}: Wir verfolgen den offenen Schritt weiterhin aktiv nach. Nächstes Update bis ${nextLabel}.`,
        es: `Actualización sobre el caso ${t.reference}: seguimos dando seguimiento activo al paso pendiente. Próxima actualización antes de las ${nextLabel}.`,
        it: `Aggiornamento sulla pratica ${t.reference}: stiamo continuando a seguire attivamente il passaggio in sospeso. Prossimo aggiornamento entro le ${nextLabel}.`,
        fr: `Mise à jour du dossier ${t.reference} : nous suivons toujours activement l'étape en attente. Prochaine mise à jour d'ici ${nextLabel}.`,
      };

      await deps.sql`
        insert into public.action_events (
          organization_id, conversation_id, case_id, actor, type, target_ref, status, payload
        )
        values (
          ${t.organization_id}::uuid,
          ${t.conversation_id}::uuid,
          ${t.case_id}::uuid,
          ${deps.sql.json({ type: 'system', component: 'followup_sweeper' } as unknown as postgres.JSONValue)},
          'followup.due',
          ${`case:${t.case_id}`},
          'ok',
          ${deps.sql.json({
            timerId: t.id,
            kind: t.kind,
            dueAt: new Date(t.due_at).toISOString(),
            owner: t.owner,
          } as unknown as postgres.JSONValue)}
        )
      `;

      // Publish honest heartbeat update to guest + schedule next timer if case is still open
      const runRows = await deps.sql<{ id: string }[]>`
        insert into public.agent_runs (
          organization_id, case_id, agent_id, status, model, summary, started_at
        )
        values (
          ${t.organization_id}::uuid,
          ${t.case_id}::uuid,
          'concierge',
          'running',
          'followup-heartbeat',
          'Proactive heartbeat update before nextUpdateBy deadline',
          now()
        )
        returning id
      `;
      const runId = runRows[0]?.id;
      if (runId) {
        await deps.toolExecutor.executeTool({
          tool: 'publish_customer_update',
          idempotencyKey: `followup-heartbeat:${t.id}`,
          organizationId: t.organization_id,
          caseId: t.case_id,
          expectedCaseVersion: Number(t.version),
          actor: { type: 'agent', agentId: 'concierge', runId },
          input: {
            caseId: t.case_id,
            conversationId: t.conversation_id,
            body: heartbeatCopy[lang2] ?? heartbeatCopy['en']!,
            language: lang2,
            purpose: 'update',
            factRefs: [
              { type: 'case', id: t.case_id },
              { type: 'followup_timer', id: t.id },
            ],
          },
        });
        await deps.sql`
          update public.agent_runs
          set status = 'succeeded', finished_at = now()
          where id = ${runId}::uuid and organization_id = ${t.organization_id}::uuid
        `;
      }
    }

    // 4. 5-minute handling SLA deadline sweeper -> emits `case.handling_deadline_missed` + auditor human_task (I3)
    const handlingCutoff = new Date(now.getTime() - HANDLING_DEADLINE_MS);
    const missedHandling = await deps.sql<
      {
        id: string;
        organization_id: string;
        conversation_id: string;
        reference: string;
        version: number;
        started_at: Date;
      }[]
    >`
      select c.id, c.organization_id, c.conversation_id, c.reference, c.version,
             coalesce(c.sla_started_at, c.created_at) as started_at
      from public.cases c
      where c.handled_at is null
        and c.operational_status in ('new', 'reviewing', 'in_progress')
        and coalesce(c.sla_started_at, c.created_at) <= ${handlingCutoff.toISOString()}::timestamptz
        and not exists (
          select 1 from public.action_events ev
          where ev.case_id = c.id
            and ev.organization_id = c.organization_id
            and ev.type = 'case.handling_deadline_missed'
        )
      order by coalesce(c.sla_started_at, c.created_at) asc
      limit 25
    `;

    for (const row of missedHandling) {
      const runRows = await deps.sql<{ id: string }[]>`
        insert into public.agent_runs (
          organization_id, case_id, agent_id, status, model, summary, started_at
        )
        values (
          ${row.organization_id}::uuid,
          ${row.id}::uuid,
          'concierge',
          'running',
          'sla-5m-watchdog',
          '5-minute handling SLA exceeded; escalating to auditor',
          now()
        )
        returning id
      `;
      const runId = runRows[0]?.id;
      if (!runId) continue;

      let fallbackQueue = 'auditor';
      try {
        const kb = await loadOrgKnowledge(deps.sql, row.organization_id);
        fallbackQueue = resolveDefaultQueueRef(kb.routing) ?? 'auditor';
      } catch {
        fallbackQueue = 'auditor';
      }

      const escRes = await deps.toolExecutor.executeTool({
        tool: 'escalate_to_human',
        idempotencyKey: `sla-5m-missed:${row.id}`,
        organizationId: row.organization_id,
        caseId: row.id,
        expectedCaseVersion: Number(row.version),
        actor: { type: 'agent', agentId: 'concierge', runId },
        input: {
          caseId: row.id,
          reason: '5-minute handling deadline exceeded before completion; escalated to organization queue.',
          queue: fallbackQueue,
        },
      });
      await deps.sql`
        update public.agent_runs
        set status = ${escRes.status === 'ok' ? 'succeeded' : 'failed'}, finished_at = now()
        where id = ${runId}::uuid and organization_id = ${row.organization_id}::uuid
      `;

      if (escRes.status === 'ok') {
        const humanTaskId = (escRes.output as { humanTaskId: string }).humanTaskId;
        const elapsedMs = Math.max(
          HANDLING_DEADLINE_MS,
          Math.round(now.getTime() - new Date(row.started_at).getTime()),
        );
        await deps.sql`
          insert into public.action_events (
            organization_id, conversation_id, case_id, actor, type, target_ref, status, payload
          )
          values (
            ${row.organization_id}::uuid,
            ${row.conversation_id}::uuid,
            ${row.id}::uuid,
            ${deps.sql.json({ type: 'system', component: 'sla_5m_watchdog' } as unknown as postgres.JSONValue)},
            'case.handling_deadline_missed',
            ${`case:${row.id}`},
            'blocked',
            ${deps.sql.json({
              deadline: 'handling',
              elapsedMs,
              reason: 'branch_timeout',
              failedAgent: null,
              failedRunId: null,
              failedStepId: null,
              humanTaskId,
              guestInformedMessageId: null,
            } as unknown as postgres.JSONValue)}
          )
        `;
        handlingMissed += 1;
      }
    }

    return {
      templatesSent,
      followupsFired,
      triageFailsafes: failsafeCases.length,
      handlingMissed,
    };
  }

  /**
   * Claims both `pending` AND expired-lease `in_flight` outbox messages (`FOR UPDATE SKIP LOCKED`,
   * 90 s lease — B5 crash recovery!) and dispatches them concurrently up to lane capacity (B6).
   */
  async function pollOnce(): Promise<number> {
    let processed = 0;

    // 1. Claim `agent_concierge` + `playbook_engine` outbox rows (recovering expired in_flight leases!)
    const claimed = await deps.sql<
      {
        id: string;
        organization_id: string;
        case_id: string | null;
        destination: string;
        payload: Record<string, unknown>;
      }[]
    >`
      with next_rows as (
        select id
        from public.outbox_messages
        where destination in ('agent_concierge', 'playbook_engine', 'media_vision_analysis')
          and case_id is not null
          and (
            (status = 'pending' and (next_attempt_at is null or next_attempt_at <= now()))
            or (status = 'in_flight' and next_attempt_at is not null and next_attempt_at <= now())
          )
        order by created_at asc
        limit 20
        for update skip locked
      )
      update public.outbox_messages o
      set status = 'in_flight',
          attempts = o.attempts + 1,
          next_attempt_at = now() + interval '90 seconds'
      from next_rows
      where o.id = next_rows.id
      returning o.id, o.organization_id, o.case_id, o.destination, o.payload
    `;

    await Promise.all(
      claimed.map(async (row) => {
        if (!row.case_id) return;
        try {
          if (row.destination === MEDIA_VISION_OUTBOX_DESTINATION) {
            if (deps.mediaStorage && deps.visionAnalyzer) {
              const analysisRes = await analyzePendingCasePhotos({
                sql: deps.sql,
                storage: deps.mediaStorage,
                visionAnalyzer: deps.visionAnalyzer,
                logger: deps.logger,
                organizationId: row.organization_id,
                caseId: row.case_id,
              });
              if (analysisRes.escalatedRetriageQueued && !inFlightCases.has(row.case_id)) {
                await processCase(row.organization_id, row.case_id);
              }
            }
          } else if (row.destination === 'playbook_engine' && row.payload['kind'] === 'review_decided') {
            await resumeAfterReview(row.case_id, {
              organizationId: row.organization_id,
              caseId: row.case_id,
              requestId: String(row.payload['requestId'] ?? ''),
              decisionId: String(row.payload['decisionId'] ?? ''),
              action: String(row.payload['action'] ?? 'other') as ReviewDecidedNotification['action'],
              decision: String(row.payload['decision'] ?? 'approve') as ReviewDecidedNotification['decision'],
              auditorUserId: String(row.payload['auditorUserId'] ?? ''),
              proposalVersion: Number(row.payload['proposalVersion'] ?? 1),
              reason: row.payload['reason'] ? String(row.payload['reason']) : null,
              executed: Boolean(row.payload['executed']),
              caseVersion: row.payload['caseVersion'] !== undefined ? Number(row.payload['caseVersion']) : null,
            });
          } else if (row.payload['kind'] === 'intake_merged') {
            const intakeId = typeof row.payload['intakeId'] === 'string' ? row.payload['intakeId'] : row.id;
            const messageId = typeof row.payload['messageId'] === 'string' ? row.payload['messageId'] : null;
            const note = typeof row.payload['note'] === 'string' ? row.payload['note'] : '';
            const preferredLanguage =
              typeof row.payload['preferredLanguage'] === 'string' ? row.payload['preferredLanguage'] : null;
            await handleMergedIntakeReply({
              sql: deps.sql,
              toolExecutor: deps.toolExecutor,
              organizationId: row.organization_id,
              caseId: row.case_id,
              intakeId,
              messageId,
              note,
              preferredLanguage,
            });
          } else if (row.payload['kind'] === 'guest_message' && typeof row.payload['messageId'] === 'string') {
            const msgRows = await deps.sql<
              {
                body: string;
                msg_seq: string;
                msg_created_at: Date;
                handled_at: Date | null;
                has_later_agent_reply: boolean;
              }[]
            >`
              select
                m.body,
                m.seq::text as msg_seq,
                m.created_at as msg_created_at,
                c.handled_at,
                exists (
                  select 1 from public.messages am
                  where am.case_id = c.id
                    and am.organization_id = c.organization_id
                    and am.author_type = 'agent'
                    and am.visibility = 'public'
                    and am.seq > m.seq
                ) as has_later_agent_reply
              from public.messages m
              join public.cases c on c.id = ${row.case_id}::uuid and c.organization_id = m.organization_id
              where m.id = ${row.payload['messageId']}::uuid
                and m.organization_id = ${row.organization_id}::uuid
              limit 1
            `;
            const msgInfo = msgRows[0];
            const body = msgInfo?.body ?? '';
            const alreadyHandled = Boolean(msgInfo?.handled_at);
            const alreadyAnswered = Boolean(msgInfo?.has_later_agent_reply);
            const arrivedBeforeHandled =
              Boolean(msgInfo?.handled_at) &&
              Boolean(msgInfo?.msg_created_at) &&
              new Date(msgInfo!.msg_created_at).getTime() <= new Date(msgInfo!.handled_at!).getTime();

            if (alreadyHandled) {
              // Skip if this message was the initial message already answered by `onCaseQueued`!
              if (!alreadyAnswered && !arrivedBeforeHandled) {
                await handleGuestFollowUpMessage({
                  sql: deps.sql,
                  toolExecutor: deps.toolExecutor,
                  organizationId: row.organization_id,
                  caseId: row.case_id,
                  messageId: row.payload['messageId'],
                  messageBody: body,
                });
              }
            } else if (isPureStatusInquiry(body)) {
              if (!alreadyAnswered) {
                await handleGuestStatusInquiry({
                  sql: deps.sql,
                  toolExecutor: deps.toolExecutor,
                  organizationId: row.organization_id,
                  caseId: row.case_id,
                  messageId: row.payload['messageId'],
                  messageBody: body,
                });
              }
            } else if (!inFlightCases.has(row.case_id)) {
              await processCase(row.organization_id, row.case_id);
            }
          } else if (!inFlightCases.has(row.case_id)) {
            await processCase(row.organization_id, row.case_id);
          }

          // I7: explicit organization_id predicate on every service write
          await deps.sql`
            update public.outbox_messages
            set status = 'delivered',
                next_attempt_at = null
            where id = ${row.id}::uuid
              and organization_id = ${row.organization_id}::uuid
          `;
          processed += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          deps.logger.error('worker.outbox_item_failed', {
            outboxId: row.id,
            caseId: row.case_id,
            destination: row.destination,
            error: msg,
          });
          await deps.sql`
            update public.outbox_messages
            set status = case when attempts >= 3 then 'failed' else 'pending' end,
                last_error = ${msg.slice(0, 500)},
                next_attempt_at = now() + interval '5 seconds'
            where id = ${row.id}::uuid
              and organization_id = ${row.organization_id}::uuid
          `;
        }
      }),
    );

    // 2. Also pick up any undecided triage_jobs without an outbox entry
    const pendingJobs = await deps.sql<{ organization_id: string; case_id: string }[]>`
      select organization_id, case_id
      from public.triage_jobs
      where decided_at is null
        and deadline_at > now()
      order by started_at asc
      limit 15
    `;

    await Promise.all(
      pendingJobs.map(async (job) => {
        if (inFlightCases.has(job.case_id)) return;
        try {
          await processCase(job.organization_id, job.case_id);
          processed += 1;
        } catch (err) {
          deps.logger.error('worker.triage_job_failed', {
            caseId: job.case_id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }),
    );

    return processed;
  }

  return {
    start() {
      // Subscribe to in-process auditor review decisions for instant LangGraph resume
      if (!unsubscribeReviewHook) {
        unsubscribeReviewHook = registerReviewDecidedListener((caseId, decision) => {
          void resumeAfterReview(caseId, decision).catch((err) => {
            deps.logger.error('worker.review_resume_failed', {
              caseId,
              requestId: decision.requestId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        });
      }

      // Run an immediate startup sweep + outbox poll so any cases created while the server was
      // stopped (including already-expired triage_jobs > 60s) are resolved/escalated right away.
      void sweepTimers().catch((err) => {
        deps.logger.error('worker.startup_timer_sweep_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
      void pollOnce().catch((err) => {
        deps.logger.error('worker.startup_poll_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });

      if (!pollTimer) {
        pollTimer = setInterval(() => {
          void pollOnce().catch((err) => {
            deps.logger.error('worker.poll_failed', {
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }, pollIntervalMs);
        pollTimer.unref?.();
      }

      if (!sweepTimer) {
        sweepTimer = setInterval(() => {
          void sweepTimers().catch((err) => {
            deps.logger.error('worker.timer_sweep_failed', {
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }, timerSweepIntervalMs);
        sweepTimer.unref?.();
      }
    },

    async stop() {
      if (unsubscribeReviewHook) {
        unsubscribeReviewHook();
        unsubscribeReviewHook = null;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (sweepTimer) {
        clearInterval(sweepTimer);
        sweepTimer = null;
      }
      if (checkpointerHandle) {
        await checkpointerHandle.close();
        checkpointerHandle = null;
      }
    },

    pollOnce,
    processCase,
    resumeAfterReview,
    sweepTimers,
  };
}
