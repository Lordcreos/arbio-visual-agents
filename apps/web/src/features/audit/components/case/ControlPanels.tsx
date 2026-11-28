import { useState, type FormEvent } from 'react';
import { Button } from '../../../../components/ui/Button';
import { TextField } from '../../../../components/ui/Field';
import { useI18n } from '../../../../i18n';
import type { PendingAction } from '../../hooks/use-case-actions';

/** Calm Apple quiet button for taking human control of a conversation. */
export function TakeControlButton({
  pending,
  onTake,
}: {
  readonly pending: PendingAction;
  readonly onTake: () => void;
}) {
  const { t } = useI18n();
  return (
    <Button variant="quiet" size="sm" disabled={pending !== null} onClick={onTake} className="rounded-full px-4">
      {pending === 'takeover' ? t('audit.control.taking') : t('audit.control.take')}
    </Button>
  );
}

/**
 * Human-in-control banner (AC16): sticky Apple frosted translucent bar with an unmistakable
 * live indicator dot, clear status text, and the required-summary hand-back flow + composer.
 */
export function ControlBanner({
  pending,
  onRelease,
  onSend,
}: {
  readonly pending: PendingAction;
  readonly onRelease: (summary: string) => Promise<boolean>;
  readonly onSend: (body: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [handingBack, setHandingBack] = useState(false);
  const [summary, setSummary] = useState('');
  const [summaryError, setSummaryError] = useState(false);
  const [draft, setDraft] = useState('');

  const handleRelease = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = summary.trim();
    if (!trimmed) {
      setSummaryError(true);
      event.currentTarget.querySelector('textarea')?.focus();
      return;
    }
    if (await onRelease(trimmed)) {
      setSummary('');
      setHandingBack(false);
    }
  };

  const handleSend = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = draft.trim();
    if (!body) return;
    if (await onSend(body)) setDraft('');
  };

  return (
    <div className="flex flex-col gap-4">
      <section
        aria-labelledby="control-banner-title"
        className="apple-glass audit-z-control sticky top-3 rounded-2xl border border-accent/35 px-5 py-4 text-text shadow-lift"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span
              aria-hidden="true"
              className="audit-live-dot mt-1.5 size-2.5 shrink-0 rounded-full bg-accent ring-4 ring-accent/20"
            />
            <div className="min-w-0">
              <h2
                id="control-banner-title"
                className="text-[16px] leading-snug font-semibold tracking-[-0.015em] text-text"
              >
                {t('audit.control.banner_title')}
              </h2>
              <p className="mt-0.5 text-sm leading-snug text-text-muted">{t('audit.control.banner_body')}</p>
            </div>
          </div>
          {!handingBack && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setHandingBack(true)}
              disabled={pending !== null}
              className="shrink-0 rounded-full px-4"
            >
              {t('audit.control.hand_back')}
            </Button>
          )}
        </div>
        {handingBack && (
          <form
            onSubmit={handleRelease}
            noValidate
            className="mt-4 flex flex-col gap-3.5 rounded-xl border border-border/80 bg-surface-raised p-4 text-text"
          >
            <TextField
              label={t('audit.control.handback_label')}
              value={summary}
              onChange={(value) => {
                setSummary(value);
                if (value.trim()) setSummaryError(false);
              }}
              maxLength={2000}
              error={summaryError ? t('audit.control.handback_required') : undefined}
            />
            <div className="flex flex-wrap items-center gap-2.5">
              <Button type="submit" disabled={pending !== null}>
                {pending === 'release' ? t('audit.control.handing_back') : t('audit.control.hand_back')}
              </Button>
              <Button variant="ghost" onClick={() => setHandingBack(false)}>
                {t('audit.decision.cancel')}
              </Button>
            </div>
          </form>
        )}
      </section>

      <form
        onSubmit={handleSend}
        className="flex flex-col gap-3.5 rounded-2xl border border-accent/30 bg-surface-raised p-5 shadow-raised"
      >
        <TextField label={t('audit.composer.label')} value={draft} onChange={setDraft} maxLength={4000} rows={3} />
        <Button type="submit" className="self-end" disabled={pending !== null || draft.trim().length === 0}>
          {pending === 'message' ? t('audit.composer.sending') : t('audit.composer.send')}
        </Button>
      </form>
    </div>
  );
}

/** Case-level escalation to a human team (creates a human task server-side). */
export function EscalatePanel({
  pending,
  onEscalate,
}: {
  readonly pending: PendingAction;
  readonly onEscalate: (queue: string, reason: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [queue, setQueue] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ queue: boolean; reason: boolean }>({ queue: false, reason: false });

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = { queue: !queue.trim(), reason: !reason.trim() };
    setErrors(next);
    if (next.queue || next.reason) {
      event.currentTarget.querySelector<HTMLElement>(next.queue ? 'input' : 'textarea')?.focus();
      return;
    }
    if (await onEscalate(queue.trim(), reason.trim())) {
      setOpen(false);
      setQueue('');
      setReason('');
    }
  };

  return (
    <section
      aria-labelledby="escalate-heading"
      className="flex flex-col gap-3.5 rounded-2xl border border-border/90 bg-surface-raised p-5 shadow-raised"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="escalate-heading"
          className="text-[16px] leading-snug font-semibold tracking-[-0.015em] text-text"
        >
          {t('audit.escalate.heading')}
        </h2>
        {!open && (
          <Button variant="secondary" size="sm" disabled={pending !== null} onClick={() => setOpen(true)}>
            {t('audit.escalate.submit')}
          </Button>
        )}
      </div>
      {open && (
        <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-3.5 border-t border-border/75 pt-4">
          <TextField
            label={t('audit.escalate.queue_label')}
            value={queue}
            onChange={setQueue}
            multiline={false}
            maxLength={120}
            error={errors.queue ? t('audit.escalate.queue_required') : undefined}
          />
          <TextField
            label={t('audit.escalate.reason_label')}
            value={reason}
            onChange={setReason}
            maxLength={500}
            error={errors.reason ? t('audit.decision.reason_required') : undefined}
          />
          <div className="flex flex-wrap items-center gap-2.5">
            <Button type="submit" disabled={pending !== null}>
              {t('audit.escalate.submit')}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t('audit.decision.cancel')}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
