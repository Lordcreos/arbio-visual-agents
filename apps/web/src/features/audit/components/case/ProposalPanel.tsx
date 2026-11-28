import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ApprovalRequest, ReviewDecisionKind } from '@arbio/contracts';
import { Button } from '../../../../components/ui/Button';
import { CasePass, PassHead, PassSegment, Perforation } from '../../../../components/ui/CasePass';
import { Chip } from '../../../../components/ui/Chip';
import { TextField } from '../../../../components/ui/Field';
import { useI18n } from '../../../../i18n';
import { cn } from '../../../../lib/cn';
import { formatDateTime, formatMoney } from '../../../../lib/format';
import { agentFillStyle, useAgentLabels } from '../../lib/agents';
import { keys, proposalAmount } from '../../lib/labels';

function ParamValue({ value }: { readonly value: unknown }) {
  const { locale } = useI18n();
  const money = proposalAmount({ amount: value });
  if (money) {
    return <span className="font-code text-[13.5px] font-semibold text-text tabular-nums">{formatMoney(money, locale)}</span>;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return <span className="font-code text-[13px] font-medium break-all text-text">{String(value)}</span>;
  }
  return (
    <code className="font-code text-xs break-all whitespace-pre-wrap text-text">
      {JSON.stringify(value, null, 1)}
    </code>
  );
}

const SECTION_LABEL = 'text-xs font-semibold text-text-muted';

/**
 * Apple Wallet / Apple Pay-inspired proposal approval sheet:
 * Clean surface header, hero tabular amount, grouped inset action-parameter table,
 * policy & evidence pills, and refined Verifier checklist with calm verdict note.
 */
export function ProposalPass({ review }: { readonly review: ApprovalRequest }) {
  const { t, locale } = useI18n();
  const amount = proposalAmount(review.params);
  const params = Object.entries(review.params);
  const { name, code } = useAgentLabels();
  const agentName = name(review.requestedByAgent);

  return (
    <CasePass label={t('audit.case.proposal_heading', { agent: agentName })}>
      <PassHead
        title={t('audit.case.proposal_heading', { agent: agentName })}
        meta={
          <>
            {formatDateTime(review.createdAt, locale)} ·{' '}
            {t('audit.case.proposal_version', { version: review.proposalVersion })}
          </>
        }
      />

      <PassSegment className="flex flex-col gap-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1.5">
            <p
              className={cn(
                amount
                  ? 'text-[14px] font-medium text-text-muted'
                  : 'text-[22px] leading-snug font-semibold tracking-[-0.02em] text-text',
              )}
            >
              {t(keys.action(review.action))}
            </p>
            {amount && (
              <p
                className="text-[36px] leading-[1.06] font-semibold tracking-[-0.03em] text-text tabular-nums"
                data-testid="proposal-amount"
              >
                {formatMoney(amount, locale)}
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {review.status !== 'pending' && (
              <Chip
                tone={
                  review.status === 'approved'
                    ? 'success'
                    : review.status === 'changes_requested'
                      ? 'changed'
                      : 'neutral'
                }
              >
                {t(keys.approval(review.status))}
              </Chip>
            )}
            <span
              aria-hidden="true"
              data-agent-avatar={review.requestedByAgent}
              className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-surface-sunken px-2.5 py-1 text-xs font-medium text-text"
            >
              <span
                style={agentFillStyle(review.requestedByAgent)}
                className="size-2 shrink-0 rounded-full"
              />
              <span className="font-code text-[11.5px] font-medium tracking-[0.02em] text-text-muted">
                {code(review.requestedByAgent)}
              </span>
            </span>
          </div>
        </div>

        <p className="max-w-[62ch] text-[15px] leading-[1.55] text-text-muted">{review.summary}</p>

        <div className="flex flex-col gap-2">
          <h3 className={SECTION_LABEL}>{t('audit.case.params_heading')}</h3>
          {params.length === 0 ? (
            <p className="text-sm text-text-muted">{t('audit.case.params_empty')}</p>
          ) : (
            <dl className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border/80 bg-surface-sunken/60">
              {params.map(([key, value]) => (
                <div
                  key={key}
                  className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] items-baseline gap-x-4 px-4 py-2.5 text-sm sm:grid-cols-[minmax(7rem,auto)_1fr]"
                >
                  <dt className="min-w-0 font-code text-xs font-medium break-words text-text-muted">{key}</dt>
                  <dd className="min-w-0 text-right">
                    <ParamValue value={value} />
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </PassSegment>

      <Perforation />

      <PassSegment className="grid gap-4 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          <h3 className={SECTION_LABEL}>{t('audit.case.policy_label')}</h3>
          <p className="inline-flex items-center rounded-full border border-border/80 bg-surface-sunken px-3 py-1 font-code text-[13px] font-medium text-text tabular-nums">
            {review.policyId && review.policyVersion !== null
              ? t('audit.case.policy_value', { id: review.policyId, version: review.policyVersion })
              : t('audit.case.policy_none')}
          </p>
        </div>

        <div className="flex min-w-0 flex-col items-start gap-1.5">
          <h3 className={SECTION_LABEL}>{t('audit.case.evidence_label')}</h3>
          {review.evidenceIds.length === 0 ? (
            <p className="text-sm text-text-muted">{t('audit.case.evidence_none')}</p>
          ) : (
            <ul className="flex max-w-full flex-wrap gap-1.5">
              {review.evidenceIds.map((id) => (
                <li
                  key={id}
                  className="max-w-full truncate rounded-full border border-border/80 bg-surface-sunken px-2.5 py-0.5 font-code text-xs font-medium text-text"
                  title={id}
                >
                  {id}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-1 rounded-xl bg-surface-sunken/55 px-3.5 py-2.5 sm:col-span-2">
          <h3 className={SECTION_LABEL}>{t('audit.case.hash_label')}</h3>
          <p className="truncate font-code text-xs text-text-muted" title={review.proposalHash}>
            {review.proposalHash}
          </p>
        </div>
      </PassSegment>

      <Perforation />

      <PassSegment className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={SECTION_LABEL}>{t('audit.case.verifier_label')}</h3>
          {review.verifierResult !== null && (
            <Chip tone={review.verifierResult.passed ? 'success' : 'changed'}>
              {review.verifierResult.passed ? (
                <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" className="shrink-0">
                  <path
                    d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm2.97 4.72-3.6 3.75a.75.75 0 0 1-1.08 0L5.03 8.66a.75.75 0 1 1 1.08-1.04l.72.75 3.06-3.19a.75.75 0 0 1 1.08 1.04Z"
                    fill="currentColor"
                  />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" className="shrink-0">
                  <path
                    d="M7.13 2.5a1 1 0 0 1 1.74 0l5.4 9.5A1 1 0 0 1 13.4 13.5H2.6a1 1 0 0 1-.87-1.5l5.4-9.5ZM8 6a.75.75 0 0 0-.75.75v2.5a.75.75 0 0 0 1.5 0v-2.5A.75.75 0 0 0 8 6Zm0 5.75a.85.85 0 1 0 0-1.7.85.85 0 0 0 0 1.7Z"
                    fill="currentColor"
                  />
                </svg>
              )}
              {t(review.verifierResult.passed ? 'audit.case.verifier_passed' : 'audit.case.verifier_failed')}
            </Chip>
          )}
        </div>

        {review.verifierResult === null ? (
          <p className="text-sm text-text-muted">{t('audit.case.verifier_none')}</p>
        ) : (
          review.verifierResult.reasons.length > 0 && (
            <ul
              className={cn(
                'divide-y overflow-hidden rounded-xl border text-sm',
                review.verifierResult.passed
                  ? 'divide-border/70 border-border/80 bg-surface-sunken/55'
                  : 'divide-changed/20 border-changed/35 bg-changed-tint',
              )}
            >
              {review.verifierResult.reasons.map((reason) => {
                const passed = review.verifierResult?.passed ?? false;
                return (
                  <li key={reason} className="flex items-start gap-2.5 px-3.5 py-2.5 text-text">
                    {passed ? (
                      <svg
                        viewBox="0 0 16 16"
                        width="16"
                        height="16"
                        aria-hidden="true"
                        className="mt-0.5 shrink-0 text-success"
                      >
                        <path
                          d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm2.97 4.72-3.6 3.75a.75.75 0 0 1-1.08 0L5.03 8.66a.75.75 0 1 1 1.08-1.04l.72.75 3.06-3.19a.75.75 0 0 1 1.08 1.04Z"
                          fill="currentColor"
                        />
                      </svg>
                    ) : (
                      <svg
                        viewBox="0 0 16 16"
                        width="16"
                        height="16"
                        aria-hidden="true"
                        className="mt-0.5 shrink-0 text-changed-text"
                      >
                        <path
                          d="M7.13 2.5a1 1 0 0 1 1.74 0l5.4 9.5A1 1 0 0 1 13.4 13.5H2.6a1 1 0 0 1-.87-1.5l5.4-9.5ZM8 6a.75.75 0 0 0-.75.75v2.5a.75.75 0 0 0 1.5 0v-2.5A.75.75 0 0 0 8 6Zm0 5.75a.85.85 0 1 0 0-1.7.85.85 0 0 0 0 1.7Z"
                          fill="currentColor"
                        />
                      </svg>
                    )}
                    <span className="min-w-0 flex-1 leading-snug">{reason}</span>
                  </li>
                );
              })}
            </ul>
          )
        )}

        <div className="flex items-center gap-2.5 rounded-xl bg-surface-sunken/70 px-3.5 py-2.5 text-[13px] leading-snug text-text-muted">
          <svg
            viewBox="0 0 16 16"
            width="15"
            height="15"
            aria-hidden="true"
            className="shrink-0 text-text-muted"
          >
            <path
              d="M8 1.5 2.5 3.7v4.1c0 3.24 2.34 5.95 5.5 6.7 3.16-.75 5.5-3.46 5.5-6.7V3.7L8 1.5Zm2.58 5.2-3 3.1a.75.75 0 0 1-1.08 0L5.42 8.7a.75.75 0 0 1 1.08-1.04l.54.56 2.46-2.54a.75.75 0 1 1 1.08 1.04Z"
              fill="currentColor"
            />
          </svg>
          <span>{t('audit.case.verifier_note')}</span>
        </div>
      </PassSegment>
    </CasePass>
  );
}

type ReasonMode = Exclude<ReviewDecisionKind, 'approve'>;

const REASON_LABEL = {
  request_changes: 'audit.decision.request_changes',
  reject: 'audit.decision.reject',
  escalate: 'audit.decision.escalate',
} as const satisfies Record<ReasonMode, string>;

export interface DecisionPanelProps {
  readonly review: ApprovalRequest;
  readonly busy: boolean;
  readonly onDecide: (decision: ReviewDecisionKind, reason: string | null) => Promise<boolean>;
  readonly takeControl?: ReactNode;
}

/**
 * "Your decision": Approve <amount> / Request changes / Reject / Escalate. Non-approve decisions
 * need a reason (inline error + refocus when empty). After a decision every button disables.
 */
export function DecisionPanel({ review, busy, onDecide, takeControl }: DecisionPanelProps) {
  const { t, locale } = useI18n();
  const [mode, setMode] = useState<ReasonMode | null>(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(false);
  const [decided, setDecided] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const amount = proposalAmount(review.params);
  const disabled = busy || decided || review.status !== 'pending';

  const submit = async (decision: ReviewDecisionKind, text: string | null) => {
    const ok = await onDecide(decision, text);
    if (ok) {
      setDecided(true);
      setMode(null);
    }
  };

  const handleReasonSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!mode) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setReasonError(true);
      formRef.current?.querySelector('textarea')?.focus();
      return;
    }
    void submit(mode, trimmed);
  };

  return (
    <section
      aria-labelledby="decision-heading"
      className="flex flex-col gap-4 rounded-2xl border border-border/90 bg-surface-raised p-6 shadow-raised"
    >
      <h2
        id="decision-heading"
        className="text-[17px] leading-snug font-semibold tracking-[-0.02em] text-text"
      >
        {t('audit.decision.heading')}
      </h2>

      <div className="flex flex-wrap items-center gap-2.5">
        <Button
          size="md"
          disabled={disabled}
          onClick={() => void submit('approve', null)}
          data-decision="approve"
          className="px-6"
        >
          {amount
            ? t('audit.decision.approve_amount', { amount: formatMoney(amount, locale) })
            : t('audit.decision.approve')}
        </Button>
        {(['request_changes', 'reject', 'escalate'] as const).map((kind) => (
          <Button
            key={kind}
            variant="secondary"
            size="md"
            disabled={disabled}
            aria-expanded={mode === kind}
            data-open={mode === kind ? 'true' : undefined}
            onClick={() => {
              setMode(kind);
              setReasonError(false);
            }}
            className={cn(
              mode === kind && 'border-accent/55 bg-accent/10 text-accent-text hover:border-accent/70 hover:bg-accent/15',
            )}
          >
            {t(REASON_LABEL[kind])}
          </Button>
        ))}
        {takeControl && <span className="sm:ml-auto">{takeControl}</span>}
      </div>

      {mode && !disabled && (
        <form
          ref={formRef}
          onSubmit={handleReasonSubmit}
          className="flex flex-col gap-3.5 rounded-xl border border-border/90 bg-surface-sunken/65 p-4"
          noValidate
        >
          <TextField
            label={`${t(REASON_LABEL[mode])} · ${t('audit.decision.reason_label')}`}
            value={reason}
            onChange={(value) => {
              setReason(value);
              if (value.trim()) setReasonError(false);
            }}
            maxLength={1000}
            error={reasonError ? t('audit.decision.reason_required') : undefined}
          />
          <div className="flex flex-wrap items-center gap-2.5">
            <Button type="submit" disabled={busy}>
              {busy ? t('audit.decision.sending') : t('audit.decision.submit')}
            </Button>
            <Button variant="ghost" onClick={() => setMode(null)}>
              {t('audit.decision.cancel')}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
