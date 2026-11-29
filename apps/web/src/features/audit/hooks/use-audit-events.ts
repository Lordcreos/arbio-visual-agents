import { useId, useRef } from 'react';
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

export interface UseAuditEventsOptions {
  /** Logical feed identity (e.g. `audit-board` or `audit-case:<id>`). */
  readonly feedKey?: string;
}

/**
 * Org-wide `action_events` feed for the auditor (snapshot from `auditEvents` + Realtime, AC13).
 * `afterSeq` must stay fixed for the lifetime of the feed; each mounted hook instance receives a
 * unique Supabase channel name so simultaneous consumers (e.g. Board + CaseQuickModal) never
 * collide on `.channel(name)` or throw after `subscribe()`.
 */
export function useAuditEvents(afterSeq: number | null, options?: UseAuditEventsOptions) {
  const { apiClient, supabase } = useAuth();
  const feedKey = options?.feedKey ?? 'audit-board';
  const instanceId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const channelSeqRef = useRef(0);
  const cursorRef = useRef(afterSeq ?? 0);

  const subscribe: LiveFeedSubscriber<ActionEvent> = supabase
    ? (handlers) => {
        channelSeqRef.current += 1;
        const channelName = `audit-action-events:${feedKey}:${instanceId}:${channelSeqRef.current}`;
        return createSupabaseRealtimeSubscriber({
          client: supabase,
          channelName,
          table: 'action_events',
          parseRow: parseRealtimeActionEvent,
        })(handlers);
      }
    : createPollingSubscriber(apiClient, () => cursorRef.current);

  const feed = useLiveFeed<ActionEvent>(afterSeq ?? 0, {
    enabled: afterSeq !== null,
    feedKey,
    fetchSnapshot: async (seq, signal) => {
      const page = await apiClient.getAuditEvents(seq, signal);
      return { items: page.events, nextAfterSeq: page.nextAfterSeq };
    },
    subscribe,
  });
  cursorRef.current = feed.lastSeq;
  return feed;
}
