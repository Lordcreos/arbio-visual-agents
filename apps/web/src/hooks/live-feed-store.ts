import { ActionEvent, type ActionEvent as ActionEventType } from '@arbio/contracts';

export const LIVE_FEED_STATUS = {
  IDLE: 'idle',
  CONNECTING: 'connecting',
  LIVE: 'live',
  RECONNECTING: 'reconnecting',
  ERROR: 'error',
} as const;

export type LiveFeedStatus = (typeof LIVE_FEED_STATUS)[keyof typeof LIVE_FEED_STATUS];

export const REALTIME_CHANNEL_STATUS = {
  SUBSCRIBED: 'SUBSCRIBED',
  TIMED_OUT: 'TIMED_OUT',
  CLOSED: 'CLOSED',
  CHANNEL_ERROR: 'CHANNEL_ERROR',
} as const;

export type RealtimeChannelStatus =
  (typeof REALTIME_CHANNEL_STATUS)[keyof typeof REALTIME_CHANNEL_STATUS];

export interface LiveFeedItem {
  readonly id: string;
  readonly seq: number;
}

export interface MergedFeedResult<T extends LiveFeedItem> {
  readonly items: T[];
  readonly lastSeq: number;
}

/**
 * Deduplicates sequenced feed items strictly by `id`, sorts monotonically by `seq` ascending
 * (with `id` tie-breaker), and computes the highest seen `seq` cursor (never regresses).
 */
export function mergeFeedItems<T extends LiveFeedItem>(
  existing: readonly T[],
  incoming: readonly T[],
  currentLastSeq = 0,
): MergedFeedResult<T> {
  const byId = new Map<string, T>();

  for (const item of existing) {
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    byId.set(item.id, item);
  }

  const items = Array.from(byId.values()).sort((a, b) => {
    if (a.seq !== b.seq) return a.seq - b.seq;
    return a.id.localeCompare(b.id);
  });

  let lastSeq = currentLastSeq;
  for (const item of items) {
    if (item.seq > lastSeq) {
      lastSeq = item.seq;
    }
  }

  return { items, lastSeq };
}

function toNonNegativeInt(value: unknown): unknown {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : value;
  }
  return value;
}

function readField(
  row: Record<string, unknown>,
  camelKey: string,
  snakeKey: string,
): unknown {
  if (camelKey in row) return row[camelKey];
  if (snakeKey in row) return row[snakeKey];
  return null;
}

/**
 * Normalizes a Supabase Realtime `postgres_changes` payload row from `action_events`
 * (snake_case Postgres columns, possible bigint-as-string `seq`) into a validated `ActionEvent`.
 */
export function parseRealtimeActionEvent(
  row: Record<string, unknown>,
): ActionEventType | null {
  const candidate = {
    id: row.id,
    seq: toNonNegativeInt(row.seq),
    organizationId: readField(row, 'organizationId', 'organization_id'),
    conversationId: readField(row, 'conversationId', 'conversation_id'),
    caseId: readField(row, 'caseId', 'case_id'),
    taskId: readField(row, 'taskId', 'task_id'),
    runId: readField(row, 'runId', 'run_id'),
    parentRunId: readField(row, 'parentRunId', 'parent_run_id'),
    actor: row.actor,
    type: row.type,
    targetRef: readField(row, 'targetRef', 'target_ref'),
    tool: row.tool ?? null,
    status: row.status,
    publicSummary: readField(row, 'publicSummary', 'public_summary'),
    payload: row.payload ?? {},
    caseVersion: toNonNegativeInt(readField(row, 'caseVersion', 'case_version')),
    createdAt: readField(row, 'createdAt', 'created_at'),
  };

  const parsed = ActionEvent.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}
