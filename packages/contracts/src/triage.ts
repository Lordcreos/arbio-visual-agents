/**
 * Triage (owner requirement, AC29–AC31, PRD §27). For EVERY signal — form, free text, channel
 * message, email, device, calendar, partner, timer — the backend persists exactly one
 * TriageDecision per (case, sequence) within TRIAGE_DECISION_BUDGET_MS of T0:
 *   1. deterministic rules on what we already have (knowledge/triage.yaml + cases.yaml signals),
 *   2. if inconclusive, ONE fast model call that LABELS the signal (category, subcategory, extracted
 *      answers, language, linked case); the rules then DECIDE on that label,
 *   3. only if the rules are still inconclusive, the model's own decision is used (downgraded when
 *      its confidence is low),
 *   4. server timer → `human_escalation` with decidedBy='timeout_failsafe' if nothing decided.
 * The remaining time up to FIRST_REPLY_DEADLINE_MS belongs to the first reply to the guest.
 * Delegation to Operations / Stays / Compensation starts only AFTER the decision is persisted.
 * The Triage agent never talks to the guest and never lowers the mode of a case.
 */
import { z } from 'zod';
import { IsoDateTime, LanguageCode, Uuid } from './common.js';
import { IntakeAnswerValue, IntakeCategory, Slug } from './intake.js';
import { FollowUpEffect } from './signals.js';
import { FIRST_REPLY_DEADLINE_MS, HandlingClass } from './sla.js';

/**
 * Kept for compatibility: the "60 s" deadline. Since v2 it is the FIRST-REPLY deadline (the guest
 * has an answer carrying the triage outcome); the decision itself has TRIAGE_DECISION_BUDGET_MS.
 */
export const TRIAGE_DEADLINE_MS = FIRST_REPLY_DEADLINE_MS;
/** Cap of ONE fast model call (real cancellation). One retry fits in the 20 s decision budget. */
export const TRIAGE_MODEL_TIMEOUT_MS = 8_000;
export const TRIAGE_MODEL_MAX_ATTEMPTS = 2;

export const RESOLUTION_MODES = ['autonomous', 'auditor_approval', 'human_escalation'] as const;
export const ResolutionMode = z.enum(RESOLUTION_MODES);
export type ResolutionMode = z.infer<typeof ResolutionMode>;

/** Modes ordered by how much human involvement they need. A re-triage may only go UP. */
export const RESOLUTION_MODE_RANK: Readonly<Record<ResolutionMode, number>> = {
  autonomous: 0,
  auditor_approval: 1,
  human_escalation: 2,
};

/** Re-triage never lowers the mode of a case. */
export function escalateOnly(previous: ResolutionMode | null, next: ResolutionMode): ResolutionMode {
  if (!previous) return next;
  return RESOLUTION_MODE_RANK[next] >= RESOLUTION_MODE_RANK[previous] ? next : previous;
}

export const TRIAGE_DECIDERS = ['rules', 'model', 'timeout_failsafe'] as const;
export const TriageDecidedBy = z.enum(TRIAGE_DECIDERS);
export type TriageDecidedBy = z.infer<typeof TriageDecidedBy>;

/** Where category / subcategory came from. `model` = the fast model labelled free text. */
export const TRIAGE_LABEL_SOURCES = ['form', 'model', 'keywords', 'none'] as const;
export const TriageLabelSource = z.enum(TRIAGE_LABEL_SOURCES);
export type TriageLabelSource = z.infer<typeof TriageLabelSource>;

export const TRIAGE_TRIGGERS = [
  'intake_submitted',
  'first_message',
  // --- v2: signals beyond the guest form ---
  /** Later message linked to an open case whose effect requires a new decision. */
  'followup_message',
  'channel_message',
  'email_received',
  'device_event',
  'calendar_event',
  'partner_update',
  /** Follow-up timer due or scheduled Sentinel scan. */
  'system_timer',
] as const;
export const TriageTrigger = z.enum(TRIAGE_TRIGGERS);
export type TriageTrigger = z.infer<typeof TriageTrigger>;

/** One thing the guest wants. A message can carry several (crib + parking). */
export const TriageIntent = z.object({
  category: IntakeCategory,
  subcategory: Slug.nullable(),
  /** Matched entry in knowledge/cases.yaml, if the model recognises one. */
  caseType: Slug.nullable(),
});
export type TriageIntent = z.infer<typeof TriageIntent>;

export const TriageDecision = z
  .object({
    id: Uuid,
    organizationId: Uuid,
    caseId: Uuid,
    trigger: TriageTrigger,
    decision: ResolutionMode,
    /** Internal reason (auditor-visible). Guest sees only the public state. */
    reason: z.string().min(1).max(500),
    /** Matched entry id in knowledge/cases.yaml, null when no case matched. */
    caseType: Slug.nullable(),
    /** Rule ids from triage.yaml that fired (empty for model / failsafe). */
    matchedRuleIds: z.array(z.string()),
    confidence: z.number().min(0).max(1),
    decidedBy: TriageDecidedBy,
    startedAt: IsoDateTime,
    decidedAt: IsoDateTime,
    latencyMs: z.number().int().nonnegative(),
    /** True when latencyMs > TRIAGE_DEADLINE_MS (must never be true for rules/model; failsafe fires at the deadline). */
    deadlineMissed: z.boolean(),
    caseVersion: z.number().int().nonnegative(),
    // --- v2 (additive; optional so v1 rows and fixtures still parse) ---
    /** 1 for the first decision of a case; +1 per re-triage. Unique per (caseId, sequence). */
    sequence: z.number().int().min(1).optional(),
    supersedesTriageId: Uuid.nullable().optional(),
    /** Signal that caused this decision. */
    signalId: Uuid.nullable().optional(),
    labelSource: TriageLabelSource.optional(),
    /** Label the rules decided on (primary intent). For free text it comes from the fast model. */
    category: IntakeCategory.nullable().optional(),
    subcategory: Slug.nullable().optional(),
    /** Further intents in the same message (recommended variant; minimal handles the primary one). */
    secondaryIntents: z.array(TriageIntent).max(4).optional(),
    language: LanguageCode.nullable().optional(),
    /** Expected handling class from cases.yaml / playbook; the real one is on `case.handled`. */
    expectedHandlingClass: HandlingClass.nullable().optional(),
    /** True when latencyMs > TRIAGE_DECISION_BUDGET_MS (the decision ate into the first-reply time). */
    decisionBudgetMissed: z.boolean().optional(),
  })
  .refine((d) => d.decidedBy !== 'timeout_failsafe' || d.decision === 'human_escalation', {
    message: 'timeout_failsafe must decide human_escalation',
    path: ['decision'],
  });
export type TriageDecision = z.infer<typeof TriageDecision>;

/**
 * Structured output of the single fast model call. v1 fields are unchanged. The v2 fields are the
 * LABEL: the backend feeds them to `evaluateTriageRules` (see `decideTriage`) so that policy stays
 * deterministic; `decision` is only used when the rules remain inconclusive on the label.
 */
export const TriageModelOutput = z.object({
  decision: ResolutionMode,
  caseType: Slug.nullable(),
  confidence: z.number().min(0).max(1),
  reason: z.string().min(1).max(500),
  // --- v2 label (all optional → a v1-shaped output still parses) ---
  category: IntakeCategory.nullable().optional(),
  subcategory: Slug.nullable().optional(),
  language: LanguageCode.nullable().optional(),
  /** Answers the guest already gave in free text (reset_tried, vulnerable_or_child, temperature…). */
  extractedAnswers: z.array(z.object({ questionId: Slug, value: IntakeAnswerValue })).max(8).optional(),
  secondaryIntents: z.array(TriageIntent).max(4).optional(),
  /** Danger, child / medical, police: forces human_escalation regardless of rules. */
  safetyFlag: z.boolean().optional(),
  /** Open case this signal belongs to (one of the candidate ids given in the prompt), else null. */
  linkedCaseId: Uuid.nullable().optional(),
  followUpEffect: FollowUpEffect.nullable().optional(),
});
export type TriageModelOutput = z.infer<typeof TriageModelOutput>;

/** Below this model confidence the backend escalates to a human instead of acting autonomously. */
export const TRIAGE_MIN_AUTONOMOUS_CONFIDENCE = 0.7;
