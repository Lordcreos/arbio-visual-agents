import {
  KANBAN_COLUMNS,
  type AgentStatus,
  type CaseCard,
  type KanbanColumn,
} from '@arbio/contracts';
import { agentRoster, inRosterOrder, type AgentKey } from './agents';

/** Structural agent card: ids are open strings so the board survives a growing roster. */
export interface AgentCardLike {
  readonly agentId: AgentKey;
  readonly status: AgentStatus;
  readonly currentCaseId: string | null;
  readonly currentAction: string | null;
  readonly targetRef?: string | null;
}

/** Server-computed due timestamp (`CaseCard.slaDueAt`): first reply → 5-min handling → next follow-up. */
export function slaDueAt(card: Pick<CaseCard, 'slaDueAt'>): Date | null {
  return card.slaDueAt ? new Date(card.slaDueAt) : null;
}

export function isOverdue(card: Pick<CaseCard, 'column' | 'slaDueAt' | 'sla'>, now: number): boolean {
  if (card.column === 'resolved') return false;
  if (card.sla.state === 'first_reply_missed' || card.sla.state === 'handling_missed') return true;
  const due = slaDueAt(card);
  return due !== null && due.getTime() < now;
}

/** Ascending by server-computed SLA due time (null last); ties broken by reference so order never flickers. */
export function sortByDue<T extends Pick<CaseCard, 'case' | 'slaDueAt'>>(cards: readonly T[]): T[] {
  return [...cards].sort((a, b) => {
    const dueA = a.slaDueAt ? Date.parse(a.slaDueAt) : Number.POSITIVE_INFINITY;
    const dueB = b.slaDueAt ? Date.parse(b.slaDueAt) : Number.POSITIVE_INFINITY;
    if (dueA !== dueB) return dueA - dueB;
    return a.case.reference.localeCompare(b.case.reference);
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

const BOARD_VIEW_STORAGE_PREFIX = 'arbio.audit.board_view.';

export function parseBoardView(raw: string | null | undefined): BoardView | null {
  return raw === 'stages' || raw === 'departures' ? raw : null;
}

export function readSavedBoardView(userId: string | null | undefined): BoardView | null {
  if (!userId || typeof window === 'undefined') return null;
  try {
    return parseBoardView(window.localStorage.getItem(`${BOARD_VIEW_STORAGE_PREFIX}${userId}`));
  } catch {
    return null;
  }
}

export function writeSavedBoardView(userId: string | null | undefined, view: BoardView): void {
  if (!userId || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${BOARD_VIEW_STORAGE_PREFIX}${userId}`, view);
  } catch {
    // Ignore storage quota/privacy errors; URL search param still keeps the view.
  }
}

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
