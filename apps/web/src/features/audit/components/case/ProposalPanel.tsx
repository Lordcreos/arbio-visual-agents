import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ApprovalRequest, ReviewDecisionKind } from '@arbio/contracts';
import { Button } from '../../../../components/ui/Button';
import { CasePass, PassHead, PassSegment, Perforation } from '../../../../components/ui/CasePass';
import { Chip } from '../../../../components/ui/Chip';
import { TextField } from '../../../../components/ui/Field';
import { useI18n } from '../../../../i18n';
import { formatDateTime, formatMoney } from '../../../../lib/format';
import { useAgentLabels } from '../../lib/agents';
import { keys, proposalAmount } from '../../lib/labels';
import { AgentAvatar } from '../AgentStrip';

function ParamValue({ value }: { readonly value: unknown }) {
  const { locale } = useI18n();
  const money = proposalAmount({ amount: value });
  if (money) return <span className="font-code font-semibold tabular-nums">{formatMoney(money, locale)}</span>;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return <span className="font-code break-all">{String(value)}</span>;
  }
  return <code className="font-code text-[12px] break-all whitespace-pre-wrap">{JSON.stringify(value, null, 1)}</code>;
}

const FIELD_LABEL = 'text-xs font-bold tracking-[0.06em] text-text-muted uppercase';

/** The proposal pass: exact action, amount, params, policy + version, evidence, Verifier result. */
export function ProposalPass({ review }: { readonly review: ApprovalRequest }) {
  const { t, locale } = useI18n();
  const amount = proposalAmount(review.params);
  const params = Object.entries(review.params);
  const agentName = useAgentLabels().name(review.requestedByAgent);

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
      <PassSegment className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <AgentAvatar agentId={review.requestedByAgent} />
          <div className="min-w-0">
            <p className="font-board text-[22px] leading-tight font-semibold tracking-[0.03em] uppercase">
              {t(keys.action(review.action))}
            </p>
            {amount && (
              <p className="font-code text-[40px] leading-none font-semibold tabular-nums" data-testid="proposal-amount">
                {formatMoney(amount, locale)}
              </p>
            )}
          </div>
          {review.status !== 'pending' && <Chip>{t(keys.approval(review.status))}</Chip>}
        </div>
        <p className="max-w-[60ch] text-base">{review.summary}</p>
        <div>
          <h3 className={FIELD_LABEL}>{t('audit.case.params_heading')}</h3>
          {params.length === 0 ? (
            <p className="mt-1 text-sm text-text-muted">{t('audit.case.params_empty')}</p>
          ) : (
            <dl className="mt-1 divide-y divide-border">
              {params.map(([key, value]) => (
                <div key={key} className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 py-1.5 text-sm">
                  <dt className="font-code text-[12px] text-text-muted">{key}</dt>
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
      <PassSegment className="grid gap-3 sm:grid-cols-2">
        <div>
          <h3 className={FIELD_LABEL}>{t('audit.case.policy_label')}</h3>
          <p className="mt-1 font-code text-sm font-semibold">
            {review.policyId && review.policyVersion !== null
              ? t('audit.case.policy_value', { id: review.policyId, version: review.policyVersion })
              : t('audit.case.policy_none')}
          </p>
        </div>
        <div className="min-w-0">
          <h3 className={FIELD_LABEL}>{t('audit.case.evidence_label')}</h3>
          {review.evidenceIds.length === 0 ? (
            <p className="mt-1 text-sm text-text-muted">{t('audit.case.evidence_none')}</p>
          ) : (
            <ul className="mt-1 flex flex-col gap-0.5">
              {review.evidenceIds.map((id) => (
                <li key={id} className="truncate font-code text-[12px]" title={id}>
                  {id}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="min-w-0 sm:col-span-2">
          <h3 className={FIELD_LABEL}>{t('audit.case.hash_label')}</h3>
          <p className="mt-1 truncate font-code text-[12px] text-text-muted" title={review.proposalHash}>
            {review.proposalHash}
          </p>
        </div>
      </PassSegment>
      <Perforation />
      <PassSegment className="flex flex-col gap-2">
        <h3 className={FIELD_LABEL}>{t('audit.case.verifier_label')}</h3>
        {review.verifierResult === null ? (
          <p className="text-sm text-text-muted">{t('audit.case.verifier_none')}</p>
        ) : (
          <>
            <Chip tone={review.verifierResult.passed ? 'success' : 'neutral'} className="w-fit">
              {t(review.verifierResult.passed ? 'audit.case.verifier_passed' : 'audit.case.verifier_failed')}
            </Chip>
            {review.verifierResult.reasons.length > 0 && (
              <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
                {review.verifierResult.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
          </>
        )}
        <p className="rounded-md bg-surface-sunken px-3 py-2 text-sm text-text-muted">{t('audit.case.verifier_note')}</p>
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
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-5"
    >
      <h2 id="decision-heading" className="font-board text-[22px] font-semibold tracking-[0.03em] uppercase">
        {t('audit.decision.heading')}
      </h2>
      <div className="flex flex-wrap gap-2">
        <Button disabled={disabled} onClick={() => void submit('approve', null)} data-decision="approve">
          {amount
            ? t('audit.decision.approve_amount', { amount: formatMoney(amount, locale) })
            : t('audit.decision.approve')}
        </Button>
        {(['request_changes', 'reject', 'escalate'] as const).map((kind) => (
          <Button
            key={kind}
            variant="secondary"
            disabled={disabled}
            aria-expanded={mode === kind}
            onClick={() => {
              setMode(kind);
              setReasonError(false);
            }}
          >
            {t(REASON_LABEL[kind])}
          </Button>
        ))}
        {takeControl && <span className="sm:ml-auto">{takeControl}</span>}
      </div>
      {mode && !disabled && (
        <form ref={formRef} onSubmit={handleReasonSubmit} className="flex flex-col gap-3" noValidate>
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
          <div className="flex flex-wrap gap-2">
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
