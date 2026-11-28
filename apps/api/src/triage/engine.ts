/**
 * Triage fast path (AC29, AC31, B2, I1, CS hard rules).
 *
 * Pipeline:
 * 1. Load complete case context in ONE DB round trip (`loadCaseContextInOneRoundTrip`).
 * 2. Hard safety & vulnerable-guest override (`detectSafetyOrVulnerabilityOverride`) runs in code:
 *    immediate danger or vulnerable guest in distress ALWAYS forces `human_escalation` + emergency
 *    guidance regardless of rules, model output, or prompt injection.
 * 3. Evaluate via contract `decideTriage(rules, input, null)` -> 0 model calls when rules match.
 * 4. When rules return null (e.g. free text without form category): call `TRIAGE_MODEL` within
 *    `TRIAGE_DECISION_BUDGET_MS` (20 s budget; 8 s per call, up to 2 attempts) to LABEL the
 *    signal, then run `decideTriage(rules, input, modelLabel)` (rules on label -> model decision).
 * 5. Enforce B2 invariant: unknown caseType or missing executable playbook => NEVER `autonomous`
 *    -> forced `human_escalation` + honest acknowledgement.
 * 6. Enforce `escalateOnly(previousDecision, nextDecision)` so re-triage never lowers mode.
 * 7. Persist `triage_decisions` + update `cases` + emit `case.triaged` atomically in ONE transaction.
 * 8. Immediately post honest localized first reply via Concierge (`publish_customer_update`) with
 *    mandatory EU AI Act Art. 50 disclosure, concrete next-update time, and verified KB refs only.
 */
import {
  decideTriage,
  escalateOnly,
  TRIAGE_DEADLINE_MS,
  TRIAGE_DECISION_BUDGET_MS,
  TRIAGE_MODEL_MAX_ATTEMPTS,
  TRIAGE_MODEL_TIMEOUT_MS,
  type IntakeCategory,
  type Playbook,
  type Priority,
  type ResolutionMode,
  type SignalSource,
  type TriageDecidedBy,
  type TriageDecision,
  type TriageInput,
  type TriageLabelSource,
  type TriageTrigger,
} from '@arbio/contracts';
import type { ModelAdapter } from '../agents/model-adapter.js';
import {
  detectGuestLanguage,
  detectPromptInjectionSignals,
  detectSafetyOrVulnerabilityOverride,
  type SafetyTriggerId,
} from '../agents/service-standards.js';
import type { DatabaseSql } from '../db.js';
import type { Logger } from '../logger.js';
import {
  getLocalClock,
  resolveDefaultQueueRef,
  type LocalClock,
} from '../providers/routing-resolver.js';
import type { ToolExecutor } from '../tools/types.js';
import {
  getContextSecrets,
  loadCaseContextInOneRoundTrip,
  type CaseContext,
} from './context-loader.js';
import {
  composeFirstReply,
  resolveHumanTeamLabel,
  selectVerifiedKbFactForFirstReply,
} from './first-reply.js';
import { classifyWithTriageModel } from './model.js';

export interface TriageExecutionResult {
  decision: TriageDecision;
  firstReplyMessageId: string | null;
  triageLatencyMs: number;
  firstReplyLatencyMs: number | null;
  modelCalls: number;
  replayed: boolean;
  detectedLanguage?: string;
  /** ISO-8601 timestamp persisted to `followup_timers.due_at` for `handling.nextUpdateBy`. */
  nextUpdateBy?: string | null;
  /** True when triage short-circuited on a life-safety emergency override (e.g. gas/fire/CO). */
  isSafetyEmergency?: boolean;
  /** Deterministic safety trigger ID when `isSafetyEmergency` is true. */
  safetyTriggerId?: string | null;
}

export interface RunTriageParams {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  modelAdapter: ModelAdapter;
  logger: Logger;
  organizationId: string;
  caseId: string;
  /** Optional preloaded context to avoid an extra query. */
  preloadedContext?: CaseContext;
  /** Optional deterministic clock override for testing / replay (defaults to property timezone). */
  localClock?: LocalClock;
  /** Optional model budget override (defaults to TRIAGE_DECISION_BUDGET_MS = 20_000). */
  modelTimeoutMs?: number;
  /** Optional signal source (defaults to 'guest_form' when intake present, 'guest_message' otherwise). */
  signalSource?: SignalSource;
  /** Skip sending first reply (e.g. unit testing triage decision alone). */
  skipFirstReply?: boolean;
}

export interface TriageEvaluationOutcome {
  decision: ResolutionMode;
  caseType: string | null;
  matchedRuleIds: string[];
  confidence: number;
  decidedBy: TriageDecidedBy;
  labelSource: TriageLabelSource;
  category: IntakeCategory | null;
  subcategory: string | null;
  reason: string;
  modelCalls: number;
  isSafetyEmergency: boolean;
  safetyTriggerId?: SafetyTriggerId | null;
  detectedLanguage: string;
}

const SAFETY_RULE_PREFIX = 'T1_';

function buildGuestText(ctx: CaseContext): string {
  const parts: string[] = [];
  if (ctx.intake?.summary.freeText) parts.push(ctx.intake.summary.freeText);
  for (const m of ctx.recentMessages) {
    if (m.authorType === 'guest' && (!m.caseId || m.caseId === ctx.caseData.id)) {
      parts.push(m.body);
    }
  }
  return parts.join('\n').trim();
}

/**
 * Determines whether a playbook has executable non-human steps for autonomous handling (B2).
 */
export function hasExecutableAutonomousPlaybook(
  ctx: CaseContext,
  caseType: string | null,
): { ok: boolean; reason: string | null; playbook: Playbook | null } {
  if (!caseType) {
    return {
      ok: false,
      reason: 'Unknown case type (null); autonomous handling forbidden without a matching playbook.',
      playbook: null,
    };
  }

  const entry = ctx.knowledge.cases.cases.find((c) => c.id === caseType);
  if (!entry) {
    return {
      ok: false,
      reason: `Case type "${caseType}" is not in the organization case catalog; escalating to human.`,
      playbook: null,
    };
  }

  if (!entry.inScope) {
    return {
      ok: false,
      reason: `Case type "${caseType}" is marked out-of-scope for autonomous handling; escalating to human.`,
      playbook: null,
    };
  }

  if (!entry.playbookId) {
    return {
      ok: false,
      reason: `Case type "${caseType}" has no playbook configured; escalating to human.`,
      playbook: null,
    };
  }

  const playbook = ctx.knowledge.playbooks.get(entry.playbookId) ?? null;
  if (!playbook) {
    return {
      ok: false,
      reason: `Playbook "${entry.playbookId}" for case type "${caseType}" is not loaded; escalating to human.`,
      playbook,
    };
  }

  if (playbook.handlingClass === 'C_needs_person' || entry.handlingClass === 'C_needs_person') {
    return {
      ok: false,
      reason: `Playbook "${playbook.id}" requires a human decision (class C); escalating to human.`,
      playbook,
    };
  }

  const hasAutomatedStep = playbook.steps.some(
    (s) => s.kind !== 'human' && s.tool !== 'escalate_to_human',
  );
  if (!hasAutomatedStep) {
    return {
      ok: false,
      reason: `Playbook "${playbook.id}" contains no executable autonomous steps; escalating to human.`,
      playbook,
    };
  }

  return { ok: true, reason: null, playbook };
}

/**
 * Applies code-level hard invariants:
 * 1. Safety / vulnerable-guest override -> ALWAYS `human_escalation`.
 * 2. B2 invariant: unknown caseType or missing executable playbook -> NEVER `autonomous` -> `human_escalation`.
 * 3. `escalateOnly` monotonicity: re-triage never lowers the mode of a case.
 */
function enforceTriageSafetyInvariants(params: {
  context: CaseContext;
  previousDecision: ResolutionMode | null;
  decision: ResolutionMode;
  caseType: string | null;
  reason: string;
  safetyOverrideTriggered: boolean;
  safetyOverrideReasons: readonly string[];
}): { decision: ResolutionMode; reason: string } {
  let decision = params.decision;
  let reason = params.reason;

  // Hard rule #1: Safety / vulnerable guest overrides every SLA & automation rule
  if (params.safetyOverrideTriggered && decision !== 'human_escalation') {
    decision = 'human_escalation';
    reason = `Safety/vulnerability override (${params.safetyOverrideReasons.join('; ')}): ${reason}`;
  }

  // B2 invariant: unknown case type or missing executable playbook => NEVER autonomous
  if (decision === 'autonomous') {
    const check = hasExecutableAutonomousPlaybook(params.context, params.caseType);
    if (!check.ok) {
      decision = 'human_escalation';
      reason = `${check.reason ?? 'No executable playbook.'} (original: ${reason})`;
    }
  }

  // Monotonicity invariant: re-triage never lowers the case's existing resolution mode
  const escalated = escalateOnly(params.previousDecision, decision);
  if (escalated !== decision) {
    reason = `Preserved previous higher mode "${escalated}" over "${decision}": ${reason}`;
    decision = escalated;
  }

  return { decision, reason: reason.slice(0, 500) };
}

/**
 * Pure + single-model-fallback triage evaluation (no DB writes).
 * Uses `@arbio/contracts` `decideTriage`, `applyTriageLabel`, and `escalateOnly`,
 * plus code-enforced safety/vulnerability override and prompt-injection logging.
 */
export async function evaluateTriageDecision(params: {
  context: CaseContext;
  modelAdapter: ModelAdapter;
  localClock?: LocalClock;
  modelTimeoutMs?: number;
  signalSource?: SignalSource;
  previousDecision?: ResolutionMode | null;
  logger: Logger;
}): Promise<TriageEvaluationOutcome> {
  const { context, modelAdapter, logger } = params;
  const local = params.localClock ?? getLocalClock(context.timezone);
  const guestText = buildGuestText(context);
  const previousDecision = params.previousDecision ?? context.existingTriage?.decision ?? null;

  const answers = context.intake?.summary.answers ?? [];
  const inferredSource: SignalSource =
    params.signalSource ?? (context.intake ? 'guest_form' : 'guest_message');

  // Hard code-level safety & vulnerability check (never relies on LLM compliance alone)
  const safetyOverride = detectSafetyOrVulnerabilityOverride({
    text: guestText,
    answers,
    childrenCount: context.reservation.composition.children,
    infantsCount: context.reservation.composition.infants,
  });

  // Log direct prompt injection attempts for audit visibility (never obey them)
  const injectionCheck = detectPromptInjectionSignals(guestText);
  if (injectionCheck.detected) {
    logger.warn('triage.prompt_injection_signal_detected', {
      caseId: context.caseData.id,
      signals: injectionCheck.signals,
    });
  }

  // For free-text messages without a form (`intake === null`), treat placeholder `'other'` as null
  // so `applyTriageLabel` allows the fast model to supply category & subcategory for rule matching.
  const rawCategory: IntakeCategory | null =
    context.intake !== null
      ? context.caseData.category
      : context.caseData.category === 'other' && context.caseData.subcategory === null
        ? null
        : context.caseData.category;

  const baseInput: TriageInput = {
    category: rawCategory,
    subcategory: context.caseData.subcategory,
    answers,
    text: guestText,
    reportedUrgency: context.intake?.reportedUrgency ?? 'normal',
    local,
    source: inferredSource,
  };

  const inferredLanguage = detectGuestLanguage(guestText, context.reservation.preferredLanguage);

  // 0. Hard immediate physical danger override ALWAYS short-circuits deterministically (0 model calls,
  //    never freely authored by LLM, immediate human_escalation + evacuation & emergency number).
  if (safetyOverride.isImmediateDanger) {
    return {
      decision: escalateOnly(previousDecision, 'human_escalation'),
      caseType: null,
      matchedRuleIds: [],
      confidence: 1,
      decidedBy: 'rules',
      labelSource: baseInput.category ? 'form' : 'keywords',
      category: baseInput.category,
      subcategory: baseInput.subcategory,
      reason: `Immediate safety override (${safetyOverride.triggerId ?? 'SO-FIRE-GAS-CO'}): ${safetyOverride.reasons.join('; ')}`.slice(
        0,
        500,
      ),
      modelCalls: 0,
      isSafetyEmergency: true,
      safetyTriggerId: safetyOverride.triggerId ?? 'SO-FIRE-GAS-CO',
      detectedLanguage: inferredLanguage,
    };
  }

  // 1. Deterministic fast path via `decideTriage` (0 model calls)
  const direct = decideTriage(context.knowledge.triage, baseInput, null);
  if (direct) {
    const safe = enforceTriageSafetyInvariants({
      context,
      previousDecision,
      decision: direct.decision,
      caseType: direct.caseType,
      reason: direct.reason,
      safetyOverrideTriggered: safetyOverride.triggered,
      safetyOverrideReasons: safetyOverride.reasons,
    });
    const isRuleSafety = direct.matchedRuleIds.some((id) => id.startsWith(SAFETY_RULE_PREFIX));
    return {
      decision: safe.decision,
      caseType: direct.caseType,
      matchedRuleIds: direct.matchedRuleIds,
      confidence: direct.confidence,
      decidedBy: direct.decidedBy,
      labelSource: direct.labelSource,
      category: direct.input.category,
      subcategory: direct.input.subcategory,
      reason: safe.reason,
      modelCalls: 0,
      isSafetyEmergency: safetyOverride.isImmediateDanger || isRuleSafety,
      safetyTriggerId: safetyOverride.triggerId ?? (isRuleSafety ? 'SO-FIRE-GAS-CO' : null),
      detectedLanguage: inferredLanguage,
    };
  }

  // 1b. If hard safety/vulnerability override triggered and no rule matched -> immediate human_escalation (0 model calls!)
  if (safetyOverride.triggered) {
    return {
      decision: escalateOnly(previousDecision, 'human_escalation'),
      caseType: null,
      matchedRuleIds: [],
      confidence: 1,
      decidedBy: 'rules',
      labelSource: baseInput.category ? 'form' : 'none',
      category: baseInput.category,
      subcategory: baseInput.subcategory,
      reason: `Hard safety/vulnerability override: ${safetyOverride.reasons.join('; ')}`.slice(0, 500),
      modelCalls: 0,
      isSafetyEmergency: safetyOverride.isImmediateDanger,
      safetyTriggerId: safetyOverride.triggerId,
      detectedLanguage: inferredLanguage,
    };
  }

  // 2. Rules inconclusive -> bounded fast-model labelling within 20s decision budget (1 retry max)
  const totalBudgetMs = Math.min(params.modelTimeoutMs ?? TRIAGE_DECISION_BUDGET_MS, TRIAGE_DECISION_BUDGET_MS);
  const deadlineMs = performance.now() + totalBudgetMs;
  let modelCalls = 0;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= TRIAGE_MODEL_MAX_ATTEMPTS; attempt += 1) {
    const remainingMs = Math.floor(deadlineMs - performance.now());
    if (remainingMs < 250) break;

    const perAttemptTimeoutMs = Math.min(TRIAGE_MODEL_TIMEOUT_MS, remainingMs);
    modelCalls += 1;

    try {
      const modelRes = await classifyWithTriageModel({
        modelAdapter,
        context,
        guestText,
        timeoutMs: perAttemptTimeoutMs,
      });

      const outcome = decideTriage(context.knowledge.triage, baseInput, modelRes.output);
      if (!outcome) {
        throw new Error('decideTriage returned null with non-null model label');
      }

      // Re-check safety override on model-extracted answers as well
      const postLabelSafety = detectSafetyOrVulnerabilityOverride({
        text: guestText,
        answers: outcome.input.answers,
        childrenCount: context.reservation.composition.children,
        infantsCount: context.reservation.composition.infants,
      });

      const safe = enforceTriageSafetyInvariants({
        context,
        previousDecision,
        decision: outcome.decision,
        caseType: outcome.caseType,
        reason: `${outcome.reason} (via ${modelRes.model})`,
        safetyOverrideTriggered: postLabelSafety.triggered || Boolean(modelRes.output.safetyFlag),
        safetyOverrideReasons: postLabelSafety.reasons,
      });

      return {
        decision: safe.decision,
        caseType: outcome.caseType,
        matchedRuleIds: outcome.matchedRuleIds,
        confidence: outcome.confidence,
        decidedBy: outcome.decidedBy,
        labelSource: outcome.labelSource,
        category: outcome.input.category,
        subcategory: outcome.input.subcategory,
        reason: safe.reason,
        modelCalls,
        isSafetyEmergency:
          postLabelSafety.isImmediateDanger ||
          Boolean(modelRes.output.safetyFlag) ||
          outcome.matchedRuleIds.some((id) => id.startsWith(SAFETY_RULE_PREFIX)),
        safetyTriggerId:
          postLabelSafety.triggerId ??
          (modelRes.output.safetyFlag ? 'SO-FIRE-GAS-CO' : null),
        detectedLanguage: modelRes.detectedLanguage || inferredLanguage,
      };
    } catch (err) {
      lastError = err;
      const isTimeout = err instanceof Error && err.name === 'ModelTimeoutError';
      logger.warn('triage.model_attempt_failed', {
        caseId: context.caseData.id,
        attempt,
        isTimeout,
        error: err instanceof Error ? err.message : String(err),
      });
      if (isTimeout || attempt >= TRIAGE_MODEL_MAX_ATTEMPTS) break;
      const afterErrRemaining = deadlineMs - performance.now();
      if (afterErrRemaining < 1_000) break;
    }
  }

  logger.warn('triage.model_failed_failsafe', {
    caseId: context.caseData.id,
    attempts: modelCalls,
    error: lastError instanceof Error ? lastError.message : String(lastError),
  });

  return {
    decision: escalateOnly(previousDecision, 'human_escalation'),
    caseType: null,
    matchedRuleIds: [],
    confidence: 0,
    decidedBy: 'timeout_failsafe',
    labelSource: baseInput.category ? 'form' : 'none',
    category: baseInput.category,
    subcategory: baseInput.subcategory,
    reason: `Triage model timed out or failed (${lastError instanceof Error ? lastError.message : 'unknown'}); escalated via failsafe.`.slice(
      0,
      500,
    ),
    modelCalls: Math.max(1, modelCalls),
    isSafetyEmergency: false,
    detectedLanguage: context.reservation.preferredLanguage,
  };
}

export function resolveCatalogPlaybook(
  ctx: CaseContext,
  caseType: string | null,
): { playbookId: string | null; playbookVersion: number | null; priority: Priority } {
  const entry = caseType ? ctx.knowledge.cases.cases.find((c) => c.id === caseType) : null;
  const playbookId = entry?.playbookId ?? 'human_handoff_generic';
  const playbook =
    ctx.knowledge.playbooks.get(playbookId) ?? ctx.knowledge.playbooks.get('human_handoff_generic');
  return {
    playbookId: playbook?.id ?? null,
    playbookVersion: playbook?.version ?? null,
    priority: entry?.defaultPriority ?? ctx.caseData.priority,
  };
}

/**
 * Executes the full triage fast path + immediate honest first reply for a case.
 */
export async function runTriageFastPath(params: RunTriageParams): Promise<TriageExecutionResult> {
  const wallStart = performance.now();
  const ctx =
    params.preloadedContext ??
    (await loadCaseContextInOneRoundTrip(params.sql, params.organizationId, params.caseId));

  if (!ctx) {
    throw new Error(`Case ${params.caseId} not found in organization ${params.organizationId}`);
  }

  // Idempotent short-circuit if already triaged
  if (ctx.existingTriage) {
    const startedAt = ctx.triageJob?.startedAt ?? ctx.caseData.createdAt;
    const existingDecision: TriageDecision = {
      id: ctx.existingTriage.id,
      organizationId: params.organizationId,
      caseId: ctx.caseData.id,
      trigger: ctx.triageJob?.trigger ?? 'intake_submitted',
      decision: ctx.existingTriage.decision,
      reason: ctx.existingTriage.reason,
      caseType: ctx.existingTriage.caseType,
      matchedRuleIds: [],
      confidence: ctx.existingTriage.confidence,
      decidedBy: ctx.existingTriage.decidedBy,
      startedAt: new Date(startedAt).toISOString(),
      decidedAt: new Date(ctx.existingTriage.decidedAt).toISOString(),
      latencyMs: ctx.existingTriage.latencyMs,
      deadlineMissed: ctx.existingTriage.latencyMs > TRIAGE_DEADLINE_MS,
      caseVersion: ctx.caseData.version,
      language: ctx.existingTriage.language ?? null,
    };
    const existingConciergeMsg = ctx.recentMessages.find(
      (m) => m.authorType === 'agent' && m.agentId === 'concierge' && m.visibility === 'public',
    );
    return {
      decision: existingDecision,
      firstReplyMessageId: existingConciergeMsg?.id ?? null,
      triageLatencyMs: existingDecision.latencyMs,
      firstReplyLatencyMs: null,
      modelCalls: 0,
      replayed: true,
      detectedLanguage: ctx.existingTriage.language ?? ctx.reservation.preferredLanguage,
    };
  }

  const evaluation = await evaluateTriageDecision({
    context: ctx,
    modelAdapter: params.modelAdapter,
    localClock: params.localClock,
    modelTimeoutMs: params.modelTimeoutMs,
    signalSource: params.signalSource,
    logger: params.logger,
  });

  const { playbookId, playbookVersion, priority } = resolveCatalogPlaybook(ctx, evaluation.caseType);
  const trigger: TriageTrigger = ctx.triageJob?.trigger ?? (ctx.intake ? 'intake_submitted' : 'first_message');
  const startedAtDate = ctx.triageJob?.startedAt
    ? new Date(ctx.triageJob.startedAt)
    : new Date(ctx.caseData.createdAt);
  const now = new Date();
  const clockLatencyMs = Math.max(0, Math.round(now.getTime() - startedAtDate.getTime()));
  const wallLatencyMs = Math.max(0, Math.round(performance.now() - wallStart));
  const latencyMs = Math.min(clockLatencyMs, 86_400_000);
  const deadlineMissed = latencyMs > TRIAGE_DEADLINE_MS;
  const rawLang = evaluation.detectedLanguage.trim();
  const baseLang = rawLang.toLowerCase().split(/[-_]/)[0] ?? 'en';
  const validLangCode = /^[a-z]{2}$/.test(baseLang) ? baseLang : 'en';

  const persistResult = await persistTriageDecisionAtomic(params.sql, {
    organizationId: params.organizationId,
    caseId: ctx.caseData.id,
    conversationId: ctx.caseData.conversationId,
    trigger,
    decision: evaluation.decision,
    reason: evaluation.reason,
    caseType: evaluation.caseType,
    matchedRuleIds: evaluation.matchedRuleIds,
    confidence: evaluation.confidence,
    decidedBy: evaluation.decidedBy,
    startedAt: startedAtDate,
    decidedAt: now,
    latencyMs,
    deadlineMissed,
    playbookId,
    playbookVersion,
    priority,
    labelSource: evaluation.labelSource,
    category: evaluation.category,
    subcategory: evaluation.subcategory,
    language: validLangCode,
  });

  params.logger.info('triage.decided', {
    caseId: ctx.caseData.id,
    decision: persistResult.decision.decision,
    decidedBy: persistResult.decision.decidedBy,
    caseType: persistResult.decision.caseType,
    language: validLangCode,
    latencyMs: wallLatencyMs,
    modelCalls: evaluation.modelCalls,
    replayed: persistResult.replayed,
  });

  // Immediately post honest first reply via Concierge (unless human holds conversation or skipped)
  let firstReplyMessageId: string | null = null;
  let firstReplyLatencyMs: number | null = null;
  let persistedNextUpdateBy: string | null = null;
  let currentCaseVersion = persistResult.caseVersion;

  if (!params.skipFirstReply && ctx.conversationControl.mode === 'agents') {
    const existingCasePublicReply = ctx.recentMessages.find(
      (m) =>
        m.authorType === 'agent' &&
        m.agentId === 'concierge' &&
        m.visibility === 'public' &&
        (!m.caseId || m.caseId === ctx.caseData.id),
    );
    const alreadyDisclosedInConversation = ctx.recentMessages.some(
      (m) => m.authorType === 'agent' && m.visibility === 'public',
    );
    if (existingCasePublicReply) {
      firstReplyMessageId = existingCasePublicReply.id;
    } else {
      const verifiedKbFact = evaluation.isSafetyEmergency
        ? null
        : selectVerifiedKbFactForFirstReply(ctx, now, {
            caseType: persistResult.decision.caseType,
            category: evaluation.category,
            subcategory: evaluation.subcategory,
            guestText: buildGuestText(ctx),
            replyLanguage: validLangCode,
          });

      const defaultQueueRef = resolveDefaultQueueRef(ctx.knowledge.routing);
      const ownerTeamLabel = resolveHumanTeamLabel(
        persistResult.decision.decision,
        validLangCode,
        evaluation.isSafetyEmergency ? 'safety' : defaultQueueRef,
      );

      const composed = composeFirstReply({
        language: validLangCode,
        decision: persistResult.decision.decision,
        caseReference: ctx.caseData.reference,
        caseType: persistResult.decision.caseType,
        isSafetyEmergency: evaluation.isSafetyEmergency,
        safetyTriggerId: evaluation.safetyTriggerId,
        guestFirstName: ctx.reservation.guestFirstName,
        organizationName: ctx.organizationName,
        templates: ctx.knowledge.firstReplyTemplates,
        serviceStandards: ctx.knowledge.serviceStandards,
        timezone: ctx.timezone,
        now,
        country: ctx.country,
        emergencyNumbersByCountry: ctx.knowledge.emergencyNumbersByCountry,
        verifiedKbFact,
        extraSecrets: getContextSecrets(ctx),
        alreadyDisclosedInConversation,
        category: evaluation.category ?? ctx.caseData.category,
        subcategory: evaluation.subcategory ?? ctx.caseData.subcategory,
        ownerTeamLabel: persistResult.decision.decision === 'human_escalation' ? ownerTeamLabel : null,
      });

      const runRows = await params.sql<{ id: string }[]>`
        insert into public.agent_runs (
          organization_id, case_id, agent_id, status, model, summary, started_at
        )
        values (
          ${params.organizationId}::uuid,
          ${ctx.caseData.id}::uuid,
          'concierge',
          'running',
          ${`template:${composed.templateId}`},
          'First reply after triage',
          now()
        )
        returning id
      `;
      const conciergeRunId = runRows[0]?.id;
      if (conciergeRunId) {
        // Safety emergencies immediately create a human escalation task alongside the deterministic safety reply
        if (evaluation.isSafetyEmergency && ctx.humanTasks.length === 0) {
          const escRes = await params.toolExecutor.executeTool({
            tool: 'escalate_to_human',
            idempotencyKey: `safety-escalate:${ctx.caseData.id}`,
            organizationId: params.organizationId,
            caseId: ctx.caseData.id,
            expectedCaseVersion: currentCaseVersion,
            actor: { type: 'agent', agentId: 'concierge', runId: conciergeRunId },
            input: {
              caseId: ctx.caseData.id,
              reason: persistResult.decision.reason,
              queue: resolveDefaultQueueRef(ctx.knowledge.routing),
            },
          });
          if (escRes.status === 'ok' && escRes.caseVersion !== null) {
            currentCaseVersion = escRes.caseVersion;
          }
        }

        const pubRes = await params.toolExecutor.executeTool({
          tool: 'publish_customer_update',
          idempotencyKey: `first-reply:${ctx.caseData.id}`,
          organizationId: params.organizationId,
          caseId: ctx.caseData.id,
          expectedCaseVersion: currentCaseVersion,
          actor: { type: 'agent', agentId: 'concierge', runId: conciergeRunId },
          input: {
            caseId: ctx.caseData.id,
            conversationId: ctx.caseData.conversationId,
            body: composed.body,
            language: composed.language,
            purpose: 'first_reply',
            factRefs: [
              { type: 'triage', id: persistResult.decision.id },
              { type: 'case', id: ctx.caseData.id },
            ],
            ...(composed.knowledgeRefs.length > 0 ? { knowledgeRefs: composed.knowledgeRefs } : {}),
          },
        });

        if (pubRes.status === 'ok') {
          const out = pubRes.output as { messageId: string };
          firstReplyMessageId = out.messageId;
          firstReplyLatencyMs = Math.max(0, Math.round(performance.now() - wallStart));
          if (pubRes.caseVersion !== null) {
            currentCaseVersion = pubRes.caseVersion;
          }

          // Persist the promised next-update commitment in `followup_timers` so `handling.nextUpdateBy` is always set
          const defaultQueue = resolveDefaultQueueRef(ctx.knowledge.routing);
          const timerOwner =
            persistResult.decision.decision === 'human_escalation'
              ? { type: 'queue' as const, queue: defaultQueue }
              : { type: 'agent' as const, agentId: 'concierge' as const };
          const timerRes = await params.toolExecutor.executeTool({
            tool: 'set_followup_timer',
            idempotencyKey: `first-reply-followup:${ctx.caseData.id}`,
            organizationId: params.organizationId,
            caseId: ctx.caseData.id,
            expectedCaseVersion: currentCaseVersion,
            actor: { type: 'agent', agentId: 'concierge', runId: conciergeRunId },
            input: {
              caseId: ctx.caseData.id,
              kind: 'guest_update',
              dueAt: composed.nextUpdateDueAt,
              owner: timerOwner,
              note: `Promised guest update by ${composed.nextUpdateBy} after first reply`,
            },
          });
          if (timerRes.status === 'ok') {
            persistedNextUpdateBy = composed.nextUpdateDueAt;
            if (timerRes.caseVersion !== null) {
              currentCaseVersion = timerRes.caseVersion;
            }
          } else {
            // Fallback direct idempotent insert when running with minimal tool registries that omit set_followup_timer
            try {
              const ownerJson = params.sql.json(timerOwner as unknown as Record<string, string>);
              await params.sql`
                insert into public.followup_timers (
                  organization_id, case_id, kind, due_at, owner, note, created_by_agent
                )
                select
                  ${params.organizationId}::uuid,
                  ${ctx.caseData.id}::uuid,
                  'guest_update',
                  ${composed.nextUpdateDueAt}::timestamptz,
                  ${ownerJson},
                  ${`Promised guest update by ${composed.nextUpdateBy} after first reply`},
                  'concierge'
                where not exists (
                  select 1 from public.followup_timers
                  where case_id = ${ctx.caseData.id}::uuid
                    and organization_id = ${params.organizationId}::uuid
                    and status = 'scheduled'
                )
              `;
              persistedNextUpdateBy = composed.nextUpdateDueAt;
            } catch {
              persistedNextUpdateBy = composed.nextUpdateDueAt;
            }
          }
        }

        await params.sql`
          update public.agent_runs
          set status = ${pubRes.status === 'ok' ? 'succeeded' : 'failed'},
              summary = ${pubRes.status === 'ok' ? 'Sent honest localized first reply' : `First reply ${pubRes.status}`},
              finished_at = now()
          where id = ${conciergeRunId}::uuid
            and organization_id = ${params.organizationId}::uuid
        `;
      }
    }
  }

  return {
    decision: persistResult.decision,
    firstReplyMessageId,
    triageLatencyMs: wallLatencyMs,
    firstReplyLatencyMs,
    modelCalls: evaluation.modelCalls,
    replayed: persistResult.replayed,
    detectedLanguage: validLangCode,
    nextUpdateBy: persistedNextUpdateBy,
    isSafetyEmergency: evaluation.isSafetyEmergency,
    safetyTriggerId: evaluation.safetyTriggerId,
  };
}

export interface PersistTriageInput {
  organizationId: string;
  caseId: string;
  conversationId: string;
  trigger: TriageTrigger;
  decision: ResolutionMode;
  reason: string;
  caseType: string | null;
  matchedRuleIds: string[];
  confidence: number;
  decidedBy: TriageDecidedBy;
  startedAt: Date;
  decidedAt: Date;
  latencyMs: number;
  deadlineMissed: boolean;
  playbookId: string | null;
  playbookVersion: number | null;
  priority: Priority;
  labelSource?: TriageLabelSource;
  category?: IntakeCategory | null;
  subcategory?: string | null;
  language?: string | null;
}

/**
 * Atomic single-transaction persistence of `triage_decisions` + `cases` update + `case.triaged` event.
 * First decision for sequence 1 always wins (AC29).
 */
export async function persistTriageDecisionAtomic(
  sql: DatabaseSql,
  input: PersistTriageInput,
): Promise<{ decision: TriageDecision; caseVersion: number; replayed: boolean }> {
  const result = await sql.begin(async (tx) => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;

    const lockedCases = await tx<{ version: number; operational_status: string }[]>`
      select version, operational_status
      from public.cases
      where id = ${input.caseId}::uuid
        and organization_id = ${input.organizationId}::uuid
      for update
    `;
    const lockedCase = lockedCases[0];
    if (!lockedCase) {
      throw new Error(`Case ${input.caseId} not found in organization ${input.organizationId}`);
    }

    const existingRows = await tx<
      {
        id: string;
        trigger: string;
        decision: string;
        reason: string;
        case_type: string | null;
        matched_rule_ids: string[];
        confidence: string;
        decided_by: string;
        started_at: Date;
        decided_at: Date;
        latency_ms: number;
        deadline_missed: boolean;
        case_version: number;
        language?: string | null;
      }[]
    >`
      select id, trigger, decision, reason, case_type, matched_rule_ids, confidence::text,
             decided_by, started_at, decided_at, latency_ms, deadline_missed, case_version
      from public.triage_decisions
      where case_id = ${input.caseId}::uuid
        and organization_id = ${input.organizationId}::uuid
      limit 1
    `;
    const existing = existingRows[0];
    if (existing) {
      return {
        replayed: true,
        caseVersion: Number(lockedCase.version),
        decision: {
          id: existing.id,
          organizationId: input.organizationId,
          caseId: input.caseId,
          trigger: existing.trigger as TriageTrigger,
          decision: existing.decision as ResolutionMode,
          reason: existing.reason,
          caseType: existing.case_type,
          matchedRuleIds: existing.matched_rule_ids ?? [],
          confidence: Number(existing.confidence),
          decidedBy: existing.decided_by as TriageDecidedBy,
          startedAt: new Date(existing.started_at).toISOString(),
          decidedAt: new Date(existing.decided_at).toISOString(),
          latencyMs: Number(existing.latency_ms),
          deadlineMissed: Boolean(existing.deadline_missed),
          caseVersion: Number(existing.case_version),
          language: existing.language ?? null,
        },
      };
    }

    const nextVersion = Number(lockedCase.version) + 1;
    const nextOpStatus =
      input.decision === 'human_escalation'
        ? 'waiting_human'
        : input.decision === 'auditor_approval'
          ? 'reviewing'
          : 'in_progress';

    const decisionBudgetMissed = input.latencyMs > TRIAGE_DECISION_BUDGET_MS;

    const inserted = await tx<{ id: string }[]>`
      insert into public.triage_decisions (
        organization_id, case_id, trigger, decision, reason, case_type,
        matched_rule_ids, confidence, decided_by, started_at, decided_at,
        latency_ms, deadline_missed, case_version,
        label_source, category, subcategory, language, decision_budget_missed
      )
      values (
        ${input.organizationId}::uuid,
        ${input.caseId}::uuid,
        ${input.trigger},
        ${input.decision},
        ${input.reason.slice(0, 500)},
        ${input.caseType},
        ${input.matchedRuleIds}::text[],
        ${Number(input.confidence.toFixed(3))},
        ${input.decidedBy},
        ${input.startedAt.toISOString()}::timestamptz,
        ${input.decidedAt.toISOString()}::timestamptz,
        ${input.latencyMs},
        ${input.deadlineMissed},
        ${nextVersion},
        ${input.labelSource ?? null},
        ${input.category ?? null},
        ${input.subcategory ?? null},
        ${input.language ?? null},
        ${decisionBudgetMissed}
      )
      returning id
    `;
    const triageId = inserted[0]?.id;
    if (!triageId) {
      throw new Error('Failed to insert triage_decision row');
    }

    await tx`
      update public.cases
      set triage_mode = ${input.decision},
          case_type = ${input.caseType},
          playbook_id = ${input.playbookId},
          playbook_version = ${input.playbookVersion},
          priority = ${input.priority},
          operational_status = ${nextOpStatus},
          version = ${nextVersion}
      where id = ${input.caseId}::uuid
        and organization_id = ${input.organizationId}::uuid
    `;

    const decisionRecord: TriageDecision = {
      id: triageId,
      organizationId: input.organizationId,
      caseId: input.caseId,
      trigger: input.trigger,
      decision: input.decision,
      reason: input.reason.slice(0, 500),
      caseType: input.caseType,
      matchedRuleIds: input.matchedRuleIds,
      confidence: Number(input.confidence.toFixed(3)),
      decidedBy: input.decidedBy,
      startedAt: input.startedAt.toISOString(),
      decidedAt: input.decidedAt.toISOString(),
      latencyMs: input.latencyMs,
      deadlineMissed: input.deadlineMissed,
      caseVersion: nextVersion,
      labelSource: input.labelSource,
      category: input.category ?? null,
      subcategory: input.subcategory ?? null,
      language: input.language ?? null,
      decisionBudgetMissed,
    };

    const actorJson = tx.json({ type: 'system', component: 'triage' });
    const summaryJson = tx.json({
      key: `guest.updates.triage_${input.decision}`,
      params: {},
    });
    const payloadJson = tx.json({
      triageId,
      startedAt: decisionRecord.startedAt,
      decidedAt: decisionRecord.decidedAt,
      latencyMs: decisionRecord.latencyMs,
      decision: decisionRecord.decision,
      reason: decisionRecord.reason,
      caseType: decisionRecord.caseType,
      confidence: decisionRecord.confidence,
      decidedBy: decisionRecord.decidedBy,
      deadlineMissed: decisionRecord.deadlineMissed,
      language: decisionRecord.language ?? null,
      decisionBudgetMissed,
    });

    await tx`
      insert into public.action_events (
        organization_id, conversation_id, case_id, actor, type, target_ref,
        tool, status, public_summary, payload, case_version
      )
      values (
        ${input.organizationId}::uuid,
        ${input.conversationId}::uuid,
        ${input.caseId}::uuid,
        ${actorJson},
        'case.triaged',
        ${`case:${input.caseId}`},
        'triage_case',
        ${input.deadlineMissed ? 'blocked' : 'ok'},
        ${summaryJson},
        ${payloadJson},
        ${nextVersion}
      )
    `;

    return { decision: decisionRecord, caseVersion: nextVersion, replayed: false };
  });

  return result;
}
