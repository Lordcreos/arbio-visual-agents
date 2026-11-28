import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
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
import { InfoIcon, SendIcon } from '../intake/CategoryIcon';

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
  /** Empty-thread notice (mentions the case reference and first-reply promise); no spinner. */
  readonly emptyNotice?: string | null;
  /** Optional docked Browser Call Bar rendered cleanly at the top of the conversation card. */
  readonly callBar?: ReactNode;
  readonly onSent: () => void;
}

export function ConversationPanel({
  api,
  conversationId,
  messages,
  humanInControl,
  waitingStatus = null,
  emptyNotice = null,
  callBar = null,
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
      className="flex min-h-[28rem] flex-col overflow-hidden rounded-lg border border-border bg-surface-raised shadow-raised min-[1100px]:h-[min(78dvh,780px)]"
    >
      {callBar}

      <header className="flex items-center justify-between gap-3 border-b border-border bg-surface-raised px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className="inline-flex size-10 shrink-0 items-center justify-center rounded-md bg-agent-concierge font-board text-[15px] font-bold tracking-[0.04em] text-on-agent"
          >
            {t('audit.agent_code.concierge')}
          </span>
          <div className="min-w-0">
            <h2 id="conversation-title" className="font-board text-lg leading-tight font-bold tracking-[0.04em] text-text uppercase">
              {t('guest.chat.title')}
            </h2>
            <p className="truncate text-xs text-text-muted sm:text-sm">{t('guest.chat.subtitle')}</p>
          </div>
        </div>
        {!humanInControl && (
          <span
            aria-hidden="true"
            className="shrink-0 rounded-xs border border-border-strong bg-surface-sunken px-2 py-0.5 font-code text-[11px] font-semibold text-text-muted"
          >
            {t('guest.chat.ai_badge')}
          </span>
        )}
      </header>

      {!humanInControl && (
        <p
          data-ai-notice
          className="flex items-start gap-2 border-b border-border bg-surface-sunken/80 px-4 py-2.5 text-xs leading-relaxed text-text-muted sm:px-5 sm:text-sm"
        >
          <InfoIcon className="mt-0.5 size-4 shrink-0 text-text-muted" />
          <span>{t('guest.chat.ai_notice')}</span>
        </p>
      )}

      <AnimatePresence initial={false}>
        {humanInControl && (
          <motion.div
            key="human-control-banner"
            role="status"
            initial={reduceMotion ? false : { opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0, transition: TRANSITION_INSTANT } : { opacity: 0, y: -8, transition: TRANSITION_EXIT }}
            transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
            className="border-b-[3px] border-signal bg-board px-4 py-3 text-board-text sm:px-5"
          >
            <p className="font-board text-[17px] font-bold tracking-[0.06em] text-signal uppercase">
              {t('guest.casepage.human_banner')}
            </p>
            <p className="text-sm text-board-text-muted">{t('guest.casepage.human_banner_body')}</p>
          </motion.div>
        )}
      </AnimatePresence>

      <ol
        ref={logRef}
        role="log"
        aria-live="polite"
        aria-label={t('guest.chat.log_label')}
        className="flex flex-1 flex-col gap-5 overflow-y-auto px-4 py-5 motion-reduce:scroll-auto sm:px-5"
      >
        {merged.length === 0 && local.length === 0 && (
          <li className="m-auto max-w-[44ch] rounded-md border border-border bg-surface-sunken px-4 py-3.5 text-center text-sm leading-relaxed text-text-muted">
            {emptyNotice ?? t('guest.chat.empty')}
          </li>
        )}
        {merged.map((message) => {
          const time = formatTime(message.createdAt, locale);
          if (message.author === 'system') {
            return (
              <motion.li key={message.id} {...enter(message.id, true)} className="flex justify-center">
                <span className="inline-flex max-w-full flex-wrap items-center justify-center gap-2 rounded-pill border border-border bg-surface-sunken px-3.5 py-1.5 text-xs text-text-muted sm:text-sm">
                  <span className="break-words">{message.body}</span>
                  <span aria-hidden="true" className="text-text-subtle">
                    ·
                  </span>
                  <span className="font-code text-xs tabular-nums">{time}</span>
                </span>
              </motion.li>
            );
          }
          const mine = message.author === 'guest';
          const isStaff = message.author === 'staff';
          const authorKey =
            message.author === 'guest'
              ? 'guest.chat.author.guest'
              : isStaff
                ? 'guest.chat.author.staff'
                : 'guest.chat.author.assistant';

          if (mine) {
            return (
              <motion.li key={message.id} {...enter(message.id)} className="flex flex-col items-end gap-1.5">
                <div className="max-w-[90%] rounded-lg rounded-br-xs bg-text px-4 py-3.5 text-surface-raised shadow-raised md:max-w-[80%]">
                  <p className="text-base leading-normal break-words whitespace-pre-wrap">{message.body}</p>
                </div>
                <p className="flex flex-wrap items-center justify-end gap-1.5 pr-1 text-xs text-text-muted">
                  <span>{t(authorKey)}</span>
                  <span aria-hidden="true" className="text-text-subtle">
                    ·
                  </span>
                  <span className="font-code tabular-nums">{time}</span>
                  {message.channel === 'voice' && <span>· {t('guest.chat.via_voice')}</span>}
                </p>
              </motion.li>
            );
          }

          return (
            <motion.li key={message.id} {...enter(message.id)} className="flex flex-col items-start gap-1.5">
              <div className="flex flex-wrap items-center gap-2 pl-1">
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-flex items-center justify-center rounded-xs px-1.5 py-0.5 font-code text-[11px] leading-none font-bold uppercase',
                    isStaff ? 'bg-human text-on-human' : 'bg-agent-concierge text-on-agent',
                  )}
                >
                  {isStaff ? t('roles.auditor').slice(0, 3) : t('audit.agent_code.concierge')}
                </span>
                <span className="font-board text-sm font-semibold tracking-[0.04em] text-text-muted uppercase">
                  {t(authorKey)}
                </span>
                <span className="font-code text-xs text-text-subtle tabular-nums">{time}</span>
                {message.channel === 'voice' && <span className="text-xs text-text-muted">· {t('guest.chat.via_voice')}</span>}
              </div>
              <div className="max-w-[92%] rounded-lg rounded-tl-xs border border-border bg-surface-sunken px-4 py-3.5 text-text md:max-w-[84%]">
                <p className="text-base leading-relaxed break-words whitespace-pre-wrap">{message.body}</p>
              </div>
            </motion.li>
          );
        })}
        {local.map((message) => (
          <motion.li
            key={message.clientMessageId}
            initial={reduceMotion ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
            className="flex flex-col items-end gap-1.5"
          >
            <div
              className={cn(
                'max-w-[90%] rounded-lg rounded-br-xs bg-text px-4 py-3.5 text-surface-raised shadow-raised md:max-w-[80%]',
                message.status === 'sending' && 'opacity-70',
              )}
            >
              <p className="text-base leading-normal break-words whitespace-pre-wrap">{message.body}</p>
            </div>
            {message.status === 'sending' ? (
              <p className="pr-1 text-xs text-text-muted">{t('guest.chat.sending')}</p>
            ) : (
              <div role="alert" className="flex flex-wrap items-center justify-end gap-2 text-xs">
                <span className="font-bold text-text">{t('guest.chat.failed')}</span>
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
            className="flex items-center gap-2.5 border-t border-border bg-waiting-tint px-4 py-2.5 text-xs font-medium text-waiting sm:px-5"
          >
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full border-[1.5px] border-waiting" />
            <span>{waitingStatus}</span>
          </motion.div>
        )}
      </AnimatePresence>

      <form onSubmit={submit} className="border-t border-border bg-surface-raised p-3 sm:px-4 sm:py-3.5">
        <label htmlFor="guest-composer" className="sr-only">
          {t('guest.chat.composer_label')}
        </label>
        <div className="flex items-end gap-2 rounded-md border border-border-strong bg-surface-sunken/70 p-1.5 transition-colors duration-[180ms] focus-within:border-text focus-within:bg-surface-raised motion-reduce:transition-none">
          <textarea
            id="guest-composer"
            rows={1}
            value={draft}
            maxLength={MAX_BODY}
            placeholder={t('guest.chat.composer_placeholder')}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            className="max-h-40 min-h-12 flex-1 resize-none bg-transparent px-3 py-3 text-base leading-normal text-text outline-none [field-sizing:content] placeholder:text-text-subtle"
          />
          <Button type="submit" disabled={draft.trim().length === 0} className="shrink-0">
            <span>{t('guest.chat.send')}</span>
            <SendIcon className="size-4" />
          </Button>
        </div>
      </form>
    </section>
  );
}
