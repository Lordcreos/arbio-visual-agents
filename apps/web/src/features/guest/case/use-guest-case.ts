import { useEffect, useRef, useState } from 'react';
import type { ActionEvent, PublicCase } from '@arbio/contracts';
import { REALTIME_CHANNEL_STATUS, useLiveFeed, type LiveFeedStatus, type LiveFeedSubscriber } from '../../../hooks/use-live-feed';
import { ApiClientError, type ApiClient } from '../../../lib/api-client';

export const GUEST_UPDATES_POLL_MS = 4000;

/**
 * Guest update "channel": polls GET /api/guest/cases/:id/updates?afterSeq= through the API so the
 * guest only ever receives what the server projects for them (AC17). The events are used as
 * triggers only; the visible state always comes from the PublicCase snapshot.
 */
export function createGuestUpdatesSubscriber(
  api: ApiClient,
  caseId: string,
  getCursor: () => number,
  intervalMs = GUEST_UPDATES_POLL_MS,
): LiveFeedSubscriber<ActionEvent> {
  return ({ onItem, onStatusChange }) => {
    let stopped = false;
    let cursor = getCursor();
    let inFlight = false;
    queueMicrotask(() => {
      if (!stopped) onStatusChange(REALTIME_CHANNEL_STATUS.SUBSCRIBED);
    });
    const tick = async () => {
      if (inFlight || stopped) return;
      inFlight = true;
      try {
        cursor = Math.max(cursor, getCursor());
        const page = await api.getGuestUpdates(caseId, cursor);
        if (stopped) return;
        for (const event of page.events) onItem(event);
        cursor = Math.max(cursor, page.nextAfterSeq);
      } catch (err) {
        if (!stopped) onStatusChange(REALTIME_CHANNEL_STATUS.CHANNEL_ERROR, err instanceof Error ? err : undefined);
      } finally {
        inFlight = false;
      }
    };
    const timer = setInterval(() => void tick(), intervalMs);
    return {
      unsubscribe: () => {
        stopped = true;
        clearInterval(timer);
      },
    };
  };
}

export type GuestCaseLoad =
  | { readonly status: 'loading' }
  | { readonly status: 'not_found' }
  | { readonly status: 'error'; readonly errorKey: string }
  | { readonly status: 'ready'; readonly publicCase: PublicCase; readonly conversationId: string };

export interface UseGuestCaseResult {
  readonly load: GuestCaseLoad;
  readonly feedStatus: LiveFeedStatus;
  readonly retry: () => void;
  /** Silent refetch (after sending a message, after an update event). */
  readonly refresh: () => void;
}

export function useGuestCase(api: ApiClient, caseId: string): UseGuestCaseResult {
  const [load, setLoad] = useState<GuestCaseLoad>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);
  const cursorRef = useRef(0);
  const hasDataRef = useRef(false);

  useEffect(() => {
    hasDataRef.current = false;
  }, [caseId]);

  useEffect(() => {
    const controller = new AbortController();
    if (!hasDataRef.current) setLoad({ status: 'loading' });
    api
      .getGuestCase(caseId, controller.signal)
      .then((response) => {
        hasDataRef.current = true;
        setLoad({ status: 'ready', publicCase: response.case, conversationId: response.conversationId });
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        // A failed silent refresh keeps the last good snapshot on screen.
        if (hasDataRef.current) return;
        if (err instanceof ApiClientError && (err.code === 'not_found' || err.code === 'forbidden')) {
          setLoad({ status: 'not_found' });
          return;
        }
        setLoad({ status: 'error', errorKey: err instanceof ApiClientError ? err.messageKey : 'errors.unknown' });
      });
    return () => controller.abort();
  }, [api, caseId, attempt, refreshTick]);

  const ready = load.status === 'ready';
  const feed = useLiveFeed<ActionEvent>(0, {
    enabled: ready,
    feedKey: caseId,
    fetchSnapshot: async (afterSeq, signal) => {
      const page = await api.getGuestUpdates(caseId, afterSeq, signal);
      return { items: page.events, nextAfterSeq: page.nextAfterSeq };
    },
    subscribe: createGuestUpdatesSubscriber(api, caseId, () => cursorRef.current),
  });
  cursorRef.current = feed.lastSeq;

  // Any new event after the snapshot → refetch the projection (events are only triggers).
  const seenSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (!ready) return;
    if (seenSeqRef.current === null) {
      seenSeqRef.current = feed.lastSeq;
      return;
    }
    if (feed.lastSeq > seenSeqRef.current) {
      seenSeqRef.current = feed.lastSeq;
      setRefreshTick((n) => n + 1);
    }
  }, [feed.lastSeq, ready]);

  return {
    load,
    feedStatus: feed.status,
    retry: () => setAttempt((n) => n + 1),
    refresh: () => setRefreshTick((n) => n + 1),
  };
}

const SEEN_PREFIX = 'arbio.guest.seen.';

/**
 * "Changed since you last looked" for the guest's repair status: held until the guest presses
 * Seen (DESIGN.md › One Change Colour Rule). The first visit records the current status silently.
 */
export function useSeenStatus(caseId: string, status: string | null): { changed: boolean; markSeen: () => void } {
  const [seen, setSeen] = useState<string | null>(() => readSeen(caseId));

  useEffect(() => {
    if (status && seen === null) {
      writeSeen(caseId, status);
      setSeen(status);
    }
  }, [caseId, seen, status]);

  return {
    changed: status !== null && seen !== null && seen !== status,
    markSeen: () => {
      if (!status) return;
      writeSeen(caseId, status);
      setSeen(status);
    },
  };
}

function readSeen(caseId: string): string | null {
  try {
    return window.localStorage.getItem(`${SEEN_PREFIX}${caseId}`);
  } catch {
    return null;
  }
}

function writeSeen(caseId: string, status: string): void {
  try {
    window.localStorage.setItem(`${SEEN_PREFIX}${caseId}`, status);
  } catch {
    // ignore: the highlight simply won't persist across reloads
  }
}
