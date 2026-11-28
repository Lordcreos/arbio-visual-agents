/**
 * Resolution Engine orchestrator over LangGraph.js (WP-B6 core).
 *
 * Flow:
 * 1. Load complete case context in ONE Postgres round trip (`loadCaseContextInOneRoundTrip`).
 * 2. Fast-path triage + immediate honest first reply OUTSIDE the graph (`runTriageFastPath`),
 *    patching `ctx` in memory (no redundant second CTE reload — N1 fix!).
 * 3. Invoke the compiled LangGraph `StateGraph` with `thread_id = caseId` backed by
 *    `PostgresSaver` (schema `langgraph`, durable across restarts & supporting `interrupt()`).
 * 4. Expose `resumePlaybookAfterReview(caseId, decision)` using `Command({ resume })` for
 *    human-in-the-loop auditor approvals (`onReviewDecided` + `playbook_engine` outbox).
 * 5. Expose `handleGuestStatusInquiry` so "any update?" messages get an immediate honest
 *    reply with real persisted state + `nextUpdateBy` without opening a new case.
 */
import {
  FIRST_REPLY_DEADLINE_MS,
  HANDLING_DEADLINE_MS,
  type HandlingClass,
  type TriageDecision,
} from '@arbio/contracts';
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import type { ModelAdapter } from '../agents/model-adapter.js';
import {
  formatLocalTimeForGuest,
  hasAiIdentityDisclosure,
  resolveAiDisclosureLine,
} from '../agents/service-standards.js';
import { createVersionAwareToolCaller } from '../agents/step-executors.js';
import type { ReviewDecidedNotification } from '../audit/review-hook.js';
import type { DatabaseSql } from '../db.js';
import type { Logger } from '../logger.js';
import type { LocalClock } from '../providers/routing-resolver.js';
import type { ToolExecutor } from '../tools/types.js';
import {
  loadCaseContextInOneRoundTrip,
  type CaseContext,
} from '../triage/context-loader.js';
import { resolveCatalogPlaybook, runTriageFastPath } from '../triage/engine.js';
import {
  runWithAbortTimeout,
  type Semaphore,
} from './concurrency.js';
import {
  buildCaseResolutionGraph,
  Command,
  createMemoryLangGraphCheckpointer,
  resolveOrgDefaultQueueRef,
  type GraphRuntimeDeps,
} from './graph.js';

export interface ParallelBranchSpec<T> {
  name: string;
  timeoutMs: number;
  run: (signal: AbortSignal) => Promise<T>;
}

export interface ParallelBranchOutcome<T> {
  name: string;
  status: 'ok' | 'timed_out' | 'failed';
  value: T | null;
  error: string | null;
  latencyMs: number;
}

/**
 * Runs independent branches concurrently with real `AbortController` timeouts (B5 fix).
 * A timed-out branch receives `signal.aborted === true` and never blocks sibling branches.
 */
export async function runParallelBranches<T>(
  branches: readonly ParallelBranchSpec<T>[],
): Promise<ParallelBranchOutcome<T>[]> {
  return Promise.all(
    branches.map(async (branch): Promise<ParallelBranchOutcome<T>> => {
      const res = await runWithAbortTimeout({
        name: branch.name,
        timeoutMs: branch.timeoutMs,
        fn: branch.run,
      });
      if (res.status === 'ok') {
        return {
          name: branch.name,
          status: 'ok',
          value: res.value,
          error: null,
          latencyMs: res.latencyMs,
        };
      }
      return {
        name: branch.name,
        status: res.status,
        value: null,
        error: res.error,
        latencyMs: res.latencyMs,
      };
    }),
  );
}

export interface EngineExecutionOptions {
  localClock?: LocalClock;
  branchTimeoutMs?: number;
  useModelForOperations?: boolean;
  useModelForConsolidatedUpdate?: boolean;
  pauseOnApprovalInterrupt?: boolean;
  checkpointer?: BaseCheckpointSaver;
  semaphore?: Semaphore;
  testHooks?: GraphRuntimeDeps['testHooks'];
}

export interface EngineExecutionResult {
  caseId: string;
  caseReference: string;
  playbookId: string | null;
  triage: TriageDecision;
  handlingClass: HandlingClass;
  /** Back-compat short class alias ('A' | 'B' | 'C') for tables/reports. */
  slaClass: 'A' | 'B' | 'C';
  triageLatencyMs: number;
  firstReplyLatencyMs: number | null;
  handledLatencyMs: number;
  firstReplyMessageId: string | null;
  consolidatedMessageId: string | null;
  serviceRequestIds: string[];
  compensationId: string | null;
  couponCode: string | null;
  approvalRequestId: string | null;
  humanTaskId: string | null;
  followUpTimerId: string | null;
  nextUpdateBy: string | null;
  verifierPassed: boolean;
  interruptedForApproval: boolean;
  modelCalls: number;
  within60s: boolean;
  within5min: boolean;
  replayedSteps: number;
}

function toShortSlaClass(hc: HandlingClass): 'A' | 'B' | 'C' {
  if (hc === 'A_closed') return 'A';
  if (hc === 'B_handled_fix_pending') return 'B';
  return 'C';
}

/**
 * Patches `CaseContext` in memory after triage + first reply so we eliminate the redundant
 * second full-CTE reload (ARCH_VALIDATION N1).
 */
function patchContextAfterTriage(
  ctx: CaseContext,
  decision: TriageDecision,
  firstReplyMessageId: string | null,
  detectedLanguage?: string | null,
): CaseContext {
  const { playbookId, playbookVersion, priority } = resolveCatalogPlaybook(ctx, decision.caseType);
  const nextVersion = Math.max(
    ctx.caseData.version,
    decision.caseVersion + (firstReplyMessageId ? 1 : 0),
  );
  const resolvedLang = detectedLanguage ?? decision.language ?? ctx.existingTriage?.language ?? null;
  const patchedMessages =
    firstReplyMessageId && !ctx.recentMessages.some((m) => m.id === firstReplyMessageId)
      ? [
          ...ctx.recentMessages,
          {
            id: firstReplyMessageId,
            caseId: ctx.caseData.id,
            authorType: 'agent',
            agentId: 'concierge',
            channel: 'chat',
            visibility: 'public',
            body: '[first_reply_sent]',
            seq: (ctx.recentMessages[ctx.recentMessages.length - 1]?.seq ?? 0) + 1,
            createdAt: new Date().toISOString(),
          },
        ]
      : ctx.recentMessages;

  return {
    ...ctx,
    caseData: {
      ...ctx.caseData,
      triageMode: decision.decision,
      caseType: decision.caseType,
      playbookId,
      playbookVersion,
      priority,
      version: nextVersion,
    },
    existingTriage: {
      id: decision.id,
      decision: decision.decision,
      caseType: decision.caseType,
      decidedBy: decision.decidedBy,
      reason: decision.reason,
      confidence: decision.confidence,
      latencyMs: decision.latencyMs,
      decidedAt: decision.decidedAt,
      language: resolvedLang,
    },
    recentMessages: patchedMessages,
  };
}

/**
 * Runs the complete end-to-end Resolution Engine for a case (fast-path triage + LangGraph.js graph).
 */
export async function runPlaybookEngine(params: {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  modelAdapter: ModelAdapter;
  logger: Logger;
  organizationId: string;
  caseId: string;
  options?: EngineExecutionOptions;
}): Promise<EngineExecutionResult> {
  const wallStart = performance.now();
  const { sql, toolExecutor, modelAdapter, logger, organizationId, caseId } = params;
  const opts = params.options ?? {};

  // Step 0: Single-round-trip context load
  const loadedCtx = await loadCaseContextInOneRoundTrip(sql, organizationId, caseId);
  if (!loadedCtx) {
    throw new Error(`Case ${caseId} not found in organization ${organizationId}`);
  }

  // Step 1: Deterministic triage + immediate honest first reply (OUTSIDE LangGraph)
  const triageRes = await runTriageFastPath({
    sql,
    toolExecutor,
    modelAdapter,
    logger,
    organizationId,
    caseId,
    preloadedContext: loadedCtx,
    localClock: opts.localClock,
  });

  const resolvedLang =
    (
      triageRes.detectedLanguage ??
      triageRes.decision.language ??
      loadedCtx.existingTriage?.language ??
      loadedCtx.intake?.preferredLanguage ??
      loadedCtx.reservation.preferredLanguage ??
      'en'
    )
      .slice(0, 2)
      .toLowerCase() || 'en';

  // Stamp `cases.first_reply_at` + emit `case.first_reply_sent` if first reply was sent without v2 purpose
  if (triageRes.firstReplyMessageId && !triageRes.replayed) {
    await ensureFirstReplyClockStamped(sql, {
      organizationId,
      caseId,
      conversationId: loadedCtx.caseData.conversationId,
      messageId: triageRes.firstReplyMessageId,
      triageId: triageRes.decision.id,
      mode: triageRes.decision.decision,
      language: resolvedLang,
      latencyMs: triageRes.firstReplyLatencyMs ?? triageRes.triageLatencyMs,
    });
  }

  // N1 optimization: patch context in memory instead of repeating the full CTE query
  const ctx = patchContextAfterTriage(
    loadedCtx,
    triageRes.decision,
    triageRes.firstReplyMessageId,
    resolvedLang,
  );

  // Idempotent short-circuit if the case was already marked handled (`cases.handled_at` or `case.handled` event)
  const handledRows = await sql<{ handled_at: Date | null; handling_class: HandlingClass | null }[]>`
    select handled_at, handling_class
    from public.cases
    where id = ${caseId}::uuid
      and organization_id = ${organizationId}::uuid
    limit 1
  `;
  const alreadyHandledRow = handledRows[0];
  if (alreadyHandledRow?.handled_at && alreadyHandledRow.handling_class) {
    const hc = alreadyHandledRow.handling_class;
    const elapsed = Math.max(0, Math.round(performance.now() - wallStart));
    return {
      caseId,
      caseReference: ctx.caseData.reference,
      playbookId: ctx.caseData.playbookId,
      triage: triageRes.decision,
      handlingClass: hc,
      slaClass: toShortSlaClass(hc),
      triageLatencyMs: triageRes.triageLatencyMs,
      firstReplyLatencyMs: triageRes.firstReplyLatencyMs,
      handledLatencyMs: elapsed,
      firstReplyMessageId: triageRes.firstReplyMessageId,
      consolidatedMessageId:
        ctx.recentMessages.filter((m) => m.authorType === 'agent' && m.visibility === 'public').at(-1)?.id ??
        null,
      serviceRequestIds: ctx.serviceRequests.map((s) => s.id),
      compensationId: ctx.compensations[0]?.id ?? null,
      couponCode: ctx.compensations[0]?.code ?? null,
      approvalRequestId: ctx.approvalRequests[0]?.id ?? null,
      humanTaskId: ctx.humanTasks[0]?.id ?? null,
      followUpTimerId: null,
      nextUpdateBy: null,
      verifierPassed: ctx.evidence.some((e) => e.kind === 'verification' && e.data['passed'] === true),
      interruptedForApproval: ctx.approvalRequests.some((a) => a.status === 'pending'),
      modelCalls: triageRes.modelCalls,
      within60s: triageRes.triageLatencyMs <= FIRST_REPLY_DEADLINE_MS,
      within5min: true,
      replayedSteps: (triageRes.replayed ? 1 : 0) + 1,
    };
  }

  // Step 2: Compile & invoke the LangGraph.js StateGraph (`thread_id = caseId`)
  const checkpointer = opts.checkpointer ?? createMemoryLangGraphCheckpointer().checkpointer;
  const toolCaller = createVersionAwareToolCaller({
    sql,
    toolExecutor,
    organizationId,
    caseId,
    initialVersion: ctx.caseData.version,
  });

  const graph = buildCaseResolutionGraph(
    {
      sql,
      toolExecutor,
      modelAdapter,
      logger,
      context: ctx,
      toolCaller,
      localClock: opts.localClock,
      branchTimeoutMs: opts.branchTimeoutMs,
      useModelForOperations: opts.useModelForOperations,
      useModelForConsolidatedUpdate: opts.useModelForConsolidatedUpdate,
      pauseOnApprovalInterrupt: opts.pauseOnApprovalInterrupt ?? true,
      semaphore: opts.semaphore,
      testHooks: opts.testHooks,
    },
    checkpointer,
  );

  const defaultQueueRef = resolveOrgDefaultQueueRef(ctx);
  const detectedLang = resolvedLang;
  const conversationHasPriorAgentMessage = ctx.recentMessages.some(
    (m) => m.authorType === 'agent' && m.visibility === 'public',
  );

  const finalState = (await graph.invoke(
    {
      organizationId,
      caseId,
      caseReference: ctx.caseData.reference,
      conversationId: ctx.caseData.conversationId,
      triageId: triageRes.decision.id,
      triageDecision: triageRes.decision.decision,
      triageReason: triageRes.decision.reason,
      caseType: triageRes.decision.caseType,
      playbookId: ctx.caseData.playbookId,
      language: detectedLang,
      defaultQueueRef,
      t0Ms: wallStart,
      firstReplyMessageId: triageRes.firstReplyMessageId,
      firstReplyNextUpdateDueAt: triageRes.nextUpdateBy ?? null,
      conversationHasPriorAgentMessage,
      isSafetyEmergency: Boolean(triageRes.isSafetyEmergency),
      safetyTriggerId: triageRes.safetyTriggerId ?? null,
    },
    {
      configurable: { thread_id: caseId },
      recursionLimit: 12,
    },
  )) as typeof finalStateShape;

  const interruptedForApproval = Boolean(
    (finalState as unknown as { __interrupt__?: unknown[] }).__interrupt__?.length,
  );
  const handlingClass: HandlingClass = finalState.handlingClass ?? 'C_needs_person';
  const handledLatencyMs = Math.max(0, Math.round(performance.now() - wallStart));
  const totalModelCalls = triageRes.modelCalls + (finalState.modelCalls ?? 0);

  return {
    caseId,
    caseReference: ctx.caseData.reference,
    playbookId: ctx.caseData.playbookId,
    triage: triageRes.decision,
    handlingClass,
    slaClass: toShortSlaClass(handlingClass),
    triageLatencyMs: triageRes.triageLatencyMs,
    firstReplyLatencyMs: triageRes.firstReplyLatencyMs,
    handledLatencyMs,
    firstReplyMessageId: triageRes.firstReplyMessageId,
    consolidatedMessageId: finalState.consolidatedMessageId,
    serviceRequestIds: finalState.serviceRequestIds ?? [],
    compensationId: finalState.compensationId,
    couponCode: finalState.couponCode,
    approvalRequestId: finalState.approvalRequestId,
    humanTaskId: finalState.humanTaskId,
    followUpTimerId: finalState.followUpTimerId,
    nextUpdateBy: finalState.nextUpdateBy,
    verifierPassed: Boolean(finalState.verifierPassed),
    interruptedForApproval,
    modelCalls: totalModelCalls,
    within60s: (triageRes.firstReplyLatencyMs ?? triageRes.triageLatencyMs) <= FIRST_REPLY_DEADLINE_MS,
    within5min: handledLatencyMs <= HANDLING_DEADLINE_MS,
    replayedSteps: triageRes.replayed ? 1 : 0,
  };
}

declare const finalStateShape: import('./graph.js').CaseGraphState;

/**
 * Resumes a paused LangGraph case thread (`thread_id = caseId`) after an auditor records
 * a review decision (`Command({ resume: decision })`).
 */
export async function resumePlaybookAfterReview(params: {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  modelAdapter: ModelAdapter;
  logger: Logger;
  checkpointer: BaseCheckpointSaver;
  decision: ReviewDecidedNotification;
}): Promise<{ resumed: boolean; postApprovalMessageId: string | null }> {
  const { sql, toolExecutor, modelAdapter, logger, checkpointer, decision } = params;
  const ctx = await loadCaseContextInOneRoundTrip(sql, decision.organizationId, decision.caseId);
  if (!ctx) {
    logger.warn('langgraph.resume_case_not_found', { caseId: decision.caseId });
    return { resumed: false, postApprovalMessageId: null };
  }

  const toolCaller = createVersionAwareToolCaller({
    sql,
    toolExecutor,
    organizationId: decision.organizationId,
    caseId: decision.caseId,
    initialVersion: ctx.caseData.version,
  });

  const graph = buildCaseResolutionGraph(
    {
      sql,
      toolExecutor,
      modelAdapter,
      logger,
      context: ctx,
      toolCaller,
      pauseOnApprovalInterrupt: true,
    },
    checkpointer,
  );

  const resumedState = await graph.invoke(new Command({ resume: decision }), {
    configurable: { thread_id: decision.caseId },
    recursionLimit: 12,
  });

  logger.info('langgraph.resumed_after_review', {
    caseId: decision.caseId,
    requestId: decision.requestId,
    decision: decision.decision,
    postApprovalMessageId: resumedState.postApprovalMessageId,
  });

  return {
    resumed: true,
    postApprovalMessageId: resumedState.postApprovalMessageId ?? null,
  };
}

const STATUS_INQUIRY_PATTERN =
  /^\s*(?:any\s+(?:news|update|updates)\??|what(?:'s| is)\s+the\s+status\??|still\s+waiting(?:\s+for\s+(?:an?\s+)?update)?\??|gibt\s+es\s+(?:schon\s+)?(?:neuigkeiten|ein\s+update)\??|irgendwelche\s+neuigkeiten\??|¿?alguna\s+novedad\??|¿?hay\s+novedades\??|novit[àa]\??|des\s+nouvelles\??)\s*$/i;

export function isPureStatusInquiry(text: string): boolean {
  return STATUS_INQUIRY_PATTERN.test(text.trim());
}

/**
 * Guest experience requirement (5): when a guest asks "any update?" / "¿alguna novedad?"
 * on an open case, replies immediately with the real persisted state + nextUpdateBy
 * without opening a new case or re-triaging.
 */
export async function handleGuestStatusInquiry(params: {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  organizationId: string;
  caseId: string;
  messageId: string;
}): Promise<{ replied: boolean; replyMessageId: string | null }> {
  const { sql, toolExecutor, organizationId, caseId, messageId } = params;
  const ctx = await loadCaseContextInOneRoundTrip(sql, organizationId, caseId);
  if (!ctx || ctx.conversationControl.mode === 'human') {
    return { replied: false, replyMessageId: null };
  }

  const timerRows = await sql<{ due_at: Date }[]>`
    select due_at
    from public.followup_timers
    where case_id = ${caseId}::uuid
      and organization_id = ${organizationId}::uuid
      and status = 'scheduled'
    order by due_at asc
    limit 1
  `;
  const dueIso = timerRows[0]?.due_at
    ? new Date(timerRows[0].due_at).toISOString()
    : new Date(Date.now() + 30 * 60_000).toISOString();
  const statusLang = (ctx.existingTriage?.language ?? ctx.reservation.preferredLanguage ?? 'en')
    .slice(0, 2)
    .toLowerCase();
  const nextLabel = formatLocalTimeForGuest(dueIso, ctx.timezone, statusLang);

  const pendingService = ctx.serviceRequests.find((s) => s.status === 'requested');
  const pendingReview = ctx.approvalRequests.find((a) => a.status === 'pending');

  const localizedStatus: Record<string, { review: string; service: string; active: string }> = {
    en: {
      review: `Case ${ctx.caseData.reference} is currently with our review team for approval. No amount or change is confirmed yet. We will send your next update by ${nextLabel}.`,
      service: `Case ${ctx.caseData.reference} is active: our service request (${pendingService?.kind ?? 'support'}) has been sent and we are waiting for provider confirmation. Next update by ${nextLabel}.`,
      active: `Case ${ctx.caseData.reference} is actively being handled by our team. We will send your next update by ${nextLabel}.`,
    },
    de: {
      review: `Vorgang ${ctx.caseData.reference} liegt derzeit zur Prüfung und Freigabe bei unserem Team. Noch ist kein Betrag oder keine Änderung bestätigt. Nächstes Update bis ${nextLabel}.`,
      service: `Vorgang ${ctx.caseData.reference} ist aktiv: Unsere Serviceanfrage wurde übermittelt und wir warten auf die Rückmeldung des Dienstleisters. Nächstes Update bis ${nextLabel}.`,
      active: `Vorgang ${ctx.caseData.reference} wird aktiv von unserem Team bearbeitet. Wir melden uns bis ${nextLabel}.`,
    },
    es: {
      review: `El caso ${ctx.caseData.reference} está actualmente con nuestro equipo para su revisión y aprobación. Aún no hay ningún importe ni cambio confirmado. Próxima actualización antes de las ${nextLabel}.`,
      service: `El caso ${ctx.caseData.reference} sigue activo: nuestra solicitud de servicio ya fue enviada y esperamos confirmación del proveedor. Próxima actualización antes de las ${nextLabel}.`,
      active: `El caso ${ctx.caseData.reference} está siendo gestionado activamente por nuestro equipo. Próxima actualización antes de las ${nextLabel}.`,
    },
    it: {
      review: `La pratica ${ctx.caseData.reference} è attualmente in revisione presso il nostro team per l'approvazione. Nessun importo o modifica è ancora confermato. Prossimo aggiornamento entro le ${nextLabel}.`,
      service: `La pratica ${ctx.caseData.reference} è attiva: la nostra richiesta di intervento è stata inviata e attendiamo conferma dal fornitore. Prossimo aggiornamento entro le ${nextLabel}.`,
      active: `La pratica ${ctx.caseData.reference} è gestita attivamente dal nostro team. Prossimo aggiornamento entro le ${nextLabel}.`,
    },
    fr: {
      review: `Le dossier ${ctx.caseData.reference} est actuellement en cours de validation par notre équipe. Aucun montant ni changement n'est encore confirmé. Prochaine mise à jour d'ici ${nextLabel}.`,
      service: `Le dossier ${ctx.caseData.reference} est actif : notre demande d'intervention a été transmise et nous attendons la confirmation du prestataire. Prochaine mise à jour d'ici ${nextLabel}.`,
      active: `Le dossier ${ctx.caseData.reference} est suivi activement par notre équipe. Prochaine mise à jour d'ici ${nextLabel}.`,
    },
  };
  const copy = localizedStatus[statusLang] ?? localizedStatus['en']!;
  const rawStatusText = pendingReview ? copy.review : pendingService ? copy.service : copy.active;

  // AG-B3 (EU AI Act Art. 50): if this is the first public agent reply, disclose the AI assistant.
  const isFirstPublicReply = !ctx.recentMessages.some(
    (m) => m.authorType === 'agent' && m.visibility === 'public',
  );
  const statusText =
    isFirstPublicReply && !hasAiIdentityDisclosure(rawStatusText)
      ? `${resolveAiDisclosureLine({
          standards: ctx.knowledge.serviceStandards,
          language: ctx.existingTriage?.language ?? ctx.reservation.preferredLanguage,
          organizationName: ctx.organizationName,
        })}\n\n${rawStatusText}`
      : rawStatusText;

  const runRows = await sql<{ id: string }[]>`
    insert into public.agent_runs (
      organization_id, case_id, agent_id, status, model, summary, started_at
    )
    values (
      ${organizationId}::uuid,
      ${caseId}::uuid,
      'concierge',
      'running',
      'status-inquiry-fastpath',
      'Immediate status reply to guest follow-up inquiry',
      now()
    )
    returning id
  `;
  const runId = runRows[0]?.id;
  if (!runId) return { replied: false, replyMessageId: null };

  const pubRes = await toolExecutor.executeTool({
    tool: 'publish_customer_update',
    idempotencyKey: `status-inquiry-reply:${caseId}:${messageId}`,
    organizationId,
    caseId,
    expectedCaseVersion: ctx.caseData.version,
    actor: { type: 'agent', agentId: 'concierge', runId },
    input: {
      caseId,
      conversationId: ctx.caseData.conversationId,
      body: statusText,
      language: (ctx.existingTriage?.language ?? ctx.reservation.preferredLanguage ?? 'en').slice(0, 2),
      purpose: 'update',
      factRefs: [{ type: 'case', id: caseId }],
    },
  });

  await sql`
    update public.agent_runs
    set status = ${pubRes.status === 'ok' ? 'succeeded' : 'failed'}, finished_at = now()
    where id = ${runId}::uuid and organization_id = ${organizationId}::uuid
  `;

  return {
    replied: pubRes.status === 'ok',
    replyMessageId: pubRes.status === 'ok' ? (pubRes.output as { messageId: string }).messageId : null,
  };
}

async function ensureFirstReplyClockStamped(
  sql: DatabaseSql,
  params: {
    organizationId: string;
    caseId: string;
    conversationId: string;
    messageId: string;
    triageId: string;
    mode: 'autonomous' | 'auditor_approval' | 'human_escalation';
    language: string;
    latencyMs: number;
  },
): Promise<void> {
  const updated = await sql<{ id: string }[]>`
    update public.cases
    set first_reply_at = now(),
        sla_started_at = coalesce(sla_started_at, created_at),
        first_reply_deadline_at = coalesce(first_reply_deadline_at, coalesce(sla_started_at, created_at) + interval '60 seconds'),
        handling_deadline_at = coalesce(handling_deadline_at, coalesce(sla_started_at, created_at) + interval '300 seconds')
    where id = ${params.caseId}::uuid
      and organization_id = ${params.organizationId}::uuid
      and first_reply_at is null
    returning id
  `;
  if (updated.length === 0) return;

  await sql`
    insert into public.action_events (
      organization_id, conversation_id, case_id, actor, type, target_ref, status, public_summary, payload
    )
    values (
      ${params.organizationId}::uuid,
      ${params.conversationId}::uuid,
      ${params.caseId}::uuid,
      ${sql.json({ type: 'system', component: 'triage_fast_lane' } as unknown as Record<string, string>)},
      'case.first_reply_sent',
      ${`case:${params.caseId}`},
      'ok',
      ${sql.json({ key: 'guest.updates.first_reply_sent', params: {} } as unknown as Record<string, unknown>)},
      ${sql.json({
        messageId: params.messageId,
        triageId: params.triageId,
        mode: params.mode,
        kind: 'template',
        language: params.language,
        latencyMs: params.latencyMs,
        withinDeadline: params.latencyMs <= FIRST_REPLY_DEADLINE_MS,
      } as unknown as Record<string, unknown>)}
    )
  `;
}
