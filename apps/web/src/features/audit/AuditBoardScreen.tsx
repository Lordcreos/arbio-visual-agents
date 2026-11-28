import './audit.css';
import { useState } from 'react';
import { MotionConfig } from 'motion/react';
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
import { agentRoster } from './lib/agents';
import { defaultBoardView, presenceByCase, type BoardView } from './lib/board-model';

/**
 * /audit — the night-blue departures board (WP-P4): four agents, six read-only stages moved by
 * persisted events, an SLA-ordered Departures table, the review queue and the activity log.
 */
export function AuditBoardScreen() {
  const { t, tDynamic } = useI18n();
  const { board, status, errorKey, refreshErrorKey, refreshing, feed, seen, acknowledge, retry } =
    useAuditBoard();
  const [chosenView, setChosenView] = useState<BoardView | null>(null);
  const cases = board?.cases ?? [];
  const anyTriagePending = cases.some((c) => c.triage === null && c.column !== 'resolved');
  // Ticks every second only while a triage is running (latency counter) — otherwise each minute.
  const now = useNow(true, anyTriagePending ? 1000 : 60_000);
  const view = chosenView ?? defaultBoardView(cases);
  const presence = presenceByCase(board?.agents ?? []);
  const caseRefs = new Map(cases.map((c) => [c.case.id, c.case.reference]));
  const roster = agentRoster(board?.agents);
  const viewProps = { cases, presence, roster, seen, now, onSeen: acknowledge };

  return (
    <MotionConfig reducedMotion="user">
      {/* Full-bleed inside the shell's centred main column (DESIGN.md › Auditor board: full width). */}
      <div className="relative left-1/2 flex w-[max(100%,min(1840px,calc(100vw-48px)))] -translate-x-1/2 flex-col gap-4">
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
