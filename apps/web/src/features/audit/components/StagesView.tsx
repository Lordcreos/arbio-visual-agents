import { useEffect, useRef, useState } from 'react';
import { LayoutGroup, motion, useReducedMotion } from 'motion/react';
import { KANBAN_COLUMNS, type CaseCard, type KanbanColumn } from '@arbio/contracts';
import type { AgentKey } from '../lib/agents';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { resolveIntlLocale } from '../../../lib/format';
import { groupByColumn, type AgentCardLike } from '../lib/board-model';
import { keys } from '../lib/labels';
import { EXIT, INSTANT, SPRING_SETTLE } from '../lib/motion';
import { changeInfo, type TrackHistory } from '../lib/seen-store';
import { BoardCard } from './BoardCard';
import { PresenceOverlay } from './PresenceOverlay';

export interface BoardViewProps {
  readonly cases: readonly CaseCard[];
  readonly agents: readonly AgentCardLike[];
  readonly presence: ReadonlyMap<string, AgentKey[]>;
  /** Agent order for dots and tabs (API roster, else contract registry). */
  readonly roster: readonly AgentKey[];
  readonly tracks: TrackHistory;
  readonly now: number;
  /** Optional agent currently hovered/focused in AgentStrip to spotlight on the board. */
  readonly spotlightAgentId?: AgentKey | null;
  readonly onSeen: (card: CaseCard) => void;
}

interface ExitingCard {
  readonly id: string;
  readonly reference: string;
  readonly category: CaseCard['case']['category'];
  readonly column: KanbanColumn;
}

const COLUMN_MARKER: Readonly<Record<KanbanColumn, string>> = {
  new: 'bg-board-text-muted',
  reviewing: 'bg-signal',
  in_progress: 'bg-board-text',
  waiting: 'bg-board-text-muted/70',
  verifying: 'bg-success',
  resolved: 'bg-success/70',
};

/**
 * Six fixed stages (KANBAN_COLUMNS), read-only. Cards are placed by the persisted column and
 * travel between lanes with a shared layoutId (FLIP); presence cursors and focus rings live in the
 * board-level PresenceOverlay so they ride with moving cards using the same spring and re-sync on
 * scroll/resize (AC12). Under 768px each lane is 84vw with snap and a tab per stage.
 */
export function StagesView({
  cases,
  agents,
  presence,
  roster,
  tracks,
  now,
  spotlightAgentId = null,
  onSeen,
}: BoardViewProps) {
  const { t, locale } = useI18n();
  const reduceMotion = useReducedMotion();
  const groups = groupByColumn(cases);
  const [lanesEl, setLanesEl] = useState<HTMLDivElement | null>(null);
  const [exiting, setExiting] = useState<readonly ExitingCard[]>([]);
  const laneRefs = useRef<Partial<Record<KanbanColumn, HTMLElement | null>>>({});

  // Track previous snapshot to distinguish initial paint vs entering vs moved vs truly removed cards.
  const prevCardsRef = useRef<Map<string, CaseCard> | null>(null);
  const isFirstPaint = prevCardsRef.current === null;
  const prevCards = prevCardsRef.current ?? new Map<string, CaseCard>();

  const enteringIds = new Set<string>();
  const movedIds = new Set<string>();
  if (!isFirstPaint) {
    for (const c of cases) {
      const prev = prevCards.get(c.case.id);
      if (!prev) enteringIds.add(c.case.id);
      else if (prev.column !== c.column) movedIds.add(c.case.id);
    }
  }

  useEffect(() => {
    const prev = prevCardsRef.current;
    const nextMap = new Map(cases.map((c) => [c.case.id, c]));
    prevCardsRef.current = nextMap;

    if (!prev || reduceMotion) return;
    const removed: ExitingCard[] = [];
    for (const [id, oldCard] of prev) {
      if (!nextMap.has(id)) {
        removed.push({
          id,
          reference: oldCard.case.reference,
          category: oldCard.case.category,
          column: oldCard.column,
        });
      }
    }
    if (removed.length > 0) {
      setExiting((curr) => [...curr.filter((e) => !removed.some((r) => r.id === e.id)), ...removed]);
    }
  }, [cases, reduceMotion]);

  const layoutVersion = [
    ...cases.map((c) => `${c.case.id}:${c.column}:${c.case.version}`),
    ...agents.map((a) => `${a.agentId}:${a.status}:${a.currentCaseId ?? ''}:${a.targetRef ?? ''}`),
  ].join('|');

  const count = (n: number) =>
    new Intl.NumberFormat(resolveIntlLocale(locale), { minimumIntegerDigits: 2 }).format(n);

  return (
    <div className="flex flex-col gap-3">
      <nav aria-label={t('audit.board.stage_tabs_label')} className="px-3 pt-3 md:hidden">
        <ul className="flex gap-1.5 overflow-x-auto pb-1">
          {KANBAN_COLUMNS.map((column, index) => (
            <li key={column}>
              <button
                type="button"
                onClick={() =>
                  laneRefs.current[column]?.scrollIntoView({
                    inline: 'start',
                    block: 'nearest',
                    behavior: reduceMotion ? 'auto' : 'smooth',
                  })
                }
                className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-board-border bg-board-high px-3 font-board text-[15px] font-semibold tracking-[0.08em] whitespace-nowrap text-board-text uppercase"
              >
                <span aria-hidden="true" className="font-code text-[11px] text-board-text-muted">
                  {count(index + 1)}
                </span>
                <span>{t(keys.column(column))}</span>
                <span className="rounded-xs bg-board px-1.5 py-0.5 font-code text-[11px] text-signal tabular-nums">
                  {count(groups[column].length)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <LayoutGroup id="audit-board-stages">
        <div
          ref={setLanesEl}
          data-stages-grid
          className={cn(
            'relative grid snap-x snap-mandatory auto-cols-[84vw] grid-flow-col overflow-x-auto',
            'md:snap-none md:grid-flow-row md:auto-cols-auto md:grid-cols-[repeat(5,minmax(168px,1fr))_minmax(136px,.72fr)]',
          )}
        >
          {KANBAN_COLUMNS.map((column, index) => {
            const headingId = `stage-${column}`;
            const lane = groups[column];
            const laneExiting = exiting.filter((e) => e.column === column);
            const laneCount = count(lane.length);
            const isResolved = column === 'resolved';
            return (
              <section
                key={column}
                ref={(node) => {
                  laneRefs.current[column] = node;
                }}
                aria-labelledby={headingId}
                data-column={column}
                className={cn(
                  'flex min-w-0 snap-start flex-col',
                  index > 0 && 'border-l border-board-border',
                  isResolved && 'bg-board/70',
                )}
              >
                <h3 className="sticky top-0 z-[2] flex items-center justify-between gap-1.5 border-b border-board-border/70 bg-board px-2.5 py-2.5 font-board text-[15px] font-semibold tracking-[0.05em] whitespace-nowrap text-board-text-muted uppercase 2xl:px-3 2xl:tracking-[0.08em]">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-[2px]', COLUMN_MARKER[column])} />
                    {/* Stage index is redundant with the fixed column order: shown on phones (one lane
                        per screen) and wide desktops, dropped on tight desktop columns so names fit. */}
                    <span
                      aria-hidden="true"
                      className="shrink-0 font-code text-[11px] font-medium tracking-normal text-board-text-muted/80 md:max-2xl:hidden"
                    >
                      {count(index + 1)}
                    </span>
                    <span id={headingId} className={cn('truncate', !isResolved && 'text-board-text')}>
                      {t(keys.column(column))}
                    </span>
                  </span>
                  <motion.span
                    key={`${column}:${lane.length}`}
                    initial={reduceMotion || isFirstPaint ? false : { scale: 0.9, opacity: 0.5 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={reduceMotion ? INSTANT : SPRING_SETTLE}
                    className={cn(
                      'inline-flex shrink-0 items-center rounded-xs bg-board-high px-1.5 py-0.5 font-code text-[11px] leading-none font-semibold tabular-nums',
                      lane.length > 0 && !isResolved ? 'text-signal' : 'text-board-text-muted',
                    )}
                    aria-label={t('audit.board.stage_count', { count: lane.length })}
                  >
                    {laneCount}
                  </motion.span>
                </h3>
                <ol
                  className={cn(
                    'flex min-h-28 flex-col px-2.5 pb-4',
                    isResolved ? 'gap-2.5 pt-3' : 'gap-7 pt-7',
                  )}
                >
                  {lane.map((card) => (
                    <BoardCard
                      key={card.case.id}
                      card={card}
                      present={presence.get(card.case.id) ?? []}
                      roster={roster}
                      change={changeInfo(card, tracks)}
                      now={now}
                      entering={enteringIds.has(card.case.id)}
                      moved={movedIds.has(card.case.id)}
                      spotlightAgentId={spotlightAgentId}
                      onSeen={onSeen}
                    />
                  ))}
                  {laneExiting.map((item) => (
                    <motion.li
                      key={`exiting:${item.id}`}
                      aria-hidden="true"
                      data-exiting-card={item.id}
                      initial={{ opacity: 1, scale: 1 }}
                      animate={{ opacity: 0, scale: 0.96 }}
                      transition={EXIT}
                      onAnimationComplete={() =>
                        setExiting((curr) => curr.filter((e) => e.id !== item.id))
                      }
                      className="pointer-events-none list-none rounded-md border border-board-border bg-board-raised px-2.5 pt-2.5 pb-2 text-board-text"
                    >
                      <span className="font-code text-[11px] text-board-text-muted">{item.reference}</span>
                      <p className="font-board text-[17px] leading-[1.1] font-semibold">
                        {t(keys.category(item.category))}
                      </p>
                    </motion.li>
                  ))}
                  {lane.length === 0 && laneExiting.length === 0 && (
                    <li
                      className={cn(
                        'rounded-md border border-dashed border-board-border/70 px-2.5 py-4 text-center text-[13px] text-board-text-muted',
                        !isResolved && '-mt-3',
                      )}
                    >
                      {t('audit.board.stage_empty')}
                    </li>
                  )}
                </ol>
              </section>
            );
          })}

          <PresenceOverlay
            container={lanesEl}
            agents={agents}
            roster={roster}
            layoutVersion={layoutVersion}
            spotlightAgentId={spotlightAgentId}
          />
        </div>
      </LayoutGroup>
    </div>
  );
}
