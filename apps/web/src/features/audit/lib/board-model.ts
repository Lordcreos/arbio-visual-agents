import {
  KANBAN_COLUMNS,
  type AgentStatus,
  type CaseCard,
  type KanbanColumn,
  type Priority,
} from '@arbio/contracts';
import { agentRoster, inRosterOrder, type AgentKey } from './agents';

/** Structural agent card: ids are open strings so the board survives a growing roster. */
export interface AgentCardLike {
  readonly agentId: AgentKey;
  readonly status: AgentStatus;
  readonly currentCaseId: string | null;
  readonly currentAction: string | null;
}

/**
 * SLA tiers from Arbio HOW_WE_WORK (contracts/common.ts PRIORITIES):
 * urgent = at once, high = 2 h, medium = same working day (approximated as 8 h), low = 24 h.
 * The contract has no `slaDueAt` field yet (proposed in the WP-P4 report); until then the board
 * derives the due time from `case.createdAt` + tier so the order is stable and explainable.
 */
export const SLA_MS: Readonly<Record<Priority, number>> = {
  urgent: 0,
  high: 2 * 60 * 60 * 1000,
  medium: 8 * 60 * 60 * 1000,
  low: 24 * 60 * 60 * 1000,
};

export function slaDueAt(card: Pick<CaseCard, 'case'>): Date {
  const created = Date.parse(card.case.createdAt);
  return new Date(created + SLA_MS[card.case.priority]);
}

export function isOverdue(card: Pick<CaseCard, 'case' | 'column'>, now: number): boolean {
  if (card.column === 'resolved') return false;
  return slaDueAt(card).getTime() < now;
}

/** Ascending by SLA due time; ties broken by reference so the order never flickers. */
export function sortByDue<T extends Pick<CaseCard, 'case'>>(cards: readonly T[]): T[] {
  return [...cards].sort((a, b) => {
    const diff = slaDueAt(a).getTime() - slaDueAt(b).getTime();
    return diff !== 0 ? diff : a.case.reference.localeCompare(b.case.reference);
  });
}

export function groupByColumn(cards: readonly CaseCard[]): Record<KanbanColumn, CaseCard[]> {
  const groups = Object.fromEntries(KANBAN_COLUMNS.map((c) => [c, [] as CaseCard[]])) as Record<
    KanbanColumn,
    CaseCard[]
  >;
  for (const card of cards) groups[card.column].push(card);
  for (const column of KANBAN_COLUMNS) groups[column] = sortByDue(groups[column]);
  return groups;
}

/** DESIGN.md › Layout: above ~8 cards in any stage, Departures becomes the default view. */
export const DENSITY_THRESHOLD = 8;

export type BoardView = 'stages' | 'departures';

export function defaultBoardView(cards: readonly CaseCard[]): BoardView {
  const groups = groupByColumn(cards);
  return KANBAN_COLUMNS.some((c) => groups[c].length > DENSITY_THRESHOLD) ? 'departures' : 'stages';
}

/** Agent states that mean "acting on a case right now" → presence tab docked on that card. */
const PRESENT_STATUSES: ReadonlySet<AgentStatus> = new Set<AgentStatus>([
  'working',
  'waiting',
  'awaiting_review',
  'blocked',
  'error',
]);

/** caseId → agents present on it, in roster order (API order, else contract registry order). */
export function presenceByCase(agents: readonly AgentCardLike[]): Map<string, AgentKey[]> {
  const map = new Map<string, AgentKey[]>();
  for (const agentId of agentRoster(agents)) {
    const agent = agents.find((a) => a.agentId === agentId);
    if (!agent?.currentCaseId || !PRESENT_STATUSES.has(agent.status)) continue;
    const list = map.get(agent.currentCaseId) ?? [];
    list.push(agentId);
    map.set(agent.currentCaseId, list);
  }
  return map;
}

/** Agents with open tasks on the card (dots in the card foot), in roster order. */
export function assignedAgents(
  card: { readonly openTasks: readonly { readonly assignedAgent: AgentKey | null }[] },
  roster: readonly AgentKey[],
): AgentKey[] {
  const ids = card.openTasks.flatMap((task) => (task.assignedAgent ? [task.assignedAgent] : []));
  return inRosterOrder(ids, roster);
}
