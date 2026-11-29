import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { PublicCase } from '@arbio/contracts';
import { Button } from '../../../components/ui/Button';
import { useI18n } from '../../../i18n';
import type { ApiClient } from '../../../lib/api-client';
import { HeadphonesIcon, UserCheckIcon } from '../intake/CategoryIcon';
import { alreadyWithPerson, canRequestHuman } from './status-model';

const MAX_NOTE = 500;

export interface TalkToPersonActionProps {
  readonly api: ApiClient;
  readonly publicCase: PublicCase;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Fresher case returned by the API (status becomes escalated_to_team). */
  readonly onCase: (publicCase: PublicCase, serverTime: string) => void;
}

/**
 * "Talk to a person" (GUEST_STATUS_UX §3.6): always reachable, inline confirmation without
 * leaving the case, idempotent send (same key on retry and double click), and a confirmed state
 * once the case is with the team.
 */
export function TalkToPersonAction({ api, publicCase, open, onOpenChange, onCase }: TalkToPersonActionProps) {
  const { t } = useI18n();
  const noteId = useId();
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (open) requestAnimationFrame(() => panelHeadingRef.current?.focus());
  }, [open]);

  if (alreadyWithPerson(publicCase)) {
    return (
      <div
        role="status"
        data-talk-to-person="done"
        className="flex items-start gap-2.5 rounded-xl border border-changed/30 bg-changed-tint/75 px-3.5 py-3"
      >
        <span
          aria-hidden="true"
          className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-changed/30 bg-changed/15 text-changed-text"
        >
          <UserCheckIcon className="size-3.5" />
        </span>
        <div className="min-w-0">
          <p className="text-[13.5px] leading-snug font-semibold text-text">{t('guest.human.done')}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-text-muted">{t('guest.human.done_body')}</p>
        </div>
      </div>
    );
  }
  if (!canRequestHuman(publicCase)) return null;

  const close = () => {
    onOpenChange(false);
    setFailed(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    // One key per request intent: a retry or a double click replays instead of escalating twice.
    idempotencyKeyRef.current ??= globalThis.crypto.randomUUID();
    setSending(true);
    setFailed(false);
    try {
      const trimmed = note.trim();
      const response = await api.requestGuestHuman(publicCase.id, {
        note: trimmed.length > 0 ? trimmed : null,
        idempotencyKey: idempotencyKeyRef.current,
      });
      onCase(response.case, response.serverTime);
      onOpenChange(false);
    } catch {
      setFailed(true);
    } finally {
      inFlightRef.current = false;
      setSending(false);
    }
  };

  if (!open) {
    return (
      <Button
        ref={triggerRef}
        variant="secondary"
        data-talk-to-person="closed"
        className="min-h-12 w-full"
        aria-expanded={false}
        onClick={() => onOpenChange(true)}
      >
        <HeadphonesIcon className="size-4 text-text-muted" />
        {t('guest.human.cta')}
      </Button>
    );
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      data-talk-to-person="open"
      aria-labelledby={`${noteId}-title`}
      className="rounded-xl border border-border/85 bg-surface-sunken/55 p-4"
    >
      <div className="flex items-center gap-2">
        <HeadphonesIcon className="size-4 shrink-0 text-text-muted" />
        <h3
          id={`${noteId}-title`}
          ref={panelHeadingRef}
          tabIndex={-1}
          className="text-[15px] font-semibold tracking-[-0.015em] text-text outline-none"
        >
          {t('guest.human.title')}
        </h3>
      </div>
      <p className="mt-1.5 text-sm leading-relaxed text-text">{t('guest.human.body')}</p>
      <p className="mt-1 text-xs text-text-muted sm:text-[13px]">{t('guest.human.expectation')}</p>
      <label htmlFor={noteId} className="mt-3 block text-xs font-medium text-text-muted">
        {t('guest.human.note_label')}
      </label>
      <input
        id={noteId}
        type="text"
        value={note}
        maxLength={MAX_NOTE}
        onChange={(event) => setNote(event.target.value)}
        className="mt-1.5 min-h-12 w-full rounded-xl border border-border-strong/85 bg-surface-raised px-3.5 text-base text-text placeholder:text-text-subtle transition-[border-color,box-shadow] duration-150 ease-standard focus:border-focus"
      />
      {failed && (
        <p role="alert" className="mt-3 rounded-xl bg-blocked px-3.5 py-2.5 text-sm text-on-blocked">
          {t('guest.human.error')}
        </p>
      )}
      <div className="mt-4 flex flex-col gap-2 min-[420px]:flex-row min-[420px]:flex-wrap">
        <Button type="submit" disabled={sending} className="min-h-12 flex-1">
          {sending ? t('guest.human.sending') : t('guest.human.confirm')}
        </Button>
        <Button type="button" variant="ghost" className="min-h-12" onClick={close} disabled={sending}>
          {t('guest.human.cancel')}
        </Button>
      </div>
    </form>
  );
}
