import type { ApprovalRequest, CaseCard, IntakeCategory } from '@arbio/contracts';
import { isCardChanged } from './seen-store';

export const BOARD_FILTER = {
  ALL: 'all',
  NEEDS_DECISION: 'needs_decision',
  ESCALATED: 'escalated',
  URGENT: 'urgent',
  CHANGED: 'changed',
} as const;

export type BoardFilter = (typeof BOARD_FILTER)[keyof typeof BOARD_FILTER];

export const BOARD_FILTER_ORDER: readonly BoardFilter[] = [
  BOARD_FILTER.ALL,
  BOARD_FILTER.NEEDS_DECISION,
  BOARD_FILTER.ESCALATED,
  BOARD_FILTER.URGENT,
  BOARD_FILTER.CHANGED,
];

export interface BoardFilterContext {
  readonly pendingReviewCaseIds: ReadonlySet<string>;
}

export function pendingReviewCaseIdSet(reviews: readonly ApprovalRequest[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const review of reviews) {
    if (review.status === 'pending') ids.add(review.caseId);
  }
  return ids;
}

export function matchesBoardFilter(
  card: CaseCard,
  filter: BoardFilter,
  ctx: BoardFilterContext,
): boolean {
  switch (filter) {
    case BOARD_FILTER.ALL:
      return true;
    case BOARD_FILTER.NEEDS_DECISION:
      return (
        card.pendingReviewIds.length > 0 ||
        ctx.pendingReviewCaseIds.has(card.case.id) ||
        card.case.operationalStatus === 'awaiting_review'
      );
    case BOARD_FILTER.ESCALATED:
      return (
        card.case.controlMode === 'human' ||
        card.case.operationalStatus === 'waiting_human' ||
        card.case.triageMode === 'human_escalation' ||
        card.triage?.decision === 'human_escalation' ||
        card.openTasks.some((task) => task.kind === 'human')
      );
    case BOARD_FILTER.URGENT:
      return card.case.priority === 'urgent' || card.case.priority === 'high';
    case BOARD_FILTER.CHANGED:
      return isCardChanged(card);
  }
}

export function matchesBoardSearch(
  card: CaseCard,
  query: string,
  categoryLabel: (category: IntakeCategory) => string,
): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;

  const c = card.case;
  const fields: readonly (string | null | undefined)[] = [
    c.reference,
    card.guestName,
    card.unitName,
    c.category,
    categoryLabel(c.category),
    c.caseType,
    c.subcategory,
  ];
  return fields.some((field) => typeof field === 'string' && field.toLowerCase().includes(normalized));
}

export function filterBoardCases(
  cases: readonly CaseCard[],
  filter: BoardFilter,
  query: string,
  ctx: BoardFilterContext,
  categoryLabel: (category: IntakeCategory) => string,
): CaseCard[] {
  const hasQuery = query.trim().length > 0;
  if (filter === BOARD_FILTER.ALL && !hasQuery) return [...cases];

  return cases.filter(
    (card) => matchesBoardFilter(card, filter, ctx) && matchesBoardSearch(card, query, categoryLabel),
  );
}

export function countByBoardFilter(
  cases: readonly CaseCard[],
  ctx: BoardFilterContext,
): Readonly<Record<BoardFilter, number>> {
  const counts: Record<BoardFilter, number> = {
    all: cases.length,
    needs_decision: 0,
    escalated: 0,
    urgent: 0,
    changed: 0,
  };
  for (const card of cases) {
    if (matchesBoardFilter(card, BOARD_FILTER.NEEDS_DECISION, ctx)) counts.needs_decision += 1;
    if (matchesBoardFilter(card, BOARD_FILTER.ESCALATED, ctx)) counts.escalated += 1;
    if (matchesBoardFilter(card, BOARD_FILTER.URGENT, ctx)) counts.urgent += 1;
    if (matchesBoardFilter(card, BOARD_FILTER.CHANGED, ctx)) counts.changed += 1;
  }
  return counts;
}
