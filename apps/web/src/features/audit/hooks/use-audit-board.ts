import { useEffect, useRef, useState } from 'react';
import type { AuditBoardResponse, CaseCard, EventType } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { ApiClientError } from '../../../lib/api-client';
import type { AgentKey } from '../lib/agents';
import { EMPTY_TRACKS, markTrackSeen, syncTrackHistory, type TrackHistory } from '../lib/seen-store';
import { FEED_BACKFILL, useAuditEvents } from './use-audit-events';

export type LoadStatus = 'loading' | 'ready' | 'error';

/** Real persisted agent event kept visually alive for ~4.5s so fast rule pipelines remain legible. */
export interface LiveAgentActivity {
  readonly agentId: AgentKey;
  readonly caseId: string;
  readonly eventType: EventType;
  readonly seq: number;
  readonly expiresAt: number;
}

/** Events arrive in bursts (one agent step = several events): coalesce into one board refetch. */
const REFETCH_DEBOUNCE_MS = 200;
/** Minimum visual dwell for newly arrived persisted agent action_events (~4.5s). */
export const AGENT_EVENT_DWELL_MS = 4500;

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
  const [recentAgentActivity, setRecentAgentActivity] = useState<readonly LiveAgentActivity[]>([]);
  const boardRef = useRef<AuditBoardResponse | null>(null);
  const initialSeqRef = useRef<number | null>(null);
  const seenLiveEventIdsRef = useRef<Set<string>>(new Set());
  boardRef.current = board;

  const feed = useAuditEvents(feedAfterSeq, { feedKey: 'audit-board' });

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
        if (initialSeqRef.current === null) {
          initialSeqRef.current = data.lastEventSeq;
        }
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

  // Give newly arrived persisted agent action_events a ~4.5s visual dwell so fast chains (TRI→CON→OPS→CMP→VER)
  // are clearly visible on the Kanban and agent dock even when backend execution completes in <1s.
  useEffect(() => {
    const baselineSeq = initialSeqRef.current;
    if (baselineSeq === null || feed.items.length === 0) return;

    const nowMs = Date.now();
    const fresh: LiveAgentActivity[] = [];
    for (const ev of feed.items) {
      if (ev.seq <= baselineSeq) continue;
      if (seenLiveEventIdsRef.current.has(ev.id)) continue;
      seenLiveEventIdsRef.current.add(ev.id);
      if (ev.actor.type !== 'agent' || !ev.caseId) continue;
      fresh.push({
        agentId: ev.actor.agentId,
        caseId: ev.caseId,
        eventType: ev.type,
        seq: ev.seq,
        expiresAt: nowMs + AGENT_EVENT_DWELL_MS,
      });
    }
    if (fresh.length === 0) return;

    setRecentAgentActivity((curr) => {
      const byAgent = new Map<AgentKey, LiveAgentActivity>();
      for (const item of curr) {
        if (item.expiresAt > nowMs) byAgent.set(item.agentId, item);
      }
      for (const item of fresh) {
        const prev = byAgent.get(item.agentId);
        if (!prev || item.seq >= prev.seq) byAgent.set(item.agentId, item);
      }
      return [...byAgent.values()];
    });
  }, [feed.items]);

  // Expire each dwell entry right after its TTL even when unrelated events arrive in between.
  useEffect(() => {
    if (recentAgentActivity.length === 0) return;
    const earliest = recentAgentActivity.reduce(
      (min, item) => Math.min(min, item.expiresAt),
      Number.POSITIVE_INFINITY,
    );
    const delay = Math.max(50, earliest - Date.now() + 30);
    const timer = window.setTimeout(() => {
      const cutoff = Date.now();
      setRecentAgentActivity((curr) => curr.filter((item) => item.expiresAt > cutoff));
    }, delay);
    return () => window.clearTimeout(timer);
  }, [recentAgentActivity]);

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
    recentAgentActivity,
    tracks,
    clockOffsetMs,
    acknowledge,
    refresh: triggerReload,
    retry: triggerReload,
  };
}
