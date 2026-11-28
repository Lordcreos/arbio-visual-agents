/**
 * Lightweight schema capability probe for additive v2 tables/columns (BUILD_PLAN §7).
 * Allows audit routes and tools to run cleanly both before and after the v2 migration lands
 * without ever issuing failing SQL statements inside a transaction.
 */
import type postgres from 'postgres';

type Queryable = postgres.Sql | postgres.TransactionSql;

export interface V2SchemaCapabilities {
  hasCaseSeen: boolean;
  caseSeenHasOrgId: boolean;
  hasSignals: boolean;
  hasFollowUpTimers: boolean;
  hasStayChangeProposals: boolean;
  humanTasksHasDecisionCard: boolean;
  triageDecisionsHasSequence: boolean;
}

interface RawColRow {
  table_name: string;
  column_name: string;
}

export async function detectV2Schema(sql: Queryable): Promise<V2SchemaCapabilities> {
  const rows = await sql<RawColRow[]>`
    select table_name, column_name
    from information_schema.columns
    where table_schema = 'public'
      and table_name in (
        'case_seen',
        'signals',
        'followup_timers',
        'stay_change_proposals',
        'human_tasks',
        'triage_decisions'
      )
  `;

  const byTable = new Map<string, Set<string>>();
  for (const row of rows) {
    let cols = byTable.get(row.table_name);
    if (!cols) {
      cols = new Set<string>();
      byTable.set(row.table_name, cols);
    }
    cols.add(row.column_name);
  }

  const caseSeenCols = byTable.get('case_seen');
  const humanTaskCols = byTable.get('human_tasks');
  const triageCols = byTable.get('triage_decisions');

  return {
    hasCaseSeen: caseSeenCols !== undefined && caseSeenCols.size > 0,
    caseSeenHasOrgId: caseSeenCols?.has('organization_id') ?? false,
    hasSignals: (byTable.get('signals')?.size ?? 0) > 0,
    hasFollowUpTimers: (byTable.get('followup_timers')?.size ?? 0) > 0,
    hasStayChangeProposals: (byTable.get('stay_change_proposals')?.size ?? 0) > 0,
    humanTasksHasDecisionCard: humanTaskCols?.has('decision_card') ?? false,
    triageDecisionsHasSequence: triageCols?.has('sequence') ?? false,
  };
}
