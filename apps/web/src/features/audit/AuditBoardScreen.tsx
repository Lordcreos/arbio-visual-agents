import './audit.css';
import { useEffect, useId, useRef, useState } from 'react';
import { MotionConfig } from 'motion/react';
import {
  Activity,
  Bot,
  Columns3,
  Inbox,
  LayoutDashboard,
  RotateCcw,
  Search,
  ShieldAlert,
  Table2,
  X,
} from 'lucide-react';
import type { CaseCard } from '@arbio/contracts';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/card';
import { useI18n } from '../../i18n';
import { cn } from '../../lib/cn';
import { resolveIntlLocale } from '../../lib/format';
import { ACTIVITY_FEED_MAX_ROWS, ActivityFeed } from './components/ActivityFeed';
import { AgentStrip } from './components/AgentStrip';
import { CaseQuickModal } from './components/CaseQuickModal';
import { ClickHouseSlaCard } from './components/ClickHouseSlaCard';
import { DeparturesView } from './components/DeparturesView';
import { ReviewQueue } from './components/ReviewQueue';
import { StagesView } from './components/StagesView';
import { ErrorBlock, FeedStatusLine, LoadingBlock } from './components/StateViews';
import { useAuditBoard } from './hooks/use-audit-board';
import { useNow } from './hooks/use-now';
import { agentBorderStyle, agentFillStyle, agentRoster, useAgentLabels, type AgentKey } from './lib/agents';
import { useAuditExtrasI18n, type AuditExtraKey } from './lib/audit-extras-i18n';
import {
  diffBoardSnapshots,
  summarizeBoard,
  type BoardSnapshotSummary,
} from './lib/board-announcements';
import {
  BOARD_FILTER,
  BOARD_FILTER_ORDER,
  countByBoardFilter,
  filterBoardCases,
  pendingReviewCaseIdSet,
  type BoardFilter,
} from './lib/board-filters';
import { presenceByCase, type AgentCardLike } from './lib/board-model';
import { hasLiveSlaClock } from './lib/handling-timer';
import { cursorVerbKeyForAgent, formatCursorAction, formatList, keys } from './lib/labels';
import { changeInfo } from './lib/seen-store';

type AuditTab = 'stages' | 'operations' | 'departures';

const FILTER_LABEL_KEY: Readonly<Record<BoardFilter, AuditExtraKey>> = {
  all: 'toolbar.filter_all',
  needs_decision: 'toolbar.filter_needs_decision',
  escalated: 'toolbar.filter_escalated',
  urgent: 'toolbar.filter_urgent',
  changed: 'toolbar.filter_changed',
};

/**
 * /audit — Clean 3-tab Operations Console:
 * 1) Stages (default): Full-viewport 6-column live Kanban board with Figma-style multi-agent
 *    cursors, compact inline agent presence dock, minimalist Jira/Linear cards, and floating
 *    click-to-inspect ticket modal (zero clutter on the board canvas).
 * 2) Operations: Dedicated tab for the 4 Bento KPIs, full 7-agent fleet dock,
 *    "Needs your decision" 1-click approval queue, and live Activity timeline.
 * 3) Departures: Full-width SLA departures table.
 */
export function AuditBoardScreen() {
  const { t, tDynamic, locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const { name: agentName, code: agentCode } = useAgentLabels();
  const searchInputId = useId();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const {
    board,
    status,
    errorKey,
    refreshErrorKey,
    refreshing,
    feed,
    recentAgentActivity,
    tracks,
    clockOffsetMs,
    acknowledge,
    refresh,
    retry,
  } = useAuditBoard();
  const [activeTab, setActiveTab] = useState<AuditTab>('stages');
  const [spotlightAgentId, setSpotlightAgentId] = useState<AgentKey | null>(null);
  const [pinnedSpotlight, setPinnedSpotlight] = useState<AgentKey | null>(null);
  const [inspectedCaseId, setInspectedCaseId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<BoardFilter>(BOARD_FILTER.ALL);
  const [announcement, setAnnouncement] = useState('');
  const prevSummaryRef = useRef<BoardSnapshotSummary | null>(null);

  const cases = board?.cases ?? [];
  const agents = board?.agents ?? [];
  const anyLiveTimer = cases.some((c) => hasLiveSlaClock(c));
  const localNow = useNow(true, anyLiveTimer ? 1000 : 60_000);
  const now = localNow + clockOffsetMs;
  const presence = presenceByCase(agents);
  const caseRefs = new Map(cases.map((c) => [c.case.id, c.case.reference]));
  const roster = agentRoster(board?.agents);
  const agentById = new Map<AgentKey, AgentCardLike>(agents.map((a) => [a.agentId, a]));

  const effectiveSpotlight = spotlightAgentId ?? pinnedSpotlight;

  const filterContext = {
    pendingReviewCaseIds: pendingReviewCaseIdSet(board?.pendingReviews ?? []),
  };
  const filterCounts = countByBoardFilter(cases, filterContext);
  const filteredCases = filterBoardCases(cases, activeFilter, searchQuery, filterContext, (category) =>
    t(keys.category(category)),
  );
  const hasSearchQuery = searchQuery.trim().length > 0;
  const isFiltered = activeFilter !== BOARD_FILTER.ALL || hasSearchQuery;
  const filterSignature = `${activeFilter}|${searchQuery.trim().toLowerCase()}`;

  const resetFilters = () => {
    setSearchQuery('');
    setActiveFilter(BOARD_FILTER.ALL);
    searchInputRef.current?.focus();
  };

  const fmtCount = (n: number) => new Intl.NumberFormat(resolveIntlLocale(locale)).format(n);
  const recentActivityByAgent = new Map(recentAgentActivity.map((item) => [item.agentId, item]));
  const workingAgentsCount = roster.filter((agentId) => {
    const live = agentById.get(agentId);
    return live?.status === 'working' || recentActivityByAgent.has(agentId);
  }).length;
  const pendingReviewsCount = (board?.pendingReviews ?? []).filter((r) => r.status === 'pending').length;
  const totalEventsCount = feed.items.length;
  const displayedEventsCount = Math.min(totalEventsCount, ACTIVITY_FEED_MAX_ROWS);
  const activityCountLabel =
    totalEventsCount > ACTIVITY_FEED_MAX_ROWS
      ? tx('activity.count_partial', {
          shown: fmtCount(displayedEventsCount),
          total: fmtCount(totalEventsCount),
        })
      : fmtCount(totalEventsCount);

  // Global ⌘K / Ctrl+K shortcut focuses the board search input cleanly.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        const input = searchInputRef.current;
        if (!input) return;
        event.preventDefault();
        input.focus();
        input.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Screen-reader aria-live parity for card moves, entries, exits, and agent presence.
  useEffect(() => {
    if (status !== 'ready' || !board) return;
    const summary = summarizeBoard(board.cases, presenceByCase(board.agents));
    const prev = prevSummaryRef.current;
    prevSummaryRef.current = summary;
    if (!prev) return;

    const changes = diffBoardSnapshots(prev, summary);
    if (changes.length === 0) return;

    const phrases = changes.map((change) => {
      switch (change.kind) {
        case 'moved':
          return t('audit.announce.moved', { ref: change.reference, stage: t(keys.column(change.column)) });
        case 'entered':
          return t('audit.announce.entered', { ref: change.reference, stage: t(keys.column(change.column)) });
        case 'left':
          return t('audit.announce.left', { ref: change.reference });
        case 'presence':
          return t('audit.announce.presence', {
            agents: formatList(change.agents.map(agentName), locale),
            ref: change.reference,
          });
      }
    });
    setAnnouncement(phrases.join('. '));
  }, [board, status, locale, t, agentName]);

  const handleSeen = (card: CaseCard) => {
    void acknowledge(card).then((ok) => {
      if (ok) setAnnouncement(t('audit.announce.seen', { ref: card.case.reference }));
    });
  };

  const inspectedCard = inspectedCaseId
    ? (cases.find((c) => c.case.id === inspectedCaseId) ?? null)
    : null;
  const inspectedPresentAgents: AgentCardLike[] = inspectedCard
    ? (presence.get(inspectedCard.case.id) ?? [])
        .map((id) => agentById.get(id))
        .filter((a): a is AgentCardLike => a !== undefined)
    : [];

  const viewProps = {
    cases: filteredCases,
    agents,
    presence,
    roster,
    tracks,
    now,
    events: feed.items,
    recentAgentActivity,
    spotlightAgentId: effectiveSpotlight,
    filterSignature,
    onSeen: handleSeen,
    onInspect: (card: CaseCard) => setInspectedCaseId(card.case.id),
  };

  const showBoardToolbar = activeTab !== 'operations';
  const lockStagesViewport =
    activeTab === 'stages' && status === 'ready' && board !== null && filteredCases.length > 0;
  const dockGridClass =
    roster.length <= 4
      ? 'xl:grid-cols-4'
      : roster.length === 5
        ? 'xl:grid-cols-5'
        : roster.length === 6
          ? 'xl:grid-cols-6'
          : roster.length === 7
            ? 'xl:grid-cols-7'
            : 'xl:grid-cols-8';

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={cn(
          'flex w-full min-w-0 flex-col gap-2',
          lockStagesViewport && 'xl:h-[calc(100dvh-16px)] xl:overflow-hidden',
        )}
      >
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-board-live-region
          className="sr-only"
        >
          {announcement}
        </div>

        {/* Ultra-slim Single-Row Workspace Command Bar */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border/75 pb-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <h1 className="font-display text-[18px] leading-tight font-bold tracking-[-0.025em] text-text">
              {t('audit.board.title')}
            </h1>
            {status === 'ready' && board && (
              <Badge variant="default" className="audit-cap-trim font-code text-[11px] font-semibold tabular-nums">
                {t('audit.board.stage_count', { count: cases.length })}
              </Badge>
            )}
            <FeedStatusLine status={feed.status} onReconnect={feed.reconnect} />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* 3-Tab Dedicated Workspace Switcher: Stages (Full Board) | Operations (KPIs + Queue) | Departures */}
            <div
              role="group"
              aria-label={t('audit.board.view_label')}
              className="inline-flex items-center rounded-xl border border-border/80 bg-segmented-track p-0.5"
            >
              {(
                [
                  { id: 'stages', label: t('audit.board.view_stages'), Icon: Columns3, badge: 0 },
                  {
                    id: 'operations',
                    label: tx('view.operations'),
                    Icon: LayoutDashboard,
                    badge: pendingReviewsCount,
                  },
                  { id: 'departures', label: t('audit.board.view_departures'), Icon: Table2, badge: 0 },
                ] as const
              ).map(({ id, label, Icon, badge }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setActiveTab(id)}
                    className={cn(
                      'inline-flex min-h-8 cursor-pointer items-center justify-center gap-1.5 rounded-[9px] px-2.5 text-[12px] font-semibold tracking-[-0.01em] select-none',
                      'transition-[background-color,color,box-shadow,transform] duration-150 ease-standard active:scale-[0.98]',
                      active
                        ? 'bg-segmented-active text-text shadow-xs ring-1 ring-border/80'
                        : 'text-text-muted hover:text-text',
                    )}
                  >
                    <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{label}</span>
                    {badge > 0 && (
                      <span
                        className={cn(
                          'audit-cap-trim inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 font-code text-[10px] leading-none font-bold tabular-nums',
                          active
                            ? 'bg-changed text-on-signal'
                            : 'border border-changed/35 bg-changed-tint text-changed-text',
                        )}
                      >
                        {fmtCount(badge)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </header>

        {status === 'loading' && <LoadingBlock label={t('audit.board.loading')} />}
        {status === 'error' && (
          <ErrorBlock
            title={t('audit.board.error_title')}
            message={tDynamic(errorKey ?? 'errors.unknown')}
            onRetry={retry}
          />
        )}

        {/* Compact Single-Row Filter Bar (strictly 1 row at 1280px) */}
        {showBoardToolbar && status === 'ready' && board && (
          <section
            aria-label={tx('toolbar.region_label')}
            className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 rounded-xl border border-border/85 bg-surface-raised/90 px-2 py-1 xl:flex-nowrap"
          >
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 xl:flex-nowrap">
              <div className="relative flex w-full min-w-[155px] shrink-0 items-center sm:w-44 xl:w-48">
                <label htmlFor={searchInputId} className="sr-only">
                  {tx('toolbar.search_label')}
                </label>
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 size-3.5 text-text-subtle"
                />
                <input
                  ref={searchInputRef}
                  id={searchInputId}
                  type="search"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && searchQuery) {
                      event.preventDefault();
                      setSearchQuery('');
                    }
                  }}
                  placeholder={tx('toolbar.search_placeholder')}
                  autoComplete="off"
                  className={cn(
                    'h-7.5 w-full rounded-lg border border-border-strong/75 bg-surface-sunken/60 py-1 pl-8 text-[12px] text-text placeholder:text-text-subtle',
                    'transition-[border-color,background-color] duration-150 hover:border-border-strong focus:border-focus focus:bg-surface-raised',
                    searchQuery ? 'pr-7' : 'pr-9',
                  )}
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                    aria-label={tx('toolbar.clear_search')}
                    className="absolute right-0 inline-flex size-7.5 cursor-pointer items-center justify-center rounded-lg text-text-muted hover:text-text"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                ) : (
                  <kbd
                    aria-hidden="true"
                    className="pointer-events-none absolute right-1.5 rounded border border-border/80 bg-surface-raised px-1 py-0.5 font-code text-[9.5px] font-medium text-text-subtle"
                  >
                    {tx('toolbar.shortcut_hint')}
                  </kbd>
                )}
              </div>

              <div
                role="group"
                aria-label={tx('toolbar.filters_label')}
                className="flex flex-wrap items-center gap-1 xl:flex-nowrap"
              >
                {BOARD_FILTER_ORDER.map((filter) => {
                  const active = activeFilter === filter;
                  const count = filterCounts[filter];
                  return (
                    <button
                      key={filter}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setActiveFilter(filter)}
                      className={cn(
                        'inline-flex h-7.5 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[11px] font-medium whitespace-nowrap select-none',
                        'transition-[background-color,border-color,color] duration-150',
                        active
                          ? 'border-accent bg-accent text-on-accent'
                          : 'border-border/80 bg-surface-sunken/45 text-text-muted hover:border-border-strong hover:text-text',
                      )}
                    >
                      <span>{tx(FILTER_LABEL_KEY[filter])}</span>
                      <span
                        className={cn(
                          'audit-cap-trim font-code text-[10px] font-semibold tabular-nums',
                          active ? 'opacity-90' : 'text-text-subtle',
                        )}
                      >
                        {fmtCount(count)}
                      </span>
                    </button>
                  );
                })}
              </div>

              <span
                data-board-filter-count
                className="ml-auto hidden shrink-0 font-code text-[11px] font-medium whitespace-nowrap text-text-subtle tabular-nums lg:inline"
              >
                {tx('toolbar.showing_count', {
                  shown: fmtCount(filteredCases.length),
                  total: fmtCount(cases.length),
                })}
              </span>

              {isFiltered && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="inline-flex h-7.5 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11px] font-medium whitespace-nowrap text-text-muted hover:bg-surface-sunken hover:text-text"
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                  <span>{tx('toolbar.reset_filters')}</span>
                </button>
              )}
            </div>
          </section>
        )}

        {/* Sleek Live 7-Agent Status Dock directly visible above the Kanban in Stages view */}
        {activeTab === 'stages' && (
          <section
            aria-label={t('audit.board.agents_heading')}
            data-stages-agent-dock
            className="shrink-0 rounded-xl border border-border/85 bg-surface-raised/95 px-2 py-1.5"
          >
            <ul
              data-agent-count={roster.length}
              className={cn(
                'audit-strip-scroll flex gap-1.5 overflow-x-auto xl:grid xl:overflow-visible',
                dockGridClass,
              )}
            >
              {roster.map((agentId) => {
                const live = agentById.get(agentId);
                const dwell = recentActivityByAgent.get(agentId);
                const effectiveStatus = dwell ? 'working' : (live?.status ?? null);
                const effectiveCaseId = dwell?.caseId ?? live?.currentCaseId ?? null;
                const caseRef = effectiveCaseId ? (caseRefs.get(effectiveCaseId) ?? null) : null;
                const isWorking = effectiveStatus === 'working';
                const isAwaiting = effectiveStatus === 'awaiting_review';
                const isDone = effectiveStatus === 'done';
                const isWaiting = effectiveStatus === 'waiting';
                const isSpotlight = effectiveSpotlight === agentId;
                const statusText = effectiveStatus
                  ? t(keys.agentStatus(effectiveStatus))
                  : t('audit.agents.unknown');
                const actionSummary = formatCursorAction(
                  live?.currentAction,
                  tx(cursorVerbKeyForAgent(agentId)),
                );
                const tooltip = caseRef
                  ? `${agentName(agentId)} (${statusText}) · ${caseRef} — ${actionSummary}`
                  : `${agentName(agentId)} (${statusText})`;

                return (
                  <li key={agentId} className="min-w-[144px] shrink-0 list-none xl:min-w-0">
                    <button
                      type="button"
                      data-agent={agentId}
                      data-agent-status={effectiveStatus ?? 'unknown'}
                      data-spotlight={isSpotlight ? 'true' : undefined}
                      title={tooltip}
                      aria-label={tx('dock.spotlight_hint', { agent: agentName(agentId) })}
                      aria-pressed={pinnedSpotlight === agentId}
                      onMouseEnter={() => setSpotlightAgentId(agentId)}
                      onMouseLeave={() => setSpotlightAgentId(null)}
                      onFocus={() => setSpotlightAgentId(agentId)}
                      onBlur={() => setSpotlightAgentId(null)}
                      onClick={() =>
                        setPinnedSpotlight((curr) => (curr === agentId ? null : agentId))
                      }
                      style={isSpotlight || isWorking ? agentBorderStyle(agentId) : undefined}
                      className={cn(
                        'relative flex w-full cursor-pointer flex-col gap-0.5 overflow-hidden rounded-lg border px-2 py-1 text-left transition-all duration-150',
                        isSpotlight
                          ? 'bg-surface-sunken text-text ring-1 ring-focus'
                          : isWorking || isAwaiting
                            ? 'border-border-strong bg-surface-sunken/85 text-text shadow-2xs'
                            : isDone || isWaiting
                              ? 'border-border/80 bg-surface-sunken/45 text-text hover:border-border-strong'
                              : 'border-border/60 bg-surface-sunken/25 text-text-subtle hover:border-border hover:text-text-muted',
                      )}
                    >
                      <span className="flex min-w-0 items-center justify-between gap-1">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            aria-hidden="true"
                            style={agentFillStyle(agentId)}
                            className={cn(
                              'size-2 shrink-0 rounded-full motion-reduce:animate-none',
                              isWorking && 'audit-live-dot',
                            )}
                          />
                          <span className="font-code text-[10.5px] leading-none font-bold tracking-[0.02em] text-text">
                            {agentCode(agentId)}
                          </span>
                          <span className="sr-only">{agentName(agentId)}</span>
                        </span>
                        {caseRef && (
                          <span className="audit-cap-trim shrink-0 rounded bg-surface-raised px-1 py-0.5 font-code text-[9.5px] leading-none font-semibold text-accent-text tabular-nums ring-1 ring-border/70">
                            {caseRef}
                          </span>
                        )}
                      </span>

                      <span className="flex min-w-0 items-center gap-1 text-[10px] leading-tight">
                        <span
                          className={cn(
                            'truncate font-medium',
                            isWorking
                              ? 'text-success'
                              : isAwaiting
                                ? 'text-changed-text'
                                : isDone || isWaiting
                                  ? 'text-text-muted'
                                  : 'text-text-subtle',
                          )}
                        >
                          {statusText}
                        </span>
                      </span>

                      {isWorking && (
                        <span
                          aria-hidden="true"
                          style={agentFillStyle(agentId)}
                          className="pointer-events-none absolute right-1.5 bottom-0 left-1.5 h-[2px] rounded-full opacity-85"
                        />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* TAB 1 (DEFAULT) & TAB 3: Full-Width Stages Kanban OR Departures Table */}
        {status === 'ready' && board && activeTab !== 'operations' && (
          <section
            aria-labelledby="audit-board-panel"
            className={cn(
              'min-w-0 overflow-hidden rounded-2xl border border-board-border bg-board text-board-text shadow-raised',
              lockStagesViewport && 'xl:flex xl:min-h-0 xl:flex-1 xl:flex-col',
            )}
          >
            <h2 id="audit-board-panel" className="sr-only">
              {t(activeTab === 'stages' ? 'audit.board.view_stages' : 'audit.board.view_departures')}
            </h2>

            {(refreshing || refreshErrorKey) && (
              <p
                role="status"
                className="border-b border-board-border bg-board-raised/75 px-4 py-1.5 text-[12px] font-medium text-board-text-muted"
              >
                {refreshErrorKey
                  ? t('audit.board.stale', { message: tDynamic(refreshErrorKey) })
                  : t('audit.board.refreshing')}
              </p>
            )}

            {cases.length === 0 ? (
              <p className="px-6 py-12 text-center text-[14px] text-board-text-muted">
                {t('audit.board.empty')}
              </p>
            ) : filteredCases.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
                <span
                  aria-hidden="true"
                  className="flex size-11 items-center justify-center rounded-xl border border-board-border bg-board-raised text-board-text-muted"
                >
                  <Search className="size-5" />
                </span>
                <div className="flex max-w-sm flex-col gap-1">
                  <p className="text-[15px] font-semibold tracking-[-0.015em] text-board-text">
                    {tx('toolbar.empty_filtered_title')}
                  </p>
                  <p className="text-[13px] text-board-text-muted">
                    {tx('toolbar.empty_filtered_hint')}
                  </p>
                </div>
                <Button variant="secondary" size="sm" onClick={resetFilters} className="min-h-10 px-4">
                  <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{tx('toolbar.reset_filters')}</span>
                </Button>
              </div>
            ) : activeTab === 'stages' ? (
              <StagesView {...viewProps} />
            ) : (
              <DeparturesView {...viewProps} />
            )}
          </section>
        )}

        {/* TAB 2: Dedicated Operations Overview (4 Bento KPIs, Full 7-Agent Fleet, Approvals Queue, Activity Timeline) */}
        {status === 'ready' && board && activeTab === 'operations' && (
          <div className="flex min-w-0 flex-col gap-4">
            {/* 4-Card Live Bento KPI Strip */}
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
              <Card className="flex min-w-0 flex-col justify-between gap-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[12px] font-medium text-text-muted">
                    {t('audit.board.subtitle')}
                  </span>
                  <span
                    aria-hidden="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/75 bg-surface-sunken text-accent-text"
                  >
                    <Inbox className="size-4" />
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-code text-[26px] leading-none font-semibold tracking-[-0.03em] text-text tabular-nums">
                    {fmtCount(cases.length)}
                  </span>
                  <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-[11.5px] font-medium text-text-muted">
                    <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-accent" />
                    <span className="truncate">{t('audit.board.view_stages')}</span>
                  </span>
                </div>
              </Card>

              <Card className="flex min-w-0 flex-col justify-between gap-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[12px] font-medium text-text-muted">
                    {t('audit.board.agents_heading')}
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'flex size-8 shrink-0 items-center justify-center rounded-lg border',
                      workingAgentsCount > 0
                        ? 'border-success/25 bg-success-tint text-success'
                        : 'border-border/75 bg-surface-sunken text-text-muted',
                    )}
                  >
                    <Bot className="size-4" />
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-code text-[26px] leading-none font-semibold tracking-[-0.03em] text-text tabular-nums">
                    {fmtCount(workingAgentsCount)}
                    <span className="ml-0.5 text-[15px] font-medium text-text-subtle">
                      /{fmtCount(roster.length)}
                    </span>
                  </span>
                  <Badge
                    variant={workingAgentsCount > 0 ? 'success' : 'default'}
                    className="audit-cap-trim max-w-full truncate text-[11px]"
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'size-1.5 shrink-0 rounded-full',
                        workingAgentsCount > 0 ? 'audit-live-dot bg-success' : 'bg-text-subtle',
                      )}
                    />
                    <span className="truncate">
                      {t(workingAgentsCount > 0 ? 'agents.status.working' : 'agents.status.idle')}
                    </span>
                  </Badge>
                </div>
              </Card>

              <Card
                className={cn(
                  'relative flex min-w-0 flex-col justify-between gap-3 overflow-hidden p-4',
                  pendingReviewsCount > 0 && 'border-changed/40',
                )}
              >
                {pendingReviewsCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 right-0 left-0 h-[2px] bg-changed"
                  />
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[12px] font-medium text-text-muted">
                    {t('audit.reviews.heading')}
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'flex size-8 shrink-0 items-center justify-center rounded-lg border',
                      pendingReviewsCount > 0
                        ? 'border-changed/30 bg-changed-tint text-changed-text'
                        : 'border-border/75 bg-surface-sunken text-text-muted',
                    )}
                  >
                    <ShieldAlert className="size-4" />
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span
                    className={cn(
                      'font-code text-[26px] leading-none font-semibold tracking-[-0.03em] tabular-nums',
                      pendingReviewsCount > 0 ? 'text-changed-text' : 'text-text',
                    )}
                  >
                    {fmtCount(pendingReviewsCount)}
                  </span>
                  <Badge
                    variant={pendingReviewsCount > 0 ? 'changed' : 'default'}
                    className="audit-cap-trim max-w-full truncate text-[11px]"
                  >
                    <span className="truncate">
                      {t(pendingReviewsCount > 0 ? 'audit.approval_status.pending' : 'audit.event_status.ok')}
                    </span>
                  </Badge>
                </div>
              </Card>

              <Card className="flex min-w-0 flex-col justify-between gap-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[12px] font-medium text-text-muted">
                    {t('audit.feed.heading')}
                  </span>
                  <span
                    aria-hidden="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/75 bg-surface-sunken text-text-muted"
                  >
                    <Activity className="size-4" />
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span
                    data-activity-kpi-count
                    className="font-code text-[24px] leading-none font-semibold tracking-[-0.03em] text-text tabular-nums"
                  >
                    {activityCountLabel}
                  </span>
                  <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-[11.5px] font-medium text-text-muted">
                    <span
                      aria-hidden="true"
                      className={cn(
                        'size-1.5 shrink-0 rounded-full',
                        feed.status === 'live' ? 'audit-live-dot bg-success' : 'bg-border-strong',
                      )}
                    />
                    <span className="truncate">{t('audit.timeline.heading')}</span>
                  </span>
                </div>
              </Card>
            </div>

            {/* Full 7-Agent Fleet Orchestration Dock */}
            <AgentStrip
              agents={board.agents}
              cases={cases}
              spotlightAgentId={effectiveSpotlight}
              onSpotlightAgent={setSpotlightAgentId}
            />

            {/* Real-Time Triage SLA & Agent Observability (ClickHouse Side Challenge) */}
            <ClickHouseSlaCard />

            {/* Spacious 2-Column Approvals Queue + Activity Feed */}
            <div className="grid min-w-0 grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
              <ReviewQueue reviews={board.pendingReviews} caseRefs={caseRefs} onApproved={refresh} />
              <ActivityFeed events={feed.items} caseRefs={caseRefs} />
            </div>
          </div>
        )}

        {/* Jira/Linear-Style Floating Ticket Quick-Inspect Modal */}
        <CaseQuickModal
          card={inspectedCard}
          presentAgents={inspectedPresentAgents}
          pendingReviews={board?.pendingReviews ?? []}
          boardEvents={feed.items}
          change={inspectedCard ? changeInfo(inspectedCard, tracks) : null}
          now={now}
          onClose={() => setInspectedCaseId(null)}
          onSeen={handleSeen}
          onApproved={refresh}
        />
      </div>
    </MotionConfig>
  );
}
