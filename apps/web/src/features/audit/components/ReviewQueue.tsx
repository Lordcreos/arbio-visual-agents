import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, Check, CheckCircle2, Eye, ShieldAlert } from 'lucide-react';
import type { ApprovalRequest } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { Badge } from '../../../components/ui/badge';
import { useI18n } from '../../../i18n';
import { ApiClientError } from '../../../lib/api-client';
import { cn } from '../../../lib/cn';
import { formatMoney, formatTime } from '../../../lib/format';
import { CONFLICT_KIND, classifyConflict } from '../hooks/use-case-actions';
import { useAgentLabels } from '../lib/agents';
import { useAuditExtrasI18n } from '../lib/audit-extras-i18n';
import { keys, proposalAmount } from '../lib/labels';
import { AgentAvatar } from './AgentStrip';

export interface ReviewQueueProps {
  readonly reviews: readonly ApprovalRequest[];
  readonly caseRefs: ReadonlyMap<string, string>;
  /** Called after an approve decision or 409 conflict so the board snapshot refreshes cleanly. */
  readonly onApproved?: () => void;
}

interface QueueFeedback {
  readonly tone: 'success' | 'conflict' | 'error';
  readonly text: string;
  readonly detail?: string;
}

function createIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `rev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * "Needs your decision": elevated warm-amber-accented approval inbox card with agent monogram,
 * case ref, tabular mono amount callout, 1-click idempotent Cobalt Approve, and Inspect link.
 */
export function ReviewQueue({ reviews, caseRefs, onApproved }: ReviewQueueProps) {
  const { apiClient } = useAuth();
  const { t, tDynamic, locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const { name } = useAgentLabels();
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<QueueFeedback | null>(null);
  const inFlightRef = useRef(false);
  const intentKeysRef = useRef(new Map<string, string>());

  const pending = reviews
    .filter((r) => r.status === 'pending')
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const hasPending = pending.length > 0;

  const keyFor = (intent: string): string => {
    const existing = intentKeysRef.current.get(intent);
    if (existing) return existing;
    const created = createIdempotencyKey();
    intentKeysRef.current.set(intent, created);
    return created;
  };

  const handleApprove = async (review: ApprovalRequest) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setSubmittingId(review.id);
    setFeedback(null);

    const intent = `queue-approve:${review.id}:${review.proposalVersion}`;
    try {
      const result = await apiClient.submitReviewDecision(review.id, {
        requestId: review.id,
        decision: 'approve',
        reason: null,
        expectedProposalVersion: review.proposalVersion,
        expectedProposalHash: review.proposalHash,
        idempotencyKey: keyFor(intent),
      });
      intentKeysRef.current.delete(intent);
      const version = result.proposalVersion ?? review.proposalVersion;
      const wasExecuted = 'executed' in result && result.executed === true;
      setFeedback({
        tone: 'success',
        text: t(wasExecuted ? 'audit.decision.done_approve_executed' : 'audit.decision.done_approve', {
          version,
        }),
      });
      onApproved?.();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'conflict') {
        intentKeysRef.current.delete(intent);
        const kind = classifyConflict('decision', err);
        if (kind === CONFLICT_KIND.ALREADY_DECIDED) {
          setFeedback({
            tone: 'conflict',
            text: t('audit.decision.conflict_already_decided'),
            detail: err.detail ?? undefined,
          });
        } else if (kind === CONFLICT_KIND.PROPOSAL_INCOMPLETE) {
          setFeedback({
            tone: 'error',
            text: t('audit.decision.conflict_incomplete'),
            detail: err.detail ?? undefined,
          });
        } else if (kind === CONFLICT_KIND.POLICY_OUTDATED) {
          setFeedback({
            tone: 'conflict',
            text: t('audit.decision.conflict_policy_outdated'),
            detail: err.detail ?? undefined,
          });
        } else {
          setFeedback({
            tone: 'conflict',
            text: t('audit.decision.conflict'),
            detail:
              err.currentVersion !== null
                ? t('audit.decision.conflict_version', { version: err.currentVersion })
                : (err.detail ?? undefined),
          });
        }
        onApproved?.();
      } else {
        const message = err instanceof ApiClientError ? tDynamic(err.messageKey) : t('errors.unknown');
        setFeedback({
          tone: 'error',
          text: t('audit.decision.error', { message }),
          detail: err instanceof ApiClientError && err.detail ? err.detail : undefined,
        });
      }
    } finally {
      inFlightRef.current = false;
      setSubmittingId(null);
    }
  };

  return (
    <section
      aria-labelledby="audit-reviews-heading"
      className={cn(
        'relative flex min-w-0 flex-col gap-3 overflow-hidden rounded-2xl border bg-surface-raised p-4 shadow-raised',
        hasPending ? 'border-changed/45' : 'border-border',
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
              'size-2 shrink-0 rounded-full motion-reduce:animate-none',
              hasPending ? 'audit-live-dot bg-changed' : 'bg-border-strong',
            )}
          />
          <span className="truncate">{t('audit.reviews.heading')}</span>
        </h2>
        <Badge
          variant={hasPending ? 'changed' : 'default'}
          className="audit-cap-trim min-w-[26px] justify-center font-code text-[11.5px] font-semibold tabular-nums"
        >
          {pending.length}
        </Badge>
      </div>

      {feedback && (
        <div
          role={feedback.tone === 'success' ? 'status' : 'alert'}
          data-review-queue-notice={feedback.tone}
          className={cn(
            'flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[12px] leading-snug',
            feedback.tone === 'success' && 'border-success/35 bg-success-tint text-text',
            feedback.tone === 'conflict' && 'border-changed/45 bg-changed-tint text-changed-text',
            feedback.tone === 'error' && 'border-blocked/40 bg-surface-sunken text-text',
          )}
        >
          {feedback.tone === 'success' ? (
            <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden="true" />
          ) : feedback.tone === 'conflict' ? (
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-changed-text" aria-hidden="true" />
          ) : (
            <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-text" aria-hidden="true" />
          )}
          <div className="min-w-0 flex-1">
            <p className="font-medium">{feedback.text}</p>
            {feedback.detail && (
              <p className="mt-0.5 font-code text-[11px] break-words opacity-85">{feedback.detail}</p>
            )}
          </div>
        </div>
      )}

      {!hasPending ? (
        <div className="flex items-center gap-2.5 rounded-xl border border-border/70 bg-surface-sunken/55 px-3.5 py-3 text-[13px] leading-relaxed text-text-muted">
          <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />
          <p>{t('audit.reviews.empty')}</p>
        </div>
      ) : (
        <ul className="audit-lane-scroll flex max-h-[34rem] min-w-0 flex-col gap-2.5 overflow-y-auto pr-1">
          {pending.map((review) => {
            const ref = caseRefs.get(review.caseId) || review.caseId.slice(0, 8);
            const amount = proposalAmount(review.params);
            const caseUrl = `/audit/case/${encodeURIComponent(review.caseId)}`;
            const isApproving = submittingId === review.id;
            const anyBusy = submittingId !== null;

            return (
              <li key={review.id} data-target-ref={`review:${review.id}`} className="min-w-0">
                <article className="flex flex-col gap-2.5 rounded-xl border border-changed/25 bg-surface-sunken/55 p-3 transition-colors duration-150 ease-standard hover:border-changed/45 motion-reduce:transition-none">
                  <Link
                    to={caseUrl}
                    aria-label={t('audit.reviews.open', { ref })}
                    className="group flex flex-col gap-2 rounded-lg focus-visible:outline-none"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2">
                        <AgentAvatar agentId={review.requestedByAgent} size="xs" />
                        <span className="truncate font-code text-[12px] font-semibold text-accent-text group-hover:underline">
                          {ref}
                        </span>
                      </span>
                      <span className="shrink-0 font-code text-[11px] font-medium text-changed-text tabular-nums">
                        {formatTime(review.createdAt, locale)}
                      </span>
                    </span>

                    <span className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-border/80 bg-surface-raised px-2.5 py-2 shadow-2xs">
                      <span className="text-[13px] leading-snug font-semibold tracking-[-0.01em] text-text">
                        {t(keys.action(review.action))}
                      </span>
                      {amount && (
                        <span className="font-code text-[16px] leading-none font-semibold tracking-[-0.02em] text-changed-text tabular-nums">
                          {formatMoney(amount, locale)}
                        </span>
                      )}
                    </span>

                    <span className="line-clamp-2 font-code text-[11.5px] leading-[1.45] text-text-muted">
                      {review.summary}
                    </span>

                    <span className="truncate text-[11px] text-text-subtle">
                      {t('audit.reviews.from', { agent: name(review.requestedByAgent) })}
                    </span>
                  </Link>

                  <div className="flex items-center gap-2 border-t border-border/60 pt-2">
                    <button
                      type="button"
                      disabled={anyBusy}
                      aria-label={tx('reviews.approve_case', { ref })}
                      data-quick-approve={review.id}
                      onClick={() => void handleApprove(review)}
                      className={cn(
                        'inline-flex min-h-10 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-semibold text-on-accent shadow-2xs',
                        'transition-[background-color,opacity,transform] duration-150 ease-standard hover:bg-accent-hover active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100',
                        'disabled:cursor-not-allowed disabled:opacity-50',
                      )}
                    >
                      <Check className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        {isApproving
                          ? tx('reviews.approving')
                          : amount
                            ? t('audit.decision.approve_amount', { amount: formatMoney(amount, locale) })
                            : tx('reviews.approve')}
                      </span>
                    </button>

                    <Link
                      to={caseUrl}
                      aria-label={tx('reviews.inspect_case', { ref })}
                      className={cn(
                        'inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border-strong/80 bg-surface-raised px-3 py-1.5 text-[12px] font-semibold text-text-muted',
                        'transition-colors duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken hover:text-text motion-reduce:transition-none',
                      )}
                    >
                      <Eye className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>{tx('reviews.inspect')}</span>
                    </Link>
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
