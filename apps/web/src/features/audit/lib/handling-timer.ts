import { HANDLING_DEADLINE_MS, type CaseCard } from '@arbio/contracts';

/** 5-minute handling SLA budget (300 s, from @arbio/contracts). */
export const HANDLING_BUDGET_MS = HANDLING_DEADLINE_MS;

export interface HandlingWindow {
  readonly startedAtMs: number;
  readonly deadlineMs: number;
  readonly budgetMs: number;
}

/**
 * Extracts the server-computed 5-minute handling window from `CaseCard.sla`.
 * Returns `null` once handled (`sla.handledAt !== null`) or resolved, so active countdown bars
 * stop as soon as handling finishes.
 */
export function readHandlingWindow(card: Pick<CaseCard, 'column' | 'sla'>): HandlingWindow | null {
  if (card.column === 'resolved' || card.sla.handledAt !== null) return null;

  const startedAtMs = Date.parse(card.sla.startedAt);
  const deadlineMs = Date.parse(card.sla.handlingDueAt);
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(deadlineMs)) return null;

  return {
    startedAtMs,
    deadlineMs,
    budgetMs: Math.max(1000, deadlineMs - startedAtMs),
  };
}

/** True while any server SLA clock on the case is actively counting (triage, first reply, or 5m handling). */
export function hasLiveSlaClock(card: Pick<CaseCard, 'column' | 'triage' | 'sla'>): boolean {
  if (card.column === 'resolved') return false;
  return card.triage === null || card.sla.firstReplyAt === null || card.sla.handledAt === null;
}

/** Formats a millisecond countdown in tabular `m:ss` (e.g. `4:12`, `0:08`). */
export function formatCountdownMmSs(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
