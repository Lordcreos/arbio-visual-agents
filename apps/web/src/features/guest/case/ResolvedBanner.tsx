import { useRef, useState } from 'react';
import { CheckCircle2, Gift, RotateCcw } from 'lucide-react';
import type { PublicCase } from '@arbio/contracts';
import { Button } from '../../../components/ui/Button';
import { SimulatedTag } from '../../../components/ui/Chip';
import { useI18n } from '../../../i18n';
import type { ApiClient } from '../../../lib/api-client';
import { formatDateTime, formatMoney } from '../../../lib/format';
import { canReopen } from './status-model';

export interface ResolvedBannerProps {
  readonly api: ApiClient;
  readonly publicCase: PublicCase;
  readonly onCase: (publicCase: PublicCase, serverTime: string) => void;
}

/**
 * Prominent top-level resolution card shown on both desktop and mobile whenever
 * `publicCase.status === 'resolved'`. Every detail (timestamp, issued benefits, reopen action)
 * comes strictly from persisted `PublicCase` state and server responses.
 */
export function ResolvedBanner({ api, publicCase, onCase }: ResolvedBannerProps) {
  const { t, locale } = useI18n();
  const [reopening, setReopening] = useState(false);
  const [failed, setFailed] = useState(false);
  const keyRef = useRef<{ scope: string; key: string } | null>(null);

  if (publicCase.status !== 'resolved') return null;

  const resolvedAt = publicCase.handling?.lastActionAt ?? publicCase.updatedAt;
  const issuedBenefits = publicCase.benefits.filter(
    (benefit) => benefit.status !== 'under_review' && benefit.status !== 'expired' && benefit.value !== null,
  );
  const showReopen = canReopen(publicCase);

  const handleReopen = async () => {
    if (reopening) return;
    const scope = `${publicCase.id}:${publicCase.version}`;
    if (!keyRef.current || keyRef.current.scope !== scope) {
      keyRef.current = { scope, key: globalThis.crypto.randomUUID() };
    }
    const idempotencyKey = keyRef.current.key;
    setReopening(true);
    setFailed(false);
    try {
      const response = await api.sendGuestResolutionFeedback(publicCase.id, {
        outcome: 'still_broken',
        note: null,
        idempotencyKey,
      });
      keyRef.current = null;
      onCase(response.case, response.serverTime);
    } catch {
      setFailed(true);
    } finally {
      setReopening(false);
    }
  };

  return (
    <section
      aria-labelledby="resolved-banner-title"
      data-resolved-banner
      className="shrink-0 overflow-hidden rounded-2xl border border-success/35 bg-success-tint/65 shadow-raised"
    >
      <span aria-hidden="true" className="block h-1 w-full bg-success sm:h-1.5" />
      <div className="flex flex-col gap-2.5 p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5 sm:py-3.5">
        <div className="flex min-w-0 items-start gap-2.5 sm:gap-3">
          <span
            aria-hidden="true"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-xl bg-success text-on-accent shadow-xs sm:size-10"
          >
            <CheckCircle2 className="size-4.5 sm:size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2
              id="resolved-banner-title"
              className="font-display text-[16px] leading-tight font-bold tracking-[-0.022em] text-text sm:text-[20px]"
            >
              {t('guest.resolved_banner.title')}
            </h2>
            <p className="mt-0.5 text-xs font-medium text-text-muted sm:text-[13px]">
              <time dateTime={resolvedAt} className="tabular-nums">
                {t('guest.resolved_banner.resolved_at', { time: formatDateTime(resolvedAt, locale) })}
              </time>
            </p>

            {issuedBenefits.length > 0 && (
              <ul className="mt-2 flex flex-col gap-1.5">
                {issuedBenefits.map((benefit, index) => (
                  <li
                    // Order matches persisted benefits array in PublicCase.
                    // eslint-disable-next-line react/no-array-index-key
                    key={`${benefit.code ?? benefit.kind}-${index}`}
                    className="inline-flex w-fit max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-success/30 bg-surface-raised/90 px-3 py-1.5 text-xs font-medium text-text shadow-2xs"
                  >
                    <Gift className="size-3.5 shrink-0 text-success" aria-hidden="true" />
                    <span className="font-semibold tabular-nums">
                      {t('guest.resolved_banner.benefit_summary', {
                        amount: formatMoney(benefit.value!, locale),
                      })}
                    </span>
                    {benefit.code && (
                      <span className="rounded-md bg-surface-sunken px-1.5 py-0.5 font-code text-[11px] font-semibold tracking-[0.04em] text-text select-all">
                        {t('guest.resolved_banner.benefit_code', { code: benefit.code })}
                      </span>
                    )}
                    {benefit.simulated && <SimulatedTag>{t('guest.simulated')}</SimulatedTag>}
                  </li>
                ))}
              </ul>
            )}

            {failed && (
              <p role="alert" className="mt-2.5 rounded-xl bg-blocked px-3 py-2 text-xs font-medium text-on-blocked sm:text-sm">
                {t('guest.resolution.error')}
              </p>
            )}
          </div>
        </div>

        {showReopen && (
          <Button
            variant="secondary"
            disabled={reopening}
            onClick={() => void handleReopen()}
            className="min-h-11 w-full shrink-0 sm:w-auto"
          >
            <RotateCcw className="size-4 shrink-0" aria-hidden="true" />
            <span>{reopening ? t('guest.resolved_banner.reopening') : t('guest.resolved_banner.reopen_cta')}</span>
          </Button>
        )}
      </div>
    </section>
  );
}
