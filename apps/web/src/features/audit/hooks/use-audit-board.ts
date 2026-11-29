import { useEffect, useRef, useState } from 'react';
import type { AuditBoardResponse, CaseCard } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { ApiClientError } from '../../../lib/api-client';
import { EMPTY_TRACKS, markTrackSeen, syncTrackHistory, type TrackHistory } from '../lib/seen-store';
import { FEED_BACKFILL, useAuditEvents } from './use-audit-events';

export type LoadStatus = 'loading' | 'ready' | 'error';

/** Events arrive in bursts (one agent step = several events): coalesce into one board refetch. */
const REFETCH_DEBOUNCE_MS = 350;

export function errorMessageKey(err: unknown): string {
  return err instanceof ApiClientError ? err.messageKey : 'errors.unknown';
}

function serverOffsetMs(serverTime: string): number {
  const parsed = Date.parse(serverTime);
  return Number.isFinite(parsed) ? parsed - Date.now() : 0;
}

/**
 * Board state = persisted snapshot (`auditBoard`) + org event feed. Cards move only when a new
 * persisted event arrives and the refetched snapshot puts the case in another column; nothing is
 * moved optimistically or by drag (DESIGN.md › Honest-state rules › KanbanColumn).
 * Seen markers live server-side (`CaseCard.seen` + `PUT /api/audit/cases/:caseId/seen`).
 */
export function useAuditBoard() {
  const { apiClient, me } = useAuth();
  const userId = me?.userId ?? null;

  const [board, setBoard] = useState<AuditBoardResponse | null>(null);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [refreshErrorKey, setRefreshErrorKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [feedAfterSeq, setFeedAfterSeq] = useState<number | null>(null);
  const [tracks, setTracks] = useState<TrackHistory>(EMPTY_TRACKS);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [reloadToken, setReloadToken] = useState(0);
  const boardRef = useRef<AuditBoardResponse | null>(null);
  boardRef.current = board;

  const feed = useAuditEvents(feedAfterSeq);

  // Initial load + manual retry.
  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    setStatus((s) => (boardRef.current ? s : 'loading'));
    Promise.resolve()
      .then(() => apiClient.getAuditBoard(controller.signal))
      .then((data) => {
        setBoard(data);
        setClockOffsetMs(serverOffsetMs(data.serverTime));
        setStatus('ready');
        setErrorKey(null);
        setFeedAfterSeq((prev) => prev ?? Math.max(0, data.lastEventSeq - FEED_BACKFILL));
        setTracks((prev) => syncTrackHistory(prev, data.cases));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setErrorKey(errorMessageKey(err));
        setStatus('error');
      });
    return () => controller.abort();
  }, [apiClient, userId, reloadToken]);

  // A persisted event newer than the snapshot → refetch the snapshot (debounced).
  useEffect(() => {
    const current = boardRef.current;
    if (!current || feed.lastSeq <= current.lastEventSeq) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setRefreshing(true);
      apiClient
        .getAuditBoard(controller.signal)
        .then((data) => {
          setBoard(data);
          setClockOffsetMs(serverOffsetMs(data.serverTime));
          setRefreshErrorKey(null);
          setTracks((prev) => syncTrackHistory(prev, data.cases));
        })
        .catch((err: unknown) => {
          if (!controller.signal.aborted) setRefreshErrorKey(errorMessageKey(err));
        })
        .finally(() => {
          if (!controller.signal.aborted) setRefreshing(false);
        });
    }, REFETCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [apiClient, feed.lastSeq]);

  const acknowledge = async (card: CaseCard): Promise<boolean> => {
    if (!userId) return false;
    const seenEventSeq = Math.max(boardRef.current?.lastEventSeq ?? 0, feed.lastSeq);
    try {
      const response = await apiClient.markCaseSeen(card.case.id, {
        seenCaseVersion: card.case.version,
        seenEventSeq,
      });
      setBoard((prev) =>
        prev
          ? {
              ...prev,
              cases: prev.cases.map((c) =>
                c.case.id === card.case.id ? { ...c, seen: response.seen } : c,
              ),
            }
          : prev,
      );
      setTracks((prev) => markTrackSeen(prev, card));
      setRefreshErrorKey(null);
      return true;
    } catch (err) {
      setRefreshErrorKey(errorMessageKey(err));
      return false;
    }
  };

  const triggerReload = () => setReloadToken((n) => n + 1);

  return {
    board,
    status,
    errorKey,
    refreshErrorKey,
    refreshing,
    feed,
    tracks,
    clockOffsetMs,
    acknowledge,
    refresh: triggerReload,
    retry: triggerReload,
  };
}
