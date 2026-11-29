import { useEffect, useRef, useState } from 'react';
import { LayoutGroup, motion, useReducedMotion } from 'motion/react';
import { ChevronLeft, ChevronRight, Inbox } from 'lucide-react';
import { KANBAN_COLUMNS, type CaseCard, type EscalationQueue, type KanbanColumn } from '@arbio/contracts';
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
  readonly queues?: readonly EscalationQueue[];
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
  in_progress: 'bg-accent',
  waiting: 'bg-changed',
  verifying: 'bg-success',
  resolved: 'bg-success/65',
};

/**
 * Six fixed stages (KANBAN_COLUMNS), read-only. Cards are placed by the persisted column and
 * travel between lanes with a shared layoutId (FLIP); presence cursors and focus rings live in the
 * board-level PresenceOverlay so they ride with moving cards using the same spring and re-sync on
 * scroll/resize (AC12). Under 768px each lane is 84vw with snap and clean pill stage jump tabs.
 * Desktop grid scrolls cleanly inside the rounded board container when narrow, preventing page overflow.
 */
export function StagesView({
  cases,
  agents,
  queues = [],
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
  const [scrollEdges, setScrollEdges] = useState({ canLeft: false, canRight: false });
  const laneRefs = useRef<Partial<Record<KanbanColumn, HTMLElement | null>>>({});

  useEffect(() => {
    if (!lanesEl) return;
    const syncEdges = () => {
      const canLeft = lanesEl.scrollLeft > 2;
      const canRight = lanesEl.scrollLeft + lanesEl.clientWidth < lanesEl.scrollWidth - 2;
      setScrollEdges((prev) =>
        prev.canLeft === canLeft && prev.canRight === canRight ? prev : { canLeft, canRight },
      );
    };
    syncEdges();
    lanesEl.addEventListener('scroll', syncEdges, { passive: true });
    window.addEventListener('resize', syncEdges, { passive: true });
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(syncEdges) : null;
    ro?.observe(lanesEl);
    return () => {
      lanesEl.removeEventListener('scroll', syncEdges);
      window.removeEventListener('resize', syncEdges);
      ro?.disconnect();
    };
  }, [lanesEl, cases.length]);

  const panLanes = (delta: number) => {
    if (!lanesEl) return;
    const nextLeft = Math.max(0, Math.min(lanesEl.scrollWidth - lanesEl.clientWidth, lanesEl.scrollLeft + delta));
    if (typeof lanesEl.scrollTo === 'function') {
      lanesEl.scrollTo({ left: nextLeft, behavior: reduceMotion ? 'auto' : 'smooth' });
    } else {
      lanesEl.scrollLeft = nextLeft;
    }
  };

  const hasHorizontalOverflow = scrollEdges.canLeft || scrollEdges.canRight;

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

  const count = (n: number) => new Intl.NumberFormat(resolveIntlLocale(locale)).format(n);

  return (
    <div className="flex flex-col">
      {/* Mobile stage jump pills (360/390px horizontal snap navigation) */}
      <nav
        aria-label={t('audit.board.stage_tabs_label')}
        className="border-b border-board-border/80 bg-board-raised/60 px-3 py-2.5 md:hidden"
      >
        <ul className="audit-strip-scroll flex gap-1.5 overflow-x-auto">
          {KANBAN_COLUMNS.map((column) => (
            <li key={column} className="shrink-0">
              <button
                type="button"
                onClick={() =>
                  laneRefs.current[column]?.scrollIntoView({
                    inline: 'start',
                    block: 'nearest',
                    behavior: reduceMotion ? 'auto' : 'smooth',
                  })
                }
                className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-board-border bg-board-raised px-3.5 text-[13px] font-medium tracking-[-0.01em] whitespace-nowrap text-board-text transition-colors duration-150 ease-standard hover:bg-board-high active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100"
              >
                <span
                  aria-hidden="true"
                  className={cn('size-[7px] shrink-0 rounded-full', COLUMN_MARKER[column])}
                />
                <span>{t(keys.column(column))}</span>
                <span className="audit-cap-trim rounded-full bg-board-high px-2 py-0.5 font-code text-[11px] font-semibold text-board-text-muted tabular-nums">
                  {count(groups[column].length)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </nav>

      {/* Desktop horizontal pan affordance when 6 lanes overflow narrow desktop widths (e.g. 1280px). */}
      {hasHorizontalOverflow && (
        <div
          data-stages-pan-bar
          className="hidden items-center justify-between gap-2 border-b border-board-border/80 bg-board-raised/75 px-3 py-1.5 md:flex"
        >
          <nav aria-label={t('audit.board.stage_tabs_label')} className="flex min-w-0 flex-wrap items-center gap-1">
            {KANBAN_COLUMNS.map((column) => (
              <button
                key={column}
                type="button"
                onClick={() =>
                  laneRefs.current[column]?.scrollIntoView({
                    inline: 'nearest',
                    block: 'nearest',
                    behavior: reduceMotion ? 'auto' : 'smooth',
                  })
                }
                className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium whitespace-nowrap text-board-text-muted transition-colors duration-150 ease-standard hover:bg-board-high hover:text-board-text motion-reduce:transition-none"
              >
                <span aria-hidden="true" className={cn('size-[6px] shrink-0 rounded-full', COLUMN_MARKER[column])} />
                <span>{t(keys.column(column))}</span>
                <span className="font-code text-[10.5px] font-semibold tabular-nums">{count(groups[column].length)}</span>
              </button>
            ))}
          </nav>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={!scrollEdges.canLeft}
              aria-label={t('audit.board.scroll_left')}
              onClick={() => panLanes(-260)}
              className="inline-flex size-11 cursor-pointer items-center justify-center rounded-lg border border-board-border bg-board-raised text-board-text transition-colors duration-150 hover:bg-board-high disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none"
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={!scrollEdges.canRight}
              aria-label={t('audit.board.scroll_right')}
              onClick={() => panLanes(260)}
              className="inline-flex size-11 cursor-pointer items-center justify-center rounded-lg border border-board-border bg-board-raised text-board-text transition-colors duration-150 hover:bg-board-high disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none"
            >
              <ChevronRight className="size-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      <LayoutGroup id="audit-board-stages">
        <div className="relative">
          {scrollEdges.canLeft && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 z-[3] hidden w-7 bg-gradient-to-r from-board to-transparent md:block"
            />
          )}
          {scrollEdges.canRight && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 z-[3] hidden w-9 bg-gradient-to-l from-board to-transparent md:block"
            />
          )}
        <div
          ref={setLanesEl}
          data-stages-grid
          className={cn(
            'audit-board-scroll relative grid snap-x snap-mandatory auto-cols-[84vw] grid-flow-col overflow-x-auto',
            'md:snap-none md:grid-flow-row md:auto-cols-auto md:grid-cols-[repeat(5,minmax(156px,1fr))_minmax(120px,.72fr)]',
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
                  index > 0 && 'border-l border-board-border/75',
                  isResolved && 'bg-board-high/35',
                )}
              >
                <h3 className="sticky top-0 z-[2] flex items-center justify-between gap-1.5 border-b border-board-border/80 bg-board/95 px-2.5 py-2 text-[12.5px] leading-snug font-semibold tracking-[-0.01em] whitespace-nowrap text-board-text backdrop-blur-sm">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={cn('size-2 shrink-0 rounded-full ring-2 ring-board', COLUMN_MARKER[column])}
                    />
                    <span
                      id={headingId}
                      className={cn('truncate', isResolved ? 'text-board-text-muted' : 'text-board-text')}
                    >
                      {t(keys.column(column))}
                    </span>
                  </span>
                  <motion.span
                    key={`${column}:${lane.length}`}
                    initial={reduceMotion || isFirstPaint ? false : { scale: 0.9, opacity: 0.5 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={reduceMotion ? INSTANT : SPRING_SETTLE}
                    className={cn(
                      'audit-cap-trim inline-flex min-w-[22px] shrink-0 items-center justify-center rounded-full px-1.5 py-1 font-code text-[11px] leading-none font-semibold tabular-nums',
                      lane.length > 0 && !isResolved
                        ? 'bg-board-raised text-board-text shadow-2xs ring-1 ring-board-border/80'
                        : 'bg-board-high text-board-text-muted',
                    )}
                    aria-label={t('audit.board.stage_count', { count: lane.length })}
                  >
                    {laneCount}
                  </motion.span>
                </h3>

                <ol
                  className={cn(
                    'flex min-h-36 flex-col px-2 pb-5',
                    isResolved ? 'gap-2.5 pt-3.5' : 'gap-7 pt-8',
                  )}
                >
                  {lane.map((card) => (
                    <BoardCard
                      key={card.case.id}
                      card={card}
                      queues={queues}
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
                      className="pointer-events-none list-none rounded-xl border border-board-border bg-board-raised px-3 pt-3 pb-2.5 text-board-text"
                    >
                      <span className="font-code text-[11px] text-board-text-muted">{item.reference}</span>
                      <p className="mt-0.5 text-[14px] leading-snug font-semibold">
                        {t(keys.category(item.category))}
                      </p>
                    </motion.li>
                  ))}
                  {lane.length === 0 && laneExiting.length === 0 && (
                    <li
                      className={cn(
                        'flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-board-border/80 bg-board-raised/35 px-2.5 py-5 text-center text-[12px] text-board-text-muted',
                        !isResolved && '-mt-4',
                      )}
                    >
                      <Inbox className="size-3.5 opacity-55" aria-hidden="true" />
                      <span>{t('audit.board.stage_empty')}</span>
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
        </div>
      </LayoutGroup>
    </div>
  );
}
