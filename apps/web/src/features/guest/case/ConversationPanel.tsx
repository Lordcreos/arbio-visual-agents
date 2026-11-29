import { useEffect, useReducer, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowDown } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { PublicMessage } from '@arbio/contracts';
import { Badge } from '../../../components/ui/badge';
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
import { HeadphonesIcon, InfoIcon, SendIcon, ShieldAlertIcon, SparklesIcon } from '../intake/CategoryIcon';
import { PhotoAttachStrip } from '../media/PhotoAttachStrip';
import {
  INITIAL_PHOTO_QUEUE_STATE,
  PHOTO_ITEM_STATUS,
  photoQueueReducer,
  uploadQueuedPhotos,
  type QueuedPhoto,
} from '../media/photo-upload-model';

const MAX_BODY = 4000;

export interface LiveVoiceTranscriptItem {
  readonly key: string;
  readonly turnId: string;
  readonly speaker: 'guest' | 'concierge';
  readonly final: boolean;
  readonly text: string;
  readonly messageId: string | null;
  readonly safetyEmergency: boolean;
  readonly createdAt: string;
}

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

/** True when a scroll container is within `thresholdPx` of its bottom edge (or has no overflow). */
export function isNearBottom(
  el: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>,
  thresholdPx = 64,
): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= thresholdPx;
}

export interface ConversationPanelProps {
  readonly api: ApiClient;
  readonly caseId?: string;
  readonly conversationId: string;
  readonly messages: readonly PublicMessage[];
  readonly humanInControl: boolean;
  /** Number of photos already saved on this case (counts toward the 5-photo cap). */
  readonly existingPhotoCount?: number;
  /** Live partial/final voice transcript entries rendered in the same conversation thread. */
  readonly liveTranscript?: readonly LiveVoiceTranscriptItem[];
  /** Real persisted waiting state (never a decorative loop); null when not waiting. */
  readonly waitingStatus?: string | null;
  /** True while Concierge is actively triaging or replying to the guest's latest message. */
  readonly activeProcessing?: boolean;
  /** Empty-thread notice (mentions the case reference and first-reply promise); no spinner. */
  readonly emptyNotice?: string | null;
  /** Optional docked Browser Call Bar rendered cleanly at the top of the conversation card. */
  readonly callBar?: ReactNode;
  readonly onSent: () => void;
  readonly onPhotosUploaded?: () => void;
}

export function ConversationPanel({
  api,
  caseId,
  conversationId,
  messages,
  humanInControl,
  existingPhotoCount = 0,
  liveTranscript = [],
  waitingStatus = null,
  activeProcessing = false,
  emptyNotice = null,
  callBar = null,
  onSent,
  onPhotosUploaded,
}: ConversationPanelProps) {
  const { t, tDynamic, locale } = useI18n();
  const reduceMotion = useReducedMotion();
  const [draft, setDraft] = useState('');
  const [echoed, setEchoed] = useState<PublicMessage[]>([]);
  const [local, setLocal] = useState<LocalMessage[]>([]);
  const [photoQueue, dispatchPhoto] = useReducer(photoQueueReducer, INITIAL_PHOTO_QUEUE_STATE);
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const [unseenCount, setUnseenCount] = useState(0);
  const logRef = useRef<HTMLOListElement | null>(null);
  const isPinnedRef = useRef(true);
  const didInitialScrollRef = useRef(false);
  const prevMessageCountRef = useRef<number | null>(null);
  const skipEnterIdsRef = useRef<Set<string> | null>(null);
  if (skipEnterIdsRef.current === null) skipEnterIdsRef.current = new Set(messages.map((m) => m.id));

  const merged = mergeMessages(messages, echoed);
  const persistedIds = new Set(merged.map((m) => m.id));
  const pendingLiveEntries = liveTranscript.filter(
    (entry) => !entry.messageId || !persistedIds.has(entry.messageId),
  );
  const hasSending = local.some((m) => m.status === 'sending');
  const showTypingBubble = !humanInControl && (activeProcessing || hasSending);
  const messageCount = merged.length + pendingLiveEntries.length + local.length;
  const tailSignature = `${showTypingBubble ? '1' : '0'}:${waitingStatus ?? ''}`;

  const scrollToBottom = (behavior: ScrollBehavior) => {
    const log = logRef.current;
    if (!log) return;
    if (typeof log.scrollTo === 'function') {
      log.scrollTo({ top: log.scrollHeight, behavior });
    } else {
      log.scrollTop = log.scrollHeight;
    }
  };

  const handleLogScroll = () => {
    const log = logRef.current;
    if (!log) return;
    const near = isNearBottom(log);
    isPinnedRef.current = near;
    if (near) setUnseenCount(0);
  };

  const jumpToLatest = () => {
    isPinnedRef.current = true;
    setUnseenCount(0);
    scrollToBottom(reduceMotion ? 'auto' : 'smooth');
  };

  useEffect(() => {
    const prevCount = prevMessageCountRef.current;
    prevMessageCountRef.current = messageCount;

    if (!didInitialScrollRef.current) {
      didInitialScrollRef.current = true;
      isPinnedRef.current = true;
      scrollToBottom('auto');
      return;
    }

    const delta = prevCount === null ? 0 : messageCount - prevCount;
    if (isPinnedRef.current) {
      scrollToBottom(reduceMotion ? 'auto' : 'smooth');
      setUnseenCount(0);
    } else if (delta > 0) {
      setUnseenCount((n) => n + delta);
    }
  }, [messageCount, tailSignature, reduceMotion]);

  async function uploadCasePhotos(itemsToUpload: readonly QueuedPhoto[], messageId: string | null): Promise<void> {
    if (!caseId || itemsToUpload.length === 0) return;
    setUploadingPhotos(true);
    try {
      const result = await uploadQueuedPhotos({
        api,
        targetType: 'case',
        targetId: caseId,
        messageId,
        items: itemsToUpload,
        dispatch: dispatchPhoto,
      });
      if (result.uploadedIds.length > 0) {
        dispatchPhoto({ type: 'clear_uploaded' });
        onPhotosUploaded?.();
        onSent();
      }
    } finally {
      setUploadingPhotos(false);
    }
  }

  async function deliver(message: LocalMessage, attachPhotos: readonly QueuedPhoto[] = []): Promise<void> {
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
      if (attachPhotos.length > 0) {
        await uploadCasePhotos(attachPhotos, response.message.id);
      } else {
        onSent();
      }
    } catch (err) {
      const errorKey = err instanceof ApiClientError ? err.messageKey : null;
      setLocal((items) =>
        items.map((m) => (m.clientMessageId === message.clientMessageId ? { ...m, status: 'failed', errorKey } : m)),
      );
    }
  }

  const pendingPhotos = photoQueue.items.filter(
    (item) => item.status === PHOTO_ITEM_STATUS.QUEUED || item.status === PHOTO_ITEM_STATUS.ERROR,
  );
  const canSubmit = !uploadingPhotos && (draft.trim().length > 0 || (Boolean(caseId) && pendingPhotos.length > 0));

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSubmit) return;
    isPinnedRef.current = true;
    setUnseenCount(0);
    const body = draft.trim();
    if (body.length > 0) {
      setDraft('');
      void deliver(
        { clientMessageId: globalThis.crypto.randomUUID(), body, status: 'sending', errorKey: null },
        caseId ? pendingPhotos : [],
      );
      return;
    }
    if (caseId && pendingPhotos.length > 0) {
      void uploadCasePhotos(pendingPhotos, null);
    }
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
          initial: { opacity: 0, y: system ? 6 : 8 },
          animate: { opacity: 1, y: 0 },
          transition: system ? SPRING_SETTLE : { duration: DURATION_ENTER_S, ease: EASE_OUT },
        };

  return (
    <section
      aria-labelledby="conversation-title"
      data-conversation-panel
      className="flex min-h-[22rem] flex-1 flex-col overflow-hidden rounded-2xl border border-border/90 bg-surface-raised shadow-raised max-[1099px]:h-full max-[1099px]:max-h-[40rem] min-[1100px]:h-[min(78dvh,780px)]"
    >
      {/* Luxury Concierge Header with avatar, live emerald dot & AI badge */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border/80 bg-surface-raised px-3.5 py-2 sm:px-5 sm:py-3.5">
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
          <div className="relative shrink-0" aria-hidden="true">
            <span
              className={cn(
                'inline-flex size-8 items-center justify-center rounded-full text-[11px] font-semibold tracking-[-0.01em] shadow-xs sm:size-10 sm:text-xs',
                humanInControl ? 'bg-human text-on-human' : 'bg-agent-concierge text-on-agent',
              )}
            >
              {humanInControl ? <HeadphonesIcon className="size-4 sm:size-4.5" /> : t('audit.agent_code.concierge')}
            </span>
            <span className="absolute -right-0.5 -bottom-0.5 flex size-2.5 items-center justify-center rounded-full bg-surface-raised sm:size-3">
              <span className="size-1.5 rounded-full bg-success sm:size-2" />
            </span>
          </div>

          <div className="min-w-0">
            <h2 id="conversation-title" className="text-[15px] leading-tight font-semibold tracking-[-0.015em] text-text sm:text-[16px]">
              {t('guest.chat.title')}
            </h2>
            <p className="mt-0.5 hidden truncate text-xs text-text-muted sm:block">{t('guest.chat.subtitle')}</p>
          </div>
        </div>

        {!humanInControl && (
          <Badge variant="accent" aria-hidden="true" className="shrink-0 gap-1 px-2.5 py-0.5 text-[11px] font-semibold">
            <SparklesIcon className="size-3" />
            <span>{t('guest.chat.ai_badge')}</span>
          </Badge>
        )}
      </header>

      {/* Calm EU AI disclosure bar */}
      {!humanInControl && (
        <p
          data-ai-notice
          className="flex shrink-0 items-start gap-2 border-b border-border/70 bg-surface-sunken/50 px-3.5 py-1.5 text-xs leading-snug text-text-muted sm:px-5 sm:py-2 sm:leading-relaxed"
        >
          <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-text-subtle" />
          <span>{t('guest.chat.ai_notice')}</span>
        </p>
      )}

      {callBar}

      <AnimatePresence initial={false}>
        {humanInControl && (
          <motion.div
            key="human-control-banner"
            role="status"
            initial={reduceMotion ? false : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0, transition: TRANSITION_INSTANT } : { opacity: 0, y: -6, transition: TRANSITION_EXIT }}
            transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
            className="flex items-start gap-3 border-b border-border/70 bg-human px-4 py-3 text-on-human sm:px-5"
          >
            <span
              aria-hidden="true"
              className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-on-human/12"
            >
              <HeadphonesIcon className="size-4" />
            </span>
            <div className="min-w-0">
              <p className="text-[14.5px] leading-snug font-semibold tracking-[-0.015em]">
                {t('guest.casepage.human_banner')}
              </p>
              <p className="mt-0.5 text-xs text-on-human/80 sm:text-[13px]">{t('guest.casepage.human_banner_body')}</p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Conversation Message Log with dedicated scroll container and non-yanking "New messages" control */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <ol
          ref={logRef}
          onScroll={handleLogScroll}
          role="log"
          aria-live="polite"
          aria-label={t('guest.chat.log_label')}
          className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-y-contain px-3.5 py-4 motion-reduce:scroll-auto sm:gap-4 sm:px-5 sm:py-5"
        >
        {merged.length === 0 && pendingLiveEntries.length === 0 && local.length === 0 && (
          <li className="m-auto max-w-[44ch] rounded-2xl border border-border/80 bg-surface-sunken/60 px-5 py-4 text-center text-sm leading-relaxed text-text-muted">
            {emptyNotice ?? t('guest.chat.empty')}
          </li>
        )}
        {merged.map((message) => {
          const time = formatTime(message.createdAt, locale);
          if (message.author === 'system') {
            return (
              <motion.li key={message.id} {...enter(message.id, true)} className="flex justify-center py-0.5">
                <span className="inline-flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-full border border-border/75 bg-surface-sunken/70 px-3 py-1 text-xs text-text-muted">
                  <span className="break-words">{message.body}</span>
                  <span aria-hidden="true" className="text-text-subtle">
                    ·
                  </span>
                  <span className="font-code text-[11px] tabular-nums">{time}</span>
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
              <motion.li key={message.id} {...enter(message.id)} className="flex flex-col items-end gap-1">
                <div className="max-w-[86%] rounded-2xl rounded-br-sm bg-accent px-4 py-2.5 text-on-accent shadow-xs md:max-w-[76%]">
                  <p className="text-[15px] leading-[1.48] break-words whitespace-pre-wrap">{message.body}</p>
                </div>
                <p className="flex flex-wrap items-center justify-end gap-1.5 pr-1 text-[11px] text-text-muted">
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
              <div className="flex flex-wrap items-center gap-1.5 pl-1">
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-flex items-center justify-center rounded-full px-2 py-0.5 text-[10px] leading-none font-semibold',
                    isStaff
                      ? 'bg-human text-on-human'
                      : 'border border-accent/25 bg-accent/10 text-accent-text',
                  )}
                >
                  {isStaff ? t('roles.auditor').slice(0, 3) : t('guest.chat.ai_badge')}
                </span>
                <span className="text-xs font-medium text-text-muted">{t(authorKey)}</span>
                <span className="font-code text-[11px] text-text-subtle tabular-nums">{time}</span>
                {message.channel === 'voice' && <span className="text-[11px] text-text-muted">· {t('guest.chat.via_voice')}</span>}
              </div>
              <div className="max-w-[88%] rounded-2xl rounded-bl-sm border border-border/75 bg-surface-sunken/85 px-4 py-3 text-text shadow-2xs md:max-w-[78%]">
                <p className="text-[15px] leading-[1.48] break-words whitespace-pre-wrap">{message.body}</p>
              </div>
            </motion.li>
          );
        })}
        {pendingLiveEntries.map((entry) => {
          const time = formatTime(entry.createdAt, locale);
          const isGuest = entry.speaker === 'guest';
          if (isGuest) {
            return (
              <li
                key={entry.key}
                data-live-transcript={entry.final ? 'final' : 'partial'}
                className="flex flex-col items-end gap-1"
              >
                <div
                  className={cn(
                    'max-w-[86%] rounded-2xl rounded-br-sm bg-accent px-4 py-2.5 text-on-accent shadow-xs md:max-w-[76%]',
                    !entry.final && 'border border-dashed border-on-accent/40 opacity-85',
                  )}
                >
                  <p className="text-[15px] leading-[1.48] break-words whitespace-pre-wrap">
                    {entry.text}
                    {!entry.final && (
                      <span aria-hidden="true" className="ml-1 inline-block h-3.5 w-1.5 align-middle bg-on-accent/80 motion-reduce:hidden" />
                    )}
                  </p>
                </div>
                <p className="flex flex-wrap items-center justify-end gap-1.5 pr-1 text-[11px] text-text-muted">
                  <span>{t('guest.chat.author.guest')}</span>
                  <span aria-hidden="true" className="text-text-subtle">·</span>
                  <span className="font-code tabular-nums">{time}</span>
                  <span>· {entry.final ? t('guest.chat.via_voice') : t('guest.call.partial_badge')}</span>
                </p>
              </li>
            );
          }
          return (
            <li
              key={entry.key}
              data-live-transcript={entry.final ? 'final' : 'partial'}
              data-safety-emergency={entry.safetyEmergency ? 'true' : undefined}
              className="flex flex-col items-start gap-1.5"
            >
              <div className="flex flex-wrap items-center gap-1.5 pl-1">
                <span
                  aria-hidden="true"
                  className="inline-flex items-center justify-center rounded-full border border-accent/25 bg-accent/10 px-2 py-0.5 text-[10px] leading-none font-semibold text-accent-text"
                >
                  {t('guest.chat.ai_badge')}
                </span>
                <span className="text-xs font-medium text-text-muted">{t('guest.chat.author.assistant')}</span>
                <span className="font-code text-[11px] text-text-subtle tabular-nums">{time}</span>
                <span className="text-[11px] text-text-muted">· {t('guest.chat.via_voice')}</span>
              </div>
              <div
                role={entry.safetyEmergency ? 'alert' : undefined}
                className={cn(
                  'max-w-[88%] rounded-2xl rounded-bl-sm border px-4 py-3 shadow-2xs md:max-w-[78%]',
                  entry.safetyEmergency
                    ? 'border-alert bg-changed-tint text-text'
                    : 'border-border/75 bg-surface-sunken/85 text-text',
                )}
              >
                {entry.safetyEmergency && (
                  <p className="mb-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-alert-text">
                    <ShieldAlertIcon className="size-3.5 shrink-0" />
                    <span>{t('guest.call.safety_heading')}</span>
                  </p>
                )}
                <p className="text-[15px] leading-[1.48] break-words whitespace-pre-wrap">{entry.text}</p>
              </div>
            </li>
          );
        })}
        {local.map((message) => (
          <motion.li
            key={message.clientMessageId}
            initial={reduceMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
            className="flex flex-col items-end gap-1"
          >
            <div
              className={cn(
                'max-w-[86%] rounded-2xl rounded-br-sm bg-accent px-4 py-2.5 text-on-accent shadow-xs md:max-w-[76%]',
                message.status === 'sending' && 'opacity-70',
              )}
            >
              <p className="text-[15px] leading-[1.48] break-words whitespace-pre-wrap">{message.body}</p>
            </div>
            {message.status === 'sending' ? (
              <p className="pr-1 text-[11px] text-text-muted">{t('guest.chat.sending')}</p>
            ) : (
              <div role="alert" className="flex flex-wrap items-center justify-end gap-2 pt-0.5 text-xs">
                <span className="font-semibold text-text">{t('guest.chat.failed')}</span>
                {message.errorKey && <span className="text-text-muted">{tDynamic(message.errorKey)}</span>}
                <Button size="sm" variant="secondary" onClick={() => void deliver(message)}>
                  {t('guest.chat.retry')}
                </Button>
              </div>
            )}
          </motion.li>
        ))}

        {/* Sleek animated 3-dot Apple/Intercom Concierge typing bubble */}
        <AnimatePresence initial={false}>
          {showTypingBubble && (
            <motion.li
              key="concierge-typing"
              data-typing-indicator
              role="status"
              aria-live="polite"
              initial={reduceMotion ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? { opacity: 0, transition: TRANSITION_INSTANT } : { opacity: 0, y: 4, transition: TRANSITION_EXIT }}
              transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
              className="flex flex-col items-start gap-1.5"
            >
              <div className="flex items-center gap-1.5 pl-1">
                <span
                  aria-hidden="true"
                  className="inline-flex items-center justify-center rounded-full border border-accent/25 bg-accent/10 px-2 py-0.5 text-[10px] leading-none font-semibold text-accent-text"
                >
                  {t('guest.chat.ai_badge')}
                </span>
                <span className="text-xs font-medium text-text-muted">{t('guest.chat.author.assistant')}</span>
              </div>
              <div className="inline-flex items-center gap-2.5 rounded-2xl rounded-bl-sm border border-border/75 bg-surface-sunken/85 px-4 py-3 text-text shadow-2xs">
                <span aria-hidden="true" className="inline-flex items-center gap-1">
                  <span className="apple-typing-dot size-[7px] rounded-full bg-text-muted" />
                  <span className="apple-typing-dot size-[7px] rounded-full bg-text-muted" />
                  <span className="apple-typing-dot size-[7px] rounded-full bg-text-muted" />
                </span>
                <span className="text-xs font-medium text-text-muted">
                  {waitingStatus ?? t('guest.track.step.triage_pending')}
                </span>
              </div>
            </motion.li>
          )}
        </AnimatePresence>
      </ol>

        <AnimatePresence initial={false}>
          {unseenCount > 0 && (
            <motion.div
              key="new-messages-pill"
              initial={reduceMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? { opacity: 0, transition: TRANSITION_INSTANT } : { opacity: 0, y: 8, transition: TRANSITION_EXIT }}
              transition={reduceMotion ? TRANSITION_INSTANT : SPRING_SETTLE}
              className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-3"
            >
              <button
                type="button"
                data-new-messages-button
                aria-label={t('guest.chat.jump_to_latest')}
                onClick={jumpToLatest}
                className="pointer-events-auto inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full bg-accent px-4 text-xs font-semibold text-on-accent shadow-lift transition-[background-color,transform] duration-150 ease-standard hover:bg-accent-hover active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100"
              >
                <ArrowDown className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {unseenCount > 1
                    ? t('guest.chat.new_messages_count', { count: unseenCount })
                    : t('guest.chat.new_messages')}
                </span>
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Honest waiting status bar */}
      <AnimatePresence initial={false}>
        {waitingStatus && (
          <motion.div
            key={waitingStatus}
            role="status"
            data-honest-waiting
            initial={reduceMotion ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0, transition: TRANSITION_INSTANT } : { opacity: 0, transition: TRANSITION_EXIT }}
            transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
            className="flex shrink-0 items-center gap-2.5 border-t border-border/75 bg-surface-sunken/55 px-3.5 py-2 text-xs font-medium text-waiting sm:px-5"
          >
            <span className="relative flex size-2 shrink-0" aria-hidden="true">
              {activeProcessing && (
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-accent opacity-50 motion-reduce:hidden" />
              )}
              <span
                className={cn(
                  'relative inline-flex size-2 rounded-full',
                  activeProcessing ? 'bg-accent' : 'border-[1.5px] border-waiting',
                )}
              />
            </span>
            <span>{waitingStatus}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Sleek Pill Composer with photo attachment + cobalt Send icon button (sticky, safe-area aware, 16px input) */}
      <form
        onSubmit={submit}
        className="sticky bottom-0 z-10 flex shrink-0 flex-col gap-2 border-t border-border/80 bg-surface-raised p-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:gap-2.5 sm:px-4 sm:py-3.5"
      >
        {caseId && (
          <PhotoAttachStrip
            variant="chat"
            state={photoQueue}
            dispatch={dispatchPhoto}
            serverPhotoCount={existingPhotoCount}
            disabled={uploadingPhotos}
            onRetryItem={(item) => void uploadCasePhotos([item], null)}
          />
        )}
        <label htmlFor="guest-composer" className="sr-only">
          {t('guest.chat.composer_label')}
        </label>
        <div className="flex items-end gap-2 rounded-[26px] border border-border-strong/80 bg-surface-sunken/55 p-1.5 pl-4 shadow-2xs transition-[border-color,background-color,box-shadow] duration-150 ease-standard focus-within:border-focus focus-within:bg-surface-raised focus-within:ring-2 focus-within:ring-focus/15 motion-reduce:transition-none">
          <textarea
            id="guest-composer"
            rows={1}
            value={draft}
            maxLength={MAX_BODY}
            placeholder={t('guest.chat.composer_placeholder')}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            className="max-h-36 min-h-11 flex-1 resize-none bg-transparent py-2.5 text-base leading-normal text-text outline-none [field-sizing:content] placeholder:text-text-subtle"
          />
          <button
            type="submit"
            disabled={!canSubmit}
            aria-label={draft.trim().length === 0 && pendingPhotos.length > 0 ? t('guest.photos.send_only') : t('guest.chat.send')}
            className={cn(
              'inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-accent text-on-accent shadow-xs',
              'transition-[background-color,opacity,transform] duration-150 ease-standard hover:bg-accent-hover active:scale-95',
              'motion-reduce:transition-none motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-35 disabled:active:scale-100',
            )}
          >
            <SendIcon className="size-4" />
          </button>
        </div>
      </form>
    </section>
  );
}
