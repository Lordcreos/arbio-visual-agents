import { TRIAGE_DEADLINE_MS, type CaseCard } from '@arbio/contracts';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatPercent, formatSeconds, keys } from '../lib/labels';

export interface TriageInfoProps {
  readonly card: Pick<CaseCard, 'case' | 'triage'>;
  readonly now: number;
  /** `board` = on the night-blue board; `paper` = on raised surfaces (case detail). */
  readonly surface: 'board' | 'paper';
  readonly detailed?: boolean;
}

/**
 * Triage fast path (AC29): decision, who decided, latency against the 60 s deadline, and a
 * failsafe notice that is never hidden. While no decision exists the elapsed time ticks.
 */
export function TriageInfo({ card, now, surface, detailed = false }: TriageInfoProps) {
  const { t, locale } = useI18n();
  const deadline = formatSeconds(TRIAGE_DEADLINE_MS, locale);
  const muted = surface === 'board' ? 'text-board-text-muted' : 'text-text-muted';
  const data = surface === 'board' ? 'text-signal' : 'text-text';
  const triage = card.triage;

  if (!triage) {
    const elapsedMs = Math.max(0, now - Date.parse(card.case.createdAt));
    const over = elapsedMs > TRIAGE_DEADLINE_MS;
    return (
      <p className={cn('flex flex-wrap items-baseline gap-x-1.5 text-[12.5px]', muted)} data-triage="pending">
        <span className="font-bold">{t('audit.triage.pending')}</span>
        <span className={cn('font-code font-semibold tabular-nums', data)}>
          {t('audit.triage.elapsed', {
            elapsed: formatSeconds(Math.min(elapsedMs, 10 * TRIAGE_DEADLINE_MS), locale),
            deadline,
          })}
        </span>
        {over && <span className="font-bold">{t('audit.triage.over_deadline')}</span>}
      </p>
    );
  }

  const failsafe = triage.decidedBy === 'timeout_failsafe';
  return (
    <div className={cn('flex flex-col gap-1 text-[12.5px]', muted)} data-triage="decided">
      <p className="flex flex-wrap items-baseline gap-x-1.5">
        <span className="font-bold">{t(keys.triageDecision(triage.decision))}</span>
        <span aria-hidden="true">·</span>
        <span>{t(keys.triageBy(triage.decidedBy))}</span>
      </p>
      <p className={cn('font-code font-semibold tabular-nums', data)}>
        {t('audit.triage.latency', { latency: formatSeconds(triage.latencyMs, locale), deadline })}
      </p>
      {(failsafe || triage.deadlineMissed) && (
        <p
          className={cn(
            'inline-flex w-fit items-center rounded-xs px-1.5 py-0.5 font-bold',
            surface === 'board' ? 'bg-board-text text-board' : 'bg-blocked text-on-blocked',
          )}
        >
          {failsafe ? t('audit.triage.failsafe') : t('audit.triage.missed')}
        </p>
      )}
      {detailed && (
        <>
          <p>{t('audit.triage.confidence', { value: formatPercent(triage.confidence, locale) })}</p>
          <p className="text-sm">
            <span className="font-bold">{t('audit.triage.reason')}: </span>
            {triage.reason}
          </p>
        </>
      )}
    </div>
  );
}
