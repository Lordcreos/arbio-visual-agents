/**
 * SLA clocks (owner decision 28-11, PRD §27, docs/AGENT_DESIGN.md §6). All clocks are wall time from
 * T0 = the moment the signal is persisted server-side. They are SERVER timers: they fire even if the
 * agent process died; no model is asked to "remember" a deadline.
 *
 *   0 ─ 20 s   triage decision (label + rules)                     TRIAGE_DECISION_BUDGET_MS
 *   ≤ 45 s     Concierge writes the first reply; at 45 s the        FIRST_REPLY_TEMPLATE_AT_MS
 *              deterministic template for the decided mode is sent
 *   60 s       hard limit for the first reply (AC31)               FIRST_REPLY_DEADLINE_MS
 *   240 s      watchdog: whatever is missing becomes a handoff     HANDLING_WATCHDOG_AT_MS
 *   300 s      hard limit for agent-side handling (AC30)           HANDLING_DEADLINE_MS
 */
import { z } from 'zod';
import { IsoDateTime } from './common.js';

/** Budget to persist ONE triage decision (fast model label + deterministic rules). */
export const TRIAGE_DECISION_BUDGET_MS = 20_000;
/** If the Concierge has not published by now, the server sends the deterministic template reply. */
export const FIRST_REPLY_TEMPLATE_AT_MS = 45_000;
/** The guest gets a first answer carrying the triage outcome within this, always (AC31). */
export const FIRST_REPLY_DEADLINE_MS = 60_000;
/** Watchdog: prepare the human handoff for anything still unfinished. */
export const HANDLING_WATCHDOG_AT_MS = 240_000;
/** Agent-side handling is complete within this unless a person is needed (AC30). */
export const HANDLING_DEADLINE_MS = 300_000;

/**
 * What "handled in 5 minutes" means. `resolved` (fix confirmed + guest informed) is a different,
 * later state: no physical fix in the data pack takes less than 37 minutes.
 *  - A_closed: the case is really closed (information, house rule, stay answer decidable with data).
 *  - B_handled_fix_pending: every request is dispatched and recorded, compensation is decided or
 *    proposed, the guest knows the real state, and a follow-up timer with an owner exists. The case
 *    stays in `waiting_provider`; it is NOT resolved.
 *  - C_needs_person: the decision card (facts with source, options, deadline) is in the right queue
 *    and the guest knows a person takes over. Outside the autonomous SLA, inside the handoff one.
 */
export const HANDLING_CLASSES = ['A_closed', 'B_handled_fix_pending', 'C_needs_person'] as const;
export const HandlingClass = z.enum(HANDLING_CLASSES);
export type HandlingClass = z.infer<typeof HandlingClass>;

/** Classes that count for AC30 (handled ≤ 5 min without a person). */
export const AUTONOMOUS_HANDLING_CLASSES = ['A_closed', 'B_handled_fix_pending'] as const satisfies readonly HandlingClass[];

/** Deterministic class of a handling outcome. A person needed always wins over a pending fix. */
export function classifyHandling(input: { needsPerson: boolean; pendingCount: number }): HandlingClass {
  if (input.needsPerson) return 'C_needs_person';
  return input.pendingCount > 0 ? 'B_handled_fix_pending' : 'A_closed';
}

/** Phases of the common skeleton (AGENT_DESIGN §6.2). Windows are offsets from T0 in ms. */
export const SLA_PHASES = [
  { id: 'intake', startMs: 0, endMs: 2_000 },
  { id: 'triage', startMs: 2_000, endMs: TRIAGE_DECISION_BUDGET_MS },
  { id: 'first_reply', startMs: TRIAGE_DECISION_BUDGET_MS, endMs: FIRST_REPLY_DEADLINE_MS },
  { id: 'branches', startMs: TRIAGE_DECISION_BUDGET_MS, endMs: 150_000 },
  { id: 'verification', startMs: 150_000, endMs: 210_000 },
  { id: 'closing_update', startMs: 210_000, endMs: 255_000 },
  { id: 'watchdog', startMs: HANDLING_WATCHDOG_AT_MS, endMs: HANDLING_DEADLINE_MS },
] as const;
export type SlaPhaseId = (typeof SLA_PHASES)[number]['id'];

/** Where a case's clock is, as the auditor sees it. */
export const SLA_CLOCK_STATES = [
  'awaiting_triage',
  'awaiting_first_reply',
  'handling',
  'handled',
  'first_reply_missed',
  'handling_missed',
] as const;
export const SlaClockState = z.enum(SLA_CLOCK_STATES);
export type SlaClockState = z.infer<typeof SlaClockState>;

/** Server-computed SLA block of a case (CaseCard.sla). Never computed in the browser. */
export const CaseSla = z.object({
  /** T0: signal persisted. */
  startedAt: IsoDateTime,
  triageDueAt: IsoDateTime,
  triagedAt: IsoDateTime.nullable(),
  firstReplyDueAt: IsoDateTime,
  firstReplyAt: IsoDateTime.nullable(),
  /** True when the 45 s deterministic template answered instead of the model. */
  firstReplyByTemplate: z.boolean().nullable(),
  handlingDueAt: IsoDateTime,
  handledAt: IsoDateTime.nullable(),
  handlingClass: HandlingClass.nullable(),
  /** Next pending follow-up timer, if any (class B). */
  nextFollowUpAt: IsoDateTime.nullable(),
  state: SlaClockState,
});
export type CaseSla = z.infer<typeof CaseSla>;

const plusMs = (iso: string, ms: number): string => new Date(new Date(iso).getTime() + ms).toISOString();

export interface SlaClockInput {
  /** T0 (ISO). */
  startedAt: string;
  triagedAt: string | null;
  firstReplyAt: string | null;
  firstReplyByTemplate?: boolean | null;
  handledAt: string | null;
  handlingClass: HandlingClass | null;
  nextFollowUpAt?: string | null;
  /** Server "now" (ISO). */
  now: string;
}

/** Pure: builds the SLA block. The API uses it for CaseCard.sla; evals use it to assert budgets. */
export function computeCaseSla(input: SlaClockInput): CaseSla {
  const firstReplyDueAt = plusMs(input.startedAt, FIRST_REPLY_DEADLINE_MS);
  const handlingDueAt = plusMs(input.startedAt, HANDLING_DEADLINE_MS);
  const t = (iso: string) => new Date(iso).getTime();
  const now = t(input.now);
  let state: SlaClockState;
  if (input.handledAt) state = 'handled';
  else if (!input.firstReplyAt && now > t(firstReplyDueAt)) state = 'first_reply_missed';
  else if (now > t(handlingDueAt)) state = 'handling_missed';
  else if (!input.triagedAt) state = 'awaiting_triage';
  else if (!input.firstReplyAt) state = 'awaiting_first_reply';
  else state = 'handling';
  return {
    startedAt: input.startedAt,
    triageDueAt: plusMs(input.startedAt, TRIAGE_DECISION_BUDGET_MS),
    triagedAt: input.triagedAt,
    firstReplyDueAt,
    firstReplyAt: input.firstReplyAt,
    firstReplyByTemplate: input.firstReplyByTemplate ?? null,
    handlingDueAt,
    handledAt: input.handledAt,
    handlingClass: input.handlingClass,
    nextFollowUpAt: input.nextFollowUpAt ?? null,
    state,
  };
}

/**
 * The single "due" timestamp a board sorts by (CaseCard.slaDueAt): first-reply deadline until the
 * guest was answered, then the 5-minute handling deadline, then the next follow-up timer. Null once
 * handled with nothing scheduled.
 */
export function slaDueAt(sla: CaseSla): string | null {
  if (!sla.firstReplyAt) return sla.firstReplyDueAt;
  if (!sla.handledAt) return sla.handlingDueAt;
  return sla.nextFollowUpAt;
}
