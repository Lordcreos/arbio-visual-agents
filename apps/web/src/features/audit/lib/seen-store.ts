import type { CaseCard } from '@arbio/contracts';

/**
 * "Changed since you last looked" baseline, per auditor (DESIGN.md › One Change Colour Rule).
 * Held until the auditor presses Seen. Stored per viewer in localStorage (a convenience: the
 * contract has no server-side "seen" marker yet; proposed in the WP-P4 report). Every access is
 * guarded so the board still renders when storage is blocked.
 */
export interface SeenBaseline {
  readonly v: number;
  readonly op: string;
  readonly com: string;
}

export interface SeenState {
  readonly initialized: boolean;
  readonly cases: Readonly<Record<string, SeenBaseline>>;
}

export const EMPTY_SEEN: SeenState = { initialized: false, cases: {} };

function storageKey(userId: string): string {
  return `arbio.audit.seen.${userId}`;
}

function isBaseline(value: unknown): value is SeenBaseline {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.v === 'number' && typeof v.op === 'string' && typeof v.com === 'string';
}

export function readSeen(userId: string): SeenState {
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return EMPTY_SEEN;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return EMPTY_SEEN;
    const obj = parsed as { initialized?: unknown; cases?: unknown };
    const cases: Record<string, SeenBaseline> = {};
    if (obj.cases && typeof obj.cases === 'object') {
      for (const [id, value] of Object.entries(obj.cases as Record<string, unknown>)) {
        if (isBaseline(value)) cases[id] = value;
      }
    }
    return { initialized: obj.initialized === true, cases };
  } catch {
    return EMPTY_SEEN;
  }
}

export function writeSeen(userId: string, state: SeenState): void {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(state));
  } catch {
    // Storage unavailable: the highlight still works for this session.
  }
}

export function baselineOf(card: CaseCard): SeenBaseline {
  return { v: card.case.version, op: card.case.operationalStatus, com: card.case.commercialStatus };
}

/**
 * First visit: every case on the board becomes the baseline (nothing is "changed" yet).
 * Later visits: only cases never seen before get no baseline, so they read as changed (new).
 */
export function reconcileSeen(state: SeenState, cards: readonly CaseCard[]): SeenState {
  if (state.initialized) return state;
  const cases: Record<string, SeenBaseline> = { ...state.cases };
  for (const card of cards) cases[card.case.id] = baselineOf(card);
  return { initialized: true, cases };
}

export interface ChangeInfo {
  readonly changed: boolean;
  readonly repairChanged: boolean;
  readonly commercialChanged: boolean;
}

export function changeInfo(state: SeenState, card: CaseCard): ChangeInfo {
  if (!state.initialized) return { changed: false, repairChanged: false, commercialChanged: false };
  const base = state.cases[card.case.id];
  if (!base) return { changed: true, repairChanged: true, commercialChanged: false };
  const changed = card.case.version > base.v;
  return {
    changed,
    repairChanged: changed && card.case.operationalStatus !== base.op,
    commercialChanged: changed && card.case.commercialStatus !== base.com,
  };
}

export function markSeen(state: SeenState, card: CaseCard): SeenState {
  return { initialized: true, cases: { ...state.cases, [card.case.id]: baselineOf(card) } };
}
