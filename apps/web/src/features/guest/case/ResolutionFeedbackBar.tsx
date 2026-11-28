import { useRef, useState } from 'react';
import type { PublicCase, ResolutionFeedbackOutcome } from '@arbio/contracts';
import { Button } from '../../../components/ui/Button';
import { useI18n } from '../../../i18n';
import type { ApiClient } from '../../../lib/api-client';
import { CheckIcon } from '../intake/CategoryIcon';
import { canConfirmResolution, canReopen } from './status-model';

export interface ResolutionFeedbackBarProps {
  readonly api: ApiClient;
  readonly publicCase: PublicCase;
  readonly onCase: (publicCase: PublicCase, serverTime: string) => void;
}

type Result = { readonly outcome: ResolutionFeedbackOutcome } | null;

/**
 * "It's fixed" / "Still not fixed · reopen" (GUEST_STATUS_UX §3.9, §5.4). Shown only when the
 * projection allows it. Idempotent per outcome: retries reuse the same key; reopening keeps the
 * same case and its whole history.
 */
export function ResolutionFeedbackBar({ api, publicCase, onCase }: ResolutionFeedbackBarProps) {
  const { t } = useI18n();
  const [sending, setSending] = useState<ResolutionFeedbackOutcome | null>(null);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const keysRef = useRef<Partial<Record<ResolutionFeedbackOutcome, string>>>({});

  const showConfirm = canConfirmResolution(publicCase);
  const showReopen = canReopen(publicCase);

  if (result) {
    return (
      <p
        role="status"
        data-resolution-feedback={result.outcome}
        className="flex items-start gap-2.5 rounded-xl border border-success/25 bg-success-tint/55 px-4 py-3 text-sm font-medium text-text"
      >
        <span
          aria-hidden="true"
          className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-success text-on-accent"
        >
          <CheckIcon className="size-3.5" />
        </span>
        <span>{t(result.outcome === 'confirmed' ? 'guest.resolution.confirmed' : 'guest.resolution.reopened')}</span>
      </p>
    );
  }
  if (!showConfirm && !showReopen) return null;

  const send = async (outcome: ResolutionFeedbackOutcome) => {
    if (sending) return;
    const key = (keysRef.current[outcome] ??= globalThis.crypto.randomUUID());
    setSending(outcome);
    setFailed(false);
    try {
      const response = await api.sendGuestResolutionFeedback(publicCase.id, { outcome, note: null, idempotencyKey: key });
      setResult({ outcome: response.outcome });
      onCase(response.case, response.serverTime);
    } catch {
      setFailed(true);
    } finally {
      setSending(null);
    }
  };

  return (
    <div data-resolution-feedback="ask" className="rounded-xl border border-border/85 bg-surface-sunken/55 p-4">
      <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-text">{t('guest.resolution.title')}</h3>
      <div className="mt-3 flex flex-col gap-2 min-[420px]:flex-row min-[420px]:flex-wrap">
        {showConfirm && (
          <Button className="flex-1" disabled={sending !== null} onClick={() => void send('confirmed')}>
            <CheckIcon className="size-4" />
            {sending === 'confirmed' ? t('guest.resolution.sending') : t('guest.resolution.confirm')}
          </Button>
        )}
        {showReopen && (
          <Button variant="secondary" className="flex-1" disabled={sending !== null} onClick={() => void send('still_broken')}>
            {sending === 'still_broken' ? t('guest.resolution.sending') : t('guest.resolution.reopen')}
          </Button>
        )}
      </div>
      {failed && (
        <p role="alert" className="mt-3 rounded-xl bg-blocked px-3.5 py-2.5 text-sm text-on-blocked">
          {t('guest.resolution.error')}
        </p>
      )}
    </div>
  );
}
