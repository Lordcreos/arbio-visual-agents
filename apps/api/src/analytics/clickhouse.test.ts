import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../auth/middleware.js';
import type { AppVariables } from '../app.js';
import type { DatabaseSql } from '../db.js';
import { handleError } from '../errors.js';
import { createLogger, type LogEntry } from '../logger.js';
import {
  assertValidClickHouseIdentifier,
  buildEnsureSchemaStatements,
  createClickHouseClient,
  type ClickHouseAnalyticsClient,
} from './clickhouse.js';
import { createAnalyticsRoutes } from './routes.js';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const CASE_1 = '33333333-3333-4333-8333-333333333331';
const EVENT_1 = '44444444-4444-4444-8444-444444444441';
const RUN_1 = '55555555-5555-4555-8555-555555555551';
const USER_AUDITOR = '66666666-6666-4666-8666-666666666661';
const USER_GUEST = '66666666-6666-4666-8666-666666666662';

interface RecordedRequest {
  url: string;
  query: string;
  params: Record<string, string>;
  body: string;
}

function createFakeSql(
  triageRows: Record<string, unknown>[],
  agentRows: Record<string, unknown>[],
): DatabaseSql {
  const fn = (strings: TemplateStringsArray, ..._values: unknown[]) => {
    const joined = strings.join(' ').toLowerCase();
    if (joined.includes('from public.triage_decisions')) {
      return Promise.resolve(triageRows);
    }
    if (joined.includes('from public.agent_runs')) {
      return Promise.resolve(agentRows);
    }
    return Promise.resolve([]);
  };
  return fn as unknown as DatabaseSql;
}

function createMockClickHouseFetch(handlers?: {
  onSelect?: (query: string, params: Record<string, string>) => unknown[];
}) {
  const requests: RecordedRequest[] = [];
  const insertedTriage: Record<string, unknown>[] = [];
  const insertedAgents: Record<string, unknown>[] = [];

  const fetchImpl: typeof fetch = async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input.toString();
    const parsed = new URL(rawUrl);
    const query = parsed.searchParams.get('query') ?? '';
    const params: Record<string, string> = {};
    for (const [k, v] of parsed.searchParams.entries()) {
      if (k.startsWith('param_')) {
        params[k.slice('param_'.length)] = v;
      }
    }
    const body = typeof init?.body === 'string' ? init.body : '';
    requests.push({ url: rawUrl, query, params, body });

    if (query === 'SELECT 1') {
      return new Response('1\n', { status: 200 });
    }
    if (query.startsWith('CREATE TABLE IF NOT EXISTS')) {
      return new Response('', { status: 200 });
    }
    if (query.startsWith('INSERT INTO') && query.includes('.triage_decisions')) {
      for (const line of body.trim().split('\n').filter(Boolean)) {
        insertedTriage.push(JSON.parse(line) as Record<string, unknown>);
      }
      return new Response('', { status: 200 });
    }
    if (query.startsWith('INSERT INTO') && query.includes('.agent_runs_obs')) {
      for (const line of body.trim().split('\n').filter(Boolean)) {
        insertedAgents.push(JSON.parse(line) as Record<string, unknown>);
      }
      return new Response('', { status: 200 });
    }
    if (query.trim().startsWith('SELECT')) {
      const data = handlers?.onSelect ? handlers.onSelect(query, params) : [];
      return new Response(JSON.stringify({ data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('Unhandled query', { status: 400 });
  };

  return { fetchImpl, requests, insertedTriage, insertedAgents };
}

function buildTestApp(options: {
  auth: AuthContext | null;
  sql: DatabaseSql;
  clickhouse: ClickHouseAnalyticsClient;
}) {
  const logs: LogEntry[] = [];
  const logger = createLogger((e) => logs.push(e));
  const app = new Hono<{ Variables: AppVariables }>();

  app.use('*', async (c, next) => {
    c.set('requestId', 'req-test-analytics');
    if (options.auth) {
      c.set('auth', options.auth);
    }
    await next();
  });

  app.route(
    '/api/audit',
    createAnalyticsRoutes({
      sql: options.sql,
      clickhouse: options.clickhouse,
      logger,
      syncCooldownMs: 0,
      syncBudgetMs: 500,
    }),
  );
  app.onError((err, c) => handleError(err, c, logger));

  return app;
}

describe('ClickHouse schema DDL generation', () => {
  it('generates ReplacingMergeTree tables with required columns and zero PII fields', () => {
    const [triageDdl, agentDdl] = buildEnsureSchemaStatements('analytics_db');

    expect(triageDdl).toContain('CREATE TABLE IF NOT EXISTS analytics_db.triage_decisions');
    expect(triageDdl).toContain('ENGINE = ReplacingMergeTree(created_at)');
    expect(triageDdl).toContain('ORDER BY (organization_id, event_id)');
    for (const col of [
      'event_id',
      'organization_id',
      'case_id',
      'case_type',
      'decision',
      'decided_by',
      'latency_ms',
      'deadline_missed',
      'created_at',
    ]) {
      expect(triageDdl).toContain(col);
    }

    expect(agentDdl).toContain('CREATE TABLE IF NOT EXISTS analytics_db.agent_runs_obs');
    expect(agentDdl).toContain('ENGINE = ReplacingMergeTree(created_at)');
    expect(agentDdl).toContain('ORDER BY (organization_id, run_id)');
    for (const col of [
      'run_id',
      'organization_id',
      'case_id',
      'agent_id',
      'status',
      'latency_ms',
      'model',
      'created_at',
    ]) {
      expect(agentDdl).toContain(col);
    }

    // Strictly NO guest PII or free-text message bodies in either table
    const combined = `${triageDdl}\n${agentDdl}`.toLowerCase();
    for (const forbidden of ['reason', 'guest_email', 'guest_name', 'phone', 'summary', 'message_body']) {
      expect(combined).not.toContain(forbidden);
    }
  });

  it('rejects malformed ClickHouse database identifiers', () => {
    expect(() => assertValidClickHouseIdentifier('default; DROP TABLE x')).toThrow();
    expect(() => assertValidClickHouseIdentifier('123bad')).toThrow();
    expect(assertValidClickHouseIdentifier('arbio_obs_1')).toBe('arbio_obs_1');
  });
});

describe('ClickHouse idempotent sync and deduplication', () => {
  it('inserts Postgres triage and agent rows once and deduplicates repeat sync passes', async () => {
    const mock = createMockClickHouseFetch();
    const client = createClickHouseClient({
      url: 'https://clickhouse.example.test:8443',
      user: 'default',
      password: 'test-password',
      fetchImpl: mock.fetchImpl,
    });

    const sql = createFakeSql(
      [
        {
          id: EVENT_1,
          organization_id: ORG_A,
          case_id: CASE_1,
          case_type: 'wifi_down',
          decision: 'autonomous',
          decided_by: 'rules',
          latency_ms: 412,
          deadline_missed: false,
          decided_at: '2026-11-29T07:00:00.000Z',
          created_at: '2026-11-29T07:00:00.000Z',
        },
      ],
      [
        {
          id: RUN_1,
          organization_id: ORG_A,
          case_id: CASE_1,
          agent_id: 'concierge',
          status: 'succeeded',
          model: 'gemini-2.5-flash',
          latency_ms: 1_280,
          event_ts: '2026-11-29T07:00:05.000Z',
        },
      ],
    );

    const first = await client.syncFromPostgresToClickHouse(sql, { organizationId: ORG_A });
    expect(first).toEqual({
      ok: true,
      syncedTriage: 1,
      syncedAgentRuns: 1,
      skippedDuplicates: 0,
    });
    expect(mock.insertedTriage).toHaveLength(1);
    expect(mock.insertedAgents).toHaveLength(1);
    expect(mock.insertedTriage[0]).toMatchObject({
      event_id: EVENT_1,
      organization_id: ORG_A,
      case_type: 'wifi_down',
      decision: 'autonomous',
      decided_by: 'rules',
      latency_ms: 412,
      deadline_missed: 0,
    });

    // Re-running sync on identical Postgres rows must not insert duplicates.
    const second = await client.syncFromPostgresToClickHouse(sql, { organizationId: ORG_A });
    expect(second).toEqual({
      ok: true,
      syncedTriage: 0,
      syncedAgentRuns: 0,
      skippedDuplicates: 2,
    });
    expect(mock.insertedTriage).toHaveLength(1);
    expect(mock.insertedAgents).toHaveLength(1);
  });
});

describe('ClickHouse downtime resilience', () => {
  it('never throws or blocks triage when ClickHouse is unreachable or times out', async () => {
    const logs: LogEntry[] = [];
    const logger = createLogger((e) => logs.push(e));
    const failingFetch: typeof fetch = vi.fn(async () => {
      throw new TypeError('fetch failed: ECONNREFUSED');
    });

    const client = createClickHouseClient({
      url: 'https://down.clickhouse.test:8443',
      user: 'default',
      password: 'test-password',
      writeTimeoutMs: 150,
      queryTimeoutMs: 150,
      fetchImpl: failingFetch,
      logger,
    });

    const startedAt = performance.now();
    await expect(
      client.recordTriageDecisionAsync({
        eventId: EVENT_1,
        organizationId: ORG_A,
        caseId: CASE_1,
        caseType: 'heating_broken',
        decision: 'autonomous',
        decidedBy: 'model',
        latencyMs: 1_950,
        deadlineMissed: false,
        createdAt: new Date(),
      }),
    ).resolves.toBeUndefined();

    await expect(
      client.recordAgentRunAsync({
        runId: RUN_1,
        organizationId: ORG_A,
        caseId: CASE_1,
        agentId: 'operations',
        status: 'succeeded',
        latencyMs: 2_300,
        model: 'gemini-2.5-flash',
        createdAt: new Date(),
      }),
    ).resolves.toBeUndefined();

    const elapsedMs = performance.now() - startedAt;
    expect(elapsedMs).toBeLessThan(1_000);

    // Honest unavailable response — never fabricates metrics.
    const result = await client.querySlaObservability(ORG_A, 24);
    expect(result.available).toBe(false);
    expect(result.source).toBe('unavailable');
    expect('p50LatencyMs' in result).toBe(false);
    expect(logs.some((l) => l.level === 'warn')).toBe(true);
  });

  it('returns honest unavailable state when ClickHouse is unconfigured', async () => {
    const client = createClickHouseClient(null);
    expect(client.isConfigured()).toBe(false);

    const sla = await client.querySlaObservability(ORG_A, 24);
    expect(sla.available).toBe(false);
    expect(sla.source).toBe('unavailable');
    if (!sla.available) {
      expect(sla.reason).toBe('clickhouse_not_configured');
    }
  });
});

describe('Analytics HTTP routes — org scoping and RBAC', () => {
  it('rejects unauthenticated requests (401) and guest role requests (403)', async () => {
    const mock = createMockClickHouseFetch();
    const clickhouse = createClickHouseClient({
      url: 'https://clickhouse.example.test:8443',
      user: 'default',
      password: 'test-password',
      fetchImpl: mock.fetchImpl,
    });
    const sql = createFakeSql([], []);

    const anonApp = buildTestApp({ auth: null, sql, clickhouse });
    const res401 = await anonApp.request('/api/audit/analytics/sla');
    expect(res401.status).toBe(401);

    const guestApp = buildTestApp({
      auth: {
        session: { userId: USER_GUEST, organizationId: ORG_A, role: 'guest' },
        profile: { displayName: 'Guest', uiLocale: 'en' },
      },
      sql,
      clickhouse,
    });
    const res403 = await guestApp.request('/api/audit/analytics/sla');
    expect(res403.status).toBe(403);
    expect(mock.requests).toHaveLength(0);
  });

  it('scopes ClickHouse queries strictly to session.organizationId and returns SLA metrics', async () => {
    const seenOrgParams: string[] = [];
    const mock = createMockClickHouseFetch({
      onSelect: (query, params) => {
        if (params['org_id']) seenOrgParams.push(params['org_id']);
        if (query.includes('triage_decisions FINAL')) {
          return [
            {
              total_triaged: '14',
              p50_latency_ms: 820,
              p95_latency_ms: 4210,
              deadline_missed_count: '0',
              autonomous_count: '9',
              auditor_approval_count: '3',
              human_escalation_count: '2',
              rules_count: '8',
              model_count: '6',
              failsafe_count: '0',
            },
          ];
        }
        if (query.includes('agent_runs_obs FINAL')) {
          return [
            {
              agent_id: 'concierge',
              run_count: '12',
              error_count: '0',
              p95_latency_ms: 3120,
            },
            {
              agent_id: 'operations',
              run_count: '5',
              error_count: '1',
              p95_latency_ms: 5490,
            },
          ];
        }
        return [];
      },
    });

    const clickhouse = createClickHouseClient({
      url: 'https://clickhouse.example.test:8443',
      user: 'default',
      password: 'test-password',
      fetchImpl: mock.fetchImpl,
    });
    const sql = createFakeSql([], []);

    const auditorApp = buildTestApp({
      auth: {
        session: { userId: USER_AUDITOR, organizationId: ORG_A, role: 'auditor' },
        profile: { displayName: 'Auditor', uiLocale: 'en' },
      },
      sql,
      clickhouse,
    });

    // Even if a malicious caller passes another org in query params, server uses session.organizationId.
    const res = await auditorApp.request(`/api/audit/analytics/sla?windowHours=24&organizationId=${ORG_B}`);
    expect(res.status).toBe(200);

    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      available: true,
      source: 'clickhouse',
      windowHours: 24,
      totalTriaged: 14,
      p50LatencyMs: 820,
      p95LatencyMs: 4210,
      deadlineMissedCount: 0,
      deadlineMissedPct: 0,
      withinSlaPct: 100,
      byDecision: {
        autonomous: 9,
        auditor_approval: 3,
        human_escalation: 2,
      },
      byDecidedBy: {
        rules: 8,
        model: 6,
        failsafe: 0,
      },
      agentStats: [
        { agentId: 'concierge', runCount: 12, errorCount: 0, p95LatencyMs: 3120 },
        { agentId: 'operations', runCount: 5, errorCount: 1, p95LatencyMs: 5490 },
      ],
    });

    // Every ClickHouse query MUST be scoped to ORG_A, never ORG_B.
    expect(seenOrgParams.length).toBeGreaterThanOrEqual(2);
    expect(seenOrgParams.every((org) => org === ORG_A)).toBe(true);
    expect(seenOrgParams).not.toContain(ORG_B);

    // Invalid windowHours -> 400
    const badRes = await auditorApp.request('/api/audit/analytics/sla?windowHours=9999');
    expect(badRes.status).toBe(400);
  });
});
