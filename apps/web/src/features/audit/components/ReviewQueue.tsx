import { Link } from 'react-router';
import type { ApprovalRequest } from '@arbio/contracts';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatMoney, formatTime } from '../../../lib/format';
import { useAgentLabels } from '../lib/agents';
import { keys, proposalAmount } from '../lib/labels';
import { AgentAvatar } from './AgentStrip';

export interface ReviewQueueProps {
  readonly reviews: readonly ApprovalRequest[];
  readonly caseRefs: ReadonlyMap<string, string>;
}

/** "Needs your decision": elevated dossier queue card, oldest pending approval first. */
export function ReviewQueue({ reviews, caseRefs }: ReviewQueueProps) {
  const { t, locale } = useI18n();
  const { name } = useAgentLabels();
  const pending = reviews
    .filter((r) => r.status === 'pending')
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  return (
    <section
      aria-labelledby="audit-reviews-heading"
      className={cn(
        'flex flex-col gap-3 rounded-lg border bg-surface-raised p-4 shadow-raised',
        pending.length > 0 ? 'border-border-strong border-t-2 border-t-changed' : 'border-border',
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
        <h2
          id="audit-reviews-heading"
          className="flex min-w-0 items-center gap-2 font-board text-[16px] font-bold tracking-[0.08em] text-text uppercase"
        >
          <span
            aria-hidden="true"
            className={cn('size-2 shrink-0 rounded-full', pending.length > 0 ? 'bg-changed' : 'bg-border-strong')}
          />
          <span className="truncate">{t('audit.reviews.heading')}</span>
        </h2>
        <span
          className={cn(
            'shrink-0 rounded-xs px-2 py-0.5 font-code text-[12px] font-semibold tabular-nums',
            pending.length > 0 ? 'bg-changed-tint text-changed-text' : 'bg-surface-sunken text-text-muted',
          )}
        >
          {pending.length}
        </span>
      </div>

      {pending.length === 0 ? (
        <p className="py-1 text-sm text-text-muted">{t('audit.reviews.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {pending.map((review) => {
            const ref = caseRefs.get(review.caseId) ?? '';
            const amount = proposalAmount(review.params);
            return (
              <li key={review.id} data-target-ref={`review:${review.id}`}>
                <Link
                  to={`/audit/case/${encodeURIComponent(review.caseId)}`}
                  aria-label={t('audit.reviews.open', { ref })}
                  className={cn(
                    'group flex min-h-11 flex-col gap-2.5 rounded-md border border-border bg-surface-sunken/55 p-3',
                    'transition-colors duration-[180ms] hover:border-border-strong hover:bg-surface-sunken motion-reduce:transition-none',
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <AgentAvatar agentId={review.requestedByAgent} size="sm" />
                      <span className="font-code text-[12px] font-semibold text-text">{ref}</span>
                    </span>
                    <span className="font-code text-[11.5px] text-text-muted tabular-nums">
                      {formatTime(review.createdAt, locale)}
                    </span>
                  </span>

                  <span className="flex flex-wrap items-baseline justify-between gap-2 rounded-sm border border-border/80 bg-surface-raised px-2.5 py-2">
                    <span className="font-board text-[17px] leading-tight font-semibold tracking-[0.03em] text-text uppercase">
                      {t(keys.action(review.action))}
                    </span>
                    {amount && (
                      <span className="font-code text-[20px] leading-none font-semibold text-text tabular-nums">
                        {formatMoney(amount, locale)}
                      </span>
                    )}
                  </span>

                  <span className="line-clamp-2 text-[13.5px] leading-[1.4] text-text-muted">
                    {review.summary}
                  </span>

                  <span className="flex items-center justify-between gap-2 pt-0.5 text-[12px] text-text-muted">
                    <span>{t('audit.reviews.from', { agent: name(review.requestedByAgent) })}</span>
                    <span
                      aria-hidden="true"
                      className="font-code text-[11px] font-semibold text-text transition-transform duration-[180ms] group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0"
                    >
                      →
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
