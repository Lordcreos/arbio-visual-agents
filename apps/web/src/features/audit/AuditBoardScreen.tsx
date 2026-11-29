import './audit.css';
import { useEffect, useId, useRef, useState } from 'react';
import { MotionConfig } from 'motion/react';
import {
  Activity,
  Bot,
  Columns3,
  Inbox,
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
import { ActivityFeed } from './components/ActivityFeed';
import { AgentStrip } from './components/AgentStrip';
import { DeparturesView } from './components/DeparturesView';
import { ReviewQueue } from './components/ReviewQueue';
import { StagesView } from './components/StagesView';
import { ErrorBlock, FeedStatusLine, LoadingBlock } from './components/StateViews';
import { useAuditBoard } from './hooks/use-audit-board';
import { useNow } from './hooks/use-now';
import { agentRoster, useAgentLabels, type AgentKey } from './lib/agents';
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
import { defaultBoardView, presenceByCase, type BoardView } from './lib/board-model';
import { hasLiveSlaClock } from './lib/handling-timer';
import { formatList, keys } from './lib/labels';

const FILTER_LABEL_KEY: Readonly<Record<BoardFilter, AuditExtraKey>> = {
  all: 'toolbar.filter_all',
  needs_decision: 'toolbar.filter_needs_decision',
  escalated: 'toolbar.filter_escalated',
  urgent: 'toolbar.filter_urgent',
  changed: 'toolbar.filter_changed',
};

/**
 * /audit — V2 AI Operations CRM & Live Multi-Agent Pointer Board:
 * slim workspace bar, 4-card live Bento KPI strip, AI fleet orchestration dock,
 * six read-only stages with animated collaborative cursors & focus rings (AC12),
 * server-computed SLA clocks, warm-amber decision queue, live activity stream, and aria-live parity.
 */
export function AuditBoardScreen() {
  const { t, tDynamic, locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const { name: agentName } = useAgentLabels();
  const searchInputId = useId();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const {
    board,
    status,
    errorKey,
    refreshErrorKey,
    refreshing,
    feed,
    tracks,
    clockOffsetMs,
    acknowledge,
    refresh,
    retry,
  } = useAuditBoard();
  const [chosenView, setChosenView] = useState<BoardView | null>(null);
  const [spotlightAgentId, setSpotlightAgentId] = useState<AgentKey | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<BoardFilter>(BOARD_FILTER.ALL);
  const [announcement, setAnnouncement] = useState('');
  const prevSummaryRef = useRef<BoardSnapshotSummary | null>(null);

  const cases = board?.cases ?? [];
  const agents = board?.agents ?? [];
  const anyLiveTimer = cases.some((c) => hasLiveSlaClock(c));
  // Ticks every second only while a server SLA timer is live — otherwise each minute.
  const localNow = useNow(true, anyLiveTimer ? 1000 : 60_000);
  const now = localNow + clockOffsetMs;
  const view = chosenView ?? defaultBoardView(cases);
  const presence = presenceByCase(agents);
  const caseRefs = new Map(cases.map((c) => [c.case.id, c.case.reference]));
  const roster = agentRoster(board?.agents);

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
  const workingAgentsCount = agents.filter((a) => a.status === 'working').length;
  const pendingReviewsCount = (board?.pendingReviews ?? []).filter((r) => r.status === 'pending').length;
  const openEventsCount = feed.items.length;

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

  // Keyboard & screen-reader parity: politely announce card moves, entries, exits & agent focus.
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

  const viewProps = {
    cases: filteredCases,
    agents,
    presence,
    roster,
    tracks,
    now,
    events: feed.items,
    spotlightAgentId,
    filterSignature,
    onSeen: handleSeen,
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex w-full min-w-0 flex-col gap-4">
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-board-live-region
          className="sr-only"
        >
          {announcement}
        </div>

        {/* Slim workspace command bar */}
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-b border-border/75 pb-3.5">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-[24px] leading-[1.15] font-semibold tracking-[-0.025em] text-text">
              {t('audit.board.title')}
            </h1>
            <p className="text-[13px] leading-snug text-text-muted">{t('audit.board.subtitle')}</p>
            {status === 'ready' && board && (
              <Badge variant="default" className="audit-cap-trim font-code text-[11.5px] font-semibold tabular-nums">
                {t('audit.board.stage_count', { count: cases.length })}
              </Badge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <FeedStatusLine status={feed.status} onReconnect={feed.reconnect} />

            {status === 'ready' && board && (
              <div
                role="group"
                aria-label={t('audit.board.view_label')}
                className="inline-flex items-center rounded-xl border border-border/80 bg-segmented-track p-0.5"
              >
                {(['stages', 'departures'] as const).map((option) => {
                  const active = view === option;
                  const Icon = option === 'stages' ? Columns3 : Table2;
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setChosenView(option)}
                      className={cn(
                        'inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] px-3.5 text-[13px] font-semibold tracking-[-0.01em] select-none',
                        'transition-[background-color,color,box-shadow,transform] duration-150 ease-standard',
                        'active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100',
                        active
                          ? 'bg-segmented-active text-text shadow-xs ring-1 ring-border/80'
                          : 'text-text-muted hover:text-text',
                      )}
                    >
                      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        {t(option === 'stages' ? 'audit.board.view_stages' : 'audit.board.view_departures')}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </header>

        {/* Live 4-Card Bento KPI Strip (100% derived from live board + event stream) */}
        {status === 'ready' && board && (
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {/* KPI 1: Active cases */}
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

            {/* KPI 2: AI Agents active */}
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

            {/* KPI 3: Pending approvals */}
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

            {/* KPI 4: Open live events */}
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
                <span className="font-code text-[26px] leading-none font-semibold tracking-[-0.03em] text-text tabular-nums">
                  {fmtCount(openEventsCount)}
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
        )}

        {/* AI Fleet Orchestration Dock */}
        <AgentStrip
          agents={board?.agents ?? null}
          cases={cases}
          spotlightAgentId={spotlightAgentId}
          onSpotlightAgent={setSpotlightAgentId}
        />

        {status === 'loading' && <LoadingBlock label={t('audit.board.loading')} />}
        {status === 'error' && (
          <ErrorBlock
            title={t('audit.board.error_title')}
            message={tDynamic(errorKey ?? 'errors.unknown')}
            onRetry={retry}
          />
        )}

        {status === 'ready' && board && (
          <>
            {/* Live Search & Quick-Filter Toolbar */}
            <section
              aria-label={tx('toolbar.region_label')}
              className="flex flex-col gap-3 rounded-2xl border border-border bg-surface-raised p-3 shadow-raised"
            >
              <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
                <div className="relative flex min-w-0 flex-1 items-center lg:max-w-md">
                  <label htmlFor={searchInputId} className="sr-only">
                    {tx('toolbar.search_label')}
                  </label>
                  <Search
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3.5 size-4 text-text-subtle"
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
                      'min-h-11 w-full rounded-xl border border-border-strong/85 bg-surface-sunken/50 py-2 pl-10 text-base text-text placeholder:text-text-subtle sm:text-[13.5px]',
                      'transition-[border-color,background-color,box-shadow] duration-150 ease-standard hover:border-border-strong focus:border-focus focus:bg-surface-raised motion-reduce:transition-none',
                      searchQuery ? 'pr-11' : 'pr-14',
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
                      className="absolute right-0 inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-xl text-text-muted transition-colors duration-150 hover:text-text motion-reduce:transition-none"
                    >
                      <X className="size-4" aria-hidden="true" />
                    </button>
                  ) : (
                    <kbd
                      aria-hidden="true"
                      className="pointer-events-none absolute right-3 rounded-md border border-border/80 bg-surface-raised px-1.5 py-0.5 font-code text-[11px] font-medium text-text-subtle"
                    >
                      {tx('toolbar.shortcut_hint')}
                    </kbd>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 lg:justify-end">
                  <p
                    data-board-filter-count
                    className="font-code text-[12px] font-medium text-text-muted tabular-nums"
                  >
                    {tx('toolbar.showing_count', {
                      shown: fmtCount(filteredCases.length),
                      total: fmtCount(cases.length),
                    })}
                  </p>
                  {isFiltered && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={resetFilters}
                      className="min-h-11 px-3 text-[12.5px]"
                    >
                      <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>{tx('toolbar.reset_filters')}</span>
                    </Button>
                  )}
                </div>
              </div>

              <div
                role="group"
                aria-label={tx('toolbar.filters_label')}
                className="flex flex-wrap items-center gap-1.5"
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
                        'inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-3.5 py-1.5 text-[12.5px] font-semibold tracking-[-0.01em] whitespace-nowrap select-none',
                        'transition-[background-color,border-color,color,transform] duration-150 ease-standard active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100',
                        active
                          ? 'border-accent bg-accent text-on-accent shadow-2xs'
                          : 'border-border-strong/75 bg-surface-sunken/55 text-text-muted hover:border-border-strong hover:bg-surface-sunken hover:text-text',
                      )}
                    >
                      <span>{tx(FILTER_LABEL_KEY[filter])}</span>
                      <span
                        className={cn(
                          'audit-cap-trim inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 font-code text-[10.5px] leading-none font-semibold tabular-nums',
                          active ? 'bg-on-accent/18 text-on-accent' : 'bg-surface-raised text-text-muted',
                        )}
                      >
                        {fmtCount(count)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            <div className="grid min-w-0 grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
              <section
                aria-labelledby="audit-board-panel"
                className="min-w-0 overflow-hidden rounded-2xl border border-board-border bg-board text-board-text shadow-raised"
              >
                <h2 id="audit-board-panel" className="sr-only">
                  {t(view === 'stages' ? 'audit.board.view_stages' : 'audit.board.view_departures')}
                </h2>

                {(refreshing || refreshErrorKey) && (
                  <p
                    role="status"
                    className="border-b border-board-border bg-board-raised/75 px-4 py-2 text-[12.5px] font-medium text-board-text-muted"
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
                    <Button variant="secondary" size="sm" onClick={resetFilters} className="min-h-11 px-4">
                      <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>{tx('toolbar.reset_filters')}</span>
                    </Button>
                  </div>
                ) : view === 'stages' ? (
                  <StagesView {...viewProps} />
                ) : (
                  <DeparturesView {...viewProps} />
                )}
              </section>

              <aside className="flex min-w-0 flex-col gap-4 xl:sticky xl:top-20">
                <ReviewQueue reviews={board.pendingReviews} caseRefs={caseRefs} onApproved={refresh} />
                <ActivityFeed events={feed.items} caseRefs={caseRefs} />
              </aside>
            </div>
          </>
        )}
      </div>
    </MotionConfig>
  );
}
