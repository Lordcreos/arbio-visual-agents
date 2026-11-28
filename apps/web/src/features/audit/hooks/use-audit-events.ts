import { useRef } from 'react';
import type { ActionEvent } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import {
  REALTIME_CHANNEL_STATUS,
  createSupabaseRealtimeSubscriber,
  parseRealtimeActionEvent,
  useLiveFeed,
  type LiveFeedSubscriber,
} from '../../../hooks/use-live-feed';
import type { ApiClient } from '../../../lib/api-client';

const POLL_INTERVAL_MS = 5000;

/**
 * Fallback when no Supabase Realtime client exists (unit tests / API-only setups): polls the real
 * `auditEvents` endpoint. Items still flow through useLiveFeed, which dedupes by id.
 */
function createPollingSubscriber(
  api: ApiClient,
  getCursor: () => number,
): LiveFeedSubscriber<ActionEvent> {
  return (handlers) => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const page = await api.getAuditEvents(getCursor());
        if (stopped) return;
        for (const event of page.events) handlers.onItem(event);
        timer = setTimeout(tick, POLL_INTERVAL_MS);
      } catch (err) {
        if (stopped) return;
        handlers.onStatusChange(
          REALTIME_CHANNEL_STATUS.CHANNEL_ERROR,
          err instanceof Error ? err : new Error('poll failed'),
        );
      }
    };
    queueMicrotask(() => {
      if (stopped) return;
      handlers.onStatusChange(REALTIME_CHANNEL_STATUS.SUBSCRIBED);
      timer = setTimeout(tick, POLL_INTERVAL_MS);
    });
    return {
      unsubscribe: () => {
        stopped = true;
        if (timer) clearTimeout(timer);
      },
    };
  };
}

/** How many recent events the activity feed back-fills when the board loads. */
export const FEED_BACKFILL = 40;

/**
 * Org-wide `action_events` feed for the auditor (snapshot from `auditEvents` + Realtime, AC13).
 * `afterSeq` must stay fixed for the lifetime of the board; the hook advances its own cursor.
 */
export function useAuditEvents(afterSeq: number | null) {
  const { apiClient, supabase } = useAuth();
  const cursorRef = useRef(afterSeq ?? 0);

  const subscribe: LiveFeedSubscriber<ActionEvent> = supabase
    ? createSupabaseRealtimeSubscriber({
        client: supabase,
        channelName: 'audit-action-events',
        table: 'action_events',
        parseRow: parseRealtimeActionEvent,
      })
    : createPollingSubscriber(apiClient, () => cursorRef.current);

  const feed = useLiveFeed<ActionEvent>(afterSeq ?? 0, {
    enabled: afterSeq !== null,
    feedKey: 'audit-board',
    fetchSnapshot: async (seq, signal) => {
      const page = await apiClient.getAuditEvents(seq, signal);
      return { items: page.events, nextAfterSeq: page.nextAfterSeq };
    },
    subscribe,
  });
  cursorRef.current = feed.lastSeq;
  return feed;
}
