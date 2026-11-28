import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LIVE_FEED_STATUS,
  REALTIME_CHANNEL_STATUS,
  mergeFeedItems,
  parseRealtimeActionEvent,
  useLiveFeed,
  type LiveFeedItem,
  type LiveFeedSnapshotPage,
  type LiveFeedSubscriptionHandlers,
} from './use-live-feed';

interface TestFeedEvent extends LiveFeedItem {
  readonly label: string;
}

function makeEvent(id: string, seq: number, label = `ev-${seq}`): TestFeedEvent {
  return { id, seq, label };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('mergeFeedItems', () => {
  it('deduplicates by id, sorts monotonically by seq, and advances lastSeq without regressing', () => {
    const initial = [makeEvent('a', 2, 'v1'), makeEvent('b', 1)];
    const incoming = [makeEvent('a', 2, 'v2'), makeEvent('c', 5), makeEvent('b', 1)];

    const result = mergeFeedItems(initial, incoming, 3);
    expect(result.items).toEqual([
      makeEvent('b', 1),
      makeEvent('a', 2, 'v2'),
      makeEvent('c', 5),
    ]);
    expect(result.lastSeq).toBe(5);

    const noRegress = mergeFeedItems(result.items, [], 10);
    expect(noRegress.lastSeq).toBe(10);
  });
});

describe('parseRealtimeActionEvent', () => {
  it('normalizes snake_case Postgres rows and bigint string seq into a valid ActionEvent', () => {
    const parsed = parseRealtimeActionEvent({
      id: '11111111-1111-4111-8111-111111111111',
      seq: '42',
      organization_id: '22222222-2222-4222-8222-222222222222',
      conversation_id: null,
      case_id: '33333333-3333-4333-8333-333333333333',
      task_id: null,
      run_id: null,
      parent_run_id: null,
      actor: { type: 'system', component: 'triage' },
      type: 'case.triaged',
      target_ref: 'case:33333333-3333-4333-8333-333333333333',
      tool: null,
      status: 'ok',
      public_summary: null,
      payload: { decision: 'autonomous' },
      case_version: '2',
      created_at: '2026-11-28T12:00:00Z',
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.seq).toBe(42);
    expect(parsed?.caseVersion).toBe(2);
    expect(parsed?.organizationId).toBe('22222222-2222-4222-8222-222222222222');
  });

  it('returns null for malformed rows', () => {
    expect(parseRealtimeActionEvent({ id: 'bad', seq: -1 })).toBeNull();
  });
});

describe('useLiveFeed', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('loads snapshot, buffers in-flight realtime events, and deduplicates by id', async () => {
    const snapshotDeferred = createDeferred<LiveFeedSnapshotPage<TestFeedEvent>>();
    let handlers!: LiveFeedSubscriptionHandlers<TestFeedEvent>;
    const unsubscribe = vi.fn();

    const fetchSnapshot = vi.fn().mockReturnValue(snapshotDeferred.promise);
    const subscribe = vi.fn((h: LiveFeedSubscriptionHandlers<TestFeedEvent>) => {
      handlers = h;
      return { unsubscribe };
    });

    const { result, unmount } = renderHook(() =>
      useLiveFeed<TestFeedEvent>(0, {
        fetchSnapshot,
        subscribe,
      }),
    );

    expect(result.current.status).toBe(LIVE_FEED_STATUS.CONNECTING);
    expect(fetchSnapshot).toHaveBeenCalledWith(0, expect.any(AbortSignal));

    // Realtime arrives BEFORE snapshot resolves (including an overlapping id "e2")
    act(() => {
      handlers.onStatusChange(REALTIME_CHANNEL_STATUS.SUBSCRIBED);
      handlers.onItem(makeEvent('e2', 2, 'realtime-e2'));
      handlers.onItem(makeEvent('e3', 3, 'realtime-e3'));
    });

    // Resolve snapshot containing e1 and e2
    await act(async () => {
      snapshotDeferred.resolve({
        items: [makeEvent('e1', 1), makeEvent('e2', 2, 'snapshot-e2')],
        nextAfterSeq: 2,
      });
      await Promise.resolve();
    });

    expect(result.current.status).toBe(LIVE_FEED_STATUS.LIVE);
    expect(result.current.items.map((i) => i.id)).toEqual(['e1', 'e2', 'e3']);
    expect(result.current.lastSeq).toBe(3);

    // Duplicate delivery over Realtime does not duplicate items
    act(() => {
      handlers.onItem(makeEvent('e3', 3, 'dup-e3'));
      handlers.onItem(makeEvent('e4', 4, 'new-e4'));
    });

    expect(result.current.items.map((i) => i.id)).toEqual(['e1', 'e2', 'e3', 'e4']);
    expect(result.current.lastSeq).toBe(4);

    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('reconnects with backoff after channel error, catches up from lastSeq, and dedupes overlap', async () => {
    vi.useFakeTimers();

    const subscribers: LiveFeedSubscriptionHandlers<TestFeedEvent>[] = [];
    const unsubscribes = [vi.fn(), vi.fn()];
    let subIndex = 0;

    const fetchSnapshot = vi
      .fn<(afterSeq: number, signal: AbortSignal) => Promise<LiveFeedSnapshotPage<TestFeedEvent>>>()
      .mockResolvedValueOnce({
        items: [makeEvent('e1', 1), makeEvent('e2', 2)],
        nextAfterSeq: 2,
      })
      .mockResolvedValueOnce({
        // Catch-up overlaps e2 and adds e3, e4
        items: [makeEvent('e2', 2), makeEvent('e3', 3), makeEvent('e4', 4)],
        nextAfterSeq: 4,
      });

    const subscribe = vi.fn((h: LiveFeedSubscriptionHandlers<TestFeedEvent>) => {
      subscribers.push(h);
      const unsub = unsubscribes[subIndex++] ?? vi.fn();
      return { unsubscribe: unsub };
    });

    const { result } = renderHook(() =>
      useLiveFeed<TestFeedEvent>(0, {
        fetchSnapshot,
        subscribe,
        reconnectBaseDelayMs: 500,
        reconnectMaxDelayMs: 4000,
      }),
    );

    await act(async () => {
      subscribers[0]?.onStatusChange(REALTIME_CHANNEL_STATUS.SUBSCRIBED);
      await Promise.resolve();
    });

    expect(result.current.status).toBe(LIVE_FEED_STATUS.LIVE);
    expect(result.current.lastSeq).toBe(2);

    // Simulate channel disconnect
    act(() => {
      subscribers[0]?.onStatusChange(
        REALTIME_CHANNEL_STATUS.CHANNEL_ERROR,
        new Error('socket dropped'),
      );
    });

    expect(result.current.status).toBe(LIVE_FEED_STATUS.RECONNECTING);
    expect(unsubscribes[0]).toHaveBeenCalledTimes(1);

    // Advance backoff timer (500ms) -> triggers second cycle with afterSeq = 2
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(fetchSnapshot).toHaveBeenNthCalledWith(2, 2, expect.any(AbortSignal));

    await act(async () => {
      subscribers[1]?.onStatusChange(REALTIME_CHANNEL_STATUS.SUBSCRIBED);
      await Promise.resolve();
    });

    expect(result.current.status).toBe(LIVE_FEED_STATUS.LIVE);
    expect(result.current.error).toBeNull();
    expect(result.current.items.map((i) => i.id)).toEqual(['e1', 'e2', 'e3', 'e4']);
    expect(result.current.lastSeq).toBe(4);
  });

  it('catches up immediately when the browser fires an online event', async () => {
    const subscribers: LiveFeedSubscriptionHandlers<TestFeedEvent>[] = [];
    const fetchSnapshot = vi
      .fn<(afterSeq: number, signal: AbortSignal) => Promise<LiveFeedSnapshotPage<TestFeedEvent>>>()
      .mockResolvedValueOnce({ items: [makeEvent('e1', 1)], nextAfterSeq: 1 })
      .mockResolvedValueOnce({ items: [makeEvent('e2', 2)], nextAfterSeq: 2 });

    const subscribe = vi.fn((h: LiveFeedSubscriptionHandlers<TestFeedEvent>) => {
      subscribers.push(h);
      return { unsubscribe: vi.fn() };
    });

    const { result } = renderHook(() =>
      useLiveFeed<TestFeedEvent>(0, { fetchSnapshot, subscribe }),
    );

    await act(async () => {
      subscribers[0]?.onStatusChange(REALTIME_CHANNEL_STATUS.SUBSCRIBED);
      await Promise.resolve();
    });

    expect(result.current.lastSeq).toBe(1);

    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });

    await act(async () => {
      subscribers[1]?.onStatusChange(REALTIME_CHANNEL_STATUS.SUBSCRIBED);
      await Promise.resolve();
    });

    expect(fetchSnapshot).toHaveBeenNthCalledWith(2, 1, expect.any(AbortSignal));
    expect(result.current.items.map((i) => i.id)).toEqual(['e1', 'e2']);
    expect(result.current.status).toBe(LIVE_FEED_STATUS.LIVE);
  });
});
