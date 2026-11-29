import { useEffect, useRef, useState } from 'react';
import { LayoutGroup, motion, useReducedMotion } from 'motion/react';
import { Inbox } from 'lucide-react';
import { KANBAN_COLUMNS, type ActionEvent, type CaseCard, type KanbanColumn } from '@arbio/contracts';
import type { LiveAgentActivity } from '../hooks/use-audit-board';
import type { AgentKey } from '../lib/agents';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { resolveIntlLocale } from '../../../lib/format';
import { useAuditExtrasI18n } from '../lib/audit-extras-i18n';
import { groupByColumn, type AgentCardLike } from '../lib/board-model';
import { cursorVerbKeyForAgent, keys } from '../lib/labels';
import { EXIT, INSTANT, SPRING_SETTLE } from '../lib/motion';
import { ACTING_AGENT_STATUSES } from '../lib/presence-anchor';
import { changeInfo, type TrackHistory } from '../lib/seen-store';
import { BoardCard } from './BoardCard';
import { PresenceOverlay, type PresenceTrail } from './PresenceOverlay';

export interface BoardViewProps {
  readonly cases: readonly CaseCard[];
  readonly agents: readonly AgentCardLike[];
  readonly presence: ReadonlyMap<string, AgentKey[]>;
  /** Agent order for dots and tabs (API roster, else contract registry). */
  readonly roster: readonly AgentKey[];
  readonly tracks: TrackHistory;
  readonly now: number;
  /** Optional persisted org action events (used to attribute real cross-column card moves). */
  readonly events?: readonly ActionEvent[];
  /** Recent real persisted agent action_events held for ~4.5s visual dwell on fast pipelines. */
  readonly recentAgentActivity?: readonly LiveAgentActivity[];
  /** Optional agent currently hovered/focused to spotlight on the board. */
  readonly spotlightAgentId?: AgentKey | null;
  /** Local filter/search signature: changing it skips ghost exit cards for filtered-out items. */
  readonly filterSignature?: string;
  readonly onSeen: (card: CaseCard) => void;
  /** Opens the floating ticket preview modal when a card is clicked. */
  readonly onInspect?: (card: CaseCard) => void;
}

interface MovedCardNotice {
  readonly agentId: AgentKey | null;
  readonly action: string | null;
  readonly expiresAt: number;
}

const MOVE_NOTICE_TTL_MS = 4500;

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
 * Full-viewport 6-column live multi-agent Kanban board (KANBAN_COLUMNS).
 * All 6 stages fit side-by-side at desktop (xl:grid-cols-6) with independent vertical lane scroll
 * so auditors watch tickets enter and agent cursors glide across every column in a single view.
 */
export function StagesView({
  cases,
  agents,
  presence,
  roster,
  tracks,
  now,
  events = [],
  recentAgentActivity = [],
  spotlightAgentId = null,
  filterSignature = '',
  onSeen,
  onInspect,
}: BoardViewProps) {
  const { t, locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const reduceMotion = useReducedMotion();
  const groups = groupByColumn(cases, { presence, now });
  const [lanesEl, setLanesEl] = useState<HTMLDivElement | null>(null);
  const [exiting, setExiting] = useState<readonly ExitingCard[]>([]);
  const [movedNotices, setMovedNotices] = useState<Readonly<Record<string, MovedCardNotice>>>({});
  const laneRefs = useRef<Partial<Record<KanbanColumn, HTMLElement | null>>>({});
  const prevAgentPresenceRef = useRef<Map<AgentKey, { caseId: string; action: string | null }>>(new Map());
  const [recentOffTrails, setRecentOffTrails] = useState<readonly (PresenceTrail & { expiresAt: number })[]>([]);

  const prevCardsRef = useRef<Map<string, CaseCard> | null>(null);
  const prevFilterRef = useRef<string>(filterSignature);
  const filterChanged = prevFilterRef.current !== filterSignature;
  const isFirstPaint = prevCardsRef.current === null;
  const prevCards = prevCardsRef.current ?? new Map<string, CaseCard>();

  const agentById = new Map(agents.map((agent) => [agent.agentId, agent]));

  const resolveMoverAgent = (card: CaseCard): { agentId: AgentKey | null; action: string | null } => {
    const presentIds = presence.get(card.case.id) ?? [];
    if (presentIds.length > 0) {
      const id = presentIds[0]!;
      return { agentId: id, action: agentById.get(id)?.currentAction ?? null };
    }
    const latestAgentEvent = [...events]
      .filter((ev) => ev.caseId === card.case.id && ev.actor.type === 'agent')
      .sort((a, b) => b.seq - a.seq)[0];
    if (latestAgentEvent && latestAgentEvent.actor.type === 'agent') {
      const id = latestAgentEvent.actor.agentId;
      return { agentId: id, action: agentById.get(id)?.currentAction ?? null };
    }
    const taskAgent = card.openTasks.find((task) => task.assignedAgent !== null)?.assignedAgent ?? null;
    return { agentId: taskAgent, action: taskAgent ? (agentById.get(taskAgent)?.currentAction ?? null) : null };
  };

  const enteringIds = new Set<string>();
  const movedIds = new Set<string>();
  if (!isFirstPaint && !filterChanged) {
    for (const c of cases) {
      const prev = prevCards.get(c.case.id);
      if (!prev) enteringIds.add(c.case.id);
      else if (prev.column !== c.column) movedIds.add(c.case.id);
    }
  }

  useEffect(() => {
    const prev = prevCardsRef.current;
    const wasFilterChange = prevFilterRef.current !== filterSignature;
    const nextMap = new Map(cases.map((c) => [c.case.id, c]));
    prevCardsRef.current = nextMap;
    prevFilterRef.current = filterSignature;

    if (wasFilterChange) {
      setExiting([]);
      setMovedNotices({});
      return;
    }

    if (!prev) return;

    const newlyMoved: Record<string, MovedCardNotice> = {};
    const movedTimers: number[] = [];
    for (const c of cases) {
      const oldCard = prev.get(c.case.id);
      if (oldCard && oldCard.column !== c.column) {
        const mover = resolveMoverAgent(c);
        newlyMoved[c.case.id] = {
          agentId: mover.agentId,
          action: mover.action,
          expiresAt: Date.now() + MOVE_NOTICE_TTL_MS,
        };
      }
    }
    if (Object.keys(newlyMoved).length > 0) {
      setMovedNotices((curr) => ({ ...curr, ...newlyMoved }));
      const movedCaseIds = Object.keys(newlyMoved);
      const timer = window.setTimeout(() => {
        const cutoff = Date.now();
        setMovedNotices((curr) => {
          const next = { ...curr };
          let changed = false;
          for (const id of movedCaseIds) {
            if (next[id] && next[id].expiresAt <= cutoff) {
              delete next[id];
              changed = true;
            }
          }
          return changed ? next : curr;
        });
      }, MOVE_NOTICE_TTL_MS + 50);
      movedTimers.push(timer);
    }

    if (!reduceMotion) {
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
    }

    return () => {
      for (const timer of movedTimers) window.clearTimeout(timer);
    };
  }, [cases, filterSignature, reduceMotion]);

  useEffect(() => {
    const prev = prevAgentPresenceRef.current;
    const nextActive = new Map<AgentKey, { caseId: string; action: string | null }>();
    const newlyFinished: Array<PresenceTrail & { expiresAt: number }> = [];

    for (const agent of agents) {
      if (ACTING_AGENT_STATUSES.has(agent.status) && agent.currentCaseId) {
        nextActive.set(agent.agentId, {
          caseId: agent.currentCaseId,
          action: agent.currentAction,
        });
      } else {
        const was = prev.get(agent.agentId);
        const caseId = agent.currentCaseId ?? was?.caseId ?? null;
        if (was && caseId) {
          newlyFinished.push({
            agentId: agent.agentId,
            caseId,
            action: agent.currentAction ?? was.action,
            mode: 'recent',
            expiresAt: Date.now() + MOVE_NOTICE_TTL_MS,
          });
        }
      }
    }
    prevAgentPresenceRef.current = nextActive;

    if (newlyFinished.length === 0) return;
    setRecentOffTrails((curr) => [
      ...curr.filter((item) => !newlyFinished.some((n) => n.agentId === item.agentId)),
      ...newlyFinished,
    ]);
    const timer = window.setTimeout(() => {
      const cutoff = Date.now();
      setRecentOffTrails((curr) => curr.filter((item) => item.expiresAt > cutoff));
    }, MOVE_NOTICE_TTL_MS + 50);
    return () => window.clearTimeout(timer);
  }, [agents]);

  // Grounded real agent trails: (1) agents that just moved a card, (2) agents with recent live
  // persisted action_events (~4.5s dwell so fast TRI→CON→OPS→CMP→VER runs remain legible),
  // (3) agents that just finished, (4) 'done' agents anchored to their latest visible card.
  const trails: PresenceTrail[] = [];
  const trailAgentSet = new Set<AgentKey>();
  const visibleCaseIds = new Set(cases.map((c) => c.case.id));
  for (const [caseId, notice] of Object.entries(movedNotices)) {
    if (notice.agentId && !trailAgentSet.has(notice.agentId)) {
      trailAgentSet.add(notice.agentId);
      trails.push({
        agentId: notice.agentId,
        caseId,
        action: notice.action,
        mode: 'moving',
      });
    }
  }
  for (const activity of recentAgentActivity) {
    if (visibleCaseIds.has(activity.caseId) && !trailAgentSet.has(activity.agentId)) {
      trailAgentSet.add(activity.agentId);
      trails.push({
        agentId: activity.agentId,
        caseId: activity.caseId,
        action: tx(cursorVerbKeyForAgent(activity.agentId)),
        mode: 'moving',
      });
    }
  }
  for (const trail of recentOffTrails) {
    if (!trailAgentSet.has(trail.agentId)) {
      trailAgentSet.add(trail.agentId);
      trails.push({
        agentId: trail.agentId,
        caseId: trail.caseId,
        action: trail.action,
        mode: 'recent',
      });
    }
  }
  for (const agent of agents) {
    if (
      agent.status === 'done' &&
      agent.currentCaseId &&
      visibleCaseIds.has(agent.currentCaseId) &&
      !trailAgentSet.has(agent.agentId)
    ) {
      trailAgentSet.add(agent.agentId);
      trails.push({
        agentId: agent.agentId,
        caseId: agent.currentCaseId,
        action: agent.currentAction,
        mode: 'recent',
      });
    }
  }

  const layoutVersion = [
    ...cases.map((c) => `${c.case.id}:${c.column}:${c.case.version}`),
    ...agents.map(
      (a) => `${a.agentId}:${a.status}:${a.currentCaseId ?? ''}:${a.targetRef ?? ''}:${a.currentAction ?? ''}`,
    ),
    ...trails.map((tr) => `trail:${tr.agentId}:${tr.caseId}:${tr.mode}`),
  ].join('|');

  const count = (n: number) => new Intl.NumberFormat(resolveIntlLocale(locale)).format(n);
  const handleInspect = onInspect ?? (() => undefined);

  return (
    <div className="flex min-w-0 flex-1 flex-col xl:min-h-0">
      {/* Mobile stage jump pills (360/390px horizontal snap navigation) */}
      <nav
        aria-label={t('audit.board.stage_tabs_label')}
        className="border-b border-board-border/80 bg-board-raised/60 px-3 py-2 md:hidden"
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
                className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full border border-board-border bg-board-raised px-3 text-[12px] font-medium tracking-[-0.01em] whitespace-nowrap text-board-text transition-colors duration-150 ease-standard hover:bg-board-high"
              >
                <span
                  aria-hidden="true"
                  className={cn('size-[6px] shrink-0 rounded-full', COLUMN_MARKER[column])}
                />
                <span>{t(keys.column(column))}</span>
                <span className="audit-cap-trim rounded-full bg-board-high px-1.5 py-0.5 font-code text-[10.5px] font-semibold text-board-text-muted tabular-nums">
                  {count(groups[column].length)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <LayoutGroup id="audit-board-stages">
        <div
          data-stages-scroll
          className="audit-board-scroll min-w-0 snap-x snap-mandatory overflow-x-auto md:snap-none xl:min-h-0 xl:flex-1 xl:overflow-x-hidden"
        >
          <div
            ref={setLanesEl}
            data-stages-grid
            className="relative flex min-w-max items-stretch gap-2.5 p-2.5 xl:grid xl:h-[calc(100dvh-164px)] xl:max-h-full xl:min-h-[480px] xl:min-w-0 xl:grid-cols-6 xl:gap-2 xl:p-2"
          >
            {KANBAN_COLUMNS.map((column) => {
              const headingId = `stage-${column}`;
              const lane = groups[column];
              const laneExiting = exiting.filter((e) => e.column === column);
              const laneCount = count(lane.length);
              const isResolved = column === 'resolved';
              const hasActiveLaneAgent = lane.some((card) => (presence.get(card.case.id)?.length ?? 0) > 0);
              const hasPendingDecision = lane.some((card) => card.pendingReviewIds.length > 0);

              return (
                <section
                  key={column}
                  ref={(node) => {
                    laneRefs.current[column] = node;
                  }}
                  aria-labelledby={headingId}
                  data-column={column}
                  className={cn(
                    'flex h-[70dvh] w-[84vw] max-w-[270px] shrink-0 snap-start flex-col overflow-hidden rounded-xl border sm:w-[235px] xl:h-full xl:w-auto xl:max-w-none xl:min-w-0',
                    hasPendingDecision && !isResolved
                      ? 'border-changed/35 bg-board-high/35'
                      : isResolved
                        ? 'border-board-border/60 bg-board-high/20'
                        : 'border-board-border/75 bg-board-high/35',
                  )}
                >
                  <h3 className="z-[2] flex shrink-0 items-center justify-between gap-1.5 border-b border-board-border/75 bg-board/95 px-2.5 py-2 text-[11px] leading-none font-bold tracking-[0.04em] whitespace-nowrap uppercase">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'size-2 shrink-0 rounded-full ring-2 ring-board motion-reduce:animate-none',
                          COLUMN_MARKER[column],
                          hasActiveLaneAgent && !isResolved && 'audit-live-dot',
                        )}
                      />
                      <span
                        id={headingId}
                        className={cn(
                          'truncate',
                          hasPendingDecision && !isResolved
                            ? 'text-changed-on-board'
                            : isResolved
                              ? 'text-board-text-muted'
                              : 'text-board-text',
                        )}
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
                        'audit-cap-trim inline-flex min-w-[22px] shrink-0 items-center justify-center rounded-full px-1.5 py-0.5 font-code text-[10.5px] leading-none font-semibold tabular-nums',
                        hasPendingDecision && !isResolved
                          ? 'border border-changed/35 bg-changed-tint-board text-changed-on-board'
                          : lane.length > 0 && !isResolved
                            ? 'bg-board-raised text-board-text shadow-2xs ring-1 ring-board-border/80'
                            : 'bg-board-high text-board-text-muted',
                      )}
                      aria-label={t('audit.board.stage_count', { count: lane.length })}
                    >
                      {laneCount}
                    </motion.span>
                  </h3>

                  <ol
                    data-lane-scroll={column}
                    className={cn(
                      'audit-lane-scroll relative flex flex-1 flex-col overflow-y-auto px-2 pb-4',
                      isResolved ? 'gap-5 pt-6 opacity-95' : 'gap-6 pt-7',
                    )}
                  >
                    {lane.map((card) => {
                      const cardPresent = presence.get(card.case.id) ?? [];
                      const cardPresentAgents = cardPresent
                        .map((agentId) => agentById.get(agentId))
                        .filter((agent): agent is AgentCardLike => agent !== undefined);

                      return (
                        <BoardCard
                          key={card.case.id}
                          card={card}
                          present={cardPresent}
                          presentAgents={cardPresentAgents}
                          roster={roster}
                          change={changeInfo(card, tracks)}
                          now={now}
                          entering={enteringIds.has(card.case.id)}
                          moved={movedIds.has(card.case.id)}
                          movedNotice={movedNotices[card.case.id] ?? null}
                          spotlightAgentId={spotlightAgentId}
                          onSeen={onSeen}
                          onInspect={handleInspect}
                        />
                      );
                    })}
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
                        className="pointer-events-none list-none rounded-[10px] border border-board-border bg-board-raised px-2.5 py-2 text-board-text"
                      >
                        <span className="font-code text-[10.5px] text-board-text-muted">{item.reference}</span>
                        <p className="mt-0.5 text-[12.5px] leading-snug font-medium">
                          {t(keys.category(item.category))}
                        </p>
                      </motion.li>
                    ))}
                    {lane.length === 0 && laneExiting.length === 0 && (
                      <li
                        className={cn(
                          'flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-board-border/75 bg-board-raised/30 px-2.5 py-6 text-center text-[11.5px] text-board-text-muted',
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
              trails={trails}
              layoutVersion={layoutVersion}
              spotlightAgentId={spotlightAgentId}
            />
          </div>
        </div>
      </LayoutGroup>
    </div>
  );
}
