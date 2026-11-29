import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { AlertCircle, Camera, Clock, ImagePlus, UserRound, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { PublicMessage, UiLocale } from '@arbio/contracts';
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
import {
  extractFilesFromClipboard,
  formatPhotoSize,
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_TARGET,
  PHOTO_INPUT_ACCEPT,
  PHOTO_VALIDATION_ERROR_CODES,
  validatePhotoFiles,
  type PhotoValidationRejection,
} from '../../media';
import { HeadphonesIcon, InfoIcon, SendIcon, SparklesIcon } from '../intake/CategoryIcon';
import { tCaseExtra } from './case-extras-i18n';

const MAX_BODY = 4000;
const MAX_SIZE_MB = Math.max(1, Math.round(MAX_PHOTO_BYTES / (1024 * 1024)));

interface LocalMessage {
  readonly clientMessageId: string;
  readonly body: string;
  readonly status: 'sending' | 'failed';
  readonly errorKey: string | null;
}

interface PhotoUploadState {
  readonly status: 'uploading' | 'failed';
  readonly files: readonly File[];
  readonly clientUploadId: string;
  readonly messageId: string | null;
  readonly textAlreadySent: boolean;
  readonly errorKey: string | null;
}

function safeCreateObjectUrl(file: File): string | null {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }
  return URL.createObjectURL(file);
}

function safeRevokeObjectUrl(url: string): void {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

function formatPhotoRejection(locale: UiLocale, rejection: PhotoValidationRejection): string {
  const params = {
    name: rejection.fileName,
    maxFiles: MAX_PHOTOS_PER_TARGET,
    maxSizeMb: MAX_SIZE_MB,
  };
  switch (rejection.code) {
    case PHOTO_VALIDATION_ERROR_CODES.UNSUPPORTED_TYPE:
      return tCaseExtra(locale, 'photo.error_unsupported_type', params);
    case PHOTO_VALIDATION_ERROR_CODES.FILE_TOO_LARGE:
      return tCaseExtra(locale, 'photo.error_too_large', params);
    case PHOTO_VALIDATION_ERROR_CODES.EMPTY_FILE:
      return tCaseExtra(locale, 'photo.error_empty_file', params);
    case PHOTO_VALIDATION_ERROR_CODES.TOO_MANY_FILES:
      return tCaseExtra(locale, 'photo.error_too_many_files', params);
  }
}

/** Server messages win; the API's echo of our send is merged by id (no duplicates on refetch). */
export function mergeMessages(server: readonly PublicMessage[], echoed: readonly PublicMessage[]): PublicMessage[] {
  const byId = new Map<string, PublicMessage>();
  for (const message of [...echoed, ...server]) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

export interface ConversationPanelActions {
  readonly openPhotoPicker: () => void;
  readonly focusComposer: () => void;
}

export interface ConversationPanelProps {
  readonly api: ApiClient;
  readonly caseId: string;
  readonly conversationId: string;
  readonly messages: readonly PublicMessage[];
  readonly humanInControl: boolean;
  /** Whether the case is still open (shows quick-reply chips above the composer). */
  readonly isCaseOpen?: boolean;
  /** Number of photos already persisted on this case (enforces the 5-photo cap). */
  readonly existingPhotoCount?: number;
  /** Real persisted waiting state (never a decorative loop); null when not waiting. */
  readonly waitingStatus?: string | null;
  /** True while Concierge is actively triaging or replying to the guest's latest message. */
  readonly activeProcessing?: boolean;
  /** Empty-thread notice (mentions the case reference and first-reply promise); no spinner. */
  readonly emptyNotice?: string | null;
  /** Optional docked Browser Call Bar rendered cleanly at the top of the conversation card. */
  readonly callBar?: ReactNode;
  /** Imperative hooks for external triggers (e.g. Case Pass "Upload more" link). */
  readonly actionsRef?: RefObject<ConversationPanelActions | null>;
  readonly onSent: () => void;
  readonly onPhotosUploaded?: () => void;
}

export function ConversationPanel({
  api,
  caseId,
  conversationId,
  messages,
  humanInControl,
  isCaseOpen = true,
  existingPhotoCount = 0,
  waitingStatus = null,
  activeProcessing = false,
  emptyNotice = null,
  callBar = null,
  actionsRef,
  onSent,
  onPhotosUploaded,
}: ConversationPanelProps) {
  const { t, tDynamic, locale } = useI18n();
  const reduceMotion = useReducedMotion();
  const fileInputId = useId();
  const [draft, setDraft] = useState('');
  const [echoed, setEchoed] = useState<PublicMessage[]>([]);
  const [local, setLocal] = useState<LocalMessage[]>([]);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [previewUrls, setPreviewUrls] = useState<ReadonlyMap<File, string>>(() => new Map());
  const [photoValidationErrors, setPhotoValidationErrors] = useState<string[]>([]);
  const [photoUpload, setPhotoUpload] = useState<PhotoUploadState | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const logRef = useRef<HTMLOListElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dragDepthRef = useRef(0);
  const objectUrlsRef = useRef<Map<File, string>>(new Map());
  const skipEnterIdsRef = useRef<Set<string> | null>(null);
  if (skipEnterIdsRef.current === null) skipEnterIdsRef.current = new Set(messages.map((m) => m.id));

  const merged = mergeMessages(messages, echoed);
  const hasSending = local.some((m) => m.status === 'sending');
  const isUploadingPhotos = photoUpload?.status === 'uploading';
  const showTypingBubble = !humanInControl && (activeProcessing || hasSending);
  const count = merged.length + local.length + (showTypingBubble ? 1 : 0);

  const safeExistingCount = Math.max(0, existingPhotoCount);
  const totalPhotoCount = safeExistingCount + pendingFiles.length;
  const isAtPhotoLimit = totalPhotoCount >= MAX_PHOTOS_PER_TARGET;
  const canAttachMore = !isUploadingPhotos && !isAtPhotoLimit;
  const canSend = !isUploadingPhotos && (draft.trim().length > 0 || pendingFiles.length > 0);

  // Keep blob preview URLs in sync with pending files and revoke any removed entries immediately.
  useEffect(() => {
    const map = objectUrlsRef.current;
    const activeSet = new Set(pendingFiles);
    let changed = false;

    for (const [trackedFile, url] of map.entries()) {
      if (!activeSet.has(trackedFile)) {
        safeRevokeObjectUrl(url);
        map.delete(trackedFile);
        changed = true;
      }
    }

    for (const file of pendingFiles) {
      if (!map.has(file)) {
        const url = safeCreateObjectUrl(file);
        if (url !== null) {
          map.set(file, url);
          changed = true;
        }
      }
    }

    if (changed) {
      setPreviewUrls(new Map(map));
    }
  }, [pendingFiles]);

  // Revoke all remaining blob URLs on unmount to prevent memory leaks.
  useEffect(() => {
    const map = objectUrlsRef.current;
    return () => {
      for (const url of map.values()) {
        safeRevokeObjectUrl(url);
      }
      map.clear();
    };
  }, []);

  useEffect(() => {
    const log = logRef.current;
    if (!log || typeof log.scrollTo !== 'function') return;
    log.scrollTo({ top: log.scrollHeight, behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [count, waitingStatus, reduceMotion]);

  const addCandidateFiles = (incoming: readonly File[] | FileList) => {
    if (isUploadingPhotos) return;
    const result = validatePhotoFiles(incoming, safeExistingCount + pendingFiles.length);

    if (result.rejected.length > 0) {
      const seen = new Set<string>();
      const notices: string[] = [];
      for (const rejection of result.rejected) {
        const text = formatPhotoRejection(locale, rejection);
        if (!seen.has(text)) {
          seen.add(text);
          notices.push(text);
        }
      }
      setPhotoValidationErrors(notices);
    } else if (result.accepted.length > 0) {
      setPhotoValidationErrors([]);
    }

    if (result.accepted.length > 0) {
      setPendingFiles((current) => [...current, ...result.accepted]);
      setPhotoUpload((current) => (current?.status === 'failed' ? null : current));
    }
  };

  const handleOpenFilePicker = () => {
    if (!canAttachMore) return;
    fileInputRef.current?.click();
  };

  useEffect(() => {
    if (!actionsRef) return;
    actionsRef.current = {
      openPhotoPicker: () => {
        if (canAttachMore) {
          fileInputRef.current?.click();
        }
      },
      focusComposer: () => {
        textareaRef.current?.focus({ preventScroll: true });
      },
    };
    return () => {
      actionsRef.current = null;
    };
  }, [actionsRef, canAttachMore]);

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files;
    if (selected && selected.length > 0) {
      addCandidateFiles(selected);
    }
    // Reset input so picking the same file again after removing it triggers onChange.
    event.target.value = '';
  };

  const handleRemovePendingFile = (indexToRemove: number) => {
    if (isUploadingPhotos) return;
    const removed = pendingFiles[indexToRemove];
    if (removed) {
      const existingUrl = objectUrlsRef.current.get(removed);
      if (existingUrl) {
        safeRevokeObjectUrl(existingUrl);
        objectUrlsRef.current.delete(removed);
        setPreviewUrls(new Map(objectUrlsRef.current));
      }
    }
    setPendingFiles((current) => current.filter((_file, index) => index !== indexToRemove));
    setPhotoValidationErrors([]);
    setPhotoUpload((current) => (current?.status === 'failed' ? null : current));
  };

  const handleDragEnter = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canAttachMore) return;
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canAttachMore) return;
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (!canAttachMore) return;
    const dropped = event.dataTransfer.files;
    if (dropped && dropped.length > 0) {
      addCandidateFiles(dropped);
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLFormElement>) => {
    if (!canAttachMore) return;
    const pastedFiles = extractFilesFromClipboard(event.clipboardData);
    if (pastedFiles.length > 0) {
      event.preventDefault();
      addCandidateFiles(pastedFiles);
    }
  };

  const populateQuickReply = (text: string) => {
    setDraft(text);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(text.length, text.length);
    });
  };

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
        caseId,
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

  async function uploadPhotoBatch(batch: PhotoUploadState): Promise<void> {
    const uploadingState: PhotoUploadState = {
      ...batch,
      status: 'uploading',
      errorKey: null,
    };
    setPhotoUpload(uploadingState);
    try {
      await api.uploadGuestMedia({
        targetType: 'case',
        targetId: caseId,
        ...(batch.messageId ? { messageId: batch.messageId } : {}),
        files: batch.files,
        clientUploadId: batch.clientUploadId,
      });
      setPhotoUpload(null);
      setPendingFiles([]);
      onPhotosUploaded?.();
      onSent();
    } catch (err) {
      const errorKey = err instanceof ApiClientError ? err.messageKey : null;
      setPhotoUpload({ ...uploadingState, status: 'failed', errorKey });
      if (batch.textAlreadySent) {
        onSent();
      }
    }
  }

  async function deliverTextThenPhotos(message: LocalMessage, uploadBatch: PhotoUploadState): Promise<void> {
    setPhotoUpload(uploadBatch);
    setLocal((items) =>
      items.some((m) => m.clientMessageId === message.clientMessageId)
        ? items.map((m) => (m.clientMessageId === message.clientMessageId ? { ...m, status: 'sending', errorKey: null } : m))
        : [...items, message],
    );
    try {
      const response = await api.sendGuestMessage(conversationId, {
        body: message.body,
        channel: 'chat',
        clientMessageId: message.clientMessageId,
        caseId,
      });
      skipEnterIdsRef.current?.add(response.message.id);
      setEchoed((items) => [...items, response.message]);
      setLocal((items) => items.filter((m) => m.clientMessageId !== message.clientMessageId));
      await uploadPhotoBatch({
        ...uploadBatch,
        messageId: response.message.id,
        textAlreadySent: true,
      });
    } catch (err) {
      const errorKey = err instanceof ApiClientError ? err.messageKey : null;
      setPhotoUpload(null);
      setLocal((items) =>
        items.map((m) => (m.clientMessageId === message.clientMessageId ? { ...m, status: 'failed', errorKey } : m)),
      );
    }
  }

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (isUploadingPhotos) return;
    const body = draft.trim();
    const filesToSend = pendingFiles;
    if (!body && filesToSend.length === 0) return;

    setPhotoValidationErrors([]);

    if (body && filesToSend.length === 0) {
      setDraft('');
      void deliver({ clientMessageId: globalThis.crypto.randomUUID(), body, status: 'sending', errorKey: null });
      return;
    }

    const sameFailedBatch =
      photoUpload?.status === 'failed' &&
      photoUpload.files.length === filesToSend.length &&
      photoUpload.files.every((file, idx) => file === filesToSend[idx]);

    if (!body && filesToSend.length > 0) {
      void uploadPhotoBatch(
        sameFailedBatch
          ? photoUpload
          : {
              status: 'uploading',
              files: [...filesToSend],
              clientUploadId: globalThis.crypto.randomUUID(),
              messageId: null,
              textAlreadySent: false,
              errorKey: null,
            },
      );
      return;
    }

    setDraft('');
    const clientMessageId = globalThis.crypto.randomUUID();
    const clientUploadId = sameFailedBatch ? photoUpload.clientUploadId : globalThis.crypto.randomUUID();
    void deliverTextThenPhotos(
      { clientMessageId, body, status: 'sending', errorKey: null },
      {
        status: 'uploading',
        files: [...filesToSend],
        clientUploadId,
        messageId: null,
        textAlreadySent: false,
        errorKey: null,
      },
    );
  };

  const retryPhotoUpload = () => {
    if (!photoUpload || photoUpload.status !== 'failed') return;
    void uploadPhotoBatch(photoUpload);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const attachLabel = isAtPhotoLimit
    ? tCaseExtra(locale, 'photo.attach_button_limit', {
        count: totalPhotoCount,
        max: MAX_PHOTOS_PER_TARGET,
      })
    : tCaseExtra(locale, 'photo.attach_button');

  const pendingCounter = tCaseExtra(locale, 'photo.counter', {
    count: totalPhotoCount,
    max: MAX_PHOTOS_PER_TARGET,
  });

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
      className={cn(
        'flex flex-col overflow-hidden rounded-2xl border border-border/90 bg-surface-raised shadow-raised min-[1100px]:h-[min(78dvh,780px)]',
        callBar ? 'min-h-[28rem]' : 'h-[clamp(14rem,34dvh,22rem)] min-[1100px]:h-[clamp(23rem,47dvh,32rem)]',
      )}
    >
      {/* Luxury Concierge Header with avatar, live emerald dot & AI badge */}
      <header className="flex items-center justify-between gap-3 border-b border-border/80 bg-surface-raised px-3.5 py-2.5 min-[1100px]:px-5 min-[1100px]:py-3.5">
        <div className="flex min-w-0 items-center gap-2.5 min-[1100px]:gap-3">
          <div className="relative shrink-0" aria-hidden="true">
            <span
              className={cn(
                'inline-flex size-9 items-center justify-center rounded-xl font-code text-xs font-bold tracking-tight shadow-xs min-[1100px]:size-10',
                humanInControl
                  ? 'border border-changed/35 bg-changed-tint text-changed-text'
                  : 'bg-accent text-on-accent',
              )}
            >
              {humanInControl ? <HeadphonesIcon className="size-4.5" /> : t('audit.agent_code.concierge')}
            </span>
            <span className="absolute -right-0.5 -bottom-0.5 flex size-3 items-center justify-center rounded-full bg-surface-raised">
              <span className="size-2 rounded-full bg-success" />
            </span>
          </div>

          <div className="min-w-0">
            <h2 id="conversation-title" className="text-[15px] leading-tight font-semibold tracking-[-0.015em] text-text min-[1100px]:text-[16px]">
              {t('guest.chat.title')}
            </h2>
            <p className="mt-0.5 truncate text-xs text-text-muted">{t('guest.chat.subtitle')}</p>
          </div>
        </div>

        {!humanInControl && (
          <Badge variant="accent" aria-hidden="true" className="shrink-0 gap-1 px-2.5 py-0.5 font-code text-[11px] font-semibold">
            <SparklesIcon className="size-3" />
            <span>{t('guest.chat.ai_badge')}</span>
          </Badge>
        )}
      </header>

      {/* Calm Stitch 4_2 AI transparency bar */}
      {!humanInControl && (
        <div
          data-ai-notice
          className="flex items-start gap-2 border-b border-border/70 bg-surface-sunken/55 px-3.5 py-1.5 sm:items-center min-[1100px]:gap-2.5 min-[1100px]:px-5 min-[1100px]:py-2.5"
        >
          <span
            aria-hidden="true"
            className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-lg border border-accent/25 bg-accent/10 text-accent-text sm:mt-0 min-[1100px]:size-6.5"
          >
            <InfoIcon className="size-3.5" />
          </span>
          <p className="text-[11.5px] leading-snug text-text-muted min-[1100px]:text-xs min-[1100px]:leading-relaxed">{t('guest.chat.ai_notice')}</p>
        </div>
      )}

      {callBar}

      {/* Conversation Message Log */}
      <ol
        ref={logRef}
        role="log"
        aria-live="polite"
        aria-label={t('guest.chat.log_label')}
        className="flex flex-1 flex-col gap-3.5 overflow-y-auto px-3.5 py-3 motion-reduce:scroll-auto min-[1100px]:gap-5 min-[1100px]:px-5 min-[1100px]:py-5"
      >
        {merged.length === 0 && local.length === 0 && (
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
              <motion.li key={message.id} {...enter(message.id)} className="flex flex-col items-end gap-1.5">
                <p className="flex flex-wrap items-center justify-end gap-1.5 pr-1 text-[11.5px] text-text-muted">
                  <span className="font-medium">{t(authorKey)}</span>
                  <span aria-hidden="true" className="text-text-subtle">
                    ·
                  </span>
                  <span className="font-code text-[11px] text-text-subtle tabular-nums">{time}</span>
                  {message.channel === 'voice' && <span>· {t('guest.chat.via_voice')}</span>}
                </p>
                <div className="max-w-[88%] rounded-2xl rounded-tr-sm bg-accent px-4 py-3 text-on-accent shadow-xs md:max-w-[78%]">
                  <p className="text-[14.5px] leading-[1.52] break-words whitespace-pre-wrap">{message.body}</p>
                </div>
              </motion.li>
            );
          }

          return (
            <motion.li key={message.id} {...enter(message.id)} className="flex flex-col items-start gap-1.5">
              <div className="flex flex-wrap items-center gap-1.5 pl-0.5">
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-flex size-6 shrink-0 items-center justify-center rounded-md font-code text-[9.5px] leading-none font-bold tracking-tight',
                    isStaff
                      ? 'border border-changed/35 bg-changed-tint text-changed-text'
                      : 'bg-accent text-on-accent',
                  )}
                >
                  {isStaff ? <HeadphonesIcon className="size-3.5" /> : t('audit.agent_code.concierge')}
                </span>
                <span className="text-xs font-semibold text-text">{t(authorKey)}</span>
                {isStaff && (
                  <span
                    aria-hidden="true"
                    className="inline-flex items-center rounded-md border border-changed/30 bg-changed-tint px-1.5 py-0.5 font-code text-[10px] leading-none font-semibold text-changed-text uppercase"
                  >
                    {t('guest.chat.staff_badge')}
                  </span>
                )}
                <span className="font-code text-[11px] text-text-subtle tabular-nums">{time}</span>
                {message.channel === 'voice' && <span className="text-[11px] text-text-muted">· {t('guest.chat.via_voice')}</span>}
              </div>
              <div className="max-w-[90%] rounded-2xl rounded-tl-sm border border-border/80 bg-surface-sunken/85 px-4 py-3 text-text shadow-2xs md:max-w-[80%]">
                <p className="text-[14.5px] leading-[1.52] break-words whitespace-pre-wrap">{message.body}</p>
              </div>
            </motion.li>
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
                'max-w-[88%] rounded-2xl rounded-tr-sm bg-accent px-4 py-3 text-on-accent shadow-xs md:max-w-[78%]',
                message.status === 'sending' && 'opacity-70',
              )}
            >
              <p className="text-[14.5px] leading-[1.52] break-words whitespace-pre-wrap">{message.body}</p>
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
              <div className="flex items-center gap-1.5 pl-0.5">
                <span
                  aria-hidden="true"
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-accent font-code text-[9.5px] leading-none font-bold tracking-tight text-on-accent"
                >
                  {t('audit.agent_code.concierge')}
                </span>
                <span className="text-xs font-semibold text-text">{t('guest.chat.author.assistant')}</span>
              </div>
              <div className="inline-flex items-center gap-2.5 rounded-2xl rounded-tl-sm border border-border/80 bg-surface-sunken/85 px-4 py-3 text-text shadow-2xs">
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
            className="flex items-center gap-2.5 border-t border-border/75 bg-surface-sunken/55 px-4 py-2 text-xs font-medium text-waiting sm:px-5"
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

      {/* Warm, calm amber human handoff banner rendered cleanly above quick-reply chips with zero overlap */}
      <AnimatePresence initial={false}>
        {humanInControl && (
          <motion.div
            key="human-control-banner"
            role="status"
            data-human-handoff-banner
            initial={reduceMotion ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0, transition: TRANSITION_INSTANT } : { opacity: 0, y: 6, transition: TRANSITION_EXIT }}
            transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
            className="shrink-0 border-t border-changed/25 bg-surface-raised px-3 pt-3 pb-1 sm:px-4"
          >
            <div className="flex items-start gap-3 rounded-xl border border-changed/35 bg-changed-tint/85 px-3.5 py-2.5 text-text shadow-2xs">
              <span
                aria-hidden="true"
                className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-changed/35 bg-changed/15 text-changed-text"
              >
                <HeadphonesIcon className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-code text-[10.5px] font-bold tracking-[0.05em] text-changed-text uppercase">
                  {t('guest.human.done')}
                </p>
                <p className="mt-0.5 text-[13.5px] leading-snug font-semibold tracking-[-0.01em] text-text">
                  {t('guest.casepage.human_banner')}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-text-muted">
                  {t('guest.casepage.human_banner_body')}
                </p>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Composer area with Quick-Reply Chips, drag-and-drop & clipboard paste photo attachments */}
      <form
        onSubmit={submit}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onPaste={handlePaste}
        data-composer-dropzone
        data-drag-active={isDragging ? 'true' : 'false'}
        className={cn(
          'flex flex-col gap-2 bg-surface-raised p-2.5 transition-[border-color,background-color,box-shadow] duration-150 ease-standard motion-reduce:transition-none min-[1100px]:gap-2.5 min-[1100px]:px-4 min-[1100px]:py-3.5',
          humanInControl ? 'border-t-0 pt-2' : 'border-t',
          isDragging ? 'border-accent bg-accent/8 ring-2 ring-inset ring-accent/25' : 'border-border/80',
        )}
      >
        <input
          id={fileInputId}
          ref={fileInputRef}
          type="file"
          accept={PHOTO_INPUT_ACCEPT}
          multiple
          disabled={!canAttachMore}
          onChange={handleFileInputChange}
          aria-label={tCaseExtra(locale, 'photo.file_input_label')}
          className="sr-only"
        />

        {isDragging && (
          <div
            role="status"
            className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-accent bg-surface-raised/90 px-3 py-2 text-xs font-semibold text-accent-text shadow-2xs"
          >
            <ImagePlus className="size-4 shrink-0" aria-hidden="true" />
            <span>{tCaseExtra(locale, 'photo.drop_overlay')}</span>
          </div>
        )}

        {/* Photo validation errors */}
        <AnimatePresence initial={false}>
          {photoValidationErrors.length > 0 && (
            <motion.div
              key="composer-photo-validation"
              role="alert"
              data-photo-validation-error
              initial={reduceMotion ? false : { opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={
                reduceMotion
                  ? { opacity: 0, transition: TRANSITION_INSTANT }
                  : { opacity: 0, y: -4, transition: TRANSITION_EXIT }
              }
              transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
              className="flex items-start justify-between gap-2 rounded-xl border border-changed/35 bg-changed-tint px-3 py-2 text-xs text-changed-text"
            >
              <div className="flex items-start gap-2 pt-0.5">
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <ul className="flex flex-col gap-0.5">
                  {photoValidationErrors.map((msg) => (
                    <li key={msg}>{msg}</li>
                  ))}
                </ul>
              </div>
              <button
                type="button"
                onClick={() => setPhotoValidationErrors([])}
                aria-label={tCaseExtra(locale, 'photo.dismiss')}
                className="inline-flex size-11 -my-2 -mr-2 shrink-0 cursor-pointer items-center justify-center rounded-lg text-changed-text hover:bg-changed/15"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Honest upload progress or error with idempotent retry */}
        {photoUpload?.status === 'uploading' && (
          <div
            role="status"
            data-photo-uploading
            className="flex items-center gap-2 rounded-xl border border-accent/25 bg-accent/8 px-3 py-2 text-xs font-medium text-accent-text"
          >
            <span className="relative flex size-2 shrink-0" aria-hidden="true">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-accent opacity-55 motion-reduce:hidden" />
              <span className="relative inline-flex size-2 rounded-full bg-accent" />
            </span>
            <span>{tCaseExtra(locale, 'photo.uploading')}</span>
          </div>
        )}

        {photoUpload?.status === 'failed' && (
          <div
            role="alert"
            data-photo-upload-error
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-changed/35 bg-changed-tint px-3 py-2 text-xs text-changed-text"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-semibold">
                  {photoUpload.textAlreadySent
                    ? tCaseExtra(locale, 'photo.upload_partial_text_sent')
                    : tCaseExtra(locale, 'photo.upload_failed')}
                </p>
                {photoUpload.errorKey && (
                  <p className="mt-0.5 text-changed-text/90">{tDynamic(photoUpload.errorKey)}</p>
                )}
              </div>
            </div>
            <Button size="sm" variant="secondary" type="button" onClick={retryPhotoUpload}>
              {tCaseExtra(locale, 'photo.retry_upload')}
            </Button>
          </div>
        )}

        {/* Pending attachments preview strip */}
        {pendingFiles.length > 0 && (
          <div
            data-pending-photos
            className="flex flex-col gap-2 rounded-2xl border border-border/85 bg-surface-sunken/55 p-2.5"
          >
            <div className="flex items-center justify-between gap-2 px-1">
              <span className="text-xs font-medium text-text-muted">
                {tCaseExtra(locale, 'photo.pending_list_label', {
                  count: totalPhotoCount,
                  max: MAX_PHOTOS_PER_TARGET,
                })}
              </span>
              <span
                data-pending-photo-count
                className="rounded-full border border-border/80 bg-surface-raised px-2 py-0.5 font-code text-[11px] font-medium text-text-muted tabular-nums"
              >
                {pendingCounter}
              </span>
            </div>

            <ul
              aria-label={tCaseExtra(locale, 'photo.pending_list_label', {
                count: totalPhotoCount,
                max: MAX_PHOTOS_PER_TARGET,
              })}
              className="flex flex-wrap gap-2.5"
            >
              {pendingFiles.map((file, index) => {
                const previewUrl = previewUrls.get(file) ?? null;
                const fileName = file.name || `photo-${index + 1}`;
                const removeLabel = tCaseExtra(locale, 'photo.remove', { name: fileName });

                return (
                  <li
                    key={`${file.name}-${file.size}-${file.lastModified}-${index}`}
                    className="relative flex w-24 flex-col rounded-xl border border-border/90 bg-surface-raised shadow-2xs"
                  >
                    <div className="aspect-[4/3] w-full overflow-hidden rounded-t-[11px] bg-surface-sunken">
                      {previewUrl ? (
                        <img src={previewUrl} alt={fileName} className="size-full object-cover" />
                      ) : (
                        <div className="flex size-full items-center justify-center text-text-subtle">
                          <ImagePlus className="size-4" aria-hidden="true" />
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={isUploadingPhotos}
                      onClick={() => handleRemovePendingFile(index)}
                      aria-label={removeLabel}
                      className="absolute -top-2 -right-2 inline-flex size-11 cursor-pointer items-center justify-center disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span className="inline-flex size-6 items-center justify-center rounded-full border border-border-strong/85 bg-surface-raised/95 text-text shadow-xs backdrop-blur-sm transition-transform duration-150 ease-standard hover:scale-105 motion-reduce:transition-none motion-reduce:hover:scale-100">
                        <X className="size-3.5" aria-hidden="true" />
                      </span>
                    </button>

                    <div className="flex items-center justify-between gap-1 px-1.5 py-1">
                      <span className="truncate text-[10.5px] font-medium text-text" title={fileName}>
                        {fileName}
                      </span>
                      <span className="shrink-0 font-code text-[10px] text-text-subtle tabular-nums">
                        {formatPhotoSize(file.size)}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {/* 3 quick-reply chips: single horizontal-scrollable rail on mobile, clean wrap on desktop */}
        {isCaseOpen && (
          <div
            role="group"
            aria-label={tCaseExtra(locale, 'quick_replies.label')}
            data-quick-replies
            className="-mx-1 flex items-center gap-2 overflow-x-auto py-0.5 pl-1 pr-6 [mask-image:linear-gradient(to_right,black_0%,black_88%,transparent_100%)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden min-[1100px]:mx-0 min-[1100px]:flex-wrap min-[1100px]:overflow-visible min-[1100px]:px-0 min-[1100px]:[mask-image:none]"
          >
            <button
              type="button"
              disabled={isUploadingPhotos}
              onClick={() => populateQuickReply(tCaseExtra(locale, 'quick_replies.timing'))}
              className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/85 bg-surface-sunken/70 px-3.5 text-xs font-medium whitespace-nowrap text-text shadow-2xs transition-colors duration-150 ease-standard hover:border-accent/45 hover:bg-surface-sunken active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Clock className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
              <span>{tCaseExtra(locale, 'quick_replies.timing')}</span>
            </button>
            <button
              type="button"
              disabled={!canAttachMore}
              onClick={handleOpenFilePicker}
              className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/85 bg-surface-sunken/70 px-3.5 text-xs font-medium whitespace-nowrap text-text shadow-2xs transition-colors duration-150 ease-standard hover:border-accent/45 hover:bg-surface-sunken active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Camera className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
              <span>{tCaseExtra(locale, 'quick_replies.attach_photo')}</span>
            </button>
            <button
              type="button"
              disabled={isUploadingPhotos}
              onClick={() => populateQuickReply(tCaseExtra(locale, 'quick_replies.speak_human'))}
              className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/85 bg-surface-sunken/70 px-3.5 text-xs font-medium whitespace-nowrap text-text shadow-2xs transition-colors duration-150 ease-standard hover:border-changed/45 hover:bg-surface-sunken active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <UserRound className="size-3.5 shrink-0 text-changed-text" aria-hidden="true" />
              <span>{tCaseExtra(locale, 'quick_replies.speak_human')}</span>
            </button>
          </div>
        )}

        <label htmlFor="guest-composer" className="sr-only">
          {t('guest.chat.composer_label')}
        </label>
        <div className="flex items-end gap-1.5 rounded-[26px] border border-border-strong/80 bg-surface-sunken/60 p-1.5 shadow-2xs transition-[border-color,background-color,box-shadow] duration-150 ease-standard focus-within:border-focus focus-within:bg-surface-raised focus-within:ring-2 focus-within:ring-focus/15 motion-reduce:transition-none">
          <button
            type="button"
            disabled={!canAttachMore}
            onClick={handleOpenFilePicker}
            aria-label={attachLabel}
            title={attachLabel}
            className={cn(
              'inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-text-muted',
              'transition-colors duration-150 ease-standard hover:bg-surface-sunken hover:text-accent-text motion-reduce:transition-none',
              'disabled:cursor-not-allowed disabled:opacity-35',
            )}
          >
            <Camera className="size-4.5" aria-hidden="true" />
          </button>

          <textarea
            id="guest-composer"
            ref={textareaRef}
            rows={1}
            value={draft}
            maxLength={MAX_BODY}
            disabled={isUploadingPhotos}
            placeholder={t('guest.chat.composer_placeholder')}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            className="max-h-36 min-h-11 flex-1 resize-none bg-transparent py-2.5 pl-1 text-base leading-normal text-text outline-none [field-sizing:content] placeholder:text-text-subtle disabled:opacity-60"
          />

          <button
            type="submit"
            disabled={!canSend}
            aria-label={t('guest.chat.send')}
            title={
              draft.trim().length === 0 && pendingFiles.length > 0
                ? tCaseExtra(locale, 'photo.send_photos')
                : t('guest.chat.send')
            }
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
