import { useId, useState, type FormEvent } from 'react';
import { CalendarCheck, CheckCircle2, Clock, Wrench } from 'lucide-react';
import type { Case, ServiceRequest, ServiceStatus } from '@arbio/contracts';
import { Badge } from '../../../../components/ui/badge';
import { Button } from '../../../../components/ui/Button';
import { Card } from '../../../../components/ui/card';
import { TextField } from '../../../../components/ui/Field';
import { Separator } from '../../../../components/ui/separator';
import { useI18n, type TranslationKey } from '../../../../i18n';
import { formatDateTime } from '../../../../lib/format';
import type { PendingAction } from '../../hooks/use-case-actions';
import { useAuditExtrasI18n } from '../../lib/audit-extras-i18n';
import { formatProviderRef } from '../../lib/labels';

export interface ServiceResolutionPanelProps {
  readonly caseRecord: Case;
  readonly serviceRequests: readonly ServiceRequest[];
  readonly pending: PendingAction;
  readonly onServiceOutcome: (
    serviceRequestId: string,
    outcome: 'accepted' | 'completed' | 'declined',
    note: string | null,
  ) => Promise<boolean>;
  readonly onResolveCase: (resolutionSummary: string, notifyGuest: boolean) => Promise<boolean>;
}

function serviceKindKey(kind: ServiceRequest['kind']): TranslationKey {
  return `audit.service.kind.${kind}` as const;
}

function serviceStatusKey(status: ServiceStatus): TranslationKey {
  return `audit.service.status.${status}` as const;
}

function serviceStatusVariant(status: ServiceStatus) {
  if (status === 'completed') return 'success' as const;
  if (status === 'accepted' || status === 'scheduled') return 'accent' as const;
  if (status === 'requested') return 'changed' as const;
  if (status === 'failed') return 'blocked' as const;
  return 'default' as const;
}

function readProviderLabel(sr: ServiceRequest, fallback: string): string {
  const named =
    'providerName' in sr && typeof sr.providerName === 'string' && sr.providerName.trim()
      ? sr.providerName
      : sr.providerRef;
  return formatProviderRef(named, fallback);
}

/**
 * Inspector panel for confirming/completing service requests and directly resolving a case.
 */
export function ServiceResolutionPanel({
  caseRecord,
  serviceRequests,
  pending,
  onServiceOutcome,
  onResolveCase,
}: ServiceResolutionPanelProps) {
  const { t, locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const notifyCheckboxId = useId();
  const [resolveOpen, setResolveOpen] = useState(false);
  const [summary, setSummary] = useState('');
  const [summaryError, setSummaryError] = useState(false);
  const [notifyGuest, setNotifyGuest] = useState(true);

  const isResolved = caseRecord.operationalStatus === 'resolved';

  const handleResolveSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = summary.trim();
    if (!trimmed) {
      setSummaryError(true);
      event.currentTarget.querySelector('textarea')?.focus();
      return;
    }
    if (await onResolveCase(trimmed, notifyGuest)) {
      setResolveOpen(false);
      setSummary('');
      setSummaryError(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {/* 1. Service Requests Section (only when service requests exist on the case) */}
      {serviceRequests.length > 0 && (
        <Card className="p-5">
          <section aria-labelledby="service-requests-heading" className="flex flex-col gap-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-surface-sunken/70 text-accent-text"
                >
                  <Wrench className="size-4" />
                </span>
                <h2
                  id="service-requests-heading"
                  className="text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-text"
                >
                  {t('audit.service.heading')}
                </h2>
              </div>
              <Badge
                variant="default"
                className="audit-cap-trim min-w-[24px] justify-center font-code text-[11.5px] font-semibold tabular-nums"
              >
                {serviceRequests.length}
              </Badge>
            </div>

            <ul className="flex flex-col gap-3">
              {serviceRequests.map((sr) => {
                const canAcceptOrComplete = sr.status === 'requested';
                const canCompleteScheduled = sr.status === 'accepted' || sr.status === 'scheduled';

                return (
                  <li
                    key={sr.id}
                    data-service-request={sr.id}
                    className="flex flex-col gap-3 rounded-xl border border-border/80 bg-surface-sunken/55 p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14px] font-semibold tracking-[-0.01em] text-text">
                          {t(serviceKindKey(sr.kind))}
                        </span>
                        <Badge variant={serviceStatusVariant(sr.status)}>
                          {t(serviceStatusKey(sr.status))}
                        </Badge>
                        {sr.simulation !== null && (
                          <Badge variant="outline">{t('audit.service.simulated')}</Badge>
                        )}
                      </div>
                      <span className="font-code text-[12px] text-text-muted" title={sr.providerRef}>
                        {t('audit.service.provider_label')}:{' '}
                        {readProviderLabel(sr, tx('service.provider_assigned'))}
                      </span>
                    </div>

                    <p className="text-[13.5px] leading-relaxed text-text-muted">{sr.description}</p>

                    {sr.scheduledFor && (
                      <p className="inline-flex items-center gap-1.5 font-code text-[12px] text-text-muted tabular-nums">
                        <Clock className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
                        <span>
                          {t('audit.service.scheduled_label')}: {formatDateTime(sr.scheduledFor, locale)}
                        </span>
                      </p>
                    )}

                    {(canAcceptOrComplete || canCompleteScheduled) && (
                      <div className="flex flex-wrap items-center gap-2.5 border-t border-border/60 pt-3">
                        {canAcceptOrComplete && (
                          <>
                            <Button
                              variant="secondary"
                              disabled={pending !== null}
                              onClick={() => void onServiceOutcome(sr.id, 'accepted', null)}
                              className="min-h-11"
                            >
                              <CalendarCheck className="size-4 shrink-0" aria-hidden="true" />
                              <span>
                                {pending === 'service'
                                  ? t('audit.service.updating')
                                  : t('audit.service.confirm_appointment')}
                              </span>
                            </Button>
                            <Button
                              variant="primary"
                              disabled={pending !== null}
                              onClick={() => void onServiceOutcome(sr.id, 'completed', null)}
                              className="min-h-11"
                            >
                              <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                              <span>
                                {pending === 'service'
                                  ? t('audit.service.updating')
                                  : t('audit.service.mark_completed')}
                              </span>
                            </Button>
                          </>
                        )}

                        {canCompleteScheduled && (
                          <Button
                            variant="primary"
                            disabled={pending !== null}
                            onClick={() => void onServiceOutcome(sr.id, 'completed', null)}
                            className="min-h-11"
                          >
                            <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                            <span>
                              {pending === 'service'
                                ? t('audit.service.updating')
                                : t('audit.service.mark_service_completed')}
                            </span>
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        </Card>
      )}

      {/* 2. Resolve Case Section */}
      {isResolved ? (
        <section
          aria-labelledby="case-resolved-heading"
          className="flex items-start gap-3 rounded-2xl border border-success/35 bg-success-tint px-5 py-4 text-text shadow-raised"
        >
          <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2
              id="case-resolved-heading"
              className="text-[15px] font-semibold tracking-[-0.015em] text-success"
            >
              {t('audit.resolve.resolved_title')}
            </h2>
            <p className="mt-0.5 text-[13.5px] text-text-muted">
              {caseRecord.resolvedAt
                ? t('audit.resolve.resolved_at', {
                    time: formatDateTime(caseRecord.resolvedAt, locale),
                  })
                : t('audit.resolve.resolved_body')}
            </p>
          </div>
        </section>
      ) : (
        <Card className="p-5">
          <section aria-labelledby="resolve-case-heading" className="flex flex-col gap-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-success/25 bg-success-tint text-success"
                >
                  <CheckCircle2 className="size-4" />
                </span>
                <h2
                  id="resolve-case-heading"
                  className="text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-text"
                >
                  {t('audit.resolve.heading')}
                </h2>
              </div>

              {!resolveOpen && (
                <Button
                  variant="secondary"
                  disabled={pending !== null}
                  onClick={() => setResolveOpen(true)}
                  className="min-h-11"
                >
                  <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />
                  <span>{t('audit.resolve.open_button')}</span>
                </Button>
              )}
            </div>

            {resolveOpen && (
              <>
                <Separator />
                <form onSubmit={handleResolveSubmit} noValidate className="flex flex-col gap-3.5">
                  <TextField
                    label={t('audit.resolve.summary_label')}
                    placeholder={t('audit.resolve.summary_placeholder')}
                    value={summary}
                    onChange={(value) => {
                      setSummary(value);
                      if (value.trim()) setSummaryError(false);
                    }}
                    maxLength={2000}
                    error={summaryError ? t('audit.resolve.summary_required') : undefined}
                  />

                  <label
                    htmlFor={notifyCheckboxId}
                    className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 text-[14px] text-text select-none"
                  >
                    <input
                      id={notifyCheckboxId}
                      type="checkbox"
                      checked={notifyGuest}
                      onChange={(event) => setNotifyGuest(event.target.checked)}
                      disabled={pending !== null}
                      className="size-4.5 rounded border-border-strong accent-accent"
                    />
                    <span>{t('audit.resolve.notify_guest_label')}</span>
                  </label>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <Button type="submit" disabled={pending !== null} className="min-h-11">
                      <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                      <span>
                        {pending === 'resolve'
                          ? t('audit.resolve.submitting')
                          : t('audit.resolve.submit')}
                      </span>
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={pending !== null}
                      onClick={() => {
                        setResolveOpen(false);
                        setSummaryError(false);
                      }}
                      className="min-h-11"
                    >
                      {t('audit.decision.cancel')}
                    </Button>
                  </div>
                </form>
              </>
            )}
          </section>
        </Card>
      )}
    </div>
  );
}
