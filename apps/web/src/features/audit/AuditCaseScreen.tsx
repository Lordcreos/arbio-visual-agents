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
  success: 'border-success bg-success-tint text-text',
  info: 'border-border-strong bg-surface-raised text-text',
  // A conflict means the proposal changed since you looked: the one legitimate use of the change hue.
  conflict: 'border-changed bg-changed-tint text-changed-text',
  error: 'border-blocked bg-surface-raised text-text',
};

function BackLink() {
  const { t } = useI18n();
  return (
    <Link
      to="/audit"
      className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border-strong bg-surface-raised px-3.5 font-board text-[15px] font-bold tracking-[0.06em] text-text uppercase transition-colors duration-[180ms] hover:bg-surface-sunken motion-reduce:transition-none"
    >
      <span aria-hidden="true" className="font-ui text-base leading-none">
        ←
      </span>
      {t('audit.case.back_to_board')}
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
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-board text-[30px] font-bold tracking-[0.03em] text-text uppercase">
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
      <div className="flex flex-col gap-5">
        {/* Architectural top command bar: back link, large mono ref, amber SLA pill, status chip, Take control */}
        <header className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-raised px-4 py-3 shadow-raised">
            <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
              <BackLink />
              <span aria-hidden="true" className="hidden h-5 w-px bg-border sm:inline-block" />
              <p className="font-code text-[18px] leading-none font-semibold tracking-[-0.01em] text-text sm:text-[20px]">
                {c.reference}
              </p>
              {slaPillLabel && (
                <span
                  className={cn(
                    'inline-flex items-center rounded-sm px-2.5 py-1 font-code text-[12px] leading-none font-semibold tabular-nums',
                    overdue ? 'bg-blocked text-on-blocked' : 'bg-signal text-on-signal',
                  )}
                >
                  {slaPillLabel}
                </span>
              )}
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
                className="uppercase"
              >
                {t(keys.op(c.operationalStatus))}
              </Chip>
            </div>
            {takeControl && <div className="shrink-0">{takeControl}</div>}
          </div>

          {/* Case headline + structured metadata & SLA telemetry card */}
          <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-5 shadow-raised">
            <h1 className="font-board text-[30px] leading-[1.05] font-bold text-text md:text-[38px]">
              {t(keys.category(c.category))}
            </h1>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-t border-border pt-3 text-sm sm:grid-cols-4">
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
                  <dt className="text-xs font-bold tracking-[0.06em] text-text-muted uppercase">{t(label)}</dt>
                  <dd className={cn('mt-0.5 truncate', mono ? 'font-code text-[13px] font-semibold text-text' : 'font-bold text-text')}>
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-col gap-2 rounded-md border border-border/80 bg-surface-sunken/55 px-4 py-3">
              <p className="text-xs font-bold tracking-[0.06em] text-text-muted uppercase">{t('audit.triage.label')}</p>
              <TriageInfo card={card} now={now} surface="paper" detailed />
              <HandlingTimer card={card} now={now} surface="paper" detailed />
            </div>
          </div>
        </header>

        {actions.notice && (
          <div
            role={actions.notice.tone === 'error' || actions.notice.tone === 'conflict' ? 'alert' : 'status'}
            data-notice={actions.notice.tone}
            className={cn('rounded-md border-l-4 px-4 py-3 text-base shadow-raised', NOTICE_CLASS[actions.notice.tone])}
          >
            <p className="font-bold">{actions.notice.text}</p>
            {actions.notice.detail && <p className="mt-0.5 font-code text-sm">{actions.notice.detail}</p>}
          </div>
        )}

        {human && (
          <ControlBanner pending={actions.pending} onRelease={actions.release} onSend={actions.sendMessage} />
        )}

        <div className="grid grid-cols-1 items-start gap-5 min-[1100px]:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-5">
            {pendingReviews.length === 0 ? (
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-raised p-5 shadow-raised">
                <p className="text-base text-text-muted">{t('audit.case.no_pending')}</p>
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
              <section aria-labelledby="past-reviews" className="flex flex-col gap-3">
                <h2
                  id="past-reviews"
                  className="font-board text-[17px] font-bold tracking-[0.08em] text-text-muted uppercase"
                >
                  {t('audit.case.past_reviews')}
                </h2>
                {pastReviews.map((review) => (
                  <ProposalPass key={`${review.id}:${review.proposalVersion}`} review={review} />
                ))}
              </section>
            )}
          </div>
          <aside className="flex min-w-0 flex-col gap-5">
            <TwoTracks card={card} events={data.events} />
            <TaskList card={card} />
            <Timeline events={data.events} />
          </aside>
        </div>
      </div>
    </MotionConfig>
  );
}
