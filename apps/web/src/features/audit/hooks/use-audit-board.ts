import { useEffect, useRef, useState } from 'react';
import type { AuditBoardResponse, CaseCard } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { ApiClientError } from '../../../lib/api-client';
import {
  EMPTY_SEEN,
  markSeen,
  readSeen,
  reconcileSeen,
  writeSeen,
  type SeenState,
} from '../lib/seen-store';
import { FEED_BACKFILL, useAuditEvents } from './use-audit-events';

export type LoadStatus = 'loading' | 'ready' | 'error';

/** Events arrive in bursts (one agent step = several events): coalesce into one board refetch. */
const REFETCH_DEBOUNCE_MS = 350;

export function errorMessageKey(err: unknown): string {
  return err instanceof ApiClientError ? err.messageKey : 'errors.unknown';
}

/**
 * Board state = persisted snapshot (`auditBoard`) + org event feed. Cards move only when a new
 * persisted event arrives and the refetched snapshot puts the case in another column; nothing is
 * moved optimistically or by drag (DESIGN.md › Honest-state rules › KanbanColumn).
 */
export function useAuditBoard() {
  const { apiClient, me } = useAuth();
  // Route guards render this only once `me` exists; the seen baseline is per auditor.
  const userId = me?.userId ?? null;

  const [board, setBoard] = useState<AuditBoardResponse | null>(null);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [refreshErrorKey, setRefreshErrorKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [feedAfterSeq, setFeedAfterSeq] = useState<number | null>(null);
  const [seen, setSeen] = useState<SeenState>(EMPTY_SEEN);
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
        setStatus('ready');
        setErrorKey(null);
        setFeedAfterSeq((prev) => prev ?? Math.max(0, data.lastEventSeq - FEED_BACKFILL));
        setSeen(() => {
          const next = reconcileSeen(readSeen(userId), data.cases);
          writeSeen(userId, next);
          return next;
        });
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
          setRefreshErrorKey(null);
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

  const acknowledge = (card: CaseCard) => {
    if (!userId) return;
    setSeen((prev) => {
      const next = markSeen(prev, card);
      writeSeen(userId, next);
      return next;
    });
  };

  return {
    board,
    status,
    errorKey,
    refreshErrorKey,
    refreshing,
    feed,
    seen,
    acknowledge,
    retry: () => setReloadToken((n) => n + 1),
  };
}
