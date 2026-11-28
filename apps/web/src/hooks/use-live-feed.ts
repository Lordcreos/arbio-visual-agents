import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ActionEvent } from '@arbio/contracts';
import {
  LIVE_FEED_STATUS,
  REALTIME_CHANNEL_STATUS,
  mergeFeedItems,
  type LiveFeedItem,
  type LiveFeedStatus,
  type RealtimeChannelStatus,
} from './live-feed-store';

export {
  LIVE_FEED_STATUS,
  REALTIME_CHANNEL_STATUS,
  mergeFeedItems,
  parseRealtimeActionEvent,
  type LiveFeedItem,
  type LiveFeedStatus,
  type RealtimeChannelStatus,
} from './live-feed-store';

export interface LiveFeedSnapshotPage<T extends LiveFeedItem> {
  readonly items: readonly T[];
  readonly nextAfterSeq: number;
}

export interface LiveFeedSubscriptionHandlers<T extends LiveFeedItem> {
  readonly onItem: (item: T) => void;
  readonly onStatusChange: (status: RealtimeChannelStatus, error?: Error) => void;
}

export interface LiveFeedSubscription {
  readonly unsubscribe: () => void | Promise<void>;
}

export type LiveFeedSubscriber<T extends LiveFeedItem> = (
  handlers: LiveFeedSubscriptionHandlers<T>,
) => LiveFeedSubscription;

export interface UseLiveFeedOptions<T extends LiveFeedItem = ActionEvent> {
  readonly enabled?: boolean;
  /** Optional key that resets the feed when switching entities (e.g. caseId). */
  readonly feedKey?: string;
  readonly fetchSnapshot: (
    afterSeq: number,
    signal: AbortSignal,
  ) => Promise<LiveFeedSnapshotPage<T>>;
  readonly subscribe: LiveFeedSubscriber<T>;
  readonly reconnectBaseDelayMs?: number;
  readonly reconnectMaxDelayMs?: number;
}

export interface UseLiveFeedResult<T extends LiveFeedItem> {
  readonly items: readonly T[];
  readonly lastSeq: number;
  readonly status: LiveFeedStatus;
  readonly error: Error | null;
  readonly reconnect: () => void;
}

export interface SupabaseRealtimeFeedConfig<T extends LiveFeedItem> {
  readonly client: SupabaseClient;
  readonly channelName: string;
  readonly table: string;
  readonly schema?: string;
  readonly event?: 'INSERT' | 'UPDATE' | '*';
  readonly filter?: string;
  readonly parseRow: (row: Record<string, unknown>) => T | null;
}

const DEFAULT_RECONNECT_BASE_MS = 1000;
const DEFAULT_RECONNECT_MAX_MS = 30_000;

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : err instanceof Error && err.name === 'AbortError';
}

function toError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(typeof err === 'string' ? err : 'Live feed error');
}

/**
 * Builds a Supabase Realtime `postgres_changes` subscriber respecting table RLS.
 * Only validated rows returned by `parseRow` are forwarded to the feed.
 */
export function createSupabaseRealtimeSubscriber<T extends LiveFeedItem>(
  config: SupabaseRealtimeFeedConfig<T>,
): LiveFeedSubscriber<T> {
  return (handlers) => {
    const channelFilter: {
      event: 'INSERT' | 'UPDATE' | '*';
      schema: string;
      table: string;
      filter?: string;
    } = {
      event: config.event ?? 'INSERT',
      schema: config.schema ?? 'public',
      table: config.table,
    };
    if (config.filter) {
      channelFilter.filter = config.filter;
    }

    const channel = config.client
      .channel(config.channelName)
      .on('postgres_changes', channelFilter, (payload) => {
        const record = payload.new;
        if (!record || typeof record !== 'object') return;
        const parsed = config.parseRow(record as Record<string, unknown>);
        if (parsed) {
          handlers.onItem(parsed);
        }
      })
      .subscribe((status, err) => {
        if (
          status === REALTIME_CHANNEL_STATUS.SUBSCRIBED ||
          status === REALTIME_CHANNEL_STATUS.TIMED_OUT ||
          status === REALTIME_CHANNEL_STATUS.CLOSED ||
          status === REALTIME_CHANNEL_STATUS.CHANNEL_ERROR
        ) {
          handlers.onStatusChange(status, err ?? undefined);
        }
      });

    return {
      unsubscribe: () => {
        void config.client.removeChannel(channel);
      },
    };
  };
}

/**
 * Live event feed hook (AC13):
 * 1. Subscribes to Supabase Realtime FIRST and buffers incoming items during snapshot fetch.
 * 2. Fetches snapshot/catch-up from `afterSeq` (or latest seen `lastSeq` on reconnect).
 * 3. Deduplicates all items strictly by `id` and orders monotonically by `seq`.
 * 4. Reconnects automatically with exponential backoff and on browser `online` events.
 */
export function useLiveFeed<T extends LiveFeedItem = ActionEvent>(
  afterSeq: number,
  options: UseLiveFeedOptions<T>,
): UseLiveFeedResult<T> {
  const enabled = options.enabled ?? true;
  const feedKey = options.feedKey ?? 'default';
  const baseDelayMs = options.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_MS;
  const maxDelayMs = options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_MS;

  const [items, setItems] = useState<T[]>([]);
  const [lastSeq, setLastSeq] = useState<number>(afterSeq);
  const [status, setStatus] = useState<LiveFeedStatus>(
    enabled ? LIVE_FEED_STATUS.CONNECTING : LIVE_FEED_STATUS.IDLE,
  );
  const [error, setError] = useState<Error | null>(null);
  const [manualAttempt, setManualAttempt] = useState<number>(0);

  const optionsRef = useRef(options);
  optionsRef.current = options;

  const cursorRef = useRef<number>(afterSeq);
  const itemsRef = useRef<T[]>([]);
  const lastFeedIdentityRef = useRef<string>(`${feedKey}:${afterSeq}`);

  useEffect(() => {
    const identity = `${feedKey}:${afterSeq}`;
    if (lastFeedIdentityRef.current !== identity) {
      lastFeedIdentityRef.current = identity;
      cursorRef.current = afterSeq;
      itemsRef.current = [];
      setItems([]);
      setLastSeq(afterSeq);
      setError(null);
    }

    if (!enabled) {
      setStatus(LIVE_FEED_STATUS.IDLE);
      return;
    }

    let disposed = false;
    let attemptCount = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let activeSubscription: LiveFeedSubscription | null = null;
    let activeAbort: AbortController | null = null;
    let cycleToken = 0;

    function clearReconnectTimer(): void {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    }

    function teardownCycle(): void {
      if (activeAbort) {
        activeAbort.abort();
        activeAbort = null;
      }
      if (activeSubscription) {
        const sub = activeSubscription;
        activeSubscription = null;
        void sub.unsubscribe();
      }
    }

    function applyMerged(incoming: readonly T[], hintedNextSeq?: number): void {
      const merged = mergeFeedItems(itemsRef.current, incoming, cursorRef.current);
      const nextCursor =
        hintedNextSeq !== undefined
          ? Math.max(merged.lastSeq, hintedNextSeq)
          : merged.lastSeq;
      itemsRef.current = merged.items;
      cursorRef.current = nextCursor;
      setItems(merged.items);
      setLastSeq(nextCursor);
    }

    function scheduleReconnect(reason?: Error): void {
      if (disposed || reconnectTimer !== null) return;
      teardownCycle();
      if (reason) {
        setError(reason);
      }
      setStatus(LIVE_FEED_STATUS.RECONNECTING);

      const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** attemptCount);
      attemptCount += 1;

      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!disposed) {
          startCycle(true);
        }
      }, delay);
    }

    function startCycle(isReconnect: boolean): void {
      if (disposed) return;
      clearReconnectTimer();
      teardownCycle();

      const currentCycle = ++cycleToken;
      let snapshotDone = false;
      let channelSubscribed = false;
      const buffered: T[] = [];

      setStatus(isReconnect ? LIVE_FEED_STATUS.RECONNECTING : LIVE_FEED_STATUS.CONNECTING);

      const maybeMarkLive = () => {
        if (disposed || currentCycle !== cycleToken) return;
        if (snapshotDone && channelSubscribed) {
          attemptCount = 0;
          setError(null);
          setStatus(LIVE_FEED_STATUS.LIVE);
        }
      };

      activeSubscription = optionsRef.current.subscribe({
        onItem: (item) => {
          if (disposed || currentCycle !== cycleToken) return;
          if (!snapshotDone) {
            buffered.push(item);
            return;
          }
          applyMerged([item]);
        },
        onStatusChange: (channelStatus, channelErr) => {
          if (disposed || currentCycle !== cycleToken) return;
          if (channelStatus === REALTIME_CHANNEL_STATUS.SUBSCRIBED) {
            channelSubscribed = true;
            maybeMarkLive();
            return;
          }
          scheduleReconnect(
            channelErr ?? new Error(`Realtime channel status: ${channelStatus}`),
          );
        },
      });

      const controller = new AbortController();
      activeAbort = controller;

      void optionsRef.current
        .fetchSnapshot(cursorRef.current, controller.signal)
        .then((page) => {
          if (disposed || currentCycle !== cycleToken) return;
          snapshotDone = true;
          applyMerged([...page.items, ...buffered], page.nextAfterSeq);
          buffered.length = 0;
          maybeMarkLive();
        })
        .catch((err: unknown) => {
          if (disposed || currentCycle !== cycleToken || isAbortError(err)) return;
          scheduleReconnect(toError(err));
        });
    }

    const handleOnline = () => {
      if (disposed) return;
      attemptCount = 0;
      startCycle(true);
    };

    window.addEventListener('online', handleOnline);
    startCycle(manualAttempt > 0);

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      clearReconnectTimer();
      teardownCycle();
    };
  }, [afterSeq, enabled, feedKey, baseDelayMs, maxDelayMs, manualAttempt]);

  const reconnect = () => {
    setManualAttempt((prev) => prev + 1);
  };

  return {
    items,
    lastSeq,
    status,
    error,
    reconnect,
  };
}
