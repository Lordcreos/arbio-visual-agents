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
import { agentRoster, useAgentLabels } from './lib/agents';
import {
  diffBoardSnapshots,
  summarizeBoard,
  type BoardSnapshotSummary,
} from './lib/board-announcements';
import { defaultBoardView, presenceByCase, type BoardView } from './lib/board-model';
import { hasLiveSlaClock } from './lib/handling-timer';
import { formatList, keys } from './lib/labels';

/**
 * /audit — the night-blue departures board (WP-P4 / WP-P6 / contracts v2): dynamic agent roster
 * from AGENT_REGISTRY, six read-only stages moved by persisted events, riding presence tabs +
 * focus rings (AC12), server-computed SLA clocks, review queue, activity log and aria-live parity.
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

  const viewProps = { cases, agents, presence, roster, tracks, now, onSeen: handleSeen };

  return (
    <MotionConfig reducedMotion="user">
      {/* Full-bleed inside the shell's centred main column (DESIGN.md › Auditor board: full width). */}
      <div className="relative left-1/2 flex w-[max(100%,min(1840px,calc(100vw-48px)))] -translate-x-1/2 flex-col gap-4">
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-board-live-region
          className="sr-only"
        >
          {announcement}
        </div>

        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-board text-[24px] leading-none font-bold tracking-[0.06em] text-text uppercase md:text-[28px]">
              {t('audit.board.title')}
            </h1>
            <p className="mt-1 text-sm text-text-muted">{t('audit.board.subtitle')}</p>
          </div>
          <FeedStatusLine status={feed.status} onReconnect={feed.reconnect} />
        </header>

        <AgentStrip agents={board?.agents ?? null} cases={cases} />

        {status === 'loading' && <LoadingBlock label={t('audit.board.loading')} />}
        {status === 'error' && (
          <ErrorBlock
            title={t('audit.board.error_title')}
            message={tDynamic(errorKey ?? 'errors.unknown')}
            onRetry={retry}
          />
        )}

        {status === 'ready' && board && (
          <div className="grid grid-cols-1 gap-4 min-[1100px]:grid-cols-[minmax(0,1fr)_clamp(296px,22vw,360px)]">
            <section
              aria-labelledby="audit-board-panel"
              className="min-w-0 overflow-hidden rounded-lg bg-board text-board-text shadow-raised"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-board-border px-4 py-3">
                <h2
                  id="audit-board-panel"
                  className="font-board text-[18px] font-semibold tracking-[0.1em] text-board-text-muted uppercase"
                >
                  {t(view === 'stages' ? 'audit.board.view_stages' : 'audit.board.view_departures')}
                </h2>
                <div
                  role="group"
                  aria-label={t('audit.board.view_label')}
                  className="inline-flex rounded-md bg-board-high p-[3px]"
                >
                  {(['stages', 'departures'] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={view === option}
                      onClick={() => setChosenView(option)}
                      className={cn(
                        'min-h-11 rounded-sm px-4 text-sm font-bold transition-colors duration-[180ms] motion-reduce:transition-none',
                        view === option ? 'bg-board-text text-board' : 'text-board-text hover:bg-board-raised',
                      )}
                    >
                      {t(option === 'stages' ? 'audit.board.view_stages' : 'audit.board.view_departures')}
                    </button>
                  ))}
                </div>
              </div>
              {(refreshing || refreshErrorKey) && (
                <p role="status" className="border-b border-board-border px-4 py-2 text-sm text-board-text-muted">
                  {refreshErrorKey
                    ? t('audit.board.stale', { message: tDynamic(refreshErrorKey) })
                    : t('audit.board.refreshing')}
                </p>
              )}
              {cases.length === 0 ? (
                <p className="px-4 py-10 text-board-text-muted">{t('audit.board.empty')}</p>
              ) : view === 'stages' ? (
                <StagesView {...viewProps} />
              ) : (
                <DeparturesView {...viewProps} />
              )}
            </section>

            <aside className="flex min-w-0 flex-col gap-6">
              <ReviewQueue reviews={board.pendingReviews} caseRefs={caseRefs} />
              <ActivityFeed events={feed.items} caseRefs={caseRefs} />
            </aside>
          </div>
        )}
      </div>
    </MotionConfig>
  );
}
