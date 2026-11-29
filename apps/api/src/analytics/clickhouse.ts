import { Uuid } from '@arbio/contracts';
import type { DatabaseSql } from '../db.js';
import { errorLogFields, type Logger } from '../logger.js';

export const CLICKHOUSE_DEFAULT_DATABASE = 'default';
export const CLICKHOUSE_WRITE_TIMEOUT_MS = 2_500;
export const CLICKHOUSE_QUERY_TIMEOUT_MS = 4_000;
export const CLICKHOUSE_SYNC_DEFAULT_TIMEOUT_MS = 3_500;
export const TRIAGE_SLA_DEADLINE_MS = 60_000;

const IDENTIFIER_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;

export interface ClickHouseConfig {
  readonly url: string;
  readonly user: string;
  readonly password: string;
  readonly database?: string;
  readonly writeTimeoutMs?: number;
  readonly queryTimeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly logger?: Logger;
}

export interface TriageDecisionObsInput {
  readonly eventId: string;
  readonly organizationId: string;
  readonly caseId: string;
  readonly caseType: string | null;
  readonly decision: 'autonomous' | 'auditor_approval' | 'human_escalation';
  readonly decidedBy: 'rules' | 'model' | 'failsafe' | 'timeout_failsafe';
  readonly latencyMs: number;
  readonly deadlineMissed: boolean;
  readonly createdAt: string | Date;
}

export interface AgentRunObsInput {
  readonly runId: string;
  readonly organizationId: string;
  readonly caseId: string;
  readonly agentId: string;
  readonly status: string;
  readonly latencyMs: number;
  readonly model: string | null;
  readonly createdAt: string | Date;
}

export interface AgentObsStat {
  readonly agentId: string;
  readonly runCount: number;
  readonly errorCount: number;
  readonly p95LatencyMs: number | null;
}

export interface SlaObservabilityAvailable {
  readonly available: true;
  readonly source: 'clickhouse';
  readonly windowHours: number;
  readonly queriedAt: string;
  readonly totalTriaged: number;
  readonly p50LatencyMs: number | null;
  readonly p95LatencyMs: number | null;
  readonly deadlineMissedCount: number;
  readonly deadlineMissedPct: number;
  readonly withinSlaPct: number;
  readonly byDecision: {
    readonly autonomous: number;
    readonly auditor_approval: number;
    readonly human_escalation: number;
  };
  readonly byDecidedBy: {
    readonly rules: number;
    readonly model: number;
    readonly failsafe: number;
  };
  readonly agentStats: readonly AgentObsStat[];
}

export interface SlaObservabilityUnavailable {
  readonly available: false;
  readonly source: 'unavailable';
  readonly reason: string;
  readonly windowHours: number;
  readonly queriedAt: string;
}

export type SlaObservabilityResult = SlaObservabilityAvailable | SlaObservabilityUnavailable;

export interface SyncToClickHouseResult {
  readonly ok: boolean;
  readonly syncedTriage: number;
  readonly syncedAgentRuns: number;
  readonly skippedDuplicates: number;
  readonly reason?: string;
}

export interface SyncOptions {
  readonly organizationId?: string;
  readonly limit?: number;
  readonly timeoutMs?: number;
}

export interface ClickHouseAnalyticsClient {
  isConfigured(): boolean;
  ping(timeoutMs?: number): Promise<boolean>;
  ensureClickHouseSchema(timeoutMs?: number): Promise<boolean>;
  recordTriageDecisionAsync(input: TriageDecisionObsInput): Promise<void>;
  recordAgentRunAsync(input: AgentRunObsInput): Promise<void>;
  syncFromPostgresToClickHouse(sql: DatabaseSql, options?: SyncOptions): Promise<SyncToClickHouseResult>;
  querySlaObservability(organizationId: string, windowHours?: number): Promise<SlaObservabilityResult>;
}

/**
 * Validates a ClickHouse database/table identifier to prevent DDL injection.
 */
export function assertValidClickHouseIdentifier(name: string): string {
  const trimmed = name.trim();
  if (!IDENTIFIER_PATTERN.test(trimmed)) {
    throw new Error(`Invalid ClickHouse identifier: "${name}"`);
  }
  return trimmed;
}

/**
 * Generates idempotent MergeTree-family DDL statements for triage SLA and agent observability.
 * Strictly excludes guest PII and free-text fields (`reason`, message `body`, `summary`).
 */
export function buildEnsureSchemaStatements(
  database: string = CLICKHOUSE_DEFAULT_DATABASE,
): readonly [string, string] {
  const db = assertValidClickHouseIdentifier(database);

  const triageDecisionsDdl = `
CREATE TABLE IF NOT EXISTS ${db}.triage_decisions (
  event_id String,
  organization_id String,
  case_id String,
  case_type LowCardinality(String),
  decision LowCardinality(String),
  decided_by LowCardinality(String),
  latency_ms UInt32,
  deadline_missed UInt8,
  created_at DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(created_at)
PARTITION BY toYYYYMM(created_at)
ORDER BY (organization_id, event_id)
`.trim();

  const agentRunsObsDdl = `
CREATE TABLE IF NOT EXISTS ${db}.agent_runs_obs (
  run_id String,
  organization_id String,
  case_id String,
  agent_id LowCardinality(String),
  status LowCardinality(String),
  latency_ms UInt32,
  model LowCardinality(String),
  created_at DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(created_at)
PARTITION BY toYYYYMM(created_at)
ORDER BY (organization_id, run_id)
`.trim();

  return [triageDecisionsDdl, agentRunsObsDdl];
}

/**
 * Reads optional ClickHouse configuration from environment variables.
 * Returns `null` when CLICKHOUSE_URL is unset so ClickHouse stays an optional derived replica.
 */
export function loadClickHouseConfigFromEnv(
  source: Record<string, string | undefined> = process.env,
  logger?: Logger,
): ClickHouseConfig | null {
  const rawUrl = source['CLICKHOUSE_URL']?.trim();
  if (!rawUrl) {
    return null;
  }

  // Validate URL shape without logging credentials.
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    logger?.warn('analytics.clickhouse.invalid_url');
    return null;
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    logger?.warn('analytics.clickhouse.unsupported_protocol');
    return null;
  }

  const user = source['CLICKHOUSE_USER']?.trim() || 'default';
  const password = source['CLICKHOUSE_PASSWORD'] ?? '';
  const rawDb = source['CLICKHOUSE_DATABASE']?.trim() || CLICKHOUSE_DEFAULT_DATABASE;
  const database = assertValidClickHouseIdentifier(rawDb);

  return {
    url: rawUrl,
    user,
    password,
    database,
    ...(logger ? { logger } : {}),
  };
}

function formatClickHouseDateTime64(input: string | Date): string {
  const date = input instanceof Date ? input : new Date(input);
  const safeDate = Number.isFinite(date.getTime()) ? date : new Date();
  // ClickHouse DateTime64(3, 'UTC') accepts "YYYY-MM-DD HH:MM:SS.SSS".
  return safeDate.toISOString().replace('T', ' ').replace('Z', '');
}

function normalizeDecidedBy(value: string): 'rules' | 'model' | 'failsafe' {
  if (value === 'rules') return 'rules';
  if (value === 'model') return 'model';
  return 'failsafe';
}

function clampLatencyMs(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(Math.round(value), 4_294_967_295);
}

function sanitizeShortToken(value: string | null | undefined, fallback: string, maxLen = 64): string {
  const trimmed = value?.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

function buildTriageRow(input: TriageDecisionObsInput): Record<string, string | number> {
  return {
    event_id: input.eventId,
    organization_id: input.organizationId,
    case_id: input.caseId,
    case_type: sanitizeShortToken(input.caseType, 'unclassified'),
    decision: sanitizeShortToken(input.decision, 'human_escalation', 32),
    decided_by: normalizeDecidedBy(input.decidedBy),
    latency_ms: clampLatencyMs(input.latencyMs),
    deadline_missed: input.deadlineMissed ? 1 : 0,
    created_at: formatClickHouseDateTime64(input.createdAt),
  };
}

function buildAgentRunRow(input: AgentRunObsInput): Record<string, string | number> {
  return {
    run_id: input.runId,
    organization_id: input.organizationId,
    case_id: input.caseId,
    agent_id: sanitizeShortToken(input.agentId, 'unknown', 32),
    status: sanitizeShortToken(input.status, 'unknown', 32),
    latency_ms: clampLatencyMs(input.latencyMs),
    model: sanitizeShortToken(input.model, 'unknown', 96),
    created_at: formatClickHouseDateTime64(input.createdAt),
  };
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

function toInt(value: unknown): number {
  const num = toFiniteNumber(value);
  return num === null ? 0 : Math.max(0, Math.round(num));
}

function clampWindowHours(windowHours: number): number {
  if (!Number.isFinite(windowHours)) return 24;
  return Math.max(1, Math.min(720, Math.floor(windowHours)));
}

interface ClickHouseJsonResponse<T> {
  data?: T[];
}

interface PgTriageDecisionRow {
  id: string;
  organization_id: string;
  case_id: string;
  case_type: string | null;
  decision: 'autonomous' | 'auditor_approval' | 'human_escalation';
  decided_by: 'rules' | 'model' | 'timeout_failsafe';
  latency_ms: number;
  deadline_missed: boolean;
  decided_at: Date | string;
  created_at: Date | string;
}

interface PgAgentRunRow {
  id: string;
  organization_id: string;
  case_id: string;
  agent_id: string;
  status: string;
  model: string | null;
  latency_ms: number;
  event_ts: Date | string;
}

interface TriageAggregateRow {
  total_triaged: string | number;
  p50_latency_ms: string | number | null;
  p95_latency_ms: string | number | null;
  deadline_missed_count: string | number;
  autonomous_count: string | number;
  auditor_approval_count: string | number;
  human_escalation_count: string | number;
  rules_count: string | number;
  model_count: string | number;
  failsafe_count: string | number;
}

interface AgentAggregateRow {
  agent_id: string;
  run_count: string | number;
  error_count: string | number;
  p95_latency_ms: string | number | null;
}

const MAX_SEEN_IDS = 10_000;

function trackSyncedId(cache: Set<string>, id: string): void {
  if (cache.size >= MAX_SEEN_IDS) {
    // Evict oldest insertion to keep memory strictly bounded.
    const oldest = cache.values().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.add(id);
}

/**
 * Creates a lightweight, zero-dependency ClickHouse HTTP observability client.
 * Never throws from fire-and-forget writes and never fabricates metrics when offline.
 */
export function createClickHouseClient(config: ClickHouseConfig | null): ClickHouseAnalyticsClient {
  const logger = config?.logger;
  const fetchImpl = config?.fetchImpl ?? globalThis.fetch;
  const database = config ? assertValidClickHouseIdentifier(config.database ?? CLICKHOUSE_DEFAULT_DATABASE) : CLICKHOUSE_DEFAULT_DATABASE;
  const writeTimeoutMs = config?.writeTimeoutMs ?? CLICKHOUSE_WRITE_TIMEOUT_MS;
  const queryTimeoutMs = config?.queryTimeoutMs ?? CLICKHOUSE_QUERY_TIMEOUT_MS;

  const authHeader = config
    ? `Basic ${Buffer.from(`${config.user}:${config.password}`, 'utf8').toString('base64')}`
    : '';

  let schemaEnsured = false;
  let schemaInFlight: Promise<boolean> | null = null;
  const syncedTriageIds = new Set<string>();
  const syncedAgentRunIds = new Set<string>();

  async function executeHttp(options: {
    query: string;
    body?: string;
    params?: Record<string, string | number>;
    timeoutMs: number;
    method?: 'GET' | 'POST';
  }): Promise<string> {
    if (!config) {
      throw new Error('ClickHouse is not configured');
    }

    const endpoint = new URL(config.url);
    endpoint.searchParams.set('database', database);
    endpoint.searchParams.set('query', options.query);
    if (options.params) {
      for (const [key, value] of Object.entries(options.params)) {
        endpoint.searchParams.set(`param_${key}`, String(value));
      }
    }

    const method = options.method ?? (options.body !== undefined ? 'POST' : 'GET');
    const headers: Record<string, string> = {
      Authorization: authHeader,
      'X-ClickHouse-Database': database,
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/x-ndjson; charset=utf-8';
    }

    const response = await fetchImpl(endpoint.toString(), {
      method,
      headers,
      ...(options.body !== undefined ? { body: options.body } : {}),
      signal: AbortSignal.timeout(options.timeoutMs),
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`ClickHouse HTTP ${response.status}: ${text.slice(0, 240)}`);
    }
    return text;
  }

  async function queryJson<T>(
    sqlQuery: string,
    params: Record<string, string | number>,
    timeoutMs: number,
  ): Promise<T[]> {
    const raw = await executeHttp({
      query: `${sqlQuery.trim()} FORMAT JSON`,
      params,
      timeoutMs,
      method: 'POST',
    });
    const parsed = JSON.parse(raw) as ClickHouseJsonResponse<T>;
    return Array.isArray(parsed.data) ? parsed.data : [];
  }

  async function insertJsonEachRow(
    table: 'triage_decisions' | 'agent_runs_obs',
    rows: readonly Record<string, string | number>[],
    timeoutMs: number,
  ): Promise<void> {
    if (rows.length === 0) return;
    const ndjson = rows.map((row) => JSON.stringify(row)).join('\n');
    await executeHttp({
      query: `INSERT INTO ${database}.${table} FORMAT JSONEachRow`,
      body: `${ndjson}\n`,
      timeoutMs,
      method: 'POST',
    });
  }

  async function ensureClickHouseSchema(timeoutMs = queryTimeoutMs): Promise<boolean> {
    if (!config) return false;
    if (schemaEnsured) return true;
    if (schemaInFlight) return schemaInFlight;

    schemaInFlight = (async () => {
      try {
        const statements = buildEnsureSchemaStatements(database);
        for (const ddl of statements) {
          await executeHttp({
            query: ddl,
            timeoutMs,
            method: 'POST',
          });
        }
        schemaEnsured = true;
        return true;
      } catch (err) {
        logger?.warn('analytics.clickhouse.schema_failed', errorLogFields(err));
        return false;
      } finally {
        schemaInFlight = null;
      }
    })();

    return schemaInFlight;
  }

  async function ping(timeoutMs = writeTimeoutMs): Promise<boolean> {
    if (!config) return false;
    try {
      const out = await executeHttp({ query: 'SELECT 1', timeoutMs, method: 'GET' });
      return out.trim() === '1';
    } catch (err) {
      logger?.warn('analytics.clickhouse.ping_failed', errorLogFields(err));
      return false;
    }
  }

  async function recordTriageDecisionAsync(input: TriageDecisionObsInput): Promise<void> {
    if (!config) return;
    try {
      const ready = await ensureClickHouseSchema(writeTimeoutMs);
      if (!ready) return;
      await insertJsonEachRow('triage_decisions', [buildTriageRow(input)], writeTimeoutMs);
      trackSyncedId(syncedTriageIds, input.eventId);
    } catch (err) {
      // Never throw or block triage fast-path (<= 60s).
      logger?.warn('analytics.clickhouse.record_triage_failed', {
        eventId: input.eventId,
        ...errorLogFields(err),
      });
    }
  }

  async function recordAgentRunAsync(input: AgentRunObsInput): Promise<void> {
    if (!config) return;
    try {
      const ready = await ensureClickHouseSchema(writeTimeoutMs);
      if (!ready) return;
      await insertJsonEachRow('agent_runs_obs', [buildAgentRunRow(input)], writeTimeoutMs);
      trackSyncedId(syncedAgentRunIds, input.runId);
    } catch (err) {
      // Never throw or block agent execution.
      logger?.warn('analytics.clickhouse.record_agent_run_failed', {
        runId: input.runId,
        ...errorLogFields(err),
      });
    }
  }

  async function syncFromPostgresToClickHouse(
    sql: DatabaseSql,
    options?: SyncOptions,
  ): Promise<SyncToClickHouseResult> {
    if (!config) {
      return {
        ok: false,
        syncedTriage: 0,
        syncedAgentRuns: 0,
        skippedDuplicates: 0,
        reason: 'clickhouse_not_configured',
      };
    }

    const timeoutMs = options?.timeoutMs ?? CLICKHOUSE_SYNC_DEFAULT_TIMEOUT_MS;
    const limit = Math.max(1, Math.min(2_000, options?.limit ?? 500));
    const orgFilter = options?.organizationId ? Uuid.parse(options.organizationId) : null;

    try {
      const ready = await ensureClickHouseSchema(timeoutMs);
      if (!ready) {
        return {
          ok: false,
          syncedTriage: 0,
          syncedAgentRuns: 0,
          skippedDuplicates: 0,
          reason: 'clickhouse_schema_unavailable',
        };
      }

      const [pgTriageRows, pgAgentRows] = await Promise.all([
        orgFilter
          ? sql<PgTriageDecisionRow[]>`
              select
                id::text as id,
                organization_id::text as organization_id,
                case_id::text as case_id,
                case_type,
                decision,
                decided_by,
                latency_ms,
                deadline_missed,
                decided_at,
                created_at
              from public.triage_decisions
              where organization_id = ${orgFilter}::uuid
              order by created_at desc
              limit ${limit}
            `
          : sql<PgTriageDecisionRow[]>`
              select
                id::text as id,
                organization_id::text as organization_id,
                case_id::text as case_id,
                case_type,
                decision,
                decided_by,
                latency_ms,
                deadline_missed,
                decided_at,
                created_at
              from public.triage_decisions
              order by created_at desc
              limit ${limit}
            `,
        orgFilter
          ? sql<PgAgentRunRow[]>`
              select
                id::text as id,
                organization_id::text as organization_id,
                case_id::text as case_id,
                agent_id::text as agent_id,
                status,
                model,
                greatest(
                  0,
                  coalesce(
                    extract(epoch from (coalesce(finished_at, started_at, created_at) - coalesce(started_at, created_at))) * 1000,
                    0
                  )
                )::int as latency_ms,
                coalesce(finished_at, started_at, created_at) as event_ts
              from public.agent_runs
              where organization_id = ${orgFilter}::uuid
              order by created_at desc
              limit ${limit}
            `
          : sql<PgAgentRunRow[]>`
              select
                id::text as id,
                organization_id::text as organization_id,
                case_id::text as case_id,
                agent_id::text as agent_id,
                status,
                model,
                greatest(
                  0,
                  coalesce(
                    extract(epoch from (coalesce(finished_at, started_at, created_at) - coalesce(started_at, created_at))) * 1000,
                    0
                  )
                )::int as latency_ms,
                coalesce(finished_at, started_at, created_at) as event_ts
              from public.agent_runs
              order by created_at desc
              limit ${limit}
            `,
      ]);

      let skippedDuplicates = 0;

      const freshTriageRows: Record<string, string | number>[] = [];
      const freshTriageIds: string[] = [];
      for (const row of pgTriageRows) {
        if (syncedTriageIds.has(row.id)) {
          skippedDuplicates += 1;
          continue;
        }
        freshTriageRows.push(
          buildTriageRow({
            eventId: row.id,
            organizationId: row.organization_id,
            caseId: row.case_id,
            caseType: row.case_type,
            decision: row.decision,
            decidedBy: row.decided_by,
            latencyMs: Number(row.latency_ms),
            deadlineMissed: Boolean(row.deadline_missed),
            createdAt: row.decided_at ?? row.created_at,
          }),
        );
        freshTriageIds.push(row.id);
      }

      const freshAgentRows: Record<string, string | number>[] = [];
      const freshAgentIds: string[] = [];
      for (const row of pgAgentRows) {
        if (syncedAgentRunIds.has(row.id)) {
          skippedDuplicates += 1;
          continue;
        }
        freshAgentRows.push(
          buildAgentRunRow({
            runId: row.id,
            organizationId: row.organization_id,
            caseId: row.case_id,
            agentId: row.agent_id,
            status: row.status,
            latencyMs: Number(row.latency_ms),
            model: row.model,
            createdAt: row.event_ts,
          }),
        );
        freshAgentIds.push(row.id);
      }

      if (freshTriageRows.length > 0) {
        await insertJsonEachRow('triage_decisions', freshTriageRows, timeoutMs);
        for (const id of freshTriageIds) trackSyncedId(syncedTriageIds, id);
      }

      if (freshAgentRows.length > 0) {
        await insertJsonEachRow('agent_runs_obs', freshAgentRows, timeoutMs);
        for (const id of freshAgentIds) trackSyncedId(syncedAgentRunIds, id);
      }

      return {
        ok: true,
        syncedTriage: freshTriageRows.length,
        syncedAgentRuns: freshAgentRows.length,
        skippedDuplicates,
      };
    } catch (err) {
      logger?.warn('analytics.clickhouse.sync_failed', errorLogFields(err));
      return {
        ok: false,
        syncedTriage: 0,
        syncedAgentRuns: 0,
        skippedDuplicates: 0,
        reason: err instanceof Error ? err.name : 'sync_error',
      };
    }
  }

  async function querySlaObservability(
    organizationId: string,
    windowHours = 24,
  ): Promise<SlaObservabilityResult> {
    const safeWindow = clampWindowHours(windowHours);
    const queriedAt = new Date().toISOString();

    if (!config) {
      return {
        available: false,
        source: 'unavailable',
        reason: 'clickhouse_not_configured',
        windowHours: safeWindow,
        queriedAt,
      };
    }

    const parsedOrg = Uuid.safeParse(organizationId);
    if (!parsedOrg.success) {
      return {
        available: false,
        source: 'unavailable',
        reason: 'invalid_organization_id',
        windowHours: safeWindow,
        queriedAt,
      };
    }

    try {
      const ready = await ensureClickHouseSchema(queryTimeoutMs);
      if (!ready) {
        return {
          available: false,
          source: 'unavailable',
          reason: 'clickhouse_unreachable',
          windowHours: safeWindow,
          queriedAt,
        };
      }

      const params = {
        org_id: parsedOrg.data,
        window_hours: safeWindow,
      };

      const triageQuery = `
SELECT
  count() AS total_triaged,
  quantileExact(0.5)(latency_ms) AS p50_latency_ms,
  quantileExact(0.95)(latency_ms) AS p95_latency_ms,
  countIf(deadline_missed = 1) AS deadline_missed_count,
  countIf(decision = 'autonomous') AS autonomous_count,
  countIf(decision = 'auditor_approval') AS auditor_approval_count,
  countIf(decision = 'human_escalation') AS human_escalation_count,
  countIf(decided_by = 'rules') AS rules_count,
  countIf(decided_by = 'model') AS model_count,
  countIf(decided_by IN ('failsafe', 'timeout_failsafe')) AS failsafe_count
FROM ${database}.triage_decisions FINAL
WHERE organization_id = {org_id:String}
  AND created_at >= now64(3) - INTERVAL {window_hours:UInt32} HOUR
`;

      const agentQuery = `
SELECT
  agent_id,
  count() AS run_count,
  countIf(status IN ('failed', 'cancelled')) AS error_count,
  quantileExact(0.95)(latency_ms) AS p95_latency_ms
FROM ${database}.agent_runs_obs FINAL
WHERE organization_id = {org_id:String}
  AND created_at >= now64(3) - INTERVAL {window_hours:UInt32} HOUR
GROUP BY agent_id
ORDER BY run_count DESC, agent_id ASC
`;

      const [triageRows, agentRows] = await Promise.all([
        queryJson<TriageAggregateRow>(triageQuery, params, queryTimeoutMs),
        queryJson<AgentAggregateRow>(agentQuery, params, queryTimeoutMs),
      ]);

      const agg = triageRows[0];
      const totalTriaged = agg ? toInt(agg.total_triaged) : 0;
      const deadlineMissedCount = agg ? toInt(agg.deadline_missed_count) : 0;
      const deadlineMissedPct =
        totalTriaged > 0 ? Number(((deadlineMissedCount / totalTriaged) * 100).toFixed(2)) : 0;
      const withinSlaPct =
        totalTriaged > 0
          ? Number((((totalTriaged - deadlineMissedCount) / totalTriaged) * 100).toFixed(2))
          : 100;

      const p50Raw = totalTriaged > 0 && agg ? toFiniteNumber(agg.p50_latency_ms) : null;
      const p95Raw = totalTriaged > 0 && agg ? toFiniteNumber(agg.p95_latency_ms) : null;

      const agentStats: AgentObsStat[] = agentRows.map((row) => {
        const runCount = toInt(row.run_count);
        const p95Val = runCount > 0 ? toFiniteNumber(row.p95_latency_ms) : null;
        return {
          agentId: row.agent_id,
          runCount,
          errorCount: toInt(row.error_count),
          p95LatencyMs: p95Val !== null ? Math.round(p95Val) : null,
        };
      });

      return {
        available: true,
        source: 'clickhouse',
        windowHours: safeWindow,
        queriedAt,
        totalTriaged,
        p50LatencyMs: p50Raw !== null ? Math.round(p50Raw) : null,
        p95LatencyMs: p95Raw !== null ? Math.round(p95Raw) : null,
        deadlineMissedCount,
        deadlineMissedPct,
        withinSlaPct,
        byDecision: {
          autonomous: agg ? toInt(agg.autonomous_count) : 0,
          auditor_approval: agg ? toInt(agg.auditor_approval_count) : 0,
          human_escalation: agg ? toInt(agg.human_escalation_count) : 0,
        },
        byDecidedBy: {
          rules: agg ? toInt(agg.rules_count) : 0,
          model: agg ? toInt(agg.model_count) : 0,
          failsafe: agg ? toInt(agg.failsafe_count) : 0,
        },
        agentStats,
      };
    } catch (err) {
      logger?.warn('analytics.clickhouse.query_failed', errorLogFields(err));
      return {
        available: false,
        source: 'unavailable',
        reason: 'clickhouse_unreachable',
        windowHours: safeWindow,
        queriedAt,
      };
    }
  }

  return {
    isConfigured: () => config !== null,
    ping,
    ensureClickHouseSchema,
    recordTriageDecisionAsync,
    recordAgentRunAsync,
    syncFromPostgresToClickHouse,
    querySlaObservability,
  };
}

let defaultClient: ClickHouseAnalyticsClient | null = null;

function getDefaultClickHouseClient(): ClickHouseAnalyticsClient {
  if (!defaultClient) {
    defaultClient = createClickHouseClient(loadClickHouseConfigFromEnv());
  }
  return defaultClient;
}

export function createClickHouseClientFromEnv(
  source: Record<string, string | undefined> = process.env,
  logger?: Logger,
): ClickHouseAnalyticsClient {
  return createClickHouseClient(loadClickHouseConfigFromEnv(source, logger));
}

export async function ensureClickHouseSchema(
  client: ClickHouseAnalyticsClient = getDefaultClickHouseClient(),
): Promise<boolean> {
  return client.ensureClickHouseSchema();
}

export async function syncFromPostgresToClickHouse(
  sql: DatabaseSql,
  options?: SyncOptions,
  client: ClickHouseAnalyticsClient = getDefaultClickHouseClient(),
): Promise<SyncToClickHouseResult> {
  return client.syncFromPostgresToClickHouse(sql, options);
}

export async function recordTriageDecisionAsync(
  input: TriageDecisionObsInput,
  client: ClickHouseAnalyticsClient = getDefaultClickHouseClient(),
): Promise<void> {
  return client.recordTriageDecisionAsync(input);
}

export async function recordAgentRunAsync(
  input: AgentRunObsInput,
  client: ClickHouseAnalyticsClient = getDefaultClickHouseClient(),
): Promise<void> {
  return client.recordAgentRunAsync(input);
}

export async function querySlaObservability(
  organizationId: string,
  windowHours = 24,
  client: ClickHouseAnalyticsClient = getDefaultClickHouseClient(),
): Promise<SlaObservabilityResult> {
  return client.querySlaObservability(organizationId, windowHours);
}
