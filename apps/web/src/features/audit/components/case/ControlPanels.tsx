import { useState, type FormEvent } from 'react';
import { Button } from '../../../../components/ui/Button';
import { TextField } from '../../../../components/ui/Field';
import { useI18n } from '../../../../i18n';
import type { PendingAction } from '../../hooks/use-case-actions';

/** Dashed "Take control" (DESIGN.md › Buttons › Quiet). */
export function TakeControlButton({
  pending,
  onTake,
}: {
  readonly pending: PendingAction;
  readonly onTake: () => void;
}) {
  const { t } = useI18n();
  return (
    <Button
      variant="quiet"
      size="sm"
      disabled={pending !== null}
      onClick={onTake}
      className="font-board text-[15px] tracking-[0.06em] uppercase"
    >
      {pending === 'takeover' ? t('audit.control.taking') : t('audit.control.take')}
    </Button>
  );
}

/**
 * Human-in-control banner (AC16): sticky board-colour bar with a 3px signal rule, what it means,
 * and the hand-back form (summary required). The composer is only rendered in this state.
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
        className="audit-z-control sticky top-0 rounded-lg border border-board-border border-b-[3px] border-b-signal bg-board px-6 py-3.5 text-board-text shadow-raised"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span aria-hidden="true" className="mt-1.5 size-2.5 shrink-0 rounded-full bg-signal" />
            <div className="min-w-0">
              <h2
                id="control-banner-title"
                className="font-board text-[19px] leading-tight font-bold tracking-[0.06em] text-signal uppercase"
              >
                {t('audit.control.banner_title')}
              </h2>
              <p className="mt-0.5 text-sm text-board-text-muted">{t('audit.control.banner_body')}</p>
            </div>
          </div>
          {!handingBack && (
            <button
              type="button"
              onClick={() => setHandingBack(true)}
              disabled={pending !== null}
              className="min-h-11 rounded-md border border-signal bg-board-raised px-4 font-board text-[15px] font-bold tracking-[0.06em] text-signal uppercase transition-colors duration-[180ms] hover:bg-board-high disabled:opacity-45 motion-reduce:transition-none"
            >
              {t('audit.control.hand_back')}
            </button>
          )}
        </div>
        {handingBack && (
          <form
            onSubmit={handleRelease}
            noValidate
            className="mt-3.5 flex flex-col gap-3 rounded-md border border-border bg-surface-raised p-4 text-text"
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
            <div className="flex flex-wrap gap-2">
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
        className="flex flex-col gap-3 rounded-lg border-2 border-signal bg-surface-raised p-5 shadow-raised"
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
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-5 shadow-raised"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="escalate-heading"
          className="font-board text-[17px] font-bold tracking-[0.08em] text-text-muted uppercase"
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
        <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-3 border-t border-border pt-3">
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
          <div className="flex flex-wrap gap-2">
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
