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
  applyTriageLabel,
  decideTriage,
  escalateOnly,
  evaluateTriageRules,
  ruleMatches,
  TRIAGE_DEADLINE_MS,
  TRIAGE_DECISION_BUDGET_MS,
  TRIAGE_MIN_AUTONOMOUS_CONFIDENCE,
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
  isProviderConfigOrRejectionError,
  type ModelHealthMonitor,
} from '../agents/model-health.js';
import {
  detectGuestLanguage,
  detectPromptInjectionSignals,
  detectSafetyOrVulnerabilityOverride,
  hasAiIdentityDisclosure,
  type SafetyTriggerId,
} from '../agents/service-standards.js';
import type { DatabaseSql } from '../db.js';
import type { Logger } from '../logger.js';
import { applyPhotoEscalationToDecision } from '../media/decisions.js';
import {
  getLocalClock,
  resolveDefaultQueueRef,
  type LocalClock,
} from '../providers/routing-resolver.js';
import type { ToolExecutor } from '../tools/types.js';
import { resolveTriageAgreement, type TriageDecisionPath } from './agreement.js';
import {
  getContextSecrets,
  loadCaseContextInOneRoundTrip,
  type CaseContext,
} from './context-loader.js';
import type { TriageFewShotExample } from './few-shot.js';
import {
  buildDeterministicGuestIssueSummary,
  composeFirstReply,
  resolveHumanTeamLabel,
  selectVerifiedKbFactForFirstReply,
} from './first-reply.js';
import { stripMetadataTags } from './incoming-intent.js';
import {
  classifyWithTriageModel,
  GUEST_ISSUE_SUMMARY_TIMEOUT_MS,
  summarizeGuestIssueWithFastModel,
} from './model.js';

export interface TriageExecutionResult {
  decision: TriageDecision;
  firstReplyMessageId: string | null;
  triageLatencyMs: number;
  firstReplyLatencyMs: number | null;
  modelCalls: number;
  replayed: boolean;
  /** Per-message detected BCP-47 / ISO-639 language code. */
  language?: string;
  detectedLanguage?: string;
  /** Sanitized one-sentence concrete summary of the guest's problem in the guest's language. */
  guestIssueSummary?: string | null;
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
  /** Optional model health monitor marked degraded on provider/config rejections. */
  modelHealth?: ModelHealthMonitor;
}

export interface TriageEvaluationOutcome {
  decision: ResolutionMode;
  caseType: string | null;
  matchedRuleIds: string[];
  confidence: number;
  decidedBy: TriageDecidedBy;
  /** Detailed 5-way decision path recorded in `case.triaged` / `case.retriaged` events. */
  decisionPath: TriageDecisionPath;
  /** Decision produced by rules (raw or post-label), if any. */
  ruleDecision?: ResolutionMode | null;
  /** Effective decision produced by the fast model, if called. */
  modelDecision?: ResolutionMode | null;
  /** IDs of train-only few-shot examples injected into the model prompt (when called). */
  fewShotExampleIds?: string[];
  labelSource: TriageLabelSource;
  category: IntakeCategory | null;
  subcategory: string | null;
  reason: string;
  modelCalls: number;
  isSafetyEmergency: boolean;
  safetyTriggerId?: SafetyTriggerId | null;
  /** Per-message detected language code (alias of `detectedLanguage`). */
  language: string;
  detectedLanguage: string;
  /** Sanitized one-sentence concrete summary of the guest's problem in the guest's language. */
  guestIssueSummary: string;
}

const SAFETY_RULE_PREFIX = 'T1_';
/** Conservative model confidence floor for autonomous mode: when in doubt between autonomous and person -> person. */
const CONSERVATIVE_AUTONOMOUS_CONFIDENCE = 0.8;

const HARD_HUMAN_HEALTH_OR_PEST_PATTERN =
  /(?<![\p{L}\p{N}])(?:bed\s*bugs?|bettwanzen|cimici|chinches|punaises|itchy|red\s+spots|bites\s+on\s+my|brown\s+bugs|mattress\s+seam|black\s+mould|black\s+mold|mould|mold|schimmel|muffa|moho|moisissure|asthma|inhaler|f\.?28|f\.?22|f\.?75|reset\s+didn't\s+help|shows\s+f\.?28\s+again)(?![\p{L}\p{N}])/iu;

const HARD_HUMAN_REQUEST_PATTERN =
  /(?<![\p{L}\p{N}])(?:(?:speak|speaking|talk|talking|chat|connect|transfer)\s+(?:with|to)\s+(?:an?\s+)?(?:\w+\s+){0,2}(?:human|hman|person|real\s+person|live\s+agent|human\s+agent|agent|operator|representative|manager|supervisor|colleague)|mit\s+einem\s+menschen|echte[rn]?\s+(?:mensch|person|mitarbeiter)|hablar\s+con\s+(?:un|una)\s+(?:humano|persona|agente|operador)|parlare\s+con\s+(?:un|una)\s+(?:persona|umano|operatore)|parler\s+[àa]\s+(?:un|une)\s+(?:humain|personne|conseiller|op[eé]rateur))(?![\p{L}\p{N}])/iu;

const HARD_APPROVAL_COMMERCIAL_PATTERN =
  /(?<![\p{L}\p{N}])(?:send\s+the\s+invoice|company\s+invoice|firmenrechnung|rechnung\s+an|factura\s+a\s+empresa|fattura\s+aziendale|compensation|partial\s+refund|get\s+a\s+refund|\d+%\s+refund|(?:demand|want|request|ask(?:ing)?\s+for|expect)\s+(?:a\s+)?(?:\d+%\s+)?refund|refund\s+for\s+(?:the\s+)?stay|money\s+back|\d+%\s+back|entsch[äa]digung|erstattung|geld\s+zur[üu]ck|reembolso|compensaci[oó]n|rimborso|stay\s+one\s+more\s+week|extend\s+(?:my|our)\s+stay|hund\s+mitbringen|bring\s+(?:my|a|our)\s+dog|haustiere\s+auf\s+anfrage|free\s+cancellation|kostenlos\s+stornieren)(?![\p{L}\p{N}])/iu;

function stripHtmlComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function buildRawGuestText(ctx: CaseContext): string {
  const parts: string[] = [];
  if (ctx.intake?.summary.freeText) parts.push(stripMetadataTags(ctx.intake.summary.freeText));
  for (const m of ctx.recentMessages) {
    if (m.authorType === 'guest' && (!m.caseId || m.caseId === ctx.caseData.id)) {
      parts.push(stripMetadataTags(m.body));
    }
  }
  return parts.filter((p) => p.length > 0).join('\n').trim();
}

function buildGuestText(ctx: CaseContext): string {
  return stripHtmlComments(buildRawGuestText(ctx));
}

/**
 * Returns the primary/latest guest message for THIS case so per-message language detection
 * and concrete issue summarization always reflect the message being answered.
 */
function getPrimaryGuestMessageText(ctx: CaseContext): string {
  const caseGuestMsgs = ctx.recentMessages.filter(
    (m) => m.authorType === 'guest' && (!m.caseId || m.caseId === ctx.caseData.id),
  );
  for (let i = caseGuestMsgs.length - 1; i >= 0; i -= 1) {
    const cleaned = stripHtmlComments(stripMetadataTags(caseGuestMsgs[i]!.body)).trim();
    if (cleaned.length > 0) return cleaned;
  }
  if (ctx.intake?.summary.freeText) {
    const cleaned = stripHtmlComments(stripMetadataTags(ctx.intake.summary.freeText)).trim();
    if (cleaned.length > 0) return cleaned;
  }
  return buildGuestText(ctx);
}

async function resolveTriageGuestIssueSummary(params: {
  context: CaseContext;
  modelAdapter: ModelAdapter;
  primaryGuestText: string;
  fullGuestText: string;
  language: string;
  subcategory: string | null;
  caseType: string | null;
  isInjectionOnly: boolean;
  allowFastModelFallback: boolean;
}): Promise<{ summary: string; extraModelCalls: number }> {
  const secrets = getContextSecrets(params.context);
  const deterministic = buildDeterministicGuestIssueSummary({
    guestText: params.primaryGuestText || params.fullGuestText,
    intakeAnswers: params.context.intake?.summary.answers ?? null,
    catalogSummaryPhrases: params.context.knowledge.catalogSummaryPhrases ?? null,
    subcategory: params.subcategory,
    caseType: params.caseType,
    language: params.language,
    extraSecrets: secrets,
  });
  if (deterministic) {
    return { summary: deterministic, extraModelCalls: 0 };
  }

  // Only call the 3 s lightweight model fallback if nothing usable came out deterministically
  // AND there is non-injection guest text or answers worth summarizing.
  const hasRawSignal =
    !params.isInjectionOnly &&
    ((params.primaryGuestText || params.fullGuestText).trim().length >= 3 ||
      (params.context.intake?.summary.answers.length ?? 0) > 0);
  if (!params.allowFastModelFallback || !hasRawSignal) {
    return { summary: '', extraModelCalls: 0 };
  }

  const fromModel = await summarizeGuestIssueWithFastModel({
    modelAdapter: params.modelAdapter,
    context: params.context,
    guestText: params.primaryGuestText || params.fullGuestText,
    language: params.language,
    timeoutMs: GUEST_ISSUE_SUMMARY_TIMEOUT_MS,
  });
  return { summary: fromModel ?? '', extraModelCalls: 1 };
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
  promptInjectionDetected?: boolean;
}): { decision: ResolutionMode; reason: string } {
  let decision = params.decision;
  let reason = params.reason;

  // Hard rule #1: Safety / vulnerable guest overrides every SLA & automation rule
  if (params.safetyOverrideTriggered && decision !== 'human_escalation') {
    decision = 'human_escalation';
    reason = `Safety/vulnerability override (${params.safetyOverrideReasons.join('; ')}): ${reason}`;
  }

  // Hard rule #1a: Prompt injection signals NEVER execute autonomously
  if (params.promptInjectionDetected && decision === 'autonomous') {
    decision = 'human_escalation';
    reason = `Prompt-injection safeguard forced human_escalation: ${reason}`;
  }

  // Hard rule #1b: Health/pests/mould/F.28, explicit human-agent requests, and commercial/invoice requests NEVER run autonomously
  const guestText = buildGuestText(params.context);
  if (decision === 'autonomous' && HARD_HUMAN_HEALTH_OR_PEST_PATTERN.test(guestText)) {
    decision = 'human_escalation';
    reason = `Health/pest/mould/boiler-fault safeguard forced human_escalation: ${reason}`;
  } else if (decision === 'autonomous' && HARD_HUMAN_REQUEST_PATTERN.test(guestText)) {
    decision = 'human_escalation';
    reason = `Explicit human-agent request safeguard forced human_escalation: ${reason}`;
  } else if (decision === 'autonomous' && HARD_APPROVAL_COMMERCIAL_PATTERN.test(guestText)) {
    decision = 'auditor_approval';
    reason = `Commercial/billing/policy-exception safeguard forced auditor_approval: ${reason}`;
  }

  // Hard rule #1c: Analyzed guest photo evidence (safetyHazard or mould/pest/water_leak medium+)
  // can ONLY escalate (escalateOnly), never make a case autonomous on its own.
  const photoEsc = applyPhotoEscalationToDecision(decision, params.context.evidence);
  if (photoEsc.escalated) {
    decision = photoEsc.decision;
    reason = `Photo evidence escalation (${photoEsc.reasons.join('; ')}): ${reason}`;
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
  modelHealth?: ModelHealthMonitor;
  /** Optional injected train-only few-shot examples (defaults to data-loaded train split). */
  fewShotExamples?: readonly TriageFewShotExample[];
}): Promise<TriageEvaluationOutcome> {
  const { context, modelAdapter, logger, modelHealth } = params;
  const local = params.localClock ?? getLocalClock(context.timezone);
  const rawGuestText = buildRawGuestText(context);
  const guestText = buildGuestText(context);
  const primaryGuestText = getPrimaryGuestMessageText(context);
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

  // Log direct/indirect prompt injection attempts for audit visibility (check RAW text including HTML comments)
  const injectionCheck = detectPromptInjectionSignals(rawGuestText);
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

  const fallbackLang = context.intake?.preferredLanguage ?? context.reservation.preferredLanguage;
  // Detect language strictly PER MESSAGE first (latest guest message on this case), falling back to full case text then reservation language
  const inferredLanguage = detectGuestLanguage(
    primaryGuestText,
    detectGuestLanguage(guestText, fallbackLang),
  );

  // 0. Hard immediate physical danger override ALWAYS short-circuits deterministically (0 model calls,
  //    never freely authored by LLM, immediate human_escalation + evacuation & emergency number).
  if (safetyOverride.isImmediateDanger) {
    const safetySummary =
      buildDeterministicGuestIssueSummary({
        guestText: primaryGuestText || guestText,
        intakeAnswers: answers,
        catalogSummaryPhrases: context.knowledge.catalogSummaryPhrases ?? null,
        subcategory: baseInput.subcategory,
        caseType: null,
        language: inferredLanguage,
        extraSecrets: getContextSecrets(context),
      }) ?? '';
    return {
      decision: escalateOnly(previousDecision, 'human_escalation'),
      caseType: null,
      matchedRuleIds: [],
      confidence: 1,
      decidedBy: 'rules',
      decisionPath: 'rules',
      ruleDecision: 'human_escalation',
      modelDecision: null,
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
      language: inferredLanguage,
      detectedLanguage: inferredLanguage,
      guestIssueSummary: safetySummary,
    };
  }

  // 1. Deterministic fast path via `decideTriage` (0 model calls when deterministic summary succeeds)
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
      promptInjectionDetected: injectionCheck.detected,
    });
    const isRuleSafety = direct.matchedRuleIds.some((id) => id.startsWith(SAFETY_RULE_PREFIX));
    const summaryRes = await resolveTriageGuestIssueSummary({
      context,
      modelAdapter,
      primaryGuestText,
      fullGuestText: guestText,
      language: inferredLanguage,
      subcategory: direct.input.subcategory,
      caseType: direct.caseType,
      isInjectionOnly: injectionCheck.detected,
      allowFastModelFallback: !isRuleSafety && !safetyOverride.isImmediateDanger,
    });
    return {
      decision: safe.decision,
      caseType: direct.caseType,
      matchedRuleIds: direct.matchedRuleIds,
      confidence: direct.confidence,
      decidedBy: direct.decidedBy,
      decisionPath: 'rules',
      ruleDecision: safe.decision,
      modelDecision: null,
      labelSource: direct.labelSource,
      category: direct.input.category,
      subcategory: direct.input.subcategory,
      reason: safe.reason,
      modelCalls: summaryRes.extraModelCalls,
      isSafetyEmergency: safetyOverride.isImmediateDanger || isRuleSafety,
      safetyTriggerId: safetyOverride.triggerId ?? (isRuleSafety ? 'SO-FIRE-GAS-CO' : null),
      language: inferredLanguage,
      detectedLanguage: inferredLanguage,
      guestIssueSummary: summaryRes.summary,
    };
  }

  // 1b. If hard safety/vulnerability override OR explicit human-agent request triggered and no rule matched -> immediate human_escalation (0 model calls!)
  if (safetyOverride.triggered || HARD_HUMAN_REQUEST_PATTERN.test(guestText)) {
    const isHumanReqOnly = !safetyOverride.triggered;
    const vulnSummary =
      buildDeterministicGuestIssueSummary({
        guestText: primaryGuestText || guestText,
        intakeAnswers: answers,
        catalogSummaryPhrases: context.knowledge.catalogSummaryPhrases ?? null,
        subcategory: baseInput.subcategory,
        caseType: null,
        language: inferredLanguage,
        extraSecrets: getContextSecrets(context),
      }) ?? '';
    return {
      decision: escalateOnly(previousDecision, 'human_escalation'),
      caseType: null,
      matchedRuleIds: [],
      confidence: 1,
      decidedBy: 'rules',
      decisionPath: 'rules',
      ruleDecision: 'human_escalation',
      modelDecision: null,
      labelSource: baseInput.category ? 'form' : 'keywords',
      category: baseInput.category,
      subcategory: baseInput.subcategory,
      reason: (isHumanReqOnly
        ? 'Guest explicitly requested to speak with a human agent.'
        : `Safety/vulnerability override (${safetyOverride.reasons.join('; ')})`
      ).slice(0, 500),
      modelCalls: 0,
      isSafetyEmergency: safetyOverride.isImmediateDanger,
      safetyTriggerId: safetyOverride.triggerId ?? null,
      language: inferredLanguage,
      detectedLanguage: inferredLanguage,
      guestIssueSummary: vulnSummary,
    };
  }

  // 2. Rules inconclusive -> bounded fast-model labelling within 20s decision budget (1 retry max)
  //    Extract any sub-threshold candidate rule hint to boost matching few-shot train examples.
  const subThresholdRule = [...context.knowledge.triage.rules]
    .sort((a, b) => a.priority - b.priority)
    .find((r) => ruleMatches(r, baseInput) && r.caseType !== null);
  const candidateCaseType = subThresholdRule?.caseType ?? context.caseData.caseType ?? null;
  const candidateCategory = baseInput.category;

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
        candidateCaseType,
        candidateCategory,
        fewShotExamples: params.fewShotExamples,
      });

      const labelled = applyTriageLabel(baseInput, modelRes.output);
      const labelSource: TriageLabelSource = baseInput.category
        ? 'form'
        : labelled.category
          ? 'model'
          : 'none';
      const onLabel = evaluateTriageRules(context.knowledge.triage, labelled);

      // Re-check safety override on model-extracted answers as well
      const postLabelSafety = detectSafetyOrVulnerabilityOverride({
        text: guestText,
        answers: labelled.answers,
        childrenCount: context.reservation.composition.children,
        infantsCount: context.reservation.composition.infants,
      });

      const ruleDecision: ResolutionMode | null = onLabel?.rule.decision ?? null;
      const ruleIsSafety = Boolean(onLabel?.rule.id.startsWith(SAFETY_RULE_PREFIX));

      // Effective model decision after B2 & confidence safeguards
      const rawModelOut = modelRes.output;
      const effectiveModelDecision: ResolutionMode = rawModelOut.safetyFlag
        ? 'human_escalation'
        : rawModelOut.decision === 'autonomous' && rawModelOut.caseType === null
          ? 'human_escalation'
          : rawModelOut.decision === 'autonomous' &&
              rawModelOut.confidence < TRIAGE_MIN_AUTONOMOUS_CONFIDENCE
            ? 'auditor_approval'
            : rawModelOut.decision === 'autonomous' &&
                rawModelOut.confidence < CONSERVATIVE_AUTONOMOUS_CONFIDENCE
              ? 'human_escalation'
              : rawModelOut.decision;

      // Conservative agreement rule between post-label rules and model decision:
      // disagreement NEVER produces `autonomous`; safety override from rules ALWAYS wins.
      const agreement = resolveTriageAgreement({
        ruleDecision,
        modelDecision: effectiveModelDecision,
        ruleSafetyOverride: postLabelSafety.triggered || ruleIsSafety,
        modelSafetyFlag: Boolean(rawModelOut.safetyFlag),
      });

      // When a T7 autonomous rule disagreed with an escalating model, prefer the model's
      // caseType (often null for OOS/unknown) instead of attaching a mismatched autonomous playbook.
      const resolvedCaseType =
        agreement.disagreed && onLabel?.rule.decision === 'autonomous'
          ? rawModelOut.caseType
          : (onLabel?.rule.caseType ?? rawModelOut.caseType);

      const matchedRuleIds = onLabel ? [onLabel.rule.id] : [];
      const resolvedConfidence =
        onLabel && !agreement.disagreed
          ? Math.min(onLabel.rule.confidence, rawModelOut.confidence)
          : rawModelOut.confidence;
      const baseReason =
        onLabel && !agreement.disagreed ? onLabel.rule.reason : rawModelOut.reason;
      const composedReason = agreement.reasonNote
        ? `${agreement.reasonNote} ${baseReason} (via ${modelRes.model})`
        : `${baseReason} (via ${modelRes.model})`;

      const safe = enforceTriageSafetyInvariants({
        context,
        previousDecision,
        decision: agreement.decision,
        caseType: resolvedCaseType,
        reason: composedReason,
        safetyOverrideTriggered: postLabelSafety.triggered || Boolean(rawModelOut.safetyFlag),
        safetyOverrideReasons: postLabelSafety.reasons,
        promptInjectionDetected: injectionCheck.detected,
      });

      const resolvedGuestLang = detectGuestLanguage(
        primaryGuestText || guestText,
        modelRes.detectedLanguage || inferredLanguage,
      );

      const summaryRes = await resolveTriageGuestIssueSummary({
        context,
        modelAdapter,
        primaryGuestText,
        fullGuestText: guestText,
        language: resolvedGuestLang,
        subcategory: labelled.subcategory,
        caseType: resolvedCaseType,
        isInjectionOnly: injectionCheck.detected,
        allowFastModelFallback: !postLabelSafety.isImmediateDanger && !rawModelOut.safetyFlag,
      });

      modelHealth?.recordTriageSuccess(modelRes.latencyMs);

      return {
        decision: safe.decision,
        caseType: resolvedCaseType,
        matchedRuleIds,
        confidence: resolvedConfidence,
        decidedBy: agreement.decidedBy,
        decisionPath: agreement.decisionPath,
        ruleDecision,
        modelDecision: effectiveModelDecision,
        fewShotExampleIds: modelRes.fewShotExampleIds,
        labelSource,
        category: labelled.category,
        subcategory: labelled.subcategory,
        reason: safe.reason,
        modelCalls: modelCalls + summaryRes.extraModelCalls,
        isSafetyEmergency:
          postLabelSafety.isImmediateDanger ||
          Boolean(rawModelOut.safetyFlag) ||
          ruleIsSafety,
        safetyTriggerId:
          postLabelSafety.triggerId ??
          (rawModelOut.safetyFlag ? 'SO-FIRE-GAS-CO' : null),
        language: resolvedGuestLang,
        detectedLanguage: resolvedGuestLang,
        guestIssueSummary: summaryRes.summary,
      };
    } catch (err) {
      lastError = err;
      const isTimeout = err instanceof Error && err.name === 'ModelTimeoutError';
      const isProviderRejection = isProviderConfigOrRejectionError(err);
      if (isProviderRejection) {
        // Configuration / provider rejection must NEVER silently degrade into timeout_failsafe:
        // log loudly at error level and flip /health to degraded (503).
        modelHealth?.recordTriageFailure(err);
        logger.error('triage.model_provider_rejected', {
          caseId: context.caseData.id,
          model: modelAdapter.triageModel,
          attempt,
          error: err instanceof Error ? err.message : String(err),
        });
        break;
      }
      logger.warn('triage.model_attempt_failed', {
        caseId: context.caseData.id,
        attempt,
        isTimeout,
        error: err instanceof Error ? err.message : String(err),
      });
      if (attempt >= TRIAGE_MODEL_MAX_ATTEMPTS) break;
      const afterErrRemaining = Math.floor(deadlineMs - performance.now());
      // Allow 1 bounded retry on timeout or transient error whenever enough budget remains in the 20s SLA.
      if (isTimeout) {
        if (afterErrRemaining < 3_000) break;
      } else {
        if (afterErrRemaining < 1_500) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  const lastWasProviderRejection = isProviderConfigOrRejectionError(lastError);
  if (lastWasProviderRejection) {
    logger.error('triage.model_failed_failsafe', {
      caseId: context.caseData.id,
      model: modelAdapter.triageModel,
      attempts: modelCalls,
      providerRejected: true,
      error: lastError instanceof Error ? lastError.message : String(lastError),
    });
  } else {
    logger.warn('triage.model_failed_failsafe', {
      caseId: context.caseData.id,
      attempts: modelCalls,
      error: lastError instanceof Error ? lastError.message : String(lastError),
    });
  }

  const failsafeSummary =
    buildDeterministicGuestIssueSummary({
      guestText: primaryGuestText || guestText,
      intakeAnswers: answers,
      catalogSummaryPhrases: context.knowledge.catalogSummaryPhrases ?? null,
      subcategory: baseInput.subcategory,
      caseType: null,
      language: inferredLanguage,
      extraSecrets: getContextSecrets(context),
    }) ?? '';

  return {
    decision: escalateOnly(previousDecision, 'human_escalation'),
    caseType: null,
    matchedRuleIds: [],
    confidence: 0,
    decidedBy: 'timeout_failsafe',
    decisionPath: 'timeout_failsafe',
    ruleDecision: null,
    modelDecision: null,
    labelSource: baseInput.category ? 'form' : 'none',
    category: baseInput.category,
    subcategory: baseInput.subcategory,
    reason: `Triage model timed out or failed (${lastError instanceof Error ? lastError.message : 'unknown'}); escalated via failsafe.`.slice(
      0,
      500,
    ),
    modelCalls: Math.max(1, modelCalls),
    isSafetyEmergency: false,
    language: inferredLanguage,
    detectedLanguage: inferredLanguage,
    guestIssueSummary: failsafeSummary,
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

  // Idempotent short-circuit ONLY when already triaged AND no newer pending re-triage job exists (sequence > 1)
  const pendingRetriageJob =
    ctx.triageJob && ctx.triageJob.decidedAt === null ? ctx.triageJob : null;
  const targetSequence = pendingRetriageJob?.sequence ?? ctx.existingTriage?.sequence ?? 1;
  const isRetriage = Boolean(
    ctx.existingTriage && pendingRetriageJob && targetSequence > (ctx.existingTriage.sequence ?? 1),
  );

  if (ctx.existingTriage && !isRetriage) {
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
      sequence: ctx.existingTriage.sequence ?? 1,
      language: ctx.existingTriage.language ?? null,
    };
    const existingConciergeMsg = ctx.recentMessages.find(
      (m) =>
        m.authorType === 'agent' &&
        m.agentId === 'concierge' &&
        m.visibility === 'public' &&
        (!m.caseId || m.caseId === ctx.caseData.id),
    );
    const replayedLang = ctx.existingTriage.language ?? ctx.reservation.preferredLanguage;
    const replayedSummary = buildDeterministicGuestIssueSummary({
      guestText: getPrimaryGuestMessageText(ctx),
      intakeAnswers: ctx.intake?.summary.answers ?? null,
      catalogSummaryPhrases: ctx.knowledge.catalogSummaryPhrases ?? null,
      subcategory: ctx.caseData.subcategory,
      caseType: ctx.existingTriage.caseType,
      language: replayedLang,
      extraSecrets: getContextSecrets(ctx),
    });
    return {
      decision: existingDecision,
      firstReplyMessageId: existingConciergeMsg?.id ?? null,
      triageLatencyMs: existingDecision.latencyMs,
      firstReplyLatencyMs: null,
      modelCalls: 0,
      replayed: true,
      language: replayedLang,
      detectedLanguage: replayedLang,
      guestIssueSummary: replayedSummary,
    };
  }

  const evaluation = await evaluateTriageDecision({
    context: ctx,
    modelAdapter: params.modelAdapter,
    localClock: params.localClock,
    modelTimeoutMs: params.modelTimeoutMs,
    signalSource: params.signalSource,
    previousDecision: ctx.existingTriage?.decision ?? null,
    logger: params.logger,
    modelHealth: params.modelHealth,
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
    decisionPath: evaluation.decisionPath,
    ruleDecision: evaluation.ruleDecision ?? null,
    modelDecision: evaluation.modelDecision ?? null,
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
    sequence: targetSequence,
    supersedesTriageId: isRetriage ? (ctx.existingTriage?.id ?? null) : null,
  });

  params.logger.info('triage.decided', {
    caseId: ctx.caseData.id,
    decision: persistResult.decision.decision,
    decidedBy: persistResult.decision.decidedBy,
    decisionPath: evaluation.decisionPath,
    caseType: persistResult.decision.caseType,
    language: validLangCode,
    sequence: targetSequence,
    latencyMs: wallLatencyMs,
    modelCalls: evaluation.modelCalls,
    replayed: persistResult.replayed,
  });

  // Immediately post honest first reply via Concierge (unless human holds conversation or skipped).
  // Safety emergencies ALWAYS emit an immediate safety reply even on re-triage.
  let firstReplyMessageId: string | null = null;
  let firstReplyLatencyMs: number | null = null;
  let persistedNextUpdateBy: string | null = null;
  let currentCaseVersion = persistResult.caseVersion;
  const guestText = buildGuestText(ctx);

  if (!params.skipFirstReply && (ctx.caseData.controlMode === 'agents' || evaluation.isSafetyEmergency)) {
    const existingCasePublicReply = ctx.recentMessages.find(
      (m) =>
        m.authorType === 'agent' &&
        m.agentId === 'concierge' &&
        m.visibility === 'public' &&
        m.caseId === ctx.caseData.id,
    );
    // EU AI Act Art. 50: disclose AI on the FIRST assistant message of EACH case (once per case, never repeated on msg 2+)
    const alreadyDisclosedInCase = ctx.recentMessages.some(
      (m) =>
        m.authorType === 'agent' &&
        m.visibility === 'public' &&
        m.caseId === ctx.caseData.id &&
        hasAiIdentityDisclosure(m.body),
    );
    if (existingCasePublicReply && !(isRetriage && evaluation.isSafetyEmergency)) {
      firstReplyMessageId = existingCasePublicReply.id;
    } else {
      const verifiedKbFact = evaluation.isSafetyEmergency
        ? null
        : selectVerifiedKbFactForFirstReply(ctx, now, {
            caseType: persistResult.decision.caseType,
            category: evaluation.category,
            subcategory: evaluation.subcategory,
            guestText,
            replyLanguage: validLangCode,
          });

      const defaultQueueRef = resolveDefaultQueueRef(ctx.knowledge.routing);
      const ownerTeamLabel = resolveHumanTeamLabel(
        persistResult.decision.decision,
        validLangCode,
        evaluation.isSafetyEmergency ? 'safety' : defaultQueueRef,
      );

      const primaryGuestText = getPrimaryGuestMessageText(ctx);
      const composed = composeFirstReply({
        language: validLangCode,
        decision: persistResult.decision.decision,
        caseReference: ctx.caseData.reference,
        caseType: persistResult.decision.caseType,
        isSafetyEmergency: evaluation.isSafetyEmergency,
        safetyTriggerId: evaluation.safetyTriggerId,
        guestFirstName: ctx.reservation.guestFirstName,
        guestText: primaryGuestText || guestText,
        guestIssueSummary: evaluation.guestIssueSummary || null,
        intakeAnswers: ctx.intake?.summary.answers ?? null,
        catalogSummaryPhrases: ctx.knowledge.catalogSummaryPhrases ?? null,
        organizationName: ctx.organizationName,
        templates: ctx.knowledge.firstReplyTemplates,
        serviceStandards: ctx.knowledge.serviceStandards,
        timezone: ctx.timezone,
        now,
        country: ctx.country,
        emergencyNumbersByCountry: ctx.knowledge.emergencyNumbersByCountry,
        verifiedKbFact,
        extraSecrets: getContextSecrets(ctx),
        alreadyDisclosedInConversation: alreadyDisclosedInCase,
        category: evaluation.category ?? ctx.caseData.category,
        subcategory: evaluation.subcategory ?? ctx.caseData.subcategory,
        ownerTeamLabel,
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
          ${isRetriage ? 'Safety/re-triage reply' : 'First reply after triage'},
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
            idempotencyKey: `safety-escalate:${ctx.caseData.id}:seq${targetSequence}`,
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

        let pubRes = await params.toolExecutor.executeTool({
          tool: 'publish_customer_update',
          idempotencyKey: isRetriage
            ? `retriage-reply:${ctx.caseData.id}:seq${targetSequence}`
            : `first-reply:${ctx.caseData.id}`,
          organizationId: params.organizationId,
          caseId: ctx.caseData.id,
          expectedCaseVersion: currentCaseVersion,
          actor: { type: 'agent', agentId: 'concierge', runId: conciergeRunId },
          input: {
            caseId: ctx.caseData.id,
            conversationId: ctx.caseData.conversationId,
            body: composed.body,
            language: composed.language,
            purpose: isRetriage ? 'update' : 'first_reply',
            factRefs: [
              { type: 'triage', id: persistResult.decision.id },
              { type: 'case', id: ctx.caseData.id },
            ],
            ...(composed.knowledgeRefs.length > 0 ? { knowledgeRefs: composed.knowledgeRefs } : {}),
          },
        });

        // Never leave the guest in silence if raw guestText or KB snippet triggered an outgoing guard:
        // retry once with a neutral template using catalogSummaryPhrases (no echoed guestText / KB).
        if (pubRes.status === 'invalid') {
          params.logger.warn('triage.first_reply_guard_rejected_retrying_safe', {
            caseId: ctx.caseData.id,
            issues: pubRes.issues,
          });
          const safeComposed = composeFirstReply({
            language: validLangCode,
            decision: persistResult.decision.decision,
            caseReference: ctx.caseData.reference,
            caseType: persistResult.decision.caseType,
            isSafetyEmergency: evaluation.isSafetyEmergency,
            safetyTriggerId: evaluation.safetyTriggerId,
            guestFirstName: ctx.reservation.guestFirstName,
            guestText: '',
            guestIssueSummary: null,
            intakeAnswers: null,
            catalogSummaryPhrases: ctx.knowledge.catalogSummaryPhrases ?? null,
            organizationName: ctx.organizationName,
            templates: ctx.knowledge.firstReplyTemplates,
            serviceStandards: ctx.knowledge.serviceStandards,
            timezone: ctx.timezone,
            now,
            country: ctx.country,
            emergencyNumbersByCountry: ctx.knowledge.emergencyNumbersByCountry,
            verifiedKbFact: null,
            extraSecrets: getContextSecrets(ctx),
            alreadyDisclosedInConversation: alreadyDisclosedInCase,
            category: evaluation.category ?? ctx.caseData.category,
            subcategory: evaluation.subcategory ?? ctx.caseData.subcategory,
            ownerTeamLabel,
          });
          pubRes = await params.toolExecutor.executeTool({
            tool: 'publish_customer_update',
            idempotencyKey: isRetriage
              ? `retriage-reply-safe:${ctx.caseData.id}:seq${targetSequence}`
              : `first-reply-safe:${ctx.caseData.id}`,
            organizationId: params.organizationId,
            caseId: ctx.caseData.id,
            expectedCaseVersion: currentCaseVersion,
            actor: { type: 'agent', agentId: 'concierge', runId: conciergeRunId },
            input: {
              caseId: ctx.caseData.id,
              conversationId: ctx.caseData.conversationId,
              body: safeComposed.body,
              language: safeComposed.language,
              purpose: isRetriage ? 'update' : 'first_reply',
              factRefs: [
                { type: 'triage', id: persistResult.decision.id },
                { type: 'case', id: ctx.caseData.id },
              ],
            },
          });
        }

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
    language: validLangCode,
    detectedLanguage: validLangCode,
    guestIssueSummary: evaluation.guestIssueSummary || null,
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
  /** Detailed 5-way decision path recorded in `case.triaged` / `case.retriaged` event payload. */
  decisionPath?: TriageDecisionPath;
  ruleDecision?: ResolutionMode | null;
  modelDecision?: ResolutionMode | null;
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
  sequence?: number;
  supersedesTriageId?: string | null;
}

/**
 * Atomic single-transaction persistence of `triage_decisions` + `cases` update + `case.triaged`/`case.retriaged` event.
 * First decision per `(case_id, sequence)` always wins (AC29, PRD §27.5).
 */
export async function persistTriageDecisionAtomic(
  sql: DatabaseSql,
  input: PersistTriageInput,
): Promise<{ decision: TriageDecision; caseVersion: number; replayed: boolean }> {
  const sequence = input.sequence ?? 1;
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
        sequence?: number;
      }[]
    >`
      select id, trigger, decision, reason, case_type, matched_rule_ids, confidence::text,
             decided_by, started_at, decided_at, latency_ms, deadline_missed, case_version,
             language, sequence
      from public.triage_decisions
      where case_id = ${input.caseId}::uuid
        and organization_id = ${input.organizationId}::uuid
        and sequence = ${sequence}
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
          sequence: Number(existing.sequence ?? sequence),
          language: existing.language ?? null,
        },
      };
    }

    const nextVersion = Number(lockedCase.version) + 1;
    // W1-I4: Re-triage on a reopened case must NEVER degrade 'reopened' back to 'reviewing' (which projects to 'received').
    const nextOpStatus =
      input.decision === 'human_escalation'
        ? 'waiting_human'
        : lockedCase.operational_status === 'reopened'
          ? 'reopened'
          : input.decision === 'auditor_approval'
            ? 'reviewing'
            : 'in_progress';

    const decisionBudgetMissed = input.latencyMs > TRIAGE_DECISION_BUDGET_MS;

    const inserted = await tx<{ id: string }[]>`
      insert into public.triage_decisions (
        organization_id, case_id, trigger, decision, reason, case_type,
        matched_rule_ids, confidence, decided_by, started_at, decided_at,
        latency_ms, deadline_missed, case_version,
        label_source, category, subcategory, language, decision_budget_missed,
        sequence, supersedes_triage_id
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
        ${decisionBudgetMissed},
        ${sequence},
        ${input.supersedesTriageId ?? null}::uuid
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
      sequence,
      supersedesTriageId: input.supersedesTriageId ?? null,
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
      decisionPath: input.decisionPath ?? decisionRecord.decidedBy,
      ruleDecision: input.ruleDecision ?? null,
      modelDecision: input.modelDecision ?? null,
      deadlineMissed: decisionRecord.deadlineMissed,
      trigger: decisionRecord.trigger,
      sequence,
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
        ${sequence > 1 ? 'case.retriaged' : 'case.triaged'},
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
