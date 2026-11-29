import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  StartGuestConversationRequest,
  type Channel,
  type GuestCatalog,
  type IntakeCategory,
  type UiLocale,
} from '@arbio/contracts';
import { Compass, Headphones, Info, LifeBuoy, MessageSquare, ShieldAlert, X } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { useI18n } from '../../i18n';
import { ApiClientError, type ApiClient, type SubmitIntakeResponseType } from '../../lib/api-client';
import { cn } from '../../lib/cn';
import { MAX_PHOTOS_PER_TARGET, PHOTO_UPLOADER_VARIANTS, PhotoUploader } from '../media';
import { getHelpCenterCopy, interpolateCopy } from './help-guides';
import { AlertIcon, ArrowRightIcon } from './intake/CategoryIcon';
import { getPhotoUploaderLabels, IntakeFlow } from './intake/IntakeFlow';
import { formatStay, type GuestReservation } from './StayBand';

export type HelpAssistantTab = 'guided' | 'quick-chat';

interface QuickChatPhotoCopy {
  readonly sectionLabel: string;
  readonly optionalHint: string;
  readonly uploadingCta: string;
  readonly uploadErrorTitle: string;
  readonly uploadErrorBody: string;
  readonly retryUploadCta: string;
  readonly continueWithoutPhotosCta: string;
}

const QUICK_CHAT_PHOTO_COPY: Readonly<Record<UiLocale, QuickChatPhotoCopy>> = {
  en: {
    sectionLabel: 'Attach photos',
    optionalHint: 'Optional · JPG, PNG, WebP · max 8 MB · up to 5 photos',
    uploadingCta: 'Uploading photos…',
    uploadErrorTitle: "Your chat is open, but we couldn't upload your photos",
    uploadErrorBody: 'Retry uploading your photos or continue to your chat without them.',
    retryUploadCta: 'Retry upload',
    continueWithoutPhotosCta: 'Continue to chat without photos',
  },
  es: {
    sectionLabel: 'Adjuntar fotos',
    optionalHint: 'Opcional · JPG, PNG, WebP · máx. 8 MB · hasta 5 fotos',
    uploadingCta: 'Subiendo fotos…',
    uploadErrorTitle: 'Tu chat está abierto, pero no pudimos subir tus fotos',
    uploadErrorBody: 'Reintenta subir las fotos o continúa a tu chat sin ellas.',
    retryUploadCta: 'Reintentar subida',
    continueWithoutPhotosCta: 'Continuar al chat sin fotos',
  },
  de: {
    sectionLabel: 'Fotos anhängen',
    optionalHint: 'Optional · JPG, PNG, WebP · max. 8 MB · bis zu 5 Fotos',
    uploadingCta: 'Fotos werden hochgeladen…',
    uploadErrorTitle: 'Ihr Chat ist geöffnet, aber die Fotos konnten nicht hochgeladen werden',
    uploadErrorBody: 'Versuchen Sie den Upload erneut oder wechseln Sie ohne Fotos in Ihren Chat.',
    retryUploadCta: 'Upload wiederholen',
    continueWithoutPhotosCta: 'Ohne Fotos zum Chat',
  },
};

function getQuickChatPhotoCopy(locale: UiLocale): QuickChatPhotoCopy {
  return QUICK_CHAT_PHOTO_COPY[locale] ?? QUICK_CHAT_PHOTO_COPY.en;
}

export interface HelpLauncherButtonProps {
  readonly open: boolean;
  readonly onClick: () => void;
}

/**
 * Persistent bottom-right Help & Concierge floating launcher (>= 48px tap target,
 * accessible label, respects prefers-reduced-motion).
 */
export function HelpLauncherButton({ open, onClick }: HelpLauncherButtonProps) {
  const { locale } = useI18n();
  const copy = getHelpCenterCopy(locale);

  if (open) return null;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={copy.launcherAriaLabel}
      aria-haspopup="dialog"
      aria-expanded={open}
      className="fixed right-5 bottom-5 z-40 hidden min-h-12 min-w-12 cursor-pointer items-center justify-center gap-2.5 rounded-full border border-transparent bg-accent px-5 py-3 text-[14px] font-semibold tracking-[-0.01em] text-on-accent shadow-lift ring-1 ring-on-accent/20 transition-[background-color,box-shadow,transform] duration-150 ease-standard hover:-translate-y-0.5 hover:bg-accent-hover active:scale-[0.98] motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:active:scale-100 sm:inline-flex"
    >
      <LifeBuoy aria-hidden="true" className="size-5 shrink-0" />
      <span className="hidden sm:inline">{copy.launcherText}</span>
      <span className="sm:hidden">{copy.launcherCompactText}</span>
    </button>
  );
}

export interface HelpAssistantSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly activeTab: HelpAssistantTab;
  readonly onTabChange: (tab: HelpAssistantTab) => void;
  readonly api: ApiClient;
  readonly catalog: GuestCatalog | null;
  readonly catalogFailed: boolean;
  readonly onRetryCatalog: () => void;
  readonly reservation: GuestReservation;
  readonly guestName: string | null;
  readonly intakeFlowKey: number;
  readonly initialCategory?: IntakeCategory | null;
  readonly initialQuickChatText?: string;
  readonly initialQuickChatUrgent?: boolean;
  readonly onIntakeSubmitted: (response: SubmitIntakeResponseType, channel: Channel) => void;
  readonly onQuickChatStarted: (caseId: string) => void;
}

const QUICK_CHAT_MAX = 4000;

interface StartedQuickChatCase {
  readonly caseId: string;
  readonly messageId: string;
}

/**
 * Interactive Help & Concierge Modal (Stitch 3._modal_help_concierge polish):
 * 1) Guided Assistant (5-step IntakeFlow with live Case Pass & optional photo dropzone)
 * 2) Quick Chat · Direct Concierge (free-text message + optional photo attachments)
 */
export function HelpAssistantSheet({
  open,
  onClose,
  activeTab,
  onTabChange,
  api,
  catalog,
  catalogFailed,
  onRetryCatalog,
  reservation,
  guestName,
  intakeFlowKey,
  initialCategory = null,
  initialQuickChatText = '',
  initialQuickChatUrgent = false,
  onIntakeSubmitted,
  onQuickChatStarted,
}: HelpAssistantSheetProps) {
  const { t, tDynamic, locale } = useI18n();
  const copy = getHelpCenterCopy(locale);
  const photoCopy = getQuickChatPhotoCopy(locale);
  const uploaderLabels = getPhotoUploaderLabels(locale);
  const textareaId = useId();
  const hintId = useId();
  const errorId = useId();

  const [message, setMessage] = useState(initialQuickChatText);
  const [urgent, setUrgent] = useState(initialQuickChatUrgent);
  const [photos, setPhotos] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [photoUploadError, setPhotoUploadError] = useState<string | null>(null);
  const [startedCase, setStartedCase] = useState<StartedQuickChatCase | null>(null);

  const clientMessageIdRef = useRef<string | null>(null);
  const clientUploadIdRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);

  // Sync quick-chat prefill whenever the sheet opens or stay changes.
  useEffect(() => {
    if (!open) return;
    setMessage(initialQuickChatText);
    setUrgent(initialQuickChatUrgent);
    setPhotos([]);
    setUploadingPhotos(false);
    setErrorMessage(null);
    setPhotoUploadError(null);
    setStartedCase(null);
    clientMessageIdRef.current = null;
    clientUploadIdRef.current = null;
  }, [open, initialQuickChatText, initialQuickChatUrgent, reservation.reservationId]);

  const stayDates = formatStay(reservation, locale, t);
  const sheetDescription = interpolateCopy(copy.sheetDescription, {
    unit: reservation.unitName,
    dates: stayDates,
  });

  const handleMessageChange = (next: string) => {
    setMessage(next);
    if (errorMessage) setErrorMessage(null);
    clientMessageIdRef.current = null;
  };

  const handlePhotosChange = (nextFiles: File[]) => {
    setPhotos(nextFiles);
    if (photoUploadError) setPhotoUploadError(null);
    clientUploadIdRef.current = null;
  };

  const finishQuickChat = (caseId: string) => {
    clientMessageIdRef.current = null;
    clientUploadIdRef.current = null;
    setStartedCase(null);
    setMessage('');
    setPhotos([]);
    setUrgent(false);
    setErrorMessage(null);
    setPhotoUploadError(null);
    onQuickChatStarted(caseId);
  };

  const uploadQuickChatPhotos = async (
    caseId: string,
    messageId: string,
    filesToUpload: readonly File[],
  ): Promise<boolean> => {
    setUploadingPhotos(true);
    setPhotoUploadError(null);
    try {
      const clientUploadId = clientUploadIdRef.current ?? globalThis.crypto.randomUUID();
      clientUploadIdRef.current = clientUploadId;

      await api.uploadGuestMedia({
        targetType: 'case',
        targetId: caseId,
        messageId,
        files: filesToUpload,
        clientUploadId,
      });
      return true;
    } catch (err) {
      if (err instanceof ApiClientError) {
        setPhotoUploadError(tDynamic(err.messageKey));
      } else {
        setPhotoUploadError(photoCopy.uploadErrorBody);
      }
      return false;
    } finally {
      setUploadingPhotos(false);
    }
  };

  const handleQuickChatSubmit = async () => {
    if (inFlightRef.current) return;

    // If the conversation was already opened and only photo upload failed, retry photo upload only.
    if (startedCase) {
      if (photos.length === 0) {
        finishQuickChat(startedCase.caseId);
        return;
      }
      inFlightRef.current = true;
      setSubmitting(true);
      try {
        const uploaded = await uploadQuickChatPhotos(startedCase.caseId, startedCase.messageId, photos);
        if (uploaded) {
          finishQuickChat(startedCase.caseId);
        }
      } finally {
        inFlightRef.current = false;
        setSubmitting(false);
      }
      return;
    }

    const trimmed = message.trim();
    if (!trimmed) {
      setErrorMessage(copy.quickChatEmptyError);
      return;
    }

    inFlightRef.current = true;
    setSubmitting(true);
    setErrorMessage(null);
    setPhotoUploadError(null);

    try {
      const clientMessageId = clientMessageIdRef.current ?? globalThis.crypto.randomUUID();
      clientMessageIdRef.current = clientMessageId;

      const payload = StartGuestConversationRequest.parse({
        body: trimmed,
        channel: 'chat',
        preferredLanguage: locale,
        clientMessageId,
        reportedUrgency: urgent ? 'urgent' : 'normal',
      });

      const result = await api.startGuestConversation(reservation.reservationId, payload);

      if (photos.length > 0) {
        setStartedCase({ caseId: result.caseId, messageId: result.message.id });
        const uploaded = await uploadQuickChatPhotos(result.caseId, result.message.id, photos);
        if (!uploaded) {
          return;
        }
      }

      finishQuickChat(result.caseId);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMessage(tDynamic(err.messageKey));
      } else {
        setErrorMessage(copy.quickChatGenericError);
      }
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void handleQuickChatSubmit();
    }
  };

  const isBusy = submitting || uploadingPhotos;

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />

        <Dialog.Content
          className={cn(
            'fixed inset-x-0 top-3 bottom-0 z-50 flex flex-col overflow-hidden rounded-t-2xl border-t border-border-strong bg-surface-raised text-text shadow-lift outline-none',
            'sm:inset-auto sm:top-1/2 sm:left-1/2 sm:h-auto sm:max-h-[min(90dvh,860px)] sm:w-[min(94vw,1020px)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border sm:border-border-strong',
          )}
        >
          {/* Subtle mobile bottom-sheet drag handle */}
          <div aria-hidden="true" className="flex shrink-0 justify-center pt-2.5 pb-1 sm:hidden">
            <span className="h-1 w-10 rounded-full bg-border-strong" />
          </div>

          <Tabs
            value={activeTab}
            onValueChange={(value) => {
              if (value === 'guided' || value === 'quick-chat') {
                onTabChange(value);
              }
            }}
            className="flex min-h-0 flex-1 flex-col"
          >
            {/* Elevated Modal Header */}
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border bg-surface-raised px-4 pt-3 pb-4 sm:px-6 sm:pt-5 sm:pb-4">
              <div className="flex min-w-0 items-center gap-3.5">
                <span
                  aria-hidden="true"
                  className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-on-accent shadow-2xs"
                >
                  <Headphones className="size-5" strokeWidth={1.85} />
                </span>
                <div className="flex min-w-0 flex-col">
                  <Dialog.Title className="truncate text-[19px] leading-tight font-semibold tracking-[-0.015em] text-text sm:text-[21px]">
                    {copy.sheetTitle}
                  </Dialog.Title>
                  <Dialog.Description className="mt-0.5 truncate text-[13px] text-text-muted">
                    {sheetDescription}
                  </Dialog.Description>
                </div>
              </div>

              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label={copy.closeSheetAriaLabel}
                  className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-border bg-surface-sunken/70 text-text-muted transition-colors duration-150 hover:border-border-strong hover:bg-surface-sunken hover:text-text motion-reduce:transition-none"
                >
                  <X aria-hidden="true" className="size-4.5" />
                </button>
              </Dialog.Close>
            </div>

            {/* Segmented Pill Mode Switcher */}
            <div className="shrink-0 border-b border-border bg-surface/65 px-4 py-3 sm:px-6 sm:py-3.5">
              <TabsList className="flex w-full items-stretch gap-1 rounded-xl border border-border bg-segmented-track p-1 sm:inline-flex sm:w-auto">
                <TabsTrigger
                  value="guided"
                  className="min-h-11 min-w-0 flex-1 gap-2 rounded-lg px-2.5 py-2 text-center text-[13px] leading-tight whitespace-normal sm:flex-initial sm:px-4 sm:whitespace-nowrap data-[state=active]:bg-segmented-active data-[state=active]:text-text data-[state=active]:ring-1 data-[state=active]:ring-border-strong/75 data-[state=active]:shadow-xs"
                >
                  <Compass aria-hidden="true" className="hidden size-4 shrink-0 text-accent-text min-[420px]:block" />
                  <span>{copy.tabGuidedLabel}</span>
                  <span className="hidden rounded-full bg-accent px-2 py-0.5 text-[10.5px] font-semibold tracking-[0.02em] text-on-accent sm:inline-flex">
                    {copy.tabRecommendedBadge}
                  </span>
                </TabsTrigger>
                <TabsTrigger
                  value="quick-chat"
                  className="min-h-11 min-w-0 flex-1 gap-1.5 rounded-lg px-2.5 py-2 text-center text-[13px] leading-tight whitespace-normal sm:flex-initial sm:px-4 sm:whitespace-nowrap data-[state=active]:bg-segmented-active data-[state=active]:text-text data-[state=active]:ring-1 data-[state=active]:ring-border-strong/75 data-[state=active]:shadow-xs"
                >
                  <MessageSquare aria-hidden="true" className="hidden size-4 shrink-0 min-[420px]:block" />
                  <span>{copy.tabQuickChatLabel}</span>
                  <span className="hidden text-[12px] font-normal text-text-muted sm:inline">
                    · {copy.tabQuickChatCaption}
                  </span>
                </TabsTrigger>
              </TabsList>
            </div>

            {/* Smooth Scrollable Modal Body */}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-surface-raised px-4 py-5 sm:px-6 sm:py-6">
              <TabsContent value="guided" className="mt-0">
                <IntakeFlow
                  key={`${reservation.reservationId}-${intakeFlowKey}`}
                  api={api}
                  catalog={catalog}
                  catalogFailed={catalogFailed}
                  onRetryCatalog={onRetryCatalog}
                  reservation={reservation}
                  guestName={guestName}
                  initialCategory={initialCategory}
                  onSubmitted={onIntakeSubmitted}
                />
              </TabsContent>

              <TabsContent value="quick-chat" className="mt-0">
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleQuickChatSubmit();
                  }}
                  className="mx-auto flex w-full max-w-[660px] flex-col gap-5"
                >
                  <div className="flex flex-col gap-1.5">
                    <span className="font-code text-[11px] font-semibold tracking-[0.06em] text-accent-text uppercase">
                      {copy.quickChatEyebrow}
                    </span>
                    <h2 className="font-display text-[24px] leading-[1.14] font-bold tracking-[-0.028em] text-text sm:text-[30px]">
                      {copy.quickChatHeading}
                    </h2>
                    <p className="text-[14.5px] leading-relaxed text-text-muted">{copy.quickChatSubtitle}</p>
                  </div>

                  {/* Quiet info notice */}
                  <div className="flex items-start gap-3 rounded-xl border border-border bg-surface/65 px-4 py-3.5 text-[13.5px] leading-relaxed text-text-muted">
                    <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-accent-text" />
                    <span>{copy.quickChatAiNotice}</span>
                  </div>

                  {/* Composer fields */}
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-col gap-2">
                      <label htmlFor={textareaId} className="text-sm font-semibold tracking-[-0.01em] text-text">
                        {copy.quickChatFieldLabel}
                      </label>
                      <textarea
                        id={textareaId}
                        value={message}
                        onChange={(event) => handleMessageChange(event.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder={copy.quickChatPlaceholder}
                        maxLength={QUICK_CHAT_MAX}
                        rows={4}
                        disabled={isBusy || startedCase !== null}
                        aria-invalid={errorMessage ? true : undefined}
                        aria-describedby={errorMessage ? `${hintId} ${errorId}` : hintId}
                        className="min-h-32 w-full resize-y rounded-xl border border-border-strong bg-surface/65 px-4 py-3 text-base leading-relaxed text-text placeholder:text-text-subtle transition-[border-color,background-color] duration-150 ease-standard hover:border-border-strong focus:border-accent focus:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-55 motion-reduce:transition-none"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p id={hintId} className="text-xs leading-relaxed text-text-muted">
                          {t('guest.intake.note_hint')}
                        </p>
                        <span className="font-code text-[11.5px] text-text-subtle tabular-nums">
                          {message.length}/{QUICK_CHAT_MAX}
                        </span>
                      </div>
                    </div>

                    {/* Starter chips when empty */}
                    {message.trim().length === 0 && startedCase === null && (
                      <div className="flex flex-col gap-2">
                        <p className="text-xs font-medium text-text-muted">{copy.quickChatStartersLabel}</p>
                        <div className="flex flex-wrap gap-2">
                          {copy.quickChatStarters.map((starter) => (
                            <button
                              key={starter}
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleMessageChange(starter)}
                              className="inline-flex min-h-11 cursor-pointer items-center rounded-full border border-border bg-surface/65 px-3.5 py-2 text-[13px] font-medium text-text-muted transition-colors duration-150 hover:border-border-strong hover:bg-surface-sunken hover:text-text motion-reduce:transition-none"
                            >
                              {starter}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Inline optional photo uploader */}
                    <div className="flex flex-col gap-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold tracking-[0.01em] text-text">
                          {photoCopy.sectionLabel}
                        </span>
                        <span className="text-xs text-text-muted">{photoCopy.optionalHint}</span>
                      </div>
                      <PhotoUploader
                        files={photos}
                        onFilesChange={handlePhotosChange}
                        maxFiles={MAX_PHOTOS_PER_TARGET}
                        disabled={isBusy}
                        isUploading={uploadingPhotos}
                        variant={PHOTO_UPLOADER_VARIANTS.COMPACT}
                        labels={uploaderLabels}
                      />
                    </div>

                    {/* Calm amber urgent toggle */}
                    <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-surface/65 p-3.5">
                      <label className="flex min-h-11 cursor-pointer items-start gap-3">
                        <input
                          type="checkbox"
                          checked={urgent}
                          disabled={isBusy || startedCase !== null}
                          onChange={(event) => setUrgent(event.target.checked)}
                          className="mt-1 size-5 shrink-0 cursor-pointer accent-changed"
                        />
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-changed-text">
                            <AlertIcon className="size-4 shrink-0" />
                            <span>{copy.quickChatUrgentLabel}</span>
                          </span>
                          <span className="text-xs leading-relaxed text-text-muted">{copy.quickChatUrgentHint}</span>
                        </span>
                      </label>

                      {urgent && (
                        <div
                          role="note"
                          className="flex items-start gap-2.5 rounded-lg border border-changed/40 bg-changed-tint px-3 py-2.5 text-xs leading-relaxed text-text"
                        >
                          <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-changed-text" />
                          <span>{copy.quickChatUrgentEmergencyNote}</span>
                        </div>
                      )}
                    </div>

                    {errorMessage && (
                      <div
                        id={errorId}
                        role="alert"
                        className="rounded-xl border border-blocked/35 border-l-4 border-l-blocked bg-surface-sunken/70 px-4 py-3 text-sm font-medium text-text"
                      >
                        {errorMessage}
                      </div>
                    )}

                    {startedCase && photoUploadError && (
                      <div
                        role="alert"
                        className="flex flex-col gap-3 rounded-xl border border-blocked/35 border-l-4 border-l-blocked bg-surface-sunken/70 px-4 py-3.5 text-sm text-text"
                      >
                        <div className="flex flex-col gap-1">
                          <p className="font-semibold text-text">{photoCopy.uploadErrorTitle}</p>
                          <p className="text-text-muted">{photoUploadError}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2.5">
                          <Button
                            type="button"
                            variant="primary"
                            disabled={isBusy}
                            onClick={() => void handleQuickChatSubmit()}
                            className="min-h-11"
                          >
                            {photoCopy.retryUploadCta}
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={isBusy}
                            onClick={() => finishQuickChat(startedCase.caseId)}
                            className="min-h-11"
                          >
                            {photoCopy.continueWithoutPhotosCta}
                          </Button>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-col-reverse gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
                      <span className="hidden text-xs text-text-subtle sm:inline">{copy.quickChatShortcutHint}</span>
                      <Button
                        type="submit"
                        variant={urgent ? 'urgent' : 'primary'}
                        disabled={isBusy}
                        aria-busy={isBusy || undefined}
                        className="min-h-12 w-full px-6 text-[14.5px] sm:w-auto"
                      >
                        <span>
                          {uploadingPhotos
                            ? photoCopy.uploadingCta
                            : submitting
                              ? copy.quickChatSubmittingCta
                              : copy.quickChatSubmitCta}
                        </span>
                        <ArrowRightIcon className="size-4 shrink-0" />
                      </Button>
                    </div>
                  </div>
                </form>
              </TabsContent>
            </div>
          </Tabs>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
