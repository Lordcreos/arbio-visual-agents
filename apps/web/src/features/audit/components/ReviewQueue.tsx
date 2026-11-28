import { Link } from 'react-router';
import { ArrowUpRight, CheckCircle2, ShieldAlert } from 'lucide-react';
import type { ApprovalRequest } from '@arbio/contracts';
import { Badge } from '../../../components/ui/badge';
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
 * "Needs your decision": elevated warm-amber-accented approval inbox card with crisp tabular
 * mono amount callout, agent attribution, and high-contrast one-click review items.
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
      className={cn(
        'relative flex flex-col gap-3 overflow-hidden rounded-2xl border bg-surface-raised p-4 shadow-raised',
        hasPending ? 'border-changed/35' : 'border-border',
      )}
    >
      {hasPending && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 right-0 left-0 h-[3px] bg-changed"
        />
      )}

      <div className="flex items-center justify-between gap-2 pb-0.5">
        <h2
          id="audit-reviews-heading"
          className="flex min-w-0 items-center gap-2 text-[14.5px] leading-snug font-semibold tracking-[-0.015em] text-text"
        >
          <span
            aria-hidden="true"
            className={cn(
              'flex size-6 shrink-0 items-center justify-center rounded-md',
              hasPending ? 'bg-changed-tint text-changed-text' : 'bg-surface-sunken text-text-muted',
            )}
          >
            <ShieldAlert className="size-3.5" />
          </span>
          <span className="truncate">{t('audit.reviews.heading')}</span>
        </h2>
        <Badge
          variant={hasPending ? 'changed' : 'default'}
          className="audit-cap-trim min-w-[24px] justify-center font-code text-[11.5px] font-semibold tabular-nums"
        >
          {pending.length}
        </Badge>
      </div>

      {!hasPending ? (
        <div className="flex items-center gap-2.5 rounded-xl border border-border/70 bg-surface-sunken/55 px-3.5 py-3 text-[13px] leading-relaxed text-text-muted">
          <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />
          <p>{t('audit.reviews.empty')}</p>
        </div>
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
                    'group flex min-h-11 flex-col gap-2.5 rounded-xl border border-changed/25 bg-surface-sunken/55 p-3.5',
                    'transition-[background-color,border-color,box-shadow] duration-150 ease-standard',
                    'hover:border-changed/55 hover:bg-surface-sunken motion-reduce:transition-none',
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <AgentAvatar agentId={review.requestedByAgent} size="sm" />
                      <span className="truncate font-code text-[12px] font-semibold text-text">
                        {ref}
                      </span>
                    </span>
                    <span className="shrink-0 font-code text-[11px] text-text-subtle tabular-nums">
                      {formatTime(review.createdAt, locale)}
                    </span>
                  </span>

                  <span className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-border/80 bg-surface-raised px-3 py-2.5 shadow-2xs">
                    <span className="text-[13px] leading-snug font-semibold tracking-[-0.01em] text-text">
                      {t(keys.action(review.action))}
                    </span>
                    {amount && (
                      <span className="font-code text-[20px] leading-none font-semibold tracking-[-0.025em] text-changed-text tabular-nums">
                        {formatMoney(amount, locale)}
                      </span>
                    )}
                  </span>

                  <span className="line-clamp-2 text-[12.5px] leading-[1.45] text-text-muted">
                    {review.summary}
                  </span>

                  <span className="flex items-center justify-between gap-2 border-t border-border/60 pt-2 text-[12px] text-text-subtle">
                    <span className="truncate">
                      {t('audit.reviews.from', { agent: name(review.requestedByAgent) })}
                    </span>
                    <ArrowUpRight
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-text-muted transition-transform duration-150 ease-standard group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-changed-text motion-reduce:transition-none motion-reduce:group-hover:translate-x-0 motion-reduce:group-hover:translate-y-0"
                    />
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
