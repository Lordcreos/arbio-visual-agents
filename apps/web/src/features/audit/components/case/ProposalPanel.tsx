import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronRight,
  FileCheck2,
  Gavel,
  Lock,
  MessageSquareDiff,
  Receipt,
  Scale,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import type { ApprovalRequest, ReviewDecisionKind } from '@arbio/contracts';
import { Badge } from '../../../../components/ui/badge';
import { Button } from '../../../../components/ui/Button';
import { Card } from '../../../../components/ui/card';
import { TextField } from '../../../../components/ui/Field';
import { Separator } from '../../../../components/ui/separator';
import { useI18n } from '../../../../i18n';
import { cn } from '../../../../lib/cn';
import { formatDateTime, formatMoney } from '../../../../lib/format';
import { agentFillStyle, useAgentLabels } from '../../lib/agents';
import { useAuditExtrasI18n, type AuditExtraKey } from '../../lib/audit-extras-i18n';
import {
  formatPercentPoints,
  humanizeVerifierReason,
  keys,
  proposalAmount,
  truncateHash,
} from '../../lib/labels';

const TECHNICAL_UUID_KEYS: ReadonlySet<string> = new Set([
  'caseId',
  'compensationId',
  'paymentRecordId',
  'refundRequestId',
  'approvalRequestId',
  'taskId',
  'runId',
  'reservationId',
]);

const UUID_VALUE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PARAM_LABEL_KEY: Readonly<Record<string, AuditExtraKey>> = {
  amount: 'proposal.param.amount',
  value: 'proposal.param.amount',
  percentOfAccommodation: 'proposal.param.percentOfAccommodation',
  ruleId: 'proposal.param.ruleId',
  reservationRef: 'proposal.param.reservationRef',
  validityDays: 'proposal.param.validityDays',
  reason: 'proposal.param.reason',
  rationale: 'proposal.param.rationale',
  kind: 'proposal.param.kind',
  code: 'proposal.param.code',
};

function isTechnicalMetadataEntry(key: string, value: unknown): boolean {
  if (TECHNICAL_UUID_KEYS.has(key)) return true;
  if (key.endsWith('Id') && typeof value === 'string' && UUID_VALUE_RE.test(value.trim())) {
    return true;
  }
  return false;
}

function humanizeParamKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!spaced) return key;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
}

function ParamValue({ paramKey, value }: { readonly paramKey: string; readonly value: unknown }) {
  const { locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const money = proposalAmount({ amount: value });
  if (money) {
    return (
      <span className="font-code text-[13px] font-semibold text-text tabular-nums">
        {formatMoney(money, locale)}
      </span>
    );
  }
  if (paramKey === 'percentOfAccommodation' && typeof value === 'number' && Number.isFinite(value)) {
    return (
      <span className="font-code text-[13px] font-semibold text-text tabular-nums">
        {formatPercentPoints(value, locale)}
      </span>
    );
  }
  if (paramKey === 'validityDays' && typeof value === 'number' && Number.isFinite(value)) {
    return (
      <span className="font-code text-[13px] font-medium text-text tabular-nums">
        {tx('proposal.param.days_value', { days: value })}
      </span>
    );
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return (
      <span className="font-code text-[13px] font-medium break-all text-text tabular-nums">
        {String(value)}
      </span>
    );
  }
  return (
    <code className="font-code text-xs break-all whitespace-pre-wrap text-text">
      {JSON.stringify(value, null, 1)}
    </code>
  );
}

const SECTION_LABEL = 'inline-flex items-center gap-1.5 text-[11.5px] font-semibold tracking-[0.01em] text-text-muted';

/**
 * Flagship Compensation Proposal Decision Sheet:
 * Elevated top-accented sheet with tabular hero amount, Attio-style execution payload table,
 * policy & evidence badges, mono proposal hash block, and Verifier guardrails box.
 */
export function ProposalPass({ review }: { readonly review: ApprovalRequest }) {
  const { t, locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const amount = proposalAmount(review.params);
  const hasFlatMoney =
    typeof review.params.amountMinor === 'number' && typeof review.params.currency === 'string';
  const displayParams: Array<[string, unknown]> = [];
  const technicalMetadata: Array<[string, unknown]> = [];

  if (hasFlatMoney && amount) {
    displayParams.push(['amount', amount]);
  }
  for (const [key, value] of Object.entries(review.params)) {
    if (hasFlatMoney && (key === 'amountMinor' || key === 'currency')) continue;
    if (isTechnicalMetadataEntry(key, value)) {
      technicalMetadata.push([key, value]);
    } else {
      displayParams.push([key, value]);
    }
  }

  const labelForParam = (key: string): string => {
    const extraKey = PARAM_LABEL_KEY[key];
    return extraKey ? tx(extraKey) : humanizeParamKey(key);
  };

  const { name, code } = useAgentLabels();
  const agentName = name(review.requestedByAgent);
  const verifier = review.verifierResult;

  return (
    <article
      aria-label={t('audit.case.proposal_heading', { agent: agentName })}
      className="overflow-hidden rounded-2xl border border-border/90 border-t-2 border-t-accent bg-surface-raised text-text shadow-raised"
    >
      {/* Proposal Sheet Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/75 bg-surface-raised px-5 py-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-accent/20 bg-accent/10 text-accent-text"
          >
            {amount ? <Receipt className="size-4" /> : <Sparkles className="size-4" />}
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-[16px] leading-snug font-semibold tracking-[-0.018em] text-text">
              {t('audit.case.proposal_heading', { agent: agentName })}
            </h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-1.5 font-code text-[11.5px] font-medium text-text-muted tabular-nums">
              <span>{formatDateTime(review.createdAt, locale)}</span>
              <span aria-hidden="true">·</span>
              <span>{t('audit.case.proposal_version', { version: review.proposalVersion })}</span>
            </p>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {review.status !== 'pending' && (
            <Badge
              variant={
                review.status === 'approved'
                  ? 'success'
                  : review.status === 'changes_requested'
                    ? 'changed'
                    : 'default'
              }
            >
              {t(keys.approval(review.status))}
            </Badge>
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
            <span className="font-code text-[11px] font-semibold tracking-[0.03em] text-text-muted">
              {code(review.requestedByAgent)}
            </span>
          </span>
        </div>
      </header>

      {/* Hero Amount, Summary & Execution Payload */}
      <div className="flex flex-col gap-5 px-5 py-5 sm:px-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
          <div className="flex min-w-0 flex-col gap-1">
            <p
              className={cn(
                amount
                  ? 'text-[13px] font-semibold tracking-[-0.01em] text-text-muted'
                  : 'text-[22px] leading-snug font-semibold tracking-[-0.02em] text-text',
              )}
            >
              {t(keys.action(review.action))}
            </p>
            {amount && (
              <p
                className="font-code text-[36px] leading-[1.06] font-semibold tracking-[-0.03em] text-accent-text tabular-nums"
                data-testid="proposal-amount"
              >
                {formatMoney(amount, locale)}
              </p>
            )}
          </div>

          <p className="max-w-[54ch] text-[14.5px] leading-[1.58] text-text-muted sm:pt-1">
            {review.summary}
          </p>
        </div>

        {/* Attio-style Key-Value Execution Payload Table */}
        <div className="flex flex-col gap-2">
          <h3 className={SECTION_LABEL}>
            <SlidersHorizontal className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
            <span>{t('audit.case.params_heading')}</span>
          </h3>
          {displayParams.length === 0 && technicalMetadata.length === 0 ? (
            <p className="rounded-xl border border-border/75 bg-surface-sunken/40 px-4 py-3 text-sm text-text-muted">
              {t('audit.case.params_empty')}
            </p>
          ) : (
            <div className="flex flex-col gap-2.5">
              {displayParams.length > 0 && (
                <dl className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border/80 bg-surface-sunken/45">
                  {displayParams.map(([key, value]) => (
                    <div
                      key={key}
                      className="grid grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)] items-baseline gap-x-4 px-4 py-2.5 text-sm sm:grid-cols-[minmax(9rem,auto)_1fr]"
                    >
                      <dt className="min-w-0 text-xs font-medium break-words text-text-muted">
                        {labelForParam(key)}
                      </dt>
                      <dd className="min-w-0 text-right">
                        <ParamValue paramKey={key} value={value} />
                      </dd>
                    </div>
                  ))}
                </dl>
              )}

              {technicalMetadata.length > 0 && (
                <details
                  data-audit-metadata-drawer
                  className="group rounded-xl border border-border/70 bg-surface-sunken/35 px-3.5 py-2"
                >
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 font-code text-[11.5px] font-medium text-text-muted select-none hover:text-text">
                    <ChevronRight
                      className="size-3.5 shrink-0 transition-transform duration-150 group-open:rotate-90"
                      aria-hidden="true"
                    />
                    <span>{tx('proposal.audit_metadata', { count: technicalMetadata.length })}</span>
                  </summary>
                  <dl className="mt-2 divide-y divide-border/60 border-t border-border/60 pt-1.5">
                    {technicalMetadata.map(([key, value]) => (
                      <div
                        key={key}
                        className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] items-baseline gap-x-3 py-1.5 text-xs"
                      >
                        <dt className="min-w-0 font-code text-[11px] font-medium text-text-subtle">
                          {key}
                        </dt>
                        <dd className="min-w-0 truncate text-right font-code text-[11px] text-text-muted" title={String(value)}>
                          {typeof value === 'string' ? truncateHash(value, 8, 6) : String(value)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )}
            </div>
          )}
        </div>
      </div>

      <Separator />

      {/* Policy, Evidence & Integrity Hash */}
      <div className="grid gap-4 px-5 py-4.5 sm:grid-cols-2 sm:px-6">
        <div className="flex min-w-0 flex-col items-start gap-2">
          <h3 className={SECTION_LABEL}>
            <Shield className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
            <span>{t('audit.case.policy_label')}</span>
          </h3>
          <Badge variant="default" className="px-3 py-1 font-code text-[12px] font-medium text-text tabular-nums">
            {review.policyId && review.policyVersion !== null
              ? t('audit.case.policy_value', { id: review.policyId, version: review.policyVersion })
              : t('audit.case.policy_none')}
          </Badge>
        </div>

        <div className="flex min-w-0 flex-col items-start gap-2">
          <h3 className={SECTION_LABEL}>
            <FileCheck2 className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
            <span>{t('audit.case.evidence_label')}</span>
          </h3>
          {review.evidenceIds.length === 0 ? (
            <p className="text-sm text-text-muted">{t('audit.case.evidence_none')}</p>
          ) : (
            <ul className="flex max-w-full flex-wrap gap-1.5">
              {review.evidenceIds.map((id) => (
                <li key={id} className="max-w-full">
                  <Badge
                    variant="default"
                    className="max-w-full truncate px-2.5 py-0.5 font-code text-[11.5px] font-medium text-text"
                    title={id}
                  >
                    {truncateHash(id, 8, 4)}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-border/75 bg-surface-sunken/70 px-3.5 py-2.5 sm:col-span-2">
          <h3 className={SECTION_LABEL}>
            <Lock className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
            <span>{t('audit.case.hash_label')}</span>
          </h3>
          <p className="truncate font-code text-xs text-text-muted tabular-nums" title={review.proposalHash}>
            {truncateHash(review.proposalHash, 16, 6)}
          </p>
        </div>
      </div>

      <Separator />

      {/* Verifier Guardrails Box */}
      <div className="px-5 py-5 sm:px-6">
        <div
          className={cn(
            'flex flex-col gap-3.5 rounded-xl border p-4',
            verifier === null
              ? 'border-border/80 bg-surface-sunken/45'
              : verifier.passed
                ? 'border-success/25 bg-success-tint/50'
                : 'border-changed/35 bg-changed-tint/50',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="inline-flex items-center gap-2 text-[13px] font-semibold tracking-[-0.01em] text-text">
              {verifier === null ? (
                <Shield className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
              ) : verifier.passed ? (
                <ShieldCheck className="size-4 shrink-0 text-success" aria-hidden="true" />
              ) : (
                <ShieldAlert className="size-4 shrink-0 text-changed-text" aria-hidden="true" />
              )}
              <span>{t('audit.case.verifier_label')}</span>
            </h3>
            {verifier !== null && (
              <Badge variant={verifier.passed ? 'success' : 'changed'}>
                {verifier.passed ? (
                  <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>
                  {t(verifier.passed ? 'audit.case.verifier_passed' : 'audit.case.verifier_failed')}
                </span>
              </Badge>
            )}
          </div>

          {verifier === null ? (
            <p className="text-sm text-text-muted">{t('audit.case.verifier_none')}</p>
          ) : (
            verifier.reasons.length > 0 && (
              <ul className="divide-y divide-border/55 overflow-hidden rounded-lg border border-border/65 bg-surface-raised/80 text-sm">
                {verifier.reasons.map((reason) => (
                  <li key={reason} className="flex items-start gap-2.5 px-3.5 py-2.5 text-text">
                    {verifier.passed ? (
                      <CheckCircle2
                        className="mt-0.5 size-4 shrink-0 text-success"
                        aria-hidden="true"
                      />
                    ) : (
                      <AlertTriangle
                        className="mt-0.5 size-4 shrink-0 text-changed-text"
                        aria-hidden="true"
                      />
                    )}
                    <span className="min-w-0 flex-1 text-[13.5px] leading-snug" title={reason}>
                      {humanizeVerifierReason(reason)}
                    </span>
                  </li>
                ))}
              </ul>
            )
          )}

          <div className="flex items-center gap-2 pt-0.5 text-[12.5px] leading-snug text-text-muted">
            <Scale className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
            <span>{t('audit.case.verifier_note')}</span>
          </div>
        </div>
      </div>
    </article>
  );
}

type ReasonMode = Exclude<ReviewDecisionKind, 'approve'>;

const REASON_LABEL = {
  request_changes: 'audit.decision.request_changes',
  reject: 'audit.decision.reject',
  escalate: 'audit.decision.escalate',
} as const satisfies Record<ReasonMode, string>;

const REASON_ICON = {
  request_changes: MessageSquareDiff,
  reject: X,
  escalate: ArrowUpRight,
} as const;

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
    <Card className="p-5 sm:p-6">
      <section aria-labelledby="decision-heading" className="flex flex-col gap-4">
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-surface-sunken/70 text-text-muted"
          >
            <Gavel className="size-4" />
          </span>
          <h2
            id="decision-heading"
            className="text-[16px] leading-snug font-semibold tracking-[-0.018em] text-text"
          >
            {t('audit.decision.heading')}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            size="md"
            disabled={disabled}
            onClick={() => void submit('approve', null)}
            data-decision="approve"
            className="px-5"
          >
            <Check className="size-4 shrink-0" aria-hidden="true" />
            <span>
              {amount
                ? t('audit.decision.approve_amount', { amount: formatMoney(amount, locale) })
                : t('audit.decision.approve')}
            </span>
          </Button>
          {(['request_changes', 'reject', 'escalate'] as const).map((kind) => {
            const Icon = REASON_ICON[kind];
            return (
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
                  mode === kind &&
                    'border-accent/55 bg-accent/10 text-accent-text hover:border-accent/70 hover:bg-accent/15',
                )}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span>{t(REASON_LABEL[kind])}</span>
              </Button>
            );
          })}
          {takeControl && <span className="sm:ml-auto">{takeControl}</span>}
        </div>

        {mode && !disabled && (
          <form
            ref={formRef}
            onSubmit={handleReasonSubmit}
            className="flex flex-col gap-3.5 rounded-xl border border-border/85 bg-surface-sunken/55 p-4"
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
    </Card>
  );
}
