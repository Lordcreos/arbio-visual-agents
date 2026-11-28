import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { PublicMessage } from '@arbio/contracts';
import { Button } from '../../../components/ui/Button';
import {
  DURATION_ENTER_S,
  EASE_OUT,
  SPRING_SETTLE,
  TRANSITION_EXIT,
  TRANSITION_INSTANT,
} from '../../../components/ui/motion';
import { useI18n } from '../../../i18n';
import { ApiClientError, type ApiClient } from '../../../lib/api-client';
import { cn } from '../../../lib/cn';
import { formatTime } from '../../../lib/format';

const MAX_BODY = 4000;

interface LocalMessage {
  readonly clientMessageId: string;
  readonly body: string;
  readonly status: 'sending' | 'failed';
  readonly errorKey: string | null;
}

/** Server messages win; the API's echo of our send is merged by id (no duplicates on refetch). */
export function mergeMessages(server: readonly PublicMessage[], echoed: readonly PublicMessage[]): PublicMessage[] {
  const byId = new Map<string, PublicMessage>();
  for (const message of [...echoed, ...server]) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

export interface ConversationPanelProps {
  readonly api: ApiClient;
  readonly conversationId: string;
  readonly messages: readonly PublicMessage[];
  readonly humanInControl: boolean;
  /** Real persisted waiting state (never a decorative loop); null when not waiting. */
  readonly waitingStatus?: string | null;
  readonly onSent: () => void;
}

export function ConversationPanel({
  api,
  conversationId,
  messages,
  humanInControl,
  waitingStatus = null,
  onSent,
}: ConversationPanelProps) {
  const { t, tDynamic, locale } = useI18n();
  const reduceMotion = useReducedMotion();
  const [draft, setDraft] = useState('');
  const [echoed, setEchoed] = useState<PublicMessage[]>([]);
  const [local, setLocal] = useState<LocalMessage[]>([]);
  const logRef = useRef<HTMLOListElement | null>(null);
  const skipEnterIdsRef = useRef<Set<string> | null>(null);
  if (skipEnterIdsRef.current === null) skipEnterIdsRef.current = new Set(messages.map((m) => m.id));

  const merged = mergeMessages(messages, echoed);
  const count = merged.length + local.length;

  useEffect(() => {
    const log = logRef.current;
    if (!log || typeof log.scrollTo !== 'function') return;
    log.scrollTo({ top: log.scrollHeight, behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [count, waitingStatus, reduceMotion]);

  async function deliver(message: LocalMessage): Promise<void> {
    setLocal((items) =>
      items.some((m) => m.clientMessageId === message.clientMessageId)
        ? items.map((m) => (m.clientMessageId === message.clientMessageId ? { ...m, status: 'sending', errorKey: null } : m))
        : [...items, message],
    );
    try {
      const response = await api.sendGuestMessage(conversationId, {
        body: message.body,
        channel: 'chat',
        // Same key on retry: the API replays instead of posting twice.
        clientMessageId: message.clientMessageId,
      });
      // Prevent double-animating when the confirmed server message replaces the local optimistic item.
      skipEnterIdsRef.current?.add(response.message.id);
      setEchoed((items) => [...items, response.message]);
      setLocal((items) => items.filter((m) => m.clientMessageId !== message.clientMessageId));
      onSent();
    } catch (err) {
      const errorKey = err instanceof ApiClientError ? err.messageKey : null;
      setLocal((items) =>
        items.map((m) => (m.clientMessageId === message.clientMessageId ? { ...m, status: 'failed', errorKey } : m)),
      );
    }
  }

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const body = draft.trim();
    if (!body) return;
    setDraft('');
    void deliver({ clientMessageId: globalThis.crypto.randomUUID(), body, status: 'sending', errorKey: null });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const enter = (id: string, system = false) =>
    reduceMotion || skipEnterIdsRef.current?.has(id)
      ? { initial: false as const }
      : {
          initial: { opacity: 0, y: system ? 6 : 10 },
          animate: { opacity: 1, y: 0 },
          transition: system ? SPRING_SETTLE : { duration: DURATION_ENTER_S, ease: EASE_OUT },
        };

  return (
    <section
      aria-labelledby="conversation-title"
      className="flex min-h-[28rem] flex-col overflow-hidden rounded-lg border border-border bg-surface-raised shadow-raised min-[1100px]:h-[min(78dvh,760px)]"
    >
      <header className="flex items-center gap-3 border-b border-border px-4 py-3">
        <span
          aria-hidden="true"
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-md bg-agent-concierge font-board text-[15px] font-bold text-on-agent"
        >
          CON
        </span>
        <div className="min-w-0">
          <h2 id="conversation-title" className="text-base font-bold">
            {t('guest.chat.title')}
          </h2>
          <p className="text-sm text-text-muted">{t('guest.chat.subtitle')}</p>
        </div>
      </header>

      <AnimatePresence initial={false}>
        {humanInControl && (
          <motion.div
            key="human-control-banner"
            role="status"
            initial={reduceMotion ? false : { opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0, transition: TRANSITION_INSTANT } : { opacity: 0, y: -8, transition: TRANSITION_EXIT }}
            transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
            className="border-b-[3px] border-signal bg-board px-4 py-3 text-board-text"
          >
            <p className="font-board text-[17px] font-bold tracking-[0.06em] text-signal uppercase">{t('guest.casepage.human_banner')}</p>
            <p className="text-sm text-board-text-muted">{t('guest.casepage.human_banner_body')}</p>
          </motion.div>
        )}
      </AnimatePresence>

      <ol
        ref={logRef}
        role="log"
        aria-live="polite"
        aria-label={t('guest.chat.log_label')}
        className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 py-5 motion-reduce:scroll-auto"
      >
        {merged.length === 0 && local.length === 0 && (
          <li className="m-auto max-w-[40ch] text-center text-sm text-text-muted">{t('guest.chat.empty')}</li>
        )}
        {merged.map((message) => {
          const time = formatTime(message.createdAt, locale);
          if (message.author === 'system') {
            return (
              <motion.li key={message.id} {...enter(message.id, true)} className="flex justify-center">
                <span className="inline-flex max-w-full flex-wrap items-center gap-2 rounded-pill border border-border px-3 py-1.5 text-sm text-text-muted">
                  <span className="break-words">{message.body}</span>
                  <span className="font-code text-xs tabular-nums">{time}</span>
                </span>
              </motion.li>
            );
          }
          const mine = message.author === 'guest';
          const authorKey =
            message.author === 'guest'
              ? 'guest.chat.author.guest'
              : message.author === 'staff'
                ? 'guest.chat.author.staff'
                : 'guest.chat.author.assistant';
          return (
            <motion.li key={message.id} {...enter(message.id)} className={cn('flex flex-col gap-1', mine ? 'items-end' : 'items-start')}>
              <p
                className={cn(
                  'max-w-[90%] rounded-lg px-4 py-3 text-base leading-normal break-words whitespace-pre-wrap md:max-w-[78%]',
                  mine ? 'rounded-br-xs bg-text text-surface-raised' : 'rounded-bl-xs bg-surface-sunken text-text',
                )}
              >
                {message.body}
              </p>
              <p className="flex flex-wrap gap-2 text-xs text-text-muted">
                <span>{t(authorKey)}</span>
                <span className="font-code tabular-nums">{time}</span>
                {message.channel === 'voice' && <span>· {t('guest.chat.via_voice')}</span>}
              </p>
            </motion.li>
          );
        })}
        {local.map((message) => (
          <motion.li
            key={message.clientMessageId}
            initial={reduceMotion ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
            className="flex flex-col items-end gap-1"
          >
            <p
              className={cn(
                'max-w-[90%] rounded-lg rounded-br-xs bg-text px-4 py-3 text-base leading-normal break-words whitespace-pre-wrap text-surface-raised md:max-w-[78%]',
                message.status === 'sending' && 'opacity-70',
              )}
            >
              {message.body}
            </p>
            {message.status === 'sending' ? (
              <p className="text-xs text-text-muted">{t('guest.chat.sending')}</p>
            ) : (
              <div role="alert" className="flex flex-wrap items-center justify-end gap-2 text-xs">
                <span className="font-bold">{t('guest.chat.failed')}</span>
                {message.errorKey && <span className="text-text-muted">{tDynamic(message.errorKey)}</span>}
                <Button size="sm" variant="secondary" onClick={() => void deliver(message)}>
                  {t('guest.chat.retry')}
                </Button>
              </div>
            )}
          </motion.li>
        ))}
      </ol>

      <AnimatePresence initial={false}>
        {waitingStatus && (
          <motion.div
            key={waitingStatus}
            role="status"
            data-honest-waiting
            initial={reduceMotion ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0, transition: TRANSITION_INSTANT } : { opacity: 0, transition: TRANSITION_EXIT }}
            transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
            className="flex items-center gap-2 border-t border-border bg-waiting-tint px-4 py-2 text-xs font-medium text-waiting"
          >
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full border-[1.5px] border-waiting" />
            <span>{waitingStatus}</span>
          </motion.div>
        )}
      </AnimatePresence>

      <form onSubmit={submit} className="flex items-end gap-2 border-t border-border p-3">
        <label htmlFor="guest-composer" className="sr-only">
          {t('guest.chat.composer_label')}
        </label>
        <textarea
          id="guest-composer"
          rows={1}
          value={draft}
          maxLength={MAX_BODY}
          placeholder={t('guest.chat.composer_placeholder')}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          className="max-h-40 min-h-12 flex-1 resize-none rounded-md border border-border-strong bg-surface-raised px-4 py-3 text-base leading-normal text-text [field-sizing:content] placeholder:text-text-subtle"
        />
        <Button type="submit" disabled={draft.trim().length === 0}>
          {t('guest.chat.send')}
        </Button>
      </form>
    </section>
  );
}
