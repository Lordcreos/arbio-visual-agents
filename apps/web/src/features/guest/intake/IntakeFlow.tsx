import { Fragment, useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { Camera } from 'lucide-react';
import { LayoutGroup, motion, useReducedMotion } from 'motion/react';
import type { Channel, GuestCatalog, IntakeCategory, UiLocale } from '@arbio/contracts';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/Button';
import { Card } from '../../../components/ui/card';
import {
  DURATION_ENTER_S,
  EASE_OUT,
  SPRING_SETTLE,
  TRANSITION_INSTANT,
} from '../../../components/ui/motion';
import { StatePanel } from '../../../components/ui/StatePanel';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import type { ApiClient, SubmitIntakeResponseType } from '../../../lib/api-client';
import {
  DEFAULT_PHOTO_UPLOADER_LABELS,
  interpolateMediaLabel,
  MAX_PHOTOS_PER_TARGET,
  PHOTO_UPLOADER_VARIANTS,
  PhotoUploader,
  type PhotoUploaderLabels,
} from '../../media';
import type { GuestReservation } from '../StayBand';
import { ArrowLeftIcon, CheckIcon, ChevronIcon } from './CategoryIcon';
import { DraftPass, PassStub } from './DraftPass';
import {
  createIntakeReducer,
  INITIAL_INTAKE_STATE,
  INTAKE_STEPS,
  stepIndex,
  type IntakeState,
  type IntakeStep,
} from './intake-model';
import {
  CategoryStep,
  ChannelStep,
  CheckStep,
  QuestionsStep,
  StepHeading,
  SubcategoryStep,
  UrgentPanel,
} from './IntakeSteps';
import {
  readStoredDraft,
  SUBMISSION_FAILED_ACTIONS,
  SUBMISSION_STATUSES,
  useIntakeSubmission,
  writeStoredDraft,
} from './use-intake-submission';

const PHOTO_UPLOADER_LABELS_BY_LOCALE: Readonly<Record<UiLocale, PhotoUploaderLabels>> = {
  en: DEFAULT_PHOTO_UPLOADER_LABELS,
  es: {
    dropzoneLabel: 'Zona para subir fotos',
    fileInputLabel: 'Adjuntar fotos',
    dropzoneTitle: 'Añade fotos o arrástralas aquí',
    dropzoneHint: 'JPG, PNG, WebP o HEIC · Hasta {{maxFiles}} fotos, {{maxSizeMb}} MB cada una · Pegado compatible',
    dropActiveTitle: 'Suelta las fotos para adjuntarlas',
    chooseButton: 'Elegir fotos',
    addMoreButton: 'Añadir fotos',
    limitReached: 'Límite de fotos alcanzado ({{count}}/{{maxFiles}})',
    countSummary: '{{count}} de {{maxFiles}} fotos',
    removePhoto: 'Quitar {{name}}',
    uploading: 'Subiendo fotos…',
    errorUnsupportedType: '{{name}} no tiene un formato compatible (JPG, PNG, WebP o HEIC).',
    errorTooLarge: '{{name}} supera el límite de {{maxSizeMb}} MB.',
    errorEmptyFile: '{{name}} está vacío y no se pudo adjuntar.',
    errorTooManyFiles: 'Puedes adjuntar hasta {{maxFiles}} fotos en total.',
    dismissError: 'Descartar aviso',
  },
  de: {
    dropzoneLabel: 'Foto-Upload-Bereich',
    fileInputLabel: 'Fotos anhängen',
    dropzoneTitle: 'Fotos hinzufügen oder hier ablegen',
    dropzoneHint: 'JPG, PNG, WebP oder HEIC · Bis zu {{maxFiles}} Fotos, je max. {{maxSizeMb}} MB · Einfügen möglich',
    dropActiveTitle: 'Fotos zum Anhängen loslassen',
    chooseButton: 'Fotos auswählen',
    addMoreButton: 'Fotos hinzufügen',
    limitReached: 'Fotolimit erreicht ({{count}}/{{maxFiles}})',
    countSummary: '{{count}} von {{maxFiles}} Fotos',
    removePhoto: '{{name}} entfernen',
    uploading: 'Fotos werden hochgeladen…',
    errorUnsupportedType: '{{name}} hat kein unterstütztes Format (JPG, PNG, WebP oder HEIC).',
    errorTooLarge: '{{name}} überschreitet das Limit von {{maxSizeMb}} MB.',
    errorEmptyFile: '{{name}} ist leer und konnte nicht angehängt werden.',
    errorTooManyFiles: 'Sie können insgesamt bis zu {{maxFiles}} Fotos anhängen.',
    dismissError: 'Hinweis schließen',
  },
};

export function getPhotoUploaderLabels(locale: UiLocale): PhotoUploaderLabels {
  return PHOTO_UPLOADER_LABELS_BY_LOCALE[locale] ?? PHOTO_UPLOADER_LABELS_BY_LOCALE.en;
}

interface IntakePhotoCopy {
  readonly cardTitle: string;
  readonly cardSubtitle: string;
  readonly optionalBadge: string;
  readonly passPhotosLabel: string;
  readonly passPhotosEmptyHint: string;
  readonly passPhotosAttachedSingular: string;
  readonly passPhotosAttachedPlural: string;
  readonly channelPhotosPendingSingular: string;
  readonly channelPhotosPendingPlural: string;
  readonly channelPhotosUploading: string;
  readonly uploadErrorTitle: string;
  readonly uploadErrorBody: string;
  readonly retryUploadCta: string;
  readonly submitWithoutPhotosCta: string;
}

const INTAKE_PHOTO_COPY: Readonly<Record<UiLocale, IntakePhotoCopy>> = {
  en: {
    cardTitle: 'Add photos (optional)',
    cardSubtitle: 'Share up to {{maxFiles}} photos of the issue so our team can diagnose and act faster.',
    optionalBadge: 'Optional',
    passPhotosLabel: 'Photo evidence',
    passPhotosEmptyHint: 'No photos attached yet',
    passPhotosAttachedSingular: '1 photo attached · uploads when you open your case',
    passPhotosAttachedPlural: '{{count}} photos attached · upload when you open your case',
    channelPhotosPendingSingular: '1 photo attached — it will upload automatically when you open your case.',
    channelPhotosPendingPlural: '{{count}} photos attached — they will upload automatically when you open your case.',
    channelPhotosUploading: 'Uploading your photos before opening your case…',
    uploadErrorTitle: "We couldn't upload your photos",
    uploadErrorBody: 'Your answers are saved. Retry the photo upload or submit your case without photos.',
    retryUploadCta: 'Retry photo upload',
    submitWithoutPhotosCta: 'Submit without photos',
  },
  es: {
    cardTitle: 'Añadir fotos (opcional)',
    cardSubtitle: 'Adjunta hasta {{maxFiles}} fotos de la incidencia para que el equipo pueda actuar más rápido.',
    optionalBadge: 'Opcional',
    passPhotosLabel: 'Fotos adjuntas',
    passPhotosEmptyHint: 'Sin fotos adjuntas todavía',
    passPhotosAttachedSingular: '1 foto adjunta · se subirá al abrir tu caso',
    passPhotosAttachedPlural: '{{count}} fotos adjuntas · se subirán al abrir tu caso',
    channelPhotosPendingSingular: '1 foto adjunta: se subirá automáticamente al abrir tu caso.',
    channelPhotosPendingPlural: '{{count}} fotos adjuntas: se subirán automáticamente al abrir tu caso.',
    channelPhotosUploading: 'Subiendo tus fotos antes de abrir tu caso…',
    uploadErrorTitle: 'No pudimos subir tus fotos',
    uploadErrorBody: 'Tus respuestas están guardadas. Reintenta la subida o abre tu caso sin fotos.',
    retryUploadCta: 'Reintentar subida de fotos',
    submitWithoutPhotosCta: 'Enviar sin fotos',
  },
  de: {
    cardTitle: 'Fotos hinzufügen (optional)',
    cardSubtitle: 'Hängen Sie bis zu {{maxFiles}} Fotos an, damit unser Team das Problem schneller lösen kann.',
    optionalBadge: 'Optional',
    passPhotosLabel: 'Fotonachweise',
    passPhotosEmptyHint: 'Noch keine Fotos angehängt',
    passPhotosAttachedSingular: '1 Foto angehängt · wird beim Öffnen des Falls hochgeladen',
    passPhotosAttachedPlural: '{{count}} Fotos angehängt · werden beim Öffnen des Falls hochgeladen',
    channelPhotosPendingSingular: '1 Foto angehängt — es wird automatisch beim Öffnen des Falls hochgeladen.',
    channelPhotosPendingPlural: '{{count}} Fotos angehängt — sie werden automatisch beim Öffnen des Falls hochgeladen.',
    channelPhotosUploading: 'Fotos werden vor dem Öffnen Ihres Falls hochgeladen…',
    uploadErrorTitle: 'Ihre Fotos konnten nicht hochgeladen werden',
    uploadErrorBody: 'Ihre Angaben sind gespeichert. Versuchen Sie den Upload erneut oder senden Sie den Fall ohne Fotos.',
    retryUploadCta: 'Foto-Upload wiederholen',
    submitWithoutPhotosCta: 'Ohne Fotos senden',
  },
};

function getIntakePhotoCopy(locale: UiLocale): IntakePhotoCopy {
  return INTAKE_PHOTO_COPY[locale] ?? INTAKE_PHOTO_COPY.en;
}

function buildInitialIntakeState(
  catalog: GuestCatalog | null,
  initialCategory: IntakeCategory | null | undefined,
  storedState: IntakeState | null,
): IntakeState {
  if (initialCategory) {
    if (catalog) {
      return createIntakeReducer(catalog)(INITIAL_INTAKE_STATE, {
        type: 'select_category',
        category: initialCategory,
      });
    }
    return {
      ...INITIAL_INTAKE_STATE,
      category: initialCategory,
      step: 'subcategory',
    };
  }
  return storedState ?? INITIAL_INTAKE_STATE;
}

export interface IntakeFlowProps {
  readonly api: ApiClient;
  readonly catalog: GuestCatalog | null;
  /** Catalog failed to load: show an honest error, keep the urgent path available. */
  readonly catalogFailed: boolean;
  readonly onRetryCatalog: () => void;
  readonly reservation: GuestReservation;
  readonly guestName: string | null;
  /** Optional preselected category (e.g. from a Help Center guide CTA) to open on Detail/Questions. */
  readonly initialCategory?: IntakeCategory | null;
  readonly onSubmitted: (response: SubmitIntakeResponseType, channel: Channel) => void;
}

const STEP_TITLE_KEYS = {
  category: 'guest.intake.category_title',
  subcategory: 'guest.intake.subcategory_title',
  questions: 'guest.intake.questions_title',
  check: 'guest.intake.check_title',
  channel: 'guest.intake.channel_title',
} as const;

const STEP_LEAD_KEYS = {
  category: 'guest.intake.category_lead',
  subcategory: 'guest.intake.subcategory_lead',
  questions: 'guest.intake.questions_lead',
  check: 'guest.intake.check_lead',
  channel: 'guest.intake.channel_lead',
} as const;

const STEPPER_KEYS = {
  category: 'guest.intake.step.category',
  subcategory: 'guest.intake.step.subcategory',
  questions: 'guest.intake.step.questions',
  check: 'guest.intake.step.check',
  channel: 'guest.intake.step.channel',
} as const;

const CATALOG_STEPS: ReadonlySet<IntakeStep> = new Set(['category', 'subcategory', 'questions']);

export function IntakeFlow({
  api,
  catalog,
  catalogFailed,
  onRetryCatalog,
  reservation,
  guestName,
  initialCategory = null,
  onSubmitted,
}: IntakeFlowProps) {
  const { t, tDynamic, locale } = useI18n();
  const reservationId = reservation.reservationId;
  const [stored] = useState(() => readStoredDraft(reservationId));
  const [state, dispatch] = useReducer(
    createIntakeReducer(catalog),
    undefined,
    () => buildInitialIntakeState(catalog, initialCategory, stored?.state ?? null),
  );
  const submission = useIntakeSubmission({
    api,
    reservationId,
    locale,
    catalog,
    initialMeta: initialCategory ? null : (stored?.meta ?? null),
  });
  const reduceMotion = useReducedMotion();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const previousStepRef = useRef<IntakeStep>(state.step);
  const appliedInitialCategoryRef = useRef<boolean>(Boolean(!initialCategory || catalog));
  const [stepAnnouncement, setStepAnnouncement] = useState('');
  const [pendingPhotos, setPendingPhotos] = useState<File[]>([]);

  const photoCopy = getIntakePhotoCopy(locale);
  const uploaderLabels = getPhotoUploaderLabels(locale);
  const currentIdx = stepIndex(state.step);

  // If initialCategory arrived while catalog was still loading, advance once catalog becomes ready.
  useEffect(() => {
    if (!initialCategory || !catalog || appliedInitialCategoryRef.current) return;
    appliedInitialCategoryRef.current = true;
    dispatch({ type: 'select_category', category: initialCategory });
  }, [initialCategory, catalog]);

  // Draft survives a reload of the tab (borrador local; the server draft is saved on confirm).
  useEffect(() => {
    writeStoredDraft(reservationId, { meta: submission.meta(), state });
  }, [reservationId, state, submission]);

  // Move focus to the new step's heading and announce step progress politely for keyboard/SR users.
  useEffect(() => {
    if (previousStepRef.current !== state.step) {
      previousStepRef.current = state.step;
      headingRef.current?.focus();
      setStepAnnouncement(
        t('guest.intake.step_announced', {
          current: stepIndex(state.step) + 1,
          total: INTAKE_STEPS.length,
          title: t(STEP_TITLE_KEYS[state.step]),
        }),
      );
    }
  }, [state.step, t]);

  const confirmSummary = async () => {
    const ok = await submission.saveDraft(state);
    if (ok) dispatch({ type: 'summary_confirmed' });
  };

  const choose = async (channel: Channel) => {
    const response = await submission.submit(state, channel, { photos: pendingPhotos });
    if (response) {
      setPendingPhotos([]);
      onSubmitted(response, channel);
    }
  };

  const chooseWithoutPhotos = async (channel: Channel) => {
    const response = await submission.submit(state, channel, { photos: [] });
    if (response) {
      setPendingPhotos([]);
      onSubmitted(response, channel);
    }
  };

  const handlePhotosChange = (nextFiles: File[]) => {
    setPendingPhotos(nextFiles);
    if (submission.failedAction === SUBMISSION_FAILED_ACTIONS.UPLOAD_PHOTOS) {
      submission.clearError();
    }
  };

  const needsCatalog = CATALOG_STEPS.has(state.step);
  const showUrgent = needsCatalog && !state.urgent;
  const uploadingPhotos = submission.status === SUBMISSION_STATUSES.UPLOADING_PHOTOS;
  const busy =
    submission.status === SUBMISSION_STATUSES.SAVING ||
    uploadingPhotos ||
    submission.status === SUBMISSION_STATUSES.SUBMITTING;

  const photoCountText =
    pendingPhotos.length === 0
      ? photoCopy.passPhotosEmptyHint
      : pendingPhotos.length === 1
        ? photoCopy.passPhotosAttachedSingular
        : interpolateMediaLabel(photoCopy.passPhotosAttachedPlural, {
            count: pendingPhotos.length,
          });

  const photoEvidenceCard = (
    <Card className="flex flex-col gap-3.5 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="inline-flex items-center gap-2 text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-text">
              <Camera aria-hidden="true" className="size-4 shrink-0 text-accent-text" />
              <span>{photoCopy.cardTitle}</span>
            </h2>
            <Badge variant="default" className="text-[11px] font-medium">
              {photoCopy.optionalBadge}
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-text-muted">
            {interpolateMediaLabel(photoCopy.cardSubtitle, { maxFiles: MAX_PHOTOS_PER_TARGET })}
          </p>
        </div>

        {pendingPhotos.length > 0 && (
          <Badge variant="accent" className="shrink-0 font-code text-xs font-semibold tabular-nums">
            {pendingPhotos.length}/{MAX_PHOTOS_PER_TARGET}
          </Badge>
        )}
      </div>

      <PhotoUploader
        files={pendingPhotos}
        onFilesChange={handlePhotosChange}
        maxFiles={MAX_PHOTOS_PER_TARGET}
        disabled={busy}
        isUploading={uploadingPhotos}
        variant={PHOTO_UPLOADER_VARIANTS.DROPZONE}
        labels={uploaderLabels}
      />
    </Card>
  );

  let body: ReactNode = null;
  if (needsCatalog && !catalog) {
    body = catalogFailed ? (
      <StatePanel
        kind="error"
        title={t('guest.portal.catalog_error_title')}
        body={t('guest.portal.catalog_error_body')}
        action={
          <Button variant="secondary" onClick={onRetryCatalog}>
            {t('guest.portal.retry')}
          </Button>
        }
      />
    ) : (
      <StatePanel kind="loading" title={t('app.loading')} />
    );
  } else if (state.step === 'category' && catalog) {
    body = <CategoryStep catalog={catalog} state={state} dispatch={dispatch} />;
  } else if (state.step === 'subcategory' && catalog) {
    body = <SubcategoryStep catalog={catalog} state={state} dispatch={dispatch} />;
  } else if (state.step === 'questions' && catalog) {
    body = (
      <div className="flex flex-col gap-5">
        <QuestionsStep catalog={catalog} state={state} dispatch={dispatch} />
        {photoEvidenceCard}
      </div>
    );
  } else if (state.step === 'check') {
    body = (
      <div className="flex flex-col gap-5">
        <CheckStep
          catalog={catalog}
          state={state}
          dispatch={dispatch}
          saving={submission.status === SUBMISSION_STATUSES.SAVING}
          onConfirm={() => void confirmSummary()}
        />
        {photoEvidenceCard}
      </div>
    );
  } else if (state.step === 'channel') {
    body = (
      <div className="flex flex-col gap-4">
        {pendingPhotos.length > 0 && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-xl border border-accent/30 bg-accent/8 px-4 py-3 text-sm text-text"
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <Camera aria-hidden="true" className="size-4 shrink-0 text-accent-text" />
              <span className="text-[13.5px] leading-snug">
                {uploadingPhotos
                  ? photoCopy.channelPhotosUploading
                  : pendingPhotos.length === 1
                    ? photoCopy.channelPhotosPendingSingular
                    : interpolateMediaLabel(photoCopy.channelPhotosPendingPlural, {
                        count: pendingPhotos.length,
                      })}
              </span>
            </span>
            <Badge variant="accent" className="shrink-0 font-code text-xs font-semibold tabular-nums">
              {pendingPhotos.length}/{MAX_PHOTOS_PER_TARGET}
            </Badge>
          </div>
        )}
        <ChannelStep
          pendingChannel={submission.pendingChannel}
          disabled={busy}
          onChoose={(c) => void choose(c)}
        />
      </div>
    );
  }

  const retryChannel: Channel = submission.failedChannel ?? 'chat';

  return (
    <div className="flex flex-col gap-6 pt-0.5">
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {stepAnnouncement}
      </div>

      {/* Sleek numbered 5-step progress rail (1 Issue -> 2 Detail -> 3 Questions -> 4 Check -> 5 Channel) */}
      <nav aria-label={t('guest.intake.steps_label')} className="border-b border-border/75 pb-4">
        <LayoutGroup id="intake-progress-rail">
          <ol className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {INTAKE_STEPS.map((step, index) => {
              const name = t(STEPPER_KEYS[step]);
              const active = index === currentIdx;
              const done = index < currentIdx;
              const hasNext = index < INTAKE_STEPS.length - 1;
              return (
                <Fragment key={step}>
                  <li
                    aria-current={active ? 'step' : undefined}
                    className={cn(
                      'relative inline-flex min-h-9 items-center gap-2 rounded-full text-[13px] font-medium tracking-[-0.01em]',
                      active ? 'py-1 pr-3.5 pl-1 font-semibold text-text' : 'text-text-muted',
                    )}
                  >
                    {active && (
                      <motion.span
                        aria-hidden="true"
                        layoutId={reduceMotion ? undefined : 'intake-rail-active-pill'}
                        transition={reduceMotion ? TRANSITION_INSTANT : SPRING_SETTLE}
                        className="pointer-events-none absolute inset-0 rounded-full border border-border/90 bg-surface-raised shadow-raised"
                      />
                    )}
                    <span
                      aria-hidden="true"
                      className={cn(
                        'relative inline-flex size-7 items-center justify-center rounded-full border font-code text-xs font-semibold tabular-nums transition-colors duration-[180ms] motion-reduce:transition-none',
                        active
                          ? 'border-accent bg-accent text-on-accent'
                          : done
                            ? 'border-success/35 bg-success-tint text-success'
                            : 'border-border-strong/90 bg-surface-raised text-text-muted',
                      )}
                    >
                      {done ? <CheckIcon className="size-3.5" /> : index + 1}
                    </span>
                    <span className={cn('relative', active ? '' : 'sr-only md:not-sr-only')}>{name}</span>
                  </li>
                  {hasNext && (
                    <li aria-hidden="true" className="hidden items-center text-text-subtle/75 md:inline-flex">
                      <ChevronIcon className="size-3.5" />
                    </li>
                  )}
                </Fragment>
              );
            })}
          </ol>
        </LayoutGroup>
      </nav>

      <div className="flex flex-col gap-2 min-[1100px]:hidden">
        <PassStub reservation={reservation} catalog={catalog} state={state} guestName={guestName} />
        {pendingPhotos.length > 0 && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-border/90 bg-surface-raised px-3.5 py-2 text-xs text-text shadow-2xs">
            <span className="inline-flex min-w-0 items-center gap-2 font-medium">
              <Camera aria-hidden="true" className="size-3.5 shrink-0 text-accent-text" />
              <span className="truncate">{photoCopy.passPhotosLabel}</span>
            </span>
            <Badge variant="accent" className="shrink-0 font-code text-[11px] font-semibold tabular-nums">
              {pendingPhotos.length}/{MAX_PHOTOS_PER_TARGET}
            </Badge>
          </div>
        )}
      </div>

      <div className="grid items-start gap-8 min-[1100px]:grid-cols-[minmax(0,1fr)_380px] min-[1100px]:gap-10">
        <div className="flex min-w-0 flex-col gap-6 @container">
          <motion.div
            key={state.step}
            initial={reduceMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
            className="flex flex-col gap-6 will-change-transform"
          >
            <StepHeading headingRef={headingRef} title={t(STEP_TITLE_KEYS[state.step])} lead={t(STEP_LEAD_KEYS[state.step])} />
            {body}
          </motion.div>

          {submission.status === SUBMISSION_STATUSES.ERROR &&
            submission.failedAction === SUBMISSION_FAILED_ACTIONS.UPLOAD_PHOTOS && (
              <div
                role="alert"
                className="flex flex-col gap-3 rounded-2xl border border-blocked/35 border-l-4 border-l-blocked bg-surface-raised p-4 shadow-raised"
              >
                <div className="flex flex-col gap-1">
                  <p className="text-[15px] font-semibold text-text">{photoCopy.uploadErrorTitle}</p>
                  {submission.errorKey && (
                    <p className="text-sm text-text-muted">{tDynamic(submission.errorKey)}</p>
                  )}
                  <p className="text-sm text-text-muted">{photoCopy.uploadErrorBody}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <Button
                    type="button"
                    variant="primary"
                    disabled={busy}
                    onClick={() => void choose(retryChannel)}
                    className="min-h-11"
                  >
                    {photoCopy.retryUploadCta}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void chooseWithoutPhotos(retryChannel)}
                    className="min-h-11"
                  >
                    {photoCopy.submitWithoutPhotosCta}
                  </Button>
                </div>
              </div>
            )}

          {submission.status === SUBMISSION_STATUSES.ERROR &&
            submission.failedAction !== SUBMISSION_FAILED_ACTIONS.UPLOAD_PHOTOS && (
              <div
                role="alert"
                className="flex flex-col gap-1 rounded-2xl border border-blocked/35 border-l-4 border-l-blocked bg-surface-raised p-4 shadow-raised"
              >
                <p className="text-[15px] font-semibold text-text">
                  {t(
                    submission.failedAction === SUBMISSION_FAILED_ACTIONS.SAVE
                      ? 'guest.intake.save_error'
                      : 'guest.intake.submit_error',
                  )}
                </p>
                {submission.errorKey && <p className="text-sm text-text-muted">{tDynamic(submission.errorKey)}</p>}
              </div>
            )}

          {state.step !== 'category' && (
            <Button
              variant="ghost"
              className="self-start text-accent-text hover:bg-accent/10 hover:text-accent-text"
              disabled={busy}
              onClick={() => {
                if (submission.failedAction === SUBMISSION_FAILED_ACTIONS.UPLOAD_PHOTOS) {
                  submission.clearError();
                }
                dispatch({ type: 'back' });
              }}
            >
              <ArrowLeftIcon className="size-4" />
              {t('guest.intake.back')}
            </Button>
          )}

          {showUrgent && <UrgentPanel onUrgent={() => dispatch({ type: 'urgent' })} />}
        </div>

        <aside className="hidden min-[1100px]:block">
          <div className="sticky top-22 flex flex-col gap-3">
            <DraftPass catalog={catalog} state={state} reservation={reservation} guestName={guestName} />
            <div
              data-draft-pass-photos
              className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface-raised px-4 py-3 shadow-raised"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-flex size-8 shrink-0 items-center justify-center rounded-xl border',
                    pendingPhotos.length > 0
                      ? 'border-accent/35 bg-accent/12 text-accent-text'
                      : 'border-border bg-surface-sunken text-text-muted',
                  )}
                >
                  <Camera className="size-4" />
                </span>
                <div className="flex min-w-0 flex-col">
                  <span className="text-xs font-semibold tracking-[0.02em] text-text">
                    {photoCopy.passPhotosLabel}
                  </span>
                  <span className="truncate text-xs text-text-muted">{photoCountText}</span>
                </div>
              </div>
              <Badge
                variant={pendingPhotos.length > 0 ? 'accent' : 'default'}
                className="shrink-0 font-code text-xs font-semibold tabular-nums"
              >
                {pendingPhotos.length}/{MAX_PHOTOS_PER_TARGET}
              </Badge>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
