import { AlertTriangle, Zap } from 'lucide-react';
import {
  FIRST_REPLY_DEADLINE_MS,
  HANDLING_DEADLINE_MS,
  TRIAGE_DECISION_BUDGET_MS,
  type CaseCard,
} from '@arbio/contracts';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatCountdownMmSs, readHandlingWindow } from '../lib/handling-timer';
import { formatPercent, formatSeconds, keys } from '../lib/labels';

export interface TriageInfoProps {
  readonly card: Pick<CaseCard, 'case' | 'triage' | 'sla' | 'column'>;
  readonly now: number;
  /** `board` = inside the operations board well; `paper` = on raised surfaces (case detail). */
  readonly surface: 'board' | 'paper';
  readonly detailed?: boolean;
}

/**
 * Triage fast path (AC29, PRD §27): decision, who decided, latency against the 20 s decision
 * budget (`TRIAGE_DECISION_BUDGET_MS`), and a failsafe notice that is never hidden. While no
 * decision exists, counts down live toward 20 s with a GPU-composited scaleX track.
 */
export function TriageInfo({ card, now, surface, detailed = false }: TriageInfoProps) {
  const { t, locale } = useI18n();
  const budget = formatSeconds(TRIAGE_DECISION_BUDGET_MS, locale);
  const muted = surface === 'board' ? 'text-board-text-muted' : 'text-text-muted';
  const labelInk = surface === 'board' ? 'text-board-text' : 'text-text';
  const alertInk = surface === 'board' ? 'text-changed-on-board' : 'text-changed-text';
  const data = surface === 'board' ? 'text-signal' : 'text-text';
  const trackBg = surface === 'board' ? 'bg-board-high' : 'bg-surface-sunken';
  const triage = card.triage;

  if (!triage) {
    const startedMs = Date.parse(card.sla.startedAt);
    const triageDueMs = Date.parse(card.sla.triageDueAt);
    const firstReplyDueMs = Date.parse(card.sla.firstReplyDueAt);
    const elapsedMs = Math.max(0, now - startedMs);
    const remainingMs = Math.max(0, triageDueMs - now);
    const overBudget = now > triageDueMs;
    const overFirstReply = now > firstReplyDueMs;
    const progress = Math.min(1, elapsedMs / TRIAGE_DECISION_BUDGET_MS);
    const fillClass = overBudget
      ? surface === 'board'
        ? 'bg-changed-on-board'
        : 'bg-blocked'
      : surface === 'board'
        ? 'bg-signal'
        : 'bg-accent';

    return (
      <div className={cn('flex flex-col gap-1 text-[11px] leading-snug', muted)} data-triage="pending">
        <p className="flex flex-wrap items-baseline gap-x-1.5">
          <span className={cn('inline-flex items-center gap-1 font-semibold', labelInk)}>
            <Zap className="size-2.5 shrink-0 text-signal" aria-hidden="true" />
            <span>{t('audit.triage.pending')}</span>
          </span>
          <span className={cn('font-code font-semibold tabular-nums', data)}>
            {t('audit.triage.elapsed', {
              elapsed: formatSeconds(Math.min(elapsedMs, 10 * FIRST_REPLY_DEADLINE_MS), locale),
              deadline: budget,
            })}
          </span>
          {!overBudget && (
            <span className="font-code text-[10.5px] tabular-nums" data-triage-remaining>
              · {t('audit.triage.remaining', { remaining: formatSeconds(remainingMs, locale) })}
            </span>
          )}
          {overFirstReply ? (
            <span className={cn('font-semibold', alertInk)}>{t('audit.triage.over_deadline')}</span>
          ) : overBudget ? (
            <span className={cn('font-semibold', alertInk)}>{t('audit.triage.over_budget')}</span>
          ) : null}
        </p>
        <div
          aria-hidden="true"
          className={cn('h-[4px] w-full overflow-hidden rounded-full', trackBg)}
        >
          <span
            data-triage-progress
            className={cn(
              'block h-full w-full origin-left rounded-full transition-transform duration-150 ease-linear motion-reduce:transition-none',
              fillClass,
            )}
            style={{ transform: `scaleX(${progress.toFixed(4)})` }}
          />
        </div>
      </div>
    );
  }

  const failsafe = triage.decidedBy === 'timeout_failsafe';
  const budgetMissed = triage.decisionBudgetMissed ?? triage.latencyMs > TRIAGE_DECISION_BUDGET_MS;

  return (
    <div className={cn('flex flex-col gap-1 text-[11px] leading-snug', muted)} data-triage="decided">
      <p className="flex flex-wrap items-baseline gap-x-1.5">
        <span className={cn('font-semibold', surface === 'board' ? 'text-board-text' : 'text-text')}>
          {t(keys.triageDecision(triage.decision))}
        </span>
        <span aria-hidden="true">·</span>
        <span>{t(keys.triageBy(triage.decidedBy))}</span>
      </p>
      <p className={cn('font-code text-[10.5px] font-semibold tabular-nums', data)}>
        {t('audit.triage.latency', { latency: formatSeconds(triage.latencyMs, locale), deadline: budget })}
      </p>
      {(failsafe || triage.deadlineMissed || budgetMissed) && (
        <p
          className={cn(
            'inline-flex w-fit items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
            surface === 'board' ? 'bg-board-text text-board' : 'bg-blocked text-on-blocked',
          )}
        >
          <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
          <span>
            {failsafe
              ? t('audit.triage.failsafe')
              : triage.deadlineMissed
                ? t('audit.triage.missed')
                : t('audit.triage.over_budget')}
          </span>
        </p>
      )}
      {detailed && (
        <>
          <p>{t('audit.triage.confidence', { value: formatPercent(triage.confidence, locale) })}</p>
          <p className="text-[13.5px] leading-relaxed">
            <span className="font-semibold text-text">{t('audit.triage.reason')}: </span>
            {triage.reason}
          </p>
        </>
      )}
    </div>
  );
}

export interface HandlingTimerProps {
  readonly card: Pick<CaseCard, 'case' | 'column' | 'sla'>;
  readonly now: number;
  readonly surface: 'board' | 'paper';
  readonly detailed?: boolean;
}

/**
 * Server-computed SLA clocks (PRD §27, AC30/AC31):
 * - First reply (60 s, `FIRST_REPLY_DEADLINE_MS`) — live countdown until answered, latency + template badge once sent.
 * - Handling (5 min, `HANDLING_DEADLINE_MS`) — live countdown until `sla.handledAt`, then class A/B/C outcome.
 */
export function HandlingTimer({ card, now, surface, detailed = false }: HandlingTimerProps) {
  const { t, locale } = useI18n();
  const { sla } = card;
  const muted = surface === 'board' ? 'text-board-text-muted' : 'text-text-muted';
  const labelInk = surface === 'board' ? 'text-board-text' : 'text-text';
  const data = surface === 'board' ? 'text-signal' : 'text-text';
  const trackBg = surface === 'board' ? 'bg-board-high' : 'bg-surface-sunken';
  const badgeClass =
    surface === 'board'
      ? 'border border-board-border/80 bg-board-high text-board-text'
      : 'border border-border/80 bg-surface-sunken text-text';
  const alertBadgeClass =
    surface === 'board'
      ? 'bg-board-text text-board'
      : 'bg-blocked text-on-blocked';

  const startedMs = Date.parse(sla.startedAt);
  const firstReplyDueMs = Date.parse(sla.firstReplyDueAt);
  const firstReplyDeadlineLabel = formatSeconds(FIRST_REPLY_DEADLINE_MS, locale);

  // First-reply 60 s clock
  let firstReplyNode = null;
  if (!sla.firstReplyAt && card.column !== 'resolved') {
    const elapsedMs = Math.max(0, now - startedMs);
    const remainingMs = Math.max(0, firstReplyDueMs - now);
    const missed = sla.state === 'first_reply_missed' || now > firstReplyDueMs;
    const progress = Math.min(1, elapsedMs / FIRST_REPLY_DEADLINE_MS);
    const fillClass = missed
      ? surface === 'board'
        ? 'bg-changed-on-board'
        : 'bg-blocked'
      : surface === 'board'
        ? 'bg-signal'
        : 'bg-accent';

    firstReplyNode = (
      <div
        className={cn('flex flex-col gap-1 text-[11px] leading-snug', muted)}
        data-sla-first-reply={missed ? 'missed' : 'pending'}
      >
        <p className="flex flex-wrap items-baseline gap-x-1.5">
          <span className={cn('font-semibold', labelInk)}>{t('audit.first_reply.label')}</span>
          {missed ? (
            <span className={cn('rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold', alertBadgeClass)}>
              {t('audit.first_reply.missed')}
            </span>
          ) : (
            <span className={cn('font-code text-[10.5px] font-semibold tabular-nums', data)}>
              {t('audit.first_reply.remaining', {
                remaining: formatSeconds(remainingMs, locale),
                deadline: firstReplyDeadlineLabel,
              })}
            </span>
          )}
        </p>
        <div aria-hidden="true" className={cn('h-[4px] w-full overflow-hidden rounded-full', trackBg)}>
          <span
            className={cn(
              'block h-full w-full origin-left rounded-full transition-transform duration-150 ease-linear motion-reduce:transition-none',
              fillClass,
            )}
            style={{ transform: `scaleX(${progress.toFixed(4)})` }}
          />
        </div>
      </div>
    );
  } else if (sla.firstReplyAt && (detailed || sla.firstReplyByTemplate === true)) {
    const latencyMs = Math.max(0, Date.parse(sla.firstReplyAt) - startedMs);
    firstReplyNode = (
      <p
        className={cn('flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-snug', muted)}
        data-sla-first-reply="sent"
      >
        <span className={cn('font-semibold', labelInk)}>{t('audit.first_reply.label')}</span>
        <span className={cn('font-code text-[10.5px] font-semibold tabular-nums', data)}>
          {t('audit.first_reply.sent', {
            latency: formatSeconds(latencyMs, locale),
            deadline: firstReplyDeadlineLabel,
          })}
        </span>
        {sla.firstReplyByTemplate === true && (
          <span className={cn('rounded-md px-1.5 py-0.5 font-code text-[10px] font-semibold', badgeClass)}>
            {t('audit.first_reply.template')}
          </span>
        )}
      </p>
    );
  }

  // 5-minute handling clock (`HANDLING_DEADLINE_MS`)
  let handlingNode = null;
  const window = readHandlingWindow(card);
  if (window) {
    const remainingMs = Math.max(0, window.deadlineMs - now);
    const elapsedMs = Math.max(0, now - window.startedAtMs);
    const over = sla.state === 'handling_missed' || now > window.deadlineMs;
    const progress = Math.min(1, elapsedMs / window.budgetMs);
    const fillClass = over
      ? surface === 'board'
        ? 'bg-changed-on-board'
        : 'bg-blocked'
      : surface === 'board'
        ? 'bg-signal'
        : 'bg-accent';

    handlingNode = (
      <div
        className={cn('flex flex-col gap-1 text-[11px] leading-snug', muted)}
        data-handling-timer={over ? 'overdue' : 'active'}
      >
        <p className="flex flex-wrap items-baseline gap-x-1.5">
          <span className={cn('font-semibold', labelInk)}>{t('audit.handling.label')}</span>
          <span className={cn('font-code text-[10.5px] font-semibold tabular-nums', data)}>
            {over
              ? t('audit.handling.overdue')
              : t('audit.handling.remaining', {
                  remaining: formatCountdownMmSs(remainingMs),
                  budget: formatCountdownMmSs(HANDLING_DEADLINE_MS),
                })}
          </span>
        </p>
        <div aria-hidden="true" className={cn('h-[4px] w-full overflow-hidden rounded-full', trackBg)}>
          <span
            className={cn(
              'block h-full w-full origin-left rounded-full transition-transform duration-150 ease-linear motion-reduce:transition-none',
              fillClass,
            )}
            style={{ transform: `scaleX(${progress.toFixed(4)})` }}
          />
        </div>
      </div>
    );
  } else if (sla.handledAt) {
    const latencyMs = Math.max(0, Date.parse(sla.handledAt) - startedMs);
    handlingNode = (
      <p
        className={cn('flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-snug', muted)}
        data-handling-timer="handled"
      >
        <span className={cn('font-semibold', labelInk)}>{t('audit.handling.label')}</span>
        <span className={cn('font-code text-[10.5px] font-semibold tabular-nums', data)}>
          {t('audit.handling.done', { latency: formatCountdownMmSs(latencyMs) })}
        </span>
        {sla.handlingClass && (
          <span className={cn('rounded-md px-1.5 py-0.5 text-[10px] font-semibold', badgeClass)}>
            {t(keys.handlingClass(sla.handlingClass))}
          </span>
        )}
      </p>
    );
  }

  if (!firstReplyNode && !handlingNode) return null;

  return (
    <div className="flex flex-col gap-1.5">
      {firstReplyNode}
      {handlingNode}
    </div>
  );
}
