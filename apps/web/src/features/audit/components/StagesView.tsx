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
  readonly onSeen: (card: CaseCard) => void;
}

interface ExitingCard {
  readonly id: string;
  readonly reference: string;
  readonly category: CaseCard['case']['category'];
  readonly column: KanbanColumn;
}

/**
 * Six fixed stages (KANBAN_COLUMNS), read-only. Cards are placed by the persisted column and
 * travel between lanes with a shared layoutId (FLIP); presence tabs and focus rings live in the
 * board-level PresenceOverlay so they ride with moving cards using the same spring and re-sync on
 * scroll/resize (AC12). Under 768px each lane is 84vw with snap and a tab per stage.
 */
export function StagesView({ cases, agents, presence, roster, tracks, now, onSeen }: BoardViewProps) {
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
      <nav aria-label={t('audit.board.stage_tabs_label')} className="md:hidden">
        <ul className="flex gap-1.5 overflow-x-auto pb-1">
          {KANBAN_COLUMNS.map((column) => (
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
                className="inline-flex min-h-11 items-center gap-1.5 rounded-md bg-board-high px-3 font-board text-[15px] font-semibold tracking-[0.08em] whitespace-nowrap text-board-text uppercase"
              >
                {t(keys.column(column))}
                <span className="font-code text-[12px] text-signal">{count(groups[column].length)}</span>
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
            'md:snap-none md:grid-flow-row md:auto-cols-auto md:grid-cols-[repeat(5,minmax(168px,1fr))_minmax(128px,.6fr)]',
          )}
        >
          {KANBAN_COLUMNS.map((column, index) => {
            const headingId = `stage-${column}`;
            const lane = groups[column];
            const laneExiting = exiting.filter((e) => e.column === column);
            const laneCount = count(lane.length);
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
                )}
              >
                <h3
                  id={headingId}
                  className="sticky top-0 z-[2] flex items-baseline justify-between gap-2 bg-board px-3 py-2 font-board text-[15px] font-semibold tracking-[0.08em] text-board-text-muted uppercase"
                >
                  <span className="truncate">{t(keys.column(column))}</span>
                  <motion.span
                    key={`${column}:${lane.length}`}
                    initial={reduceMotion || isFirstPaint ? false : { scale: 0.9, opacity: 0.5 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={reduceMotion ? INSTANT : SPRING_SETTLE}
                    className="inline-block font-code text-[12px] text-signal tabular-nums"
                    aria-label={t('audit.board.stage_count', { count: lane.length })}
                  >
                    {laneCount}
                  </motion.span>
                </h3>
                <ol className="flex min-h-24 flex-col gap-7 px-2.5 pt-7 pb-4">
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
                      <p className="font-board text-[17px] leading-[1.1] font-semibold">{t(keys.category(item.category))}</p>
                    </motion.li>
                  ))}
                  {lane.length === 0 && laneExiting.length === 0 && (
                    <li className="-mt-4 text-[13px] text-board-text-muted">{t('audit.board.stage_empty')}</li>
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
          />
        </div>
      </LayoutGroup>
    </div>
  );
}
