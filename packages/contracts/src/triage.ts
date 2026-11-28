/**
 * Triage fast path (owner requirement, AC29). Within TRIAGE_DEADLINE_MS of the first guest
 * message / confirmed intake, the backend emits exactly one TriageDecision per case:
 *   1. deterministic rules (knowledge/triage.yaml + cases.yaml signals),
 *   2. ONE fast model call only if rules are inconclusive,
 *   3. server-side timer → `human_escalation` with decidedBy='timeout_failsafe' if nothing decided.
 * Delegation to Operations / Compensation / Verifier starts only AFTER the decision is persisted.
 */
import { z } from 'zod';
import { IsoDateTime, Uuid } from './common.js';
import { Slug } from './intake.js';

export const TRIAGE_DEADLINE_MS = 60_000;
/** Budget for the single model call; leaves headroom inside the 60 s deadline. */
export const TRIAGE_MODEL_TIMEOUT_MS = 20_000;

export const RESOLUTION_MODES = ['autonomous', 'auditor_approval', 'human_escalation'] as const;
export const ResolutionMode = z.enum(RESOLUTION_MODES);
export type ResolutionMode = z.infer<typeof ResolutionMode>;

export const TRIAGE_DECIDERS = ['rules', 'model', 'timeout_failsafe'] as const;
export const TriageDecidedBy = z.enum(TRIAGE_DECIDERS);
export type TriageDecidedBy = z.infer<typeof TriageDecidedBy>;

export const TRIAGE_TRIGGERS = ['intake_submitted', 'first_message'] as const;
export const TriageTrigger = z.enum(TRIAGE_TRIGGERS);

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
  })
  .refine((d) => d.decidedBy !== 'timeout_failsafe' || d.decision === 'human_escalation', {
    message: 'timeout_failsafe must decide human_escalation',
    path: ['decision'],
  });
export type TriageDecision = z.infer<typeof TriageDecision>;

/** Output schema the single fast model call must return (structured output). */
export const TriageModelOutput = z.object({
  decision: ResolutionMode,
  caseType: Slug.nullable(),
  confidence: z.number().min(0).max(1),
  reason: z.string().min(1).max(500),
});
export type TriageModelOutput = z.infer<typeof TriageModelOutput>;

/** Below this model confidence the backend escalates to a human instead of acting autonomously. */
export const TRIAGE_MIN_AUTONOMOUS_CONFIDENCE = 0.7;
