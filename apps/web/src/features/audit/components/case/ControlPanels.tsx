import { useRef, useState, type FormEvent } from 'react';
import {
  ArrowUpRight,
  MessageSquareText,
  RotateCcw,
  Send,
  Shield,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { Badge } from '../../../../components/ui/badge';
import { Button } from '../../../../components/ui/Button';
import { Card } from '../../../../components/ui/card';
import { TextField } from '../../../../components/ui/Field';
import { Separator } from '../../../../components/ui/separator';
import { useI18n } from '../../../../i18n';
import { cn } from '../../../../lib/cn';
import type { PendingAction } from '../../hooks/use-case-actions';
import { useAuditExtrasI18n, type AuditExtraKey } from '../../lib/audit-extras-i18n';

interface QuickReplyTemplate {
  readonly id: string;
  readonly labelKey: AuditExtraKey;
  readonly bodyKey: AuditExtraKey;
}

const QUICK_REPLY_TEMPLATES: readonly QuickReplyTemplate[] = [
  { id: 'takeover', labelKey: 'quick_reply.takeover.label', bodyKey: 'quick_reply.takeover.body' },
  { id: 'photo', labelKey: 'quick_reply.photo.label', bodyKey: 'quick_reply.photo.body' },
  { id: 'technician', labelKey: 'quick_reply.technician.label', bodyKey: 'quick_reply.technician.body' },
  { id: 'reviewing', labelKey: 'quick_reply.reviewing.label', bodyKey: 'quick_reply.reviewing.body' },
];

/** Authoritative control CTA for taking human control of a guest conversation. */
export function TakeControlButton({
  pending,
  onTake,
  prominent = false,
}: {
  readonly pending: PendingAction;
  readonly onTake: () => void;
  readonly prominent?: boolean;
}) {
  const { t } = useI18n();
  const Icon = prominent ? Shield : UserCheck;
  return (
    <Button
      variant={prominent ? 'primary' : 'secondary'}
      size={prominent ? 'sm' : 'md'}
      disabled={pending !== null}
      onClick={onTake}
      className={cn(
        'min-h-11',
        prominent &&
          'border-transparent bg-human px-4 text-on-human shadow-2xs hover:bg-human/90',
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span>{pending === 'takeover' ? t('audit.control.taking') : t('audit.control.take')}</span>
    </Button>
  );
}

/**
 * Human-in-control panel (AC16): authoritative high-contrast `bg-human text-on-human` banner
 * with a live indicator dot, required-summary hand-back flow, and dedicated staff reply composer.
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
  const { tx } = useAuditExtrasI18n();
  const composerFormRef = useRef<HTMLFormElement | null>(null);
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
        className="audit-z-control rounded-2xl border border-human bg-human px-5 py-4 text-on-human shadow-lift"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span
              aria-hidden="true"
              className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-on-human/12 text-on-human"
            >
              <ShieldCheck className="size-4.5" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  aria-hidden="true"
                  className="audit-live-dot size-2 shrink-0 rounded-full bg-on-human ring-4 ring-on-human/20"
                />
                <h2
                  id="control-banner-title"
                  className="text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-on-human"
                >
                  {t('audit.control.banner_title')}
                </h2>
              </div>
              <p className="mt-1 text-[13.5px] leading-snug text-on-human/75">
                {t('audit.control.banner_body')}
              </p>
            </div>
          </div>

          {!handingBack && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setHandingBack(true)}
              disabled={pending !== null}
              className="min-h-11 shrink-0 border-border/30 bg-surface-raised px-4 text-text hover:bg-surface-sunken"
            >
              <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{t('audit.control.hand_back')}</span>
            </Button>
          )}
        </div>

        {handingBack && (
          <form
            onSubmit={handleRelease}
            noValidate
            className="mt-4 flex flex-col gap-3.5 rounded-xl border border-border/80 bg-surface-raised p-4 text-text shadow-raised"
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
                <RotateCcw className="size-4 shrink-0" aria-hidden="true" />
                <span>
                  {pending === 'release' ? t('audit.control.handing_back') : t('audit.control.hand_back')}
                </span>
              </Button>
              <Button variant="ghost" onClick={() => setHandingBack(false)}>
                {t('audit.decision.cancel')}
              </Button>
            </div>
          </form>
        )}
      </section>

      <Card className="p-5">
        <form ref={composerFormRef} onSubmit={handleSend} className="flex flex-col gap-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-[13px] font-semibold text-text">
              <MessageSquareText className="size-4 shrink-0 text-accent-text" aria-hidden="true" />
              <span>{t('audit.transcript.author_auditor')}</span>
            </span>
            <Badge variant="accent">{t('audit.transcript.author_guest')}</Badge>
          </div>

          <div role="group" aria-label={tx('quick_reply.label')} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-1.5">
              <span className="text-[12px] font-semibold text-text-muted">{tx('quick_reply.label')}</span>
              <span className="text-[11.5px] text-text-subtle">{tx('quick_reply.hint')}</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_REPLY_TEMPLATES.map((tpl) => {
                const body = tx(tpl.bodyKey);
                const selected = draft === body;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    disabled={pending !== null}
                    onClick={() => {
                      setDraft(body);
                      composerFormRef.current?.querySelector('textarea')?.focus();
                    }}
                    className={cn(
                      'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-left text-[12.5px] font-medium tracking-[-0.01em]',
                      'transition-[background-color,border-color,color,transform] duration-150 ease-standard active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100',
                      'disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100',
                      selected
                        ? 'border-accent/40 bg-accent/10 text-accent-text'
                        : 'border-border-strong/80 bg-surface-sunken/55 text-text hover:border-border-strong hover:bg-surface-sunken',
                    )}
                  >
                    <Sparkles className="size-3 shrink-0 text-accent-text" aria-hidden="true" />
                    <span>{tx(tpl.labelKey)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <TextField
            label={t('audit.composer.label')}
            value={draft}
            onChange={setDraft}
            maxLength={4000}
            rows={3}
          />
          <div className="flex items-center justify-end">
            <Button
              type="submit"
              disabled={pending !== null || draft.trim().length === 0}
            >
              <Send className="size-4 shrink-0" aria-hidden="true" />
              <span>{pending === 'message' ? t('audit.composer.sending') : t('audit.composer.send')}</span>
            </Button>
          </div>
        </form>
      </Card>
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
    <Card className="p-5">
      <section aria-labelledby="escalate-heading" className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-surface-sunken/70 text-text-muted"
            >
              <ArrowUpRight className="size-4" />
            </span>
            <h2
              id="escalate-heading"
              className="text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-text"
            >
              {t('audit.escalate.heading')}
            </h2>
          </div>
          {!open && (
            <Button
              variant="secondary"
              size="sm"
              disabled={pending !== null}
              onClick={() => setOpen(true)}
              className="min-h-11 sm:min-h-10"
            >
              <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{t('audit.escalate.submit')}</span>
            </Button>
          )}
        </div>

        {open && (
          <>
            <Separator />
            <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-3.5">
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
                  <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
                  <span>{t('audit.escalate.submit')}</span>
                </Button>
                <Button variant="ghost" onClick={() => setOpen(false)}>
                  {t('audit.decision.cancel')}
                </Button>
              </div>
            </form>
          </>
        )}
      </section>
    </Card>
  );
}
