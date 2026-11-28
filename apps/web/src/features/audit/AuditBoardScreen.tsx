import './audit.css';
import { useEffect, useRef, useState } from 'react';
import { MotionConfig } from 'motion/react';
import type { CaseCard } from '@arbio/contracts';
import { useI18n } from '../../i18n';
import { cn } from '../../lib/cn';
import { ActivityFeed } from './components/ActivityFeed';
import { AgentStrip } from './components/AgentStrip';
import { DeparturesView } from './components/DeparturesView';
import { ReviewQueue } from './components/ReviewQueue';
import { StagesView } from './components/StagesView';
import { ErrorBlock, FeedStatusLine, LoadingBlock } from './components/StateViews';
import { useAuditBoard } from './hooks/use-audit-board';
import { useNow } from './hooks/use-now';
import { agentRoster, useAgentLabels, type AgentKey } from './lib/agents';
import {
  diffBoardSnapshots,
  summarizeBoard,
  type BoardSnapshotSummary,
} from './lib/board-announcements';
import { defaultBoardView, presenceByCase, type BoardView } from './lib/board-model';
import { hasLiveSlaClock } from './lib/handling-timer';
import { formatList, keys } from './lib/labels';

/**
 * /audit — Apple-grade Auditor Operations Workspace & Live Multi-Agent Pointer Board:
 * compact unified toolbar, sleek horizontal agent presence pills, six read-only stages moved by
 * persisted events, Figma/Apple-caliber animated collaborative cursors + focus rings (AC12),
 * server-computed SLA clocks, grouped inset side rail, and aria-live parity.
 */
export function AuditBoardScreen() {
  const { t, tDynamic, locale } = useI18n();
  const { name: agentName } = useAgentLabels();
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
    retry,
  } = useAuditBoard();
  const [chosenView, setChosenView] = useState<BoardView | null>(null);
  const [spotlightAgentId, setSpotlightAgentId] = useState<AgentKey | null>(null);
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
    cases,
    agents,
    presence,
    roster,
    tracks,
    now,
    spotlightAgentId,
    onSeen: handleSeen,
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex w-full min-w-0 flex-col gap-3.5">
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-board-live-region
          className="sr-only"
        >
          {announcement}
        </div>

        {/* Compact unified Apple workspace toolbar */}
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-[26px] leading-[1.15] font-semibold tracking-[-0.025em] text-text">
              {t('audit.board.title')}
            </h1>
            <p className="text-[13.5px] leading-snug text-text-muted">{t('audit.board.subtitle')}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {status === 'ready' && board && (
              <span className="audit-cap-trim inline-flex min-h-9 items-center rounded-full border border-border/75 bg-surface-raised px-3 font-code text-[12px] font-medium text-text-muted tabular-nums">
                {t('audit.board.stage_count', { count: cases.length })}
              </span>
            )}

            <FeedStatusLine status={feed.status} onReconnect={feed.reconnect} />

            {status === 'ready' && board && (
              <div
                role="group"
                aria-label={t('audit.board.view_label')}
                className="inline-flex items-center rounded-full border border-border/75 bg-segmented-track p-0.5"
              >
                {(['stages', 'departures'] as const).map((option) => {
                  const active = view === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setChosenView(option)}
                      className={cn(
                        'inline-flex min-h-11 cursor-pointer items-center justify-center rounded-full px-4 text-[13px] font-semibold tracking-[-0.01em] select-none',
                        'transition-[background-color,color,box-shadow,transform] duration-150 ease-standard',
                        'active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100',
                        active
                          ? 'bg-segmented-active text-text shadow-xs ring-1 ring-border/70'
                          : 'text-text-muted hover:text-text',
                      )}
                    >
                      {t(option === 'stages' ? 'audit.board.view_stages' : 'audit.board.view_departures')}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </header>

        {/* Sleek compact horizontal agent presence bar */}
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
          <div className="grid grid-cols-1 items-start gap-4 min-[1100px]:grid-cols-[minmax(0,1fr)_clamp(296px,22vw,360px)]">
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
                  className="border-b border-board-border bg-board-raised/70 px-4 py-2 text-[13px] text-board-text-muted"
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
              ) : view === 'stages' ? (
                <StagesView {...viewProps} />
              ) : (
                <DeparturesView {...viewProps} />
              )}
            </section>

            <aside className="flex min-w-0 flex-col gap-4">
              <ReviewQueue reviews={board.pendingReviews} caseRefs={caseRefs} />
              <ActivityFeed events={feed.items} caseRefs={caseRefs} />
            </aside>
          </div>
        )}
      </div>
    </MotionConfig>
  );
}
