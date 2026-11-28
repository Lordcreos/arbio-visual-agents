import { Link } from 'react-router';
import type { ApprovalRequest } from '@arbio/contracts';
import { useI18n } from '../../../i18n';
import { formatMoney, formatTime } from '../../../lib/format';
import { useAgentLabels } from '../lib/agents';
import { keys, proposalAmount } from '../lib/labels';
import { AgentAvatar } from './AgentStrip';

export interface ReviewQueueProps {
  readonly reviews: readonly ApprovalRequest[];
  readonly caseRefs: ReadonlyMap<string, string>;
}

/** "Needs your decision": pending approval requests, oldest first, each linking to its case. */
export function ReviewQueue({ reviews, caseRefs }: ReviewQueueProps) {
  const { t, locale } = useI18n();
  const { name } = useAgentLabels();
  const pending = reviews
    .filter((r) => r.status === 'pending')
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  return (
    <section aria-labelledby="audit-reviews-heading" className="flex flex-col gap-2">
      <h2
        id="audit-reviews-heading"
        className="flex items-baseline justify-between font-board text-[15px] font-semibold tracking-[0.08em] text-text-muted uppercase"
      >
        {t('audit.reviews.heading')}
        <span className="font-code text-[12px] text-text">{pending.length}</span>
      </h2>
      {pending.length === 0 ? (
        <p className="text-sm text-text-muted">{t('audit.reviews.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {pending.map((review) => {
            const ref = caseRefs.get(review.caseId) ?? '';
            const amount = proposalAmount(review.params);
            return (
              <li key={review.id} data-target-ref={`review:${review.id}`}>
                <Link
                  to={`/audit/case/${encodeURIComponent(review.caseId)}`}
                  aria-label={t('audit.reviews.open', { ref })}
                  className="flex min-h-11 items-start gap-3 rounded-md border border-border bg-surface-raised px-3 py-2.5 hover:border-border-strong"
                >
                  <AgentAvatar agentId={review.requestedByAgent} size="sm" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <span className="font-code text-[12px] font-semibold">{ref}</span>
                      <span className="font-code text-[12px] text-text-muted tabular-nums">
                        {formatTime(review.createdAt, locale)}
                      </span>
                    </span>
                    <span className="text-sm font-bold text-text">
                      {t(keys.action(review.action))}
                      {amount && <span className="ml-1.5 font-code">{formatMoney(amount, locale)}</span>}
                    </span>
                    <span className="line-clamp-2 text-sm text-text-muted">{review.summary}</span>
                    <span className="text-[12.5px] text-text-muted">
                      {t('audit.reviews.from', { agent: name(review.requestedByAgent) })}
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
