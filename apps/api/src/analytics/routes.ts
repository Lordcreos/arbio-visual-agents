/**
 * ClickHouse SLA & Agent Observability HTTP routes.
 * Mounted under `/api/audit` (final path: `GET /api/audit/analytics/sla`).
 *
 * Security invariants:
 * - Strictly requires authenticated `auditor` or `admin` session (`c.get('auth')`).
 * - Organization scope comes exclusively from `session.organizationId` (never query params).
 * - Opportunistic Postgres->ClickHouse sync is bounded to 1500ms and non-blocking on error.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppVariables } from '../app.js';
import type { DatabaseSql } from '../db.js';
import { AppError } from '../errors.js';
import type { Logger } from '../logger.js';
import type { ClickHouseAnalyticsClient } from './clickhouse.js';

export interface AnalyticsRouteDeps {
  readonly sql: DatabaseSql;
  readonly clickhouse: ClickHouseAnalyticsClient;
  readonly logger?: Logger;
  /** Maximum time budget (ms) for on-demand Postgres->ClickHouse backfill before querying. */
  readonly syncBudgetMs?: number;
  /** Minimum interval (ms) between automatic backfill attempts per organization. */
  readonly syncCooldownMs?: number;
}

const DEFAULT_SYNC_BUDGET_MS = 1_500;
const DEFAULT_SYNC_COOLDOWN_MS = 5_000;

const SlaQuerySchema = z.object({
  windowHours: z.coerce.number().int().min(1).max(720).default(24),
});

async function runBoundedSync(
  deps: AnalyticsRouteDeps,
  organizationId: string,
  lastSyncAt: Map<string, number>,
): Promise<void> {
  if (!deps.clickhouse.isConfigured()) return;

  const cooldownMs = deps.syncCooldownMs ?? DEFAULT_SYNC_COOLDOWN_MS;
  const now = Date.now();
  const prev = lastSyncAt.get(organizationId) ?? 0;
  if (now - prev < cooldownMs) return;
  lastSyncAt.set(organizationId, now);

  const budgetMs = deps.syncBudgetMs ?? DEFAULT_SYNC_BUDGET_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      deps.clickhouse
        .syncFromPostgresToClickHouse(deps.sql, {
          organizationId,
          timeoutMs: budgetMs,
        })
        .catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, budgetMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function createAnalyticsRoutes(
  deps: AnalyticsRouteDeps,
): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();
  const lastSyncAt = new Map<string, number>();

  // GET /analytics/sla (mounted at /api/audit -> GET /api/audit/analytics/sla)
  routes.get('/analytics/sla', async (c) => {
    const auth = c.get('auth');
    if (!auth) {
      throw new AppError({
        code: 'unauthorized',
        messageKey: 'errors.unauthorized',
        detail: null,
      });
    }

    if (auth.session.role !== 'auditor' && auth.session.role !== 'admin') {
      throw new AppError({
        code: 'forbidden',
        messageKey: 'errors.forbidden',
        detail: null,
      });
    }

    const rawWindow = c.req.query('windowHours');
    const parsedQuery = SlaQuerySchema.safeParse({
      windowHours: rawWindow === undefined || rawWindow === '' ? undefined : rawWindow,
    });
    if (!parsedQuery.success) {
      throw new AppError({
        code: 'invalid',
        messageKey: 'errors.invalid',
        detail: 'windowHours must be an integer between 1 and 720',
      });
    }

    const organizationId = auth.session.organizationId;

    // Trigger bounded, non-blocking backfill so the auditor console reflects fresh rows immediately.
    await runBoundedSync(deps, organizationId, lastSyncAt);

    const snapshot = await deps.clickhouse.querySlaObservability(
      organizationId,
      parsedQuery.data.windowHours,
    );

    return c.json(snapshot, 200);
  });

  return routes;
}
