import './audit.css';
import { Link } from 'react-router';
import { MotionConfig } from 'motion/react';
import { Chip } from '../../components/ui/Chip';
import { useI18n } from '../../i18n';
import { cn } from '../../lib/cn';
import { formatDateTime, formatTime } from '../../lib/format';
import { TakeControlButton, ControlBanner, EscalatePanel } from './components/case/ControlPanels';
import { TaskList, Timeline, Transcript, TwoTracks } from './components/case/CaseRecords';
import { DecisionPanel, ProposalPass } from './components/case/ProposalPanel';
import { ErrorBlock, LoadingBlock } from './components/StateViews';
import { HandlingTimer, TriageInfo } from './components/TriageInfo';
import { useAuditCase } from './hooks/use-audit-case';
import { useCaseActions, type Notice } from './hooks/use-case-actions';
import { useNow } from './hooks/use-now';
import { isOverdue, slaDueAt } from './lib/board-model';
import { formatCountdownMmSs, hasLiveSlaClock, readHandlingWindow } from './lib/handling-timer';
import { keys } from './lib/labels';

const NOTICE_CLASS: Readonly<Record<Notice['tone'], string>> = {
  success: 'border-success/35 bg-success-tint text-text',
  info: 'border-border bg-surface-raised text-text',
  // A conflict means the proposal changed since you looked: the one legitimate use of the change hue.
  conflict: 'border-changed/40 bg-changed-tint text-changed-text',
  error: 'border-blocked/45 bg-surface-raised text-text',
};

function BackLink() {
  const { t } = useI18n();
  return (
    <Link
      to="/audit"
      className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium tracking-[-0.01em] text-text-muted transition-colors duration-150 ease-standard hover:bg-surface-sunken hover:text-text motion-reduce:transition-none"
    >
      <svg
        viewBox="0 0 16 16"
        width="14"
        height="14"
        aria-hidden="true"
        className="shrink-0"
      >
        <path
          d="M10.28 3.22a.75.75 0 0 1 0 1.06L6.56 8l3.72 3.72a.75.75 0 1 1-1.06 1.06l-4.25-4.25a.75.75 0 0 1 0-1.06l4.25-4.25a.75.75 0 0 1 1.06 0Z"
          fill="currentColor"
        />
      </svg>
      <span>{t('audit.case.back_to_board')}</span>
    </Link>
  );
}

/** /audit/case/:id — case detail and auditor decision review (WP-P5). */
export function AuditCaseScreen({ caseId }: { readonly caseId: string }) {
  const { t, tDynamic, locale } = useI18n();
  const { data, status, errorKey, reload } = useAuditCase(caseId);
  const actions = useCaseActions(data, reload);
  const hasLiveTimer = Boolean(data && hasLiveSlaClock(data.card));
  const now = useNow(hasLiveTimer, 1000);

  if (status !== 'ready' || !data) {
    return (
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.025em] text-text">
            {t('audit.case.title', { id: caseId })}
          </h1>
          <BackLink />
        </div>
        {status === 'error' ? (
          <ErrorBlock
            title={t('audit.case.error_title')}
            message={tDynamic(errorKey ?? 'errors.unknown')}
            onRetry={reload}
          />
        ) : (
          <LoadingBlock label={t('audit.case.loading')} />
        )}
      </div>
    );
  }

  const { card } = data;
  const c = card.case;
  const pendingReviews = data.reviews
    .filter((r) => r.status === 'pending')
    .sort((a, b) => b.proposalVersion - a.proposalVersion);
  const pastReviews = data.reviews.filter((r) => r.status !== 'pending');
  const human = c.controlMode === 'human';
  const takeControl = human ? null : (
    <TakeControlButton pending={actions.pending} onTake={() => void actions.takeover()} />
  );
  const due = slaDueAt(card);
  const handlingWindow = readHandlingWindow(card);
  const overdue = isOverdue(card, now);
  const resolved = card.column === 'resolved';
  const slaPillLabel =
    !resolved && handlingWindow
      ? overdue
        ? t('audit.board.overdue')
        : formatCountdownMmSs(Math.max(0, handlingWindow.deadlineMs - now))
      : !resolved && due
        ? t('audit.board.due', { time: formatTime(due, locale) })
        : null;

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex flex-col gap-6">
        {/* macOS-style inspector top bar + Apple elevated case summary card */}
        <header className="flex flex-col gap-4">
          <div className="apple-glass flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/90 px-3.5 py-2.5 shadow-raised">
            <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-2.5">
              <BackLink />
              <span aria-hidden="true" className="hidden h-5 w-px bg-border sm:inline-block" />
              <p className="inline-flex items-center rounded-full border border-border/80 bg-surface-sunken px-3 py-1 font-code text-[13.5px] leading-none font-medium text-text tabular-nums">
                {c.reference}
              </p>
              <Chip
                tone={
                  c.operationalStatus === 'resolved'
                    ? 'success'
                    : c.operationalStatus === 'awaiting_review'
                      ? 'changed'
                      : c.operationalStatus.startsWith('waiting')
                        ? 'waiting'
                        : 'neutral'
                }
              >
                {t(keys.op(c.operationalStatus))}
              </Chip>
              {slaPillLabel && (
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-code text-xs leading-none font-medium tabular-nums',
                    overdue ? 'bg-blocked text-on-blocked' : 'bg-signal text-on-signal',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'size-1.5 rounded-full',
                      overdue ? 'bg-on-blocked' : 'audit-live-dot bg-on-signal',
                    )}
                  />
                  {slaPillLabel}
                </span>
              )}
            </div>
            {takeControl && <div className="shrink-0">{takeControl}</div>}
          </div>

          {/* Elevated case summary card */}
          <div className="flex flex-col gap-5 rounded-2xl border border-border/90 bg-surface-raised p-6 shadow-raised">
            <h1 className="text-[28px] leading-[1.12] font-semibold tracking-[-0.025em] text-text md:text-[34px]">
              {t(keys.category(c.category))}
            </h1>

            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-xl bg-surface-sunken/70 p-4 text-sm sm:grid-cols-4">
              {(
                [
                  ['audit.case.guest_label', card.guestName, false],
                  ['audit.case.unit_label', card.unitName, false],
                  ['audit.case.priority_label', t(keys.priority(c.priority)), false],
                  ['audit.case.status_label', t(keys.op(c.operationalStatus)), false],
                  ['audit.case.commercial_label', t(keys.com(c.commercialStatus)), false],
                  ['audit.case.version_label', t('audit.case.version', { version: c.version }), true],
                  ['audit.case.created_label', formatDateTime(c.createdAt, locale), true],
                  ['audit.case.case_type_label', c.caseType ?? '—', true],
                ] as const
              ).map(([label, value, mono]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-xs font-medium text-text-muted">{t(label)}</dt>
                  <dd
                    className={cn(
                      'mt-0.5 truncate text-text',
                      mono
                        ? 'font-code text-[13.5px] font-medium tabular-nums'
                        : 'text-[15px] font-semibold tracking-[-0.01em]',
                    )}
                  >
                    {value}
                  </dd>
                </div>
              ))}
            </dl>

            <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-surface-sunken/45 px-4 py-3.5 sm:flex-row sm:items-start sm:gap-6">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <p className="text-xs font-semibold text-text-muted">{t('audit.triage.label')}</p>
                <TriageInfo card={card} now={now} surface="paper" detailed />
              </div>
              <div className="min-w-0 border-t border-border/70 pt-3 empty:hidden sm:w-64 sm:shrink-0 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-6">
                <HandlingTimer card={card} now={now} surface="paper" detailed />
              </div>
            </div>
          </div>
        </header>

        {actions.notice && (
          <div
            role={actions.notice.tone === 'error' || actions.notice.tone === 'conflict' ? 'alert' : 'status'}
            data-notice={actions.notice.tone}
            className={cn(
              'rounded-2xl border px-5 py-3.5 text-[15px] shadow-raised',
              NOTICE_CLASS[actions.notice.tone],
            )}
          >
            <p className="font-semibold tracking-[-0.01em]">{actions.notice.text}</p>
            {actions.notice.detail && (
              <p className="mt-1 font-code text-[13px] opacity-90">{actions.notice.detail}</p>
            )}
          </div>
        )}

        {human && (
          <ControlBanner pending={actions.pending} onRelease={actions.release} onSend={actions.sendMessage} />
        )}

        <div className="grid grid-cols-1 items-start gap-6 min-[1100px]:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-6">
            {pendingReviews.length === 0 ? (
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/90 bg-surface-raised px-6 py-5 shadow-raised">
                <p className="text-[15px] text-text-muted">{t('audit.case.no_pending')}</p>
              </section>
            ) : (
              pendingReviews.map((review) => (
                <div key={`${review.id}:${review.proposalVersion}`} className="flex flex-col gap-5">
                  <ProposalPass review={review} />
                  <DecisionPanel
                    review={review}
                    busy={actions.pending !== null}
                    onDecide={(decision, reason) => actions.decide(review, decision, reason)}
                    takeControl={takeControl}
                  />
                </div>
              ))
            )}
            <EscalatePanel pending={actions.pending} onEscalate={actions.escalate} />
            <Transcript messages={data.messages} />
            {pastReviews.length > 0 && (
              <section aria-labelledby="past-reviews" className="flex flex-col gap-3.5">
                <h2
                  id="past-reviews"
                  className="px-1 text-[15px] font-semibold tracking-[-0.015em] text-text-muted"
                >
                  {t('audit.case.past_reviews')}
                </h2>
                {pastReviews.map((review) => (
                  <ProposalPass key={`${review.id}:${review.proposalVersion}`} review={review} />
                ))}
              </section>
            )}
          </div>
          <aside className="flex min-w-0 flex-col gap-6">
            <TwoTracks card={card} events={data.events} />
            <TaskList card={card} />
            <Timeline events={data.events} />
          </aside>
        </div>
      </div>
    </MotionConfig>
  );
}
