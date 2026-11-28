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

/**
 * "Needs your decision": serene Apple grouped inset card with top highlight bar when approvals
 * await action, large tabular SF Display amount, and crisp one-click review items.
 */
export function ReviewQueue({ reviews, caseRefs }: ReviewQueueProps) {
  const { t, locale } = useI18n();
  const { name } = useAgentLabels();
  const pending = reviews
    .filter((r) => r.status === 'pending')
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const hasPending = pending.length > 0;

  return (
    <section
      aria-labelledby="audit-reviews-heading"
      className="relative flex flex-col gap-3 overflow-hidden rounded-2xl border border-border bg-surface-raised p-4 shadow-raised"
    >
      {hasPending && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 right-0 left-0 h-[3px] bg-changed"
        />
      )}

      <div className="flex items-center justify-between gap-2 pb-1">
        <h2
          id="audit-reviews-heading"
          className="flex min-w-0 items-center gap-2 text-[15px] leading-snug font-semibold tracking-[-0.015em] text-text"
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-2 shrink-0 rounded-full',
              hasPending ? 'bg-changed' : 'bg-border-strong',
            )}
          />
          <span className="truncate">{t('audit.reviews.heading')}</span>
        </h2>
        <span
          className={cn(
            'audit-cap-trim inline-flex min-w-[24px] shrink-0 items-center justify-center rounded-full px-2 py-1 font-code text-[11.5px] leading-none font-semibold tabular-nums',
            hasPending ? 'bg-changed-tint text-changed-text' : 'bg-surface-sunken text-text-muted',
          )}
        >
          {pending.length}
        </span>
      </div>

      {!hasPending ? (
        <p className="rounded-xl bg-surface-sunken/60 px-3.5 py-3 text-[13px] leading-relaxed text-text-muted">
          {t('audit.reviews.empty')}
        </p>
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
                    'group flex min-h-11 flex-col gap-2.5 rounded-xl border border-border/80 bg-surface-sunken/65 p-3.5',
                    'transition-[background-color,border-color,box-shadow] duration-150 ease-standard',
                    'hover:border-border-strong hover:bg-surface-sunken motion-reduce:transition-none',
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <AgentAvatar agentId={review.requestedByAgent} size="sm" />
                      <span className="truncate font-code text-[12px] font-semibold text-text">
                        {ref}
                      </span>
                    </span>
                    <span className="shrink-0 font-code text-[11.5px] text-text-subtle tabular-nums">
                      {formatTime(review.createdAt, locale)}
                    </span>
                  </span>

                  <span className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-border/75 bg-surface-raised px-3 py-2.5">
                    <span className="text-[13.5px] leading-snug font-semibold tracking-[-0.01em] text-text">
                      {t(keys.action(review.action))}
                    </span>
                    {amount && (
                      <span className="text-[22px] leading-none font-semibold tracking-[-0.025em] text-text tabular-nums">
                        {formatMoney(amount, locale)}
                      </span>
                    )}
                  </span>

                  <span className="line-clamp-2 text-[13px] leading-[1.42] text-text-muted">
                    {review.summary}
                  </span>

                  <span className="flex items-center justify-between gap-2 pt-0.5 text-[12px] text-text-subtle">
                    <span className="truncate">{t('audit.reviews.from', { agent: name(review.requestedByAgent) })}</span>
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 16 16"
                      fill="none"
                      className="size-3.5 shrink-0 text-text-muted transition-transform duration-150 ease-standard group-hover:translate-x-0.5 group-hover:text-text motion-reduce:transition-none motion-reduce:group-hover:translate-x-0"
                    >
                      <path
                        d="M6 3.5L10.5 8L6 12.5"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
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
