import type { CaseCard, KanbanColumn } from '@arbio/contracts';
import type { AgentKey } from './agents';

export interface BoardSnapshotSummary {
  readonly columns: ReadonlyMap<string, { readonly reference: string; readonly column: KanbanColumn }>;
  readonly presence: ReadonlyMap<string, readonly AgentKey[]>;
}

export type BoardChangeEvent =
  | { readonly kind: 'moved'; readonly reference: string; readonly column: KanbanColumn }
  | { readonly kind: 'entered'; readonly reference: string; readonly column: KanbanColumn }
  | { readonly kind: 'left'; readonly reference: string }
  | { readonly kind: 'presence'; readonly reference: string; readonly agents: readonly AgentKey[] };

export function summarizeBoard(
  cases: readonly CaseCard[],
  presence: ReadonlyMap<string, readonly AgentKey[]>,
): BoardSnapshotSummary {
  return {
    columns: new Map(cases.map((c) => [c.case.id, { reference: c.case.reference, column: c.column }])),
    presence: new Map(Array.from(presence.entries(), ([id, list]) => [id, [...list]])),
  };
}

/**
 * Produces semantic diff events between two persisted board snapshots for polite `aria-live`
 * announcements (keyboard / screen-reader parity with visual card FLIP and presence travel).
 */
export function diffBoardSnapshots(
  prev: BoardSnapshotSummary,
  next: BoardSnapshotSummary,
): BoardChangeEvent[] {
  const changes: BoardChangeEvent[] = [];

  for (const [id, info] of next.columns) {
    const before = prev.columns.get(id);
    if (!before) {
      changes.push({ kind: 'entered', reference: info.reference, column: info.column });
    } else if (before.column !== info.column) {
      changes.push({ kind: 'moved', reference: info.reference, column: info.column });
    }
  }

  for (const [id, info] of prev.columns) {
    if (!next.columns.has(id)) {
      changes.push({ kind: 'left', reference: info.reference });
    }
  }

  for (const [id, agents] of next.presence) {
    if (agents.length === 0) continue;
    const before = prev.presence.get(id) ?? [];
    const added = agents.filter((a) => !before.includes(a));
    if (added.length > 0) {
      const ref = next.columns.get(id)?.reference;
      if (ref) changes.push({ kind: 'presence', reference: ref, agents: added });
    }
  }

  return changes;
}
