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
  detectGuestLanguage,
  detectSafetyOrVulnerabilityOverride,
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
  getContextSecrets,
  loadCaseContextInOneRoundTrip,
  redactSensitiveText,
  type CaseContext,
} from '../triage/context-loader.js';
import { resolveCatalogPlaybook, runTriageFastPath } from '../triage/engine.js';
import {
  buildDeterministicGuestIssueSummary,
  composeFirstReply,
  resolveHumanTeamLabel,
} from '../triage/first-reply.js';
import { isPureStatusInquiryText } from '../triage/incoming-intent.js';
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
  // Per-case AI disclosure: true only if THIS case already has a public agent message
  const caseHasPriorAgentMessage = ctx.recentMessages.some(
    (m) =>
      m.authorType === 'agent' &&
      m.visibility === 'public' &&
      (!m.caseId || m.caseId === ctx.caseData.id),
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
      conversationHasPriorAgentMessage: caseHasPriorAgentMessage,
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

export function isPureStatusInquiry(text: string): boolean {
  return isPureStatusInquiryText(text);
}

/**
 * Guest experience requirement (5) + F-04: when a guest asks "any update?" / "¿alguna novedad?"
 * on an open case (including cases waiting on a human team or auditor approval), replies
 * immediately with the real persisted state + local nextUpdateBy without opening a new case.
 */
export async function handleGuestStatusInquiry(params: {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  organizationId: string;
  caseId: string;
  messageId: string;
  /** Incoming guest status inquiry body so the reply matches THIS message's exact language. */
  messageBody?: string | null;
}): Promise<{ replied: boolean; replyMessageId: string | null }> {
  const { sql, toolExecutor, organizationId, caseId, messageId, messageBody } = params;
  const ctx = await loadCaseContextInOneRoundTrip(sql, organizationId, caseId);
  if (!ctx || ctx.caseData.controlMode === 'human') {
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
  const fallbackStatusLang = ctx.existingTriage?.language ?? ctx.reservation.preferredLanguage ?? 'en';
  const statusLang = detectGuestLanguage(messageBody, fallbackStatusLang)
    .slice(0, 2)
    .toLowerCase();
  const nextLabel = formatLocalTimeForGuest(dueIso, ctx.timezone, statusLang);

  const pendingService = ctx.serviceRequests.find((s) => s.status === 'requested');
  const pendingReview = ctx.approvalRequests.find((a) => a.status === 'pending');
  const waitingHuman =
    ctx.caseData.operationalStatus === 'waiting_human' ||
    ctx.humanTasks.some((t) => t.status === 'open' || t.status === 'claimed');
  const ownerTeam = resolveHumanTeamLabel(
    ctx.caseData.triageMode ?? (waitingHuman ? 'human_escalation' : 'autonomous'),
    statusLang,
  );

  const localizedStatus: Record<
    string,
    { review: string; service: string; waitingHuman: string; active: string }
  > = {
    en: {
      review: `Case ${ctx.caseData.reference} is currently with ${ownerTeam} for approval. No amount or change is confirmed yet. We will send your next update by ${nextLabel}.`,
      service: `Case ${ctx.caseData.reference} is active: our service request (${pendingService?.kind ?? 'support'}) has been sent and we are waiting for provider confirmation. Next update by ${nextLabel}.`,
      waitingHuman: `Case ${ctx.caseData.reference} is currently with ${ownerTeam} (awaiting a colleague's direct response). All your details are already attached so you do not need to repeat anything; we will send your next update by ${nextLabel}.`,
      active: `Case ${ctx.caseData.reference} is actively being handled by ${ownerTeam}. We will send your next update by ${nextLabel}.`,
    },
    de: {
      review: `Vorgang ${ctx.caseData.reference} liegt derzeit zur Prüfung und Freigabe bei ${ownerTeam}. Noch ist kein Betrag oder keine Änderung bestätigt. Nächstes Update bis ${nextLabel}.`,
      service: `Vorgang ${ctx.caseData.reference} ist aktiv: Unsere Serviceanfrage wurde übermittelt und wir warten auf die Rückmeldung des Dienstleisters. Nächstes Update bis ${nextLabel}.`,
      waitingHuman: `Vorgang ${ctx.caseData.reference} liegt derzeit direkt bei ${ownerTeam} (Warten auf die persönliche Rückmeldung eines Teammitglieds). Alle Angaben liegen vollständig vor; wir melden uns bis ${nextLabel}.`,
      active: `Vorgang ${ctx.caseData.reference} wird aktiv von ${ownerTeam} bearbeitet. Wir melden uns bis ${nextLabel}.`,
    },
    es: {
      review: `El caso ${ctx.caseData.reference} está actualmente con ${ownerTeam} para su revisión y aprobación. Aún no hay ningún importe ni cambio confirmado. Próxima actualización antes de las ${nextLabel}.`,
      service: `El caso ${ctx.caseData.reference} sigue activo: nuestra solicitud de servicio ya fue enviada y esperamos confirmación del proveedor. Próxima actualización antes de las ${nextLabel}.`,
      waitingHuman: `El caso ${ctx.caseData.reference} está actualmente asignado a ${ownerTeam} (pendiente de respuesta directa de una persona del equipo). Todos los detalles están registrados; te enviaremos la próxima actualización antes de las ${nextLabel}.`,
      active: `El caso ${ctx.caseData.reference} está siendo gestionado activamente por ${ownerTeam}. Próxima actualización antes de las ${nextLabel}.`,
    },
    it: {
      review: `La pratica ${ctx.caseData.reference} è attualmente in revisione presso ${ownerTeam} per l'approvazione. Nessun importo o modifica è ancora confermato. Prossimo aggiornamento entro le ${nextLabel}.`,
      service: `La pratica ${ctx.caseData.reference} è attiva: la nostra richiesta di intervento è stata inviata e attendiamo conferma dal fornitore. Prossimo aggiornamento entro le ${nextLabel}.`,
      waitingHuman: `La pratica ${ctx.caseData.reference} è attualmente in carico a ${ownerTeam} (in attesa di riscontro diretto di un collega). Tutti i dettagli sono già allegati; prossimo aggiornamento entro le ${nextLabel}.`,
      active: `La pratica ${ctx.caseData.reference} è gestita attivamente da ${ownerTeam}. Prossimo aggiornamento entro le ${nextLabel}.`,
    },
    fr: {
      review: `Le dossier ${ctx.caseData.reference} est actuellement en cours de validation par ${ownerTeam}. Aucun montant ni changement n'est encore confirmé. Prochaine mise à jour d'ici ${nextLabel}.`,
      service: `Le dossier ${ctx.caseData.reference} est actif : notre demande d'intervention a été transmise et nous attendons la confirmation du prestataire. Prochaine mise à jour d'ici ${nextLabel}.`,
      waitingHuman: `Le dossier ${ctx.caseData.reference} est actuellement pris en charge par ${ownerTeam} (en attente d'une réponse directe d'un collègue). Tous vos éléments sont déjà transmis ; prochaine mise à jour d'ici ${nextLabel}.`,
      active: `Le dossier ${ctx.caseData.reference} est suivi activement par ${ownerTeam}. Prochaine mise à jour d'ici ${nextLabel}.`,
    },
  };
  const copy = localizedStatus[statusLang] ?? localizedStatus['en']!;
  const rawStatusText = pendingReview
    ? copy.review
    : pendingService
      ? copy.service
      : waitingHuman
        ? copy.waitingHuman
        : copy.active;

  // AG-B3 (EU AI Act Art. 50): if this is the first public agent reply for THIS CASE, disclose the AI assistant.
  const isFirstPublicReply = !ctx.recentMessages.some(
    (m) =>
      m.authorType === 'agent' &&
      m.visibility === 'public' &&
      (!m.caseId || m.caseId === caseId),
  );
  const statusText =
    isFirstPublicReply && !hasAiIdentityDisclosure(rawStatusText)
      ? `${resolveAiDisclosureLine({
          standards: ctx.knowledge.serviceStandards,
          language: statusLang,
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

  const caller = createVersionAwareToolCaller({
    sql,
    toolExecutor,
    organizationId,
    caseId,
    initialVersion: ctx.caseData.version,
  });

  const pubRes = await caller.call({
    tool: 'publish_customer_update',
    idempotencyKey: `status-inquiry-reply:${caseId}:${messageId}`,
    actor: { type: 'agent', agentId: 'concierge', runId },
    input: {
      caseId,
      conversationId: ctx.caseData.conversationId,
      body: statusText,
      language: statusLang,
      purpose: isFirstPublicReply ? 'first_reply' : 'update',
      factRefs: [{ type: 'case', id: caseId }],
    },
  });

  await sql`
    update public.agent_runs
    set status = ${pubRes.status === 'ok' ? 'succeeded' : 'failed'}, finished_at = now()
    where id = ${runId}::uuid and organization_id = ${organizationId}::uuid
  `;

  if (pubRes.status !== 'ok') {
    const isHumanTakeover = pubRes.status === 'conflict' && /human takeover/i.test(pubRes.reason);
    if (!isHumanTakeover) {
      throw new Error(`Status inquiry reply failed (${pubRes.status})`);
    }
    return { replied: false, replyMessageId: null };
  }

  return {
    replied: true,
    replyMessageId: (pubRes.output as { messageId: string }).messageId,
  };
}

/**
 * Handles a follow-up guest message on an already-handled case so the guest never meets silence
 * and `PublicCase.messages` stays up to date:
 * 1. Safety override ALWAYS checked first (even under human takeover — F-03!).
 * 2. Pure status inquiry -> fast localized status reply with real local `nextUpdateBy` (F-04).
 * 3. Substantive follow-up -> honest localized acknowledgement of the new note + case ref +
 *    assigned team + local `nextUpdateBy` (no repeated AI disclosure if case already disclosed).
 */
export async function handleGuestFollowUpMessage(params: {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  organizationId: string;
  caseId: string;
  messageId: string;
  messageBody: string;
}): Promise<{ replied: boolean; replyMessageId: string | null; escalatedForSafety: boolean }> {
  const { sql, toolExecutor, organizationId, caseId, messageId, messageBody } = params;
  const ctx = await loadCaseContextInOneRoundTrip(sql, organizationId, caseId);
  if (!ctx) {
    return { replied: false, replyMessageId: null, escalatedForSafety: false };
  }

  const detectedLang = detectGuestLanguage(
    messageBody,
    ctx.existingTriage?.language ?? ctx.reservation.preferredLanguage ?? 'en',
  )
    .slice(0, 2)
    .toLowerCase();

  const alreadyDisclosedInCase = ctx.recentMessages.some(
    (m) =>
      m.authorType === 'agent' &&
      m.visibility === 'public' &&
      (!m.caseId || m.caseId === caseId),
  );

  // 1. Immediate life-safety override ALWAYS takes precedence on follow-up messages — even under human takeover (F-03)!
  const safety = detectSafetyOrVulnerabilityOverride({
    text: messageBody,
    childrenCount: ctx.reservation.composition.children,
    infantsCount: ctx.reservation.composition.infants,
  });
  if (safety.isImmediateDanger) {
    const runRows = await sql<{ id: string }[]>`
      insert into public.agent_runs (
        organization_id, case_id, agent_id, status, model, summary, started_at
      )
      values (
        ${organizationId}::uuid,
        ${caseId}::uuid,
        'concierge',
        'running',
        'followup-safety-override',
        'Immediate safety override on guest follow-up message',
        now()
      )
      returning id
    `;
    const runId = runRows[0]?.id;
    if (!runId) return { replied: false, replyMessageId: null, escalatedForSafety: false };

    const caller = createVersionAwareToolCaller({
      sql,
      toolExecutor,
      organizationId,
      caseId,
      initialVersion: ctx.caseData.version,
    });

    await caller.call({
      tool: 'escalate_to_human',
      idempotencyKey: `followup-safety-esc:${caseId}:${messageId}`,
      actor: { type: 'agent', agentId: 'concierge', runId },
      input: {
        caseId,
        reason: `Immediate safety override on follow-up message (${safety.triggerId ?? 'SO-FIRE-GAS-CO'}): ${safety.reasons.join('; ')}`.slice(
          0,
          500,
        ),
        queue: resolveOrgDefaultQueueRef(ctx),
      },
    });

    const composed = composeFirstReply({
      language: detectedLang,
      decision: 'human_escalation',
      caseReference: ctx.caseData.reference,
      caseType: null,
      isSafetyEmergency: true,
      safetyTriggerId: safety.triggerId ?? 'SO-FIRE-GAS-CO',
      guestFirstName: ctx.reservation.guestFirstName,
      guestText: messageBody,
      catalogSummaryPhrases: ctx.knowledge.catalogSummaryPhrases ?? null,
      organizationName: ctx.organizationName,
      templates: ctx.knowledge.firstReplyTemplates,
      serviceStandards: ctx.knowledge.serviceStandards,
      timezone: ctx.timezone,
      country: ctx.country,
      emergencyNumbersByCountry: ctx.knowledge.emergencyNumbersByCountry,
      extraSecrets: getContextSecrets(ctx),
      alreadyDisclosedInConversation: alreadyDisclosedInCase,
    });

    const pubRes = await caller.call({
      tool: 'publish_customer_update',
      idempotencyKey: `followup-safety-reply:${caseId}:${messageId}`,
      actor: { type: 'agent', agentId: 'concierge', runId },
      input: {
        caseId,
        conversationId: ctx.caseData.conversationId,
        body: composed.body,
        language: detectedLang,
        purpose: alreadyDisclosedInCase ? 'update' : 'first_reply',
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
      escalatedForSafety: true,
    };
  }

  // Non-safety follow-ups yield when THIS case is under live human takeover
  if (ctx.caseData.controlMode === 'human') {
    return { replied: false, replyMessageId: null, escalatedForSafety: false };
  }

  // 2. Pure status inquiry
  if (isPureStatusInquiry(messageBody)) {
    const res = await handleGuestStatusInquiry({
      sql,
      toolExecutor,
      organizationId,
      caseId,
      messageId,
      messageBody,
    });
    return { ...res, escalatedForSafety: false };
  }

  // 3. Substantive follow-up on an already-handled case -> localized honest acknowledgement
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
  const nextLabel = formatLocalTimeForGuest(dueIso, ctx.timezone, detectedLang);
  const concreteIssue = buildDeterministicGuestIssueSummary({
    guestText: messageBody,
    intakeAnswers: ctx.intake?.summary.answers ?? null,
    catalogSummaryPhrases: ctx.knowledge.catalogSummaryPhrases ?? null,
    subcategory: ctx.caseData.subcategory,
    caseType: ctx.caseData.caseType,
    language: detectedLang,
    extraSecrets: getContextSecrets(ctx),
  });
  const quotedIssue = concreteIssue
    ? /^[A-ZÄÖÜ]/.test(concreteIssue.trim()) && !concreteIssue.trim().startsWith('"')
      ? `"${concreteIssue.trim()}"`
      : concreteIssue
    : null;
  const refWithTopic = quotedIssue
    ? `${ctx.caseData.reference} (${quotedIssue})`
    : ctx.caseData.reference;
  const team = resolveHumanTeamLabel(ctx.caseData.triageMode ?? 'human_escalation', detectedLang);

  const followUpCopy: Record<string, string> = {
    en: `Noted on case ${refWithTopic}: we have added your update to the case file for ${team}. No unconfirmed time or amount is promised yet; we will send your next update by ${nextLabel}.`,
    de: `Zu Vorgang ${refWithTopic} vermerkt: Wir haben Ihre Rückmeldung direkt für ${team} im Vorgang ergänzt. Wir sagen nichts Unbestätigtes zu und melden uns bis ${nextLabel} mit dem nächsten Stand.`,
    es: `Anotado en el caso ${refWithTopic}: hemos añadido tu actualización al expediente para ${team}. No confirmamos horarios ni importes sin verificación; te enviaremos la próxima actualización antes de las ${nextLabel}.`,
    it: `Annotato sulla pratica ${refWithTopic}: abbiamo aggiunto il suo aggiornamento per ${team}. Non confermiamo orari o importi senza verifica; il prossimo aggiornamento arriverà entro le ${nextLabel}.`,
    fr: `Noté sur le dossier ${refWithTopic} : nous avons ajouté votre précision au dossier pour ${team}. Aucun horaire ni montant n'est confirmé sans vérification ; prochaine mise à jour d'ici ${nextLabel}.`,
  };
  const rawBody = followUpCopy[detectedLang] ?? followUpCopy['en']!;
  const body =
    !alreadyDisclosedInCase && !hasAiIdentityDisclosure(rawBody)
      ? `${resolveAiDisclosureLine({
          standards: ctx.knowledge.serviceStandards,
          language: detectedLang,
          organizationName: ctx.organizationName,
        })}\n\n${rawBody}`
      : rawBody;

  const runRows = await sql<{ id: string }[]>`
    insert into public.agent_runs (
      organization_id, case_id, agent_id, status, model, summary, started_at
    )
    values (
      ${organizationId}::uuid,
      ${caseId}::uuid,
      'concierge',
      'running',
      'followup-message-handler',
      'Localized follow-up reply on already-handled case',
      now()
    )
    returning id
  `;
  const runId = runRows[0]?.id;
  if (!runId) return { replied: false, replyMessageId: null, escalatedForSafety: false };

  const caller = createVersionAwareToolCaller({
    sql,
    toolExecutor,
    organizationId,
    caseId,
    initialVersion: ctx.caseData.version,
  });
  const pubRes = await caller.call({
    tool: 'publish_customer_update',
    idempotencyKey: `followup-reply:${caseId}:${messageId}`,
    actor: { type: 'agent', agentId: 'concierge', runId },
    input: {
      caseId,
      conversationId: ctx.caseData.conversationId,
      body,
      language: detectedLang,
      purpose: alreadyDisclosedInCase ? 'update' : 'first_reply',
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
    escalatedForSafety: false,
  };
}

/**
 * Pure localized copy builder for a guided intake merged into an existing open case (D-04).
 * Explicitly informs the guest that their new report was added to the existing case reference
 * and quotes any guest note cleanly (D-09).
 */
export function buildMergedIntakeReplyBody(params: {
  language: string;
  caseReference: string;
  note: string;
  teamLabel: string;
  nextUpdateLabel: string;
}): string {
  const lang = params.language.toLowerCase().slice(0, 2);
  const cleanedNote = params.note.replace(/\s+/g, ' ').trim().slice(0, 140);
  const quotedSnippet = cleanedNote.length > 0 ? ` ("${cleanedNote}")` : '';
  const ref = params.caseReference;
  const team = params.teamLabel;
  const next = params.nextUpdateLabel;

  const copy: Record<string, string> = {
    en: `We added your new report${quotedSnippet} to your existing open case ${ref} so everything stays tracked together for ${team}. No unconfirmed time or amount is promised yet; we will send your next update by ${next}.`,
    de: `Wir haben Ihre neue Meldung${quotedSnippet} zu Ihrem bestehenden offenen Vorgang ${ref} hinzugefügt, damit alles gebündelt bei ${team} bearbeitet wird. Wir sagen nichts Unbestätigtes zu und melden uns bis ${next} mit dem nächsten Stand.`,
    es: `Hemos añadido tu nuevo aviso${quotedSnippet} a tu caso abierto existente ${ref} para que ${team} haga el seguimiento de forma conjunta. No confirmamos horarios ni importes sin verificación; te enviaremos la próxima actualización antes de las ${next}.`,
    it: `Abbiamo aggiunto la sua nuova segnalazione${quotedSnippet} alla pratica aperta esistente ${ref} così che ${team} possa gestire tutto insieme. Non confermiamo orari o importi senza verifica; il prossimo aggiornamento arriverà entro le ${next}.`,
    fr: `Nous avons ajouté votre nouveau signalement${quotedSnippet} à votre dossier ouvert existant ${ref} afin que ${team} suive l'ensemble au même endroit. Aucun horaire ni montant n'est confirmé sans vérification ; prochaine mise à jour d'ici ${next}.`,
  };
  return copy[lang] ?? copy['en']!;
}

/**
 * Handles a guided intake merged into an already-open case (D-04):
 * - Safety/immediate-danger notes trigger the immediate life-safety override first.
 * - Yields when the case is under live human takeover.
 * - Otherwise publishes a real Concierge reply stating the new report was added to the existing case.
 */
export async function handleMergedIntakeReply(params: {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  organizationId: string;
  caseId: string;
  intakeId: string;
  messageId: string | null;
  note: string;
  preferredLanguage?: string | null;
}): Promise<{ replied: boolean; replyMessageId: string | null }> {
  const { sql, toolExecutor, organizationId, caseId, intakeId, messageId, note } = params;
  const ctx = await loadCaseContextInOneRoundTrip(sql, organizationId, caseId);
  if (!ctx) return { replied: false, replyMessageId: null };

  // Life-safety override ALWAYS runs first, even on a merged intake
  const safety = detectSafetyOrVulnerabilityOverride({ text: note });
  if (safety.isImmediateDanger) {
    const res = await handleGuestFollowUpMessage({
      sql,
      toolExecutor,
      organizationId,
      caseId,
      messageId: messageId ?? intakeId,
      messageBody: note,
    });
    return { replied: res.replied, replyMessageId: res.replyMessageId };
  }

  if (ctx.caseData.controlMode === 'human') {
    return { replied: false, replyMessageId: null };
  }

  const fallbackLang = (
    params.preferredLanguage ??
    ctx.existingTriage?.language ??
    ctx.reservation.preferredLanguage ??
    'en'
  )
    .toLowerCase()
    .slice(0, 2);
  const detectedLang = detectGuestLanguage(note, fallbackLang).toLowerCase().slice(0, 2);
  const validLang = /^[a-z]{2}$/.test(detectedLang) ? detectedLang : 'en';

  const priorAgentRows = await sql<{ ok: number }[]>`
    select 1 as ok from public.messages
    where case_id = ${caseId}::uuid
      and organization_id = ${organizationId}::uuid
      and author_type = 'agent'
      and visibility = 'public'
    limit 1
  `;
  const alreadyDisclosedInCase = priorAgentRows.length > 0;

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
  const nextLabel = formatLocalTimeForGuest(dueIso, ctx.timezone, validLang);
  const team = resolveHumanTeamLabel(ctx.caseData.triageMode ?? 'human_escalation', validLang);

  const safeNote = redactSensitiveText(note, getContextSecrets(ctx));
  const rawBody = buildMergedIntakeReplyBody({
    language: validLang,
    caseReference: ctx.caseData.reference,
    note: safeNote,
    teamLabel: team,
    nextUpdateLabel: nextLabel,
  });
  const body =
    !alreadyDisclosedInCase && !hasAiIdentityDisclosure(rawBody)
      ? `${resolveAiDisclosureLine({
          standards: ctx.knowledge.serviceStandards,
          language: validLang,
          organizationName: ctx.organizationName,
        })}\n\n${rawBody}`
      : rawBody;

  const runRows = await sql<{ id: string }[]>`
    insert into public.agent_runs (
      organization_id, case_id, agent_id, status, model, summary, started_at
    )
    values (
      ${organizationId}::uuid,
      ${caseId}::uuid,
      'concierge',
      'running',
      'merged-intake-handler',
      'Localized merge acknowledgement for additional guided intake',
      now()
    )
    returning id
  `;
  const runId = runRows[0]?.id;
  if (!runId) return { replied: false, replyMessageId: null };

  const caller = createVersionAwareToolCaller({
    sql,
    toolExecutor,
    organizationId,
    caseId,
    initialVersion: ctx.caseData.version,
  });
  const pubRes = await caller.call({
    tool: 'publish_customer_update',
    idempotencyKey: `merged-intake-reply:${caseId}:${intakeId}`,
    actor: { type: 'agent', agentId: 'concierge', runId },
    input: {
      caseId,
      conversationId: ctx.caseData.conversationId,
      body,
      language: validLang,
      purpose: alreadyDisclosedInCase ? 'update' : 'first_reply',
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
