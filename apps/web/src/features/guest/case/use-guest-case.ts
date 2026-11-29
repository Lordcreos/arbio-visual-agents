import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  GUEST_REALTIME,
  guestCaseTopic,
  PublicUpdate,
  type GuestNotificationKind,
  type PublicCase,
  type PublicUpdate as PublicUpdateType,
} from '@arbio/contracts';
import { REALTIME_CHANNEL_STATUS, useLiveFeed, type LiveFeedStatus, type LiveFeedSubscriber } from '../../../hooks/use-live-feed';
import { ApiClientError, type ApiClient } from '../../../lib/api-client';

export const GUEST_UPDATES_POLL_MS = 2000;

/**
 * Guest update "channel": polls GET /api/guest/cases/:id/updates?afterSeq= through the API so the
 * guest only ever receives PublicUpdate projections (AC17). Updates are used as triggers only; the
 * visible state always comes from the PublicCase snapshot.
 */
export function createGuestUpdatesSubscriber(
  api: ApiClient,
  caseId: string,
  getCursor: () => number,
  intervalMs = GUEST_UPDATES_POLL_MS,
): LiveFeedSubscriber<PublicUpdateType> {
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
        for (const update of page.updates) onItem(update);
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

/**
 * Subscribes to the private guest Realtime broadcast channel `guest:case:<id>` carrying only
 * `PublicUpdate` payloads (AC17), with automatic fallback to `getGuestUpdates` polling so the
 * guest still receives updates even if the Realtime broadcast socket drops or is unavailable.
 */
export function createGuestRealtimeSubscriber(
  supabase: SupabaseClient,
  api: ApiClient,
  caseId: string,
  getCursor: () => number,
  pollIntervalMs = GUEST_UPDATES_POLL_MS,
): LiveFeedSubscriber<PublicUpdateType> {
  return (handlers) => {
    let stopped = false;
    let channelRemoved = false;
    let fallbackSub: ReturnType<LiveFeedSubscriber<PublicUpdateType>> | null = null;

    const detachChannel = (ch: ReturnType<SupabaseClient['channel']>) => {
      if (channelRemoved) return;
      channelRemoved = true;
      void supabase.removeChannel(ch);
    };

    const startFallback = () => {
      if (stopped || fallbackSub) return;
      fallbackSub = createGuestUpdatesSubscriber(api, caseId, getCursor, pollIntervalMs)(handlers);
    };

    const channel = supabase
      .channel(guestCaseTopic(caseId), { config: { private: GUEST_REALTIME.private } })
      .on('broadcast', { event: GUEST_REALTIME.event }, (message: { payload?: unknown }) => {
        if (stopped || channelRemoved) return;
        const parsed = PublicUpdate.safeParse(message.payload);
        if (parsed.success) handlers.onItem(parsed.data);
      })
      .subscribe((status) => {
        if (stopped || channelRemoved) return;
        if (status === REALTIME_CHANNEL_STATUS.SUBSCRIBED) {
          handlers.onStatusChange(REALTIME_CHANNEL_STATUS.SUBSCRIBED);
          // Keep lightweight authenticated PublicUpdate sync active alongside Realtime
          // so server-side transitions (takeover, staff messages, resolve) always land live without reload.
          startFallback();
          return;
        }
        if (
          status === REALTIME_CHANNEL_STATUS.CHANNEL_ERROR ||
          status === REALTIME_CHANNEL_STATUS.TIMED_OUT ||
          status === REALTIME_CHANNEL_STATUS.CLOSED
        ) {
          // Detach unauthorized/failed channel cleanly so Realtime stops spamming reconnect retries,
          // and switch immediately to brisk authenticated PublicUpdate polling (~2s).
          detachChannel(channel);
          startFallback();
        }
      });

    return {
      unsubscribe: () => {
        stopped = true;
        detachChannel(channel);
        if (fallbackSub) {
          void fallbackSub.unsubscribe();
          fallbackSub = null;
        }
      },
    };
  };
}

export type GuestCaseLoad =
  | { readonly status: 'loading' }
  | { readonly status: 'not_found' }
  | { readonly status: 'error'; readonly errorKey: string }
  | {
      readonly status: 'ready';
      readonly publicCase: PublicCase;
      readonly conversationId: string;
      /** serverTime − client receive time (0 when the API sends no serverTime). */
      readonly clockOffsetMs: number;
      /** Client time of the last successful snapshot (shown when offline). */
      readonly syncedAt: number;
    };

/** Offset between the server clock and this browser's clock, measured once per snapshot. */
export function clockOffsetFrom(serverTime: string | null | undefined, receivedAtMs: number): number {
  if (!serverTime) return 0;
  const server = Date.parse(serverTime);
  return Number.isFinite(server) ? server - receivedAtMs : 0;
}

/** navigator.onLine as state (true when the API is unavailable, e.g. in tests). */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}

export interface UseGuestCaseResult {
  readonly load: GuestCaseLoad;
  readonly feedStatus: LiveFeedStatus;
  readonly retry: () => void;
  /** Silent refetch (after sending a message, after an update event). */
  readonly refresh: () => void;
  /** Applies a fresher PublicCase returned by a guest mutation (request-human, resolution feedback). */
  readonly applyCase: (publicCase: PublicCase, serverTime?: string | null) => void;
  /** True while the last silent refresh failed (the snapshot on screen may be stale). */
  readonly stale: boolean;
  /** Latest proactive notification kind delivered via PublicUpdate (v2.1, GUEST_STATUS_UX §3.11). */
  readonly latestNotification: GuestNotificationKind | null;
}

export function useGuestCase(
  api: ApiClient,
  caseId: string,
  supabase: SupabaseClient | null = null,
): UseGuestCaseResult {
  const [load, setLoad] = useState<GuestCaseLoad>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);
  const [stale, setStale] = useState(false);
  const [latestNotification, setLatestNotification] = useState<GuestNotificationKind | null>(null);
  const cursorRef = useRef(0);
  const hasDataRef = useRef(false);

  useEffect(() => {
    hasDataRef.current = false;
    setLatestNotification(null);
  }, [caseId]);

  // Refetch the latest snapshot immediately when the browser comes back online (UX-AC08).
  useEffect(() => {
    const onOnline = () => {
      if (hasDataRef.current) setRefreshTick((n) => n + 1);
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    if (!hasDataRef.current) setLoad({ status: 'loading' });
    api
      .getGuestCase(caseId, controller.signal)
      .then((response) => {
        const receivedAt = Date.now();
        hasDataRef.current = true;
        setStale(false);
        setLoad({
          status: 'ready',
          publicCase: response.case,
          conversationId: response.conversationId,
          clockOffsetMs: clockOffsetFrom(response.serverTime, receivedAt),
          syncedAt: receivedAt,
        });
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        // A failed silent refresh keeps the last good snapshot on screen, flagged as stale.
        if (hasDataRef.current) {
          setStale(true);
          return;
        }
        if (err instanceof ApiClientError && (err.code === 'not_found' || err.code === 'forbidden')) {
          setLoad({ status: 'not_found' });
          return;
        }
        setLoad({ status: 'error', errorKey: err instanceof ApiClientError ? err.messageKey : 'errors.unknown' });
      });
    return () => controller.abort();
  }, [api, caseId, attempt, refreshTick]);

  const ready = load.status === 'ready';
  const subscribe = supabase
    ? createGuestRealtimeSubscriber(supabase, api, caseId, () => cursorRef.current)
    : createGuestUpdatesSubscriber(api, caseId, () => cursorRef.current);

  const feed = useLiveFeed<PublicUpdateType>(0, {
    enabled: ready,
    feedKey: caseId,
    fetchSnapshot: async (afterSeq, signal) => {
      const page = await api.getGuestUpdates(caseId, afterSeq, signal);
      return { items: page.updates, nextAfterSeq: page.nextAfterSeq };
    },
    subscribe,
  });
  cursorRef.current = feed.lastSeq;

  // Clear stale human_joined banner whenever control returns to agents (W2-I6).
  useEffect(() => {
    if (load.status === 'ready' && !load.publicCase.humanInControl && latestNotification === 'human_joined') {
      setLatestNotification(null);
    }
  }, [load, latestNotification]);

  // Any new event after the snapshot → refetch the projection (events are only triggers).
  const seenSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (!ready) return;
    if (seenSeqRef.current === null) {
      seenSeqRef.current = feed.lastSeq;
      return;
    }
    if (feed.lastSeq > seenSeqRef.current) {
      const newer = feed.items.filter((item) => item.seq > (seenSeqRef.current ?? 0));
      const notif = [...newer].reverse().find((item) => item.notificationKind)?.notificationKind ?? null;
      if (notif) setLatestNotification(notif);
      seenSeqRef.current = feed.lastSeq;
      setRefreshTick((n) => n + 1);
    }
  }, [feed.items, feed.lastSeq, ready]);

  return {
    load,
    feedStatus: feed.status,
    retry: () => setAttempt((n) => n + 1),
    refresh: () => setRefreshTick((n) => n + 1),
    applyCase: (publicCase, serverTime) => {
      const receivedAt = Date.now();
      setLoad((current) =>
        current.status === 'ready' && current.publicCase.id === publicCase.id && publicCase.version >= current.publicCase.version
          ? {
              ...current,
              publicCase,
              clockOffsetMs: serverTime ? clockOffsetFrom(serverTime, receivedAt) : current.clockOffsetMs,
              syncedAt: receivedAt,
            }
          : current,
      );
    },
    stale,
    latestNotification,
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
