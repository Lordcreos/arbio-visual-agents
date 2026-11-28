import type { CaseCard } from '@arbio/contracts';

/**
 * Server-driven "changed since you last looked" calculation (contracts v2: `CaseCard.seen`).
 * The seen marker lives on the server (`PUT /api/audit/cases/:caseId/seen`) and is never stored in
 * localStorage. In-memory track snapshots only refine which track chip (`R:` vs `C:`) changed
 * during the live session.
 */
export interface TrackSnapshot {
  readonly op: string;
  readonly com: string;
}

export type TrackHistory = Readonly<Record<string, TrackSnapshot>>;

export const EMPTY_TRACKS: TrackHistory = {};

export interface ChangeInfo {
  readonly changed: boolean;
  readonly repairChanged: boolean;
  readonly commercialChanged: boolean;
}

/** True when the auditor has never seen this case or a newer case version exists on the server. */
export function isCardChanged(card: Pick<CaseCard, 'case' | 'seen'>): boolean {
  return card.seen === null || card.case.version > card.seen.seenCaseVersion;
}

/** Records baseline track states in memory for cards currently seen so live transitions highlight the exact track. */
export function syncTrackHistory(prev: TrackHistory, cards: readonly CaseCard[]): TrackHistory {
  let next: Record<string, TrackSnapshot> | null = null;
  for (const card of cards) {
    const id = card.case.id;
    const snap: TrackSnapshot = {
      op: card.case.operationalStatus,
      com: card.case.commercialStatus,
    };
    const existing = prev[id];
    if (!isCardChanged(card) && (!existing || existing.op !== snap.op || existing.com !== snap.com)) {
      next ??= { ...prev };
      next[id] = snap;
    }
  }
  return next ?? prev;
}

export function markTrackSeen(prev: TrackHistory, card: CaseCard): TrackHistory {
  return {
    ...prev,
    [card.case.id]: {
      op: card.case.operationalStatus,
      com: card.case.commercialStatus,
    },
  };
}

export function changeInfo(card: Pick<CaseCard, 'case' | 'seen'>, tracks: TrackHistory = EMPTY_TRACKS): ChangeInfo {
  if (!isCardChanged(card)) {
    return { changed: false, repairChanged: false, commercialChanged: false };
  }
  const previous = tracks[card.case.id];
  if (!previous) {
    return { changed: true, repairChanged: false, commercialChanged: false };
  }
  return {
    changed: true,
    repairChanged: card.case.operationalStatus !== previous.op,
    commercialChanged: card.case.commercialStatus !== previous.com,
  };
}
