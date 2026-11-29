import { Fragment, useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { Camera } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { Channel, GuestCatalog, IntakeCategory, UiLocale } from '@arbio/contracts';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/Button';
import {
  DURATION_ENTER_S,
  EASE_OUT,
  TRANSITION_ENTER,
  TRANSITION_EXIT,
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
import { labelFor } from '../guest-labels';
import { formatStay, type GuestReservation } from '../StayBand';
import {
  AlertIcon,
  ArrowLeftIcon,
  CheckIcon,
  ChevronIcon,
  GiftIcon,
  TicketIcon,
  WrenchIcon,
} from './CategoryIcon';
import {
  createIntakeReducer,
  findCategory,
  findSubcategory,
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
  formatAnswer,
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

const INTAKE_DROPZONE_OVERRIDES_BY_LOCALE: Readonly<Record<UiLocale, Partial<PhotoUploaderLabels>>> = {
  en: {
    dropzoneTitle: 'Attach up to 5 photos',
    dropzoneHint: 'JPG, PNG, WebP · max {{maxSizeMb}} MB',
    chooseButton: 'Browse files',
    addMoreButton: 'Browse files',
    countSummary: '{{count}} / {{maxFiles}} attached',
    limitReached: '{{count}} / {{maxFiles}} attached',
  },
  es: {
    dropzoneTitle: 'Adjunta hasta 5 fotos',
    dropzoneHint: 'JPG, PNG, WebP · máx. {{maxSizeMb}} MB',
    chooseButton: 'Explorar archivos',
    addMoreButton: 'Explorar archivos',
    countSummary: '{{count}} / {{maxFiles}} adjuntas',
    limitReached: '{{count}} / {{maxFiles}} adjuntas',
  },
  de: {
    dropzoneTitle: 'Bis zu 5 Fotos anhängen',
    dropzoneHint: 'JPG, PNG, WebP · max. {{maxSizeMb}} MB',
    chooseButton: 'Dateien wählen',
    addMoreButton: 'Dateien wählen',
    countSummary: '{{count}} / {{maxFiles}} angehängt',
    limitReached: '{{count}} / {{maxFiles}} angehängt',
  },
};

function getIntakeDropzoneLabels(locale: UiLocale): PhotoUploaderLabels {
  return {
    ...getPhotoUploaderLabels(locale),
    ...(INTAKE_DROPZONE_OVERRIDES_BY_LOCALE[locale] ?? INTAKE_DROPZONE_OVERRIDES_BY_LOCALE.en),
  };
}

interface IntakeModalCopy {
  readonly stepEyebrow: string;
  readonly draftTag: string;
  readonly notStarted: string;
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

const INTAKE_MODAL_COPY: Readonly<Record<UiLocale, IntakeModalCopy>> = {
  en: {
    stepEyebrow: 'Step {{current}} of {{total}} · {{step}}',
    draftTag: 'DRAFT',
    notStarted: 'Not started',
    passPhotosLabel: 'Photo evidence',
    passPhotosEmptyHint: 'No photos attached yet',
    passPhotosAttachedSingular: '1 photo attached · uploads on open',
    passPhotosAttachedPlural: '{{count}} photos attached · upload on open',
    channelPhotosPendingSingular: '1 photo attached — it will upload automatically when you open your case.',
    channelPhotosPendingPlural: '{{count}} photos attached — they will upload automatically when you open your case.',
    channelPhotosUploading: 'Uploading your photos before opening your case…',
    uploadErrorTitle: "We couldn't upload your photos",
    uploadErrorBody: 'Your answers are saved. Retry the photo upload or submit your case without photos.',
    retryUploadCta: 'Retry photo upload',
    submitWithoutPhotosCta: 'Submit without photos',
  },
  es: {
    stepEyebrow: 'Paso {{current}} de {{total}} · {{step}}',
    draftTag: 'BORRADOR',
    notStarted: 'Sin iniciar',
    passPhotosLabel: 'Fotos adjuntas',
    passPhotosEmptyHint: 'Sin fotos adjuntas todavía',
    passPhotosAttachedSingular: '1 foto adjunta · se subirá al abrir',
    passPhotosAttachedPlural: '{{count}} fotos adjuntas · se subirán al abrir',
    channelPhotosPendingSingular: '1 foto adjunta: se subirá automáticamente al abrir tu caso.',
    channelPhotosPendingPlural: '{{count}} fotos adjuntas: se subirán automáticamente al abrir tu caso.',
    channelPhotosUploading: 'Subiendo tus fotos antes de abrir tu caso…',
    uploadErrorTitle: 'No pudimos subir tus fotos',
    uploadErrorBody: 'Tus respuestas están guardadas. Reintenta la subida o abre tu caso sin fotos.',
    retryUploadCta: 'Reintentar subida de fotos',
    submitWithoutPhotosCta: 'Enviar sin fotos',
  },
  de: {
    stepEyebrow: 'Schritt {{current}} von {{total}} · {{step}}',
    draftTag: 'ENTWURF',
    notStarted: 'Nicht gestartet',
    passPhotosLabel: 'Fotonachweise',
    passPhotosEmptyHint: 'Noch keine Fotos angehängt',
    passPhotosAttachedSingular: '1 Foto angehängt · Upload beim Öffnen',
    passPhotosAttachedPlural: '{{count}} Fotos angehängt · Upload beim Öffnen',
    channelPhotosPendingSingular: '1 Foto angehängt — es wird automatisch beim Öffnen des Falls hochgeladen.',
    channelPhotosPendingPlural: '{{count}} Fotos angehängt — sie werden automatisch beim Öffnen des Falls hochgeladen.',
    channelPhotosUploading: 'Fotos werden vor dem Öffnen Ihres Falls hochgeladen…',
    uploadErrorTitle: 'Ihre Fotos konnten nicht hochgeladen werden',
    uploadErrorBody: 'Ihre Angaben sind gespeichert. Versuchen Sie den Upload erneut oder senden Sie den Fall ohne Fotos.',
    retryUploadCta: 'Foto-Upload wiederholen',
    submitWithoutPhotosCta: 'Ohne Fotos senden',
  },
};

function getIntakeModalCopy(locale: UiLocale): IntakeModalCopy {
  return INTAKE_MODAL_COPY[locale] ?? INTAKE_MODAL_COPY.en;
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

/**
 * Stitch 3 right-side Case Pass panel inside the Help & Concierge modal:
 * DRAFT mono tag, Guest / Stay / Apartment rows, amber provenance badge
 * ("YOUR STATEMENT · NOT YET VERIFIED"), separate Repair / Compensation status rows,
 * and attached photo counter.
 */
function ModalCasePass({
  catalog,
  state,
  reservation,
  guestName,
  pendingPhotosCount,
  includePhotosTestAttr = false,
}: {
  readonly catalog: GuestCatalog | null;
  readonly state: IntakeState;
  readonly reservation: GuestReservation;
  readonly guestName: string | null;
  readonly pendingPhotosCount: number;
  readonly includePhotosTestAttr?: boolean;
}) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const copy = getIntakeModalCopy(locale);

  const category = findCategory(catalog, state.category);
  const sub = findSubcategory(catalog, state.category, state.subcategory);
  const answered = (sub?.questions ?? []).filter((question) => state.answers[question.id] !== undefined);
  const stayFormatted = formatStay(reservation, locale, t);
  const categoryTitle = category ? labelFor(i18n, category.labelKey) : null;
  const subTitle = sub ? labelFor(i18n, sub.labelKey) : null;
  const combinedIssue =
    categoryTitle && subTitle
      ? `${categoryTitle} · ${subTitle}`
      : (categoryTitle ?? null);

  const photoCountText =
    pendingPhotosCount === 0
      ? copy.passPhotosEmptyHint
      : pendingPhotosCount === 1
        ? copy.passPhotosAttachedSingular
        : interpolateMediaLabel(copy.passPhotosAttachedPlural, {
            count: pendingPhotosCount,
          });

  return (
    <article
      aria-label={t('guest.pass.label')}
      className="flex flex-col gap-4 rounded-xl border border-border bg-surface/75 p-5 text-text"
    >
      {/* Header: Case pass + DRAFT mono tag */}
      <header className="flex items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <TicketIcon className="size-4.5 shrink-0 text-accent-text" />
          <h2 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-text">
            {t('guest.pass.title')}
          </h2>
        </div>
        <span className="shrink-0 rounded-md border border-border bg-surface-raised px-2 py-0.5 font-code text-[11px] font-semibold tracking-[0.05em] text-text-muted uppercase">
          {copy.draftTag}
        </span>
      </header>

      {/* Guest / Stay / Apartment rows */}
      <dl className="flex flex-col gap-2.5 text-[13px]">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-text-muted">{t('guest.pass.guest')}</dt>
          <dd className="min-w-0 truncate text-right font-medium text-text">
            {guestName ?? <span className="text-text-subtle">—</span>}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-text-muted">{t('guest.pass.stay')}</dt>
          <dd className="shrink-0 text-right font-code text-[12px] font-medium text-text tabular-nums">
            {stayFormatted}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-text-muted">{t('guest.pass.apartment')}</dt>
          <dd className="min-w-0 truncate text-right font-medium text-text">
            {reservation.city ? `${reservation.unitName} · ${reservation.city}` : reservation.unitName}
          </dd>
        </div>
      </dl>

      {/* Issue + Amber Provenance Badge */}
      <div className="flex flex-col gap-2.5 border-t border-border pt-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12.5px] text-text-muted">{t('guest.pass.issue')}</span>
          {state.urgent && (
            <Badge variant="changed" className="gap-1 px-2 py-0.5 text-[11px] font-semibold">
              <AlertIcon className="size-3" />
              <span>{t('guest.intake.summary.urgent')}</span>
            </Badge>
          )}
        </div>

        <p className="text-[14.5px] leading-snug font-semibold tracking-[-0.01em] break-words text-text">
          {combinedIssue ?? <span className="font-normal text-text-subtle">—</span>}
        </p>

        {answered.length > 0 && (
          <dl className="flex flex-col gap-1.5 rounded-lg border border-border/80 bg-surface-raised/80 px-3 py-2.5 text-xs">
            {answered.map((question) => (
              <div key={question.id} className="flex items-baseline justify-between gap-2">
                <dt className="truncate text-text-muted">{labelFor(i18n, question.labelKey) ?? question.id}</dt>
                <dd className="shrink-0 font-medium text-text">
                  {formatAnswer(i18n, question, state.answers[question.id]) ?? '—'}
                </dd>
              </div>
            ))}
          </dl>
        )}

        {/* Honest Provenance: Amber Guest Statement Unverified Badge */}
        <div
          data-provenance="guest-statement-unverified"
          className="inline-flex items-center gap-2 self-start rounded-md border border-changed/40 bg-changed-tint px-2.5 py-1"
        >
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-changed" />
          <span className="font-code text-[11px] font-semibold tracking-[0.04em] text-changed-text uppercase">
            {t('guest.pass.statement_stamp')}
          </span>
        </div>
      </div>

      {/* Two Separate Tracks: Repair & Compensation */}
      <div className="flex flex-col gap-2 border-t border-border pt-3.5">
        <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-raised px-3 py-2 text-[13px]">
          <span className="inline-flex items-center gap-2 text-text-muted">
            <WrenchIcon className="size-3.5 shrink-0 text-accent-text" />
            <span>{t('guest.track.repair')}</span>
          </span>
          <span className="font-code text-[12px] text-text-muted">{copy.notStarted}</span>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-raised px-3 py-2 text-[13px]">
          <span className="inline-flex items-center gap-2 text-text-muted">
            <GiftIcon className="size-3.5 shrink-0 text-agent-compensation-text" />
            <span>{t('guest.track.compensation')}</span>
          </span>
          <span className="font-code text-[12px] text-text-muted">{copy.notStarted}</span>
        </div>

        <p className="pt-0.5 text-[11.5px] leading-relaxed text-text-subtle">{t('guest.track.repair_note')}</p>
      </div>

      {/* Attached Photos Summary */}
      <div
        data-draft-pass-photos={includePhotosTestAttr ? '' : undefined}
        className="flex items-center justify-between gap-3 border-t border-border pt-3.5"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className={cn(
              'inline-flex size-7 shrink-0 items-center justify-center rounded-lg border',
              pendingPhotosCount > 0
                ? 'border-accent/35 bg-accent/12 text-accent-text'
                : 'border-border bg-surface-raised text-text-muted',
            )}
          >
            <Camera className="size-3.5" />
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="text-xs font-semibold text-text">{copy.passPhotosLabel}</span>
            <span className="truncate text-[11.5px] text-text-muted">{photoCountText}</span>
          </div>
        </div>
        <Badge
          variant={pendingPhotosCount > 0 ? 'accent' : 'default'}
          className="shrink-0 font-code text-[11.5px] font-semibold tabular-nums"
        >
          {pendingPhotosCount}/{MAX_PHOTOS_PER_TARGET}
        </Badge>
      </div>

      {/* Reference pending note */}
      <p className="border-t border-border/75 pt-3 font-code text-[11px] leading-relaxed text-text-subtle">
        {t('guest.pass.reference_pending')}
      </p>
    </article>
  );
}

/**
 * Compact 1-line Case Pass summary shown on mobile/tablet (< lg) inside the modal,
 * expanding smoothly on tap to inspect the full Case Pass.
 */
function MobileCasePassStub({
  catalog,
  state,
  reservation,
  guestName,
  pendingPhotosCount,
}: {
  readonly catalog: GuestCatalog | null;
  readonly state: IntakeState;
  readonly reservation: GuestReservation;
  readonly guestName: string | null;
  readonly pendingPhotosCount: number;
}) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const reduceMotion = useReducedMotion();
  const [expanded, setExpanded] = useState(false);

  const category = findCategory(catalog, state.category);
  const sub = findSubcategory(catalog, state.category, state.subcategory);
  const summarySubject =
    (sub ? labelFor(i18n, sub.labelKey) : null) ??
    (category ? labelFor(i18n, category.labelKey) : null) ??
    reservation.unitName;
  const stayFormatted = formatStay(reservation, locale, t);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface/75 px-3.5 py-2 text-text">
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-changed" />
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-[13px] leading-snug text-text">
              <span className="text-text-muted">{t('guest.pass.title')}: </span>
              <strong className="font-semibold">{summarySubject}</strong>
            </span>
            <span className="font-code text-[11.5px] text-text-muted tabular-nums">
              {stayFormatted}
              {pendingPhotosCount > 0 ? ` · ${pendingPhotosCount}/${MAX_PHOTOS_PER_TARGET}` : ''}
            </span>
          </div>
        </div>

        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="mobile-draft-pass"
          aria-label={t(expanded ? 'guest.pass.details_hide' : 'guest.pass.details_show')}
          onClick={() => setExpanded((open) => !open)}
          className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-lg border border-border bg-surface-raised px-2.5 py-1.5 text-xs font-semibold text-accent-text transition-colors duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken motion-reduce:transition-none"
        >
          <span className="hidden min-[400px]:inline">{t('guest.pass.title')}</span>
          <ChevronIcon
            className={cn(
              'size-4 text-accent-text transition-transform duration-150 ease-standard motion-reduce:transition-none',
              expanded ? '-rotate-90' : 'rotate-90',
            )}
          />
        </button>
      </div>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            id="mobile-draft-pass"
            key="mobile-draft-pass"
            initial={reduceMotion ? false : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={
              reduceMotion
                ? { opacity: 0, transition: TRANSITION_INSTANT }
                : { opacity: 0, y: -6, transition: TRANSITION_EXIT }
            }
            transition={reduceMotion ? TRANSITION_INSTANT : TRANSITION_ENTER}
          >
            <ModalCasePass
              catalog={catalog}
              state={state}
              reservation={reservation}
              guestName={guestName}
              pendingPhotosCount={pendingPhotosCount}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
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

  const modalCopy = getIntakeModalCopy(locale);
  const dropzoneLabels = getIntakeDropzoneLabels(locale);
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

  const stepEyebrow = interpolateMediaLabel(modalCopy.stepEyebrow, {
    current: currentIdx + 1,
    total: INTAKE_STEPS.length,
    step: t(STEPPER_KEYS[state.step]),
  });

  const photoDropzone = (
    <PhotoUploader
      files={pendingPhotos}
      onFilesChange={handlePhotosChange}
      maxFiles={MAX_PHOTOS_PER_TARGET}
      disabled={busy}
      isUploading={uploadingPhotos}
      variant={PHOTO_UPLOADER_VARIANTS.DROPZONE}
      labels={dropzoneLabels}
    />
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
    body = (
      <div className="flex flex-col gap-4">
        <SubcategoryStep catalog={catalog} state={state} dispatch={dispatch} />
        {photoDropzone}
      </div>
    );
  } else if (state.step === 'questions' && catalog) {
    body = (
      <div className="flex flex-col gap-4">
        <QuestionsStep catalog={catalog} state={state} dispatch={dispatch} />
        {photoDropzone}
      </div>
    );
  } else if (state.step === 'check') {
    body = (
      <div className="flex flex-col gap-4">
        <CheckStep
          catalog={catalog}
          state={state}
          dispatch={dispatch}
          saving={submission.status === SUBMISSION_STATUSES.SAVING}
          onConfirm={() => void confirmSummary()}
        />
        {photoDropzone}
      </div>
    );
  } else if (state.step === 'channel') {
    body = (
      <div className="flex flex-col gap-4">
        {pendingPhotos.length > 0 && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-xl border border-accent/30 bg-accent/10 px-4 py-3 text-sm text-text"
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <Camera aria-hidden="true" className="size-4 shrink-0 text-accent-text" />
              <span className="text-[13.5px] leading-snug">
                {uploadingPhotos
                  ? modalCopy.channelPhotosUploading
                  : pendingPhotos.length === 1
                    ? modalCopy.channelPhotosPendingSingular
                    : interpolateMediaLabel(modalCopy.channelPhotosPendingPlural, {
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
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {stepAnnouncement}
      </div>

      {/* Mobile / Tablet (< lg) 1-line Case Pass summary */}
      <div className="lg:hidden">
        <MobileCasePassStub
          reservation={reservation}
          catalog={catalog}
          state={state}
          guestName={guestName}
          pendingPhotosCount={pendingPhotos.length}
        />
      </div>

      {/* Left Column: 5-step progress rail + active step + optional photos + actions */}
      <div className="flex min-w-0 flex-col gap-5 lg:col-span-7">
        {/* Stitch 5-Step Progress Indicator (1 Issue ✓ — 2 Detail — 3 Questions — 4 Check — 5 Channel) */}
        <nav aria-label={t('guest.intake.steps_label')} className="w-full overflow-x-auto pb-1">
          <ol className="flex min-w-0 items-center justify-between gap-1 sm:gap-2">
            {INTAKE_STEPS.map((step, index) => {
              const name = t(STEPPER_KEYS[step]);
              const active = index === currentIdx;
              const done = index < currentIdx;
              const hasNext = index < INTAKE_STEPS.length - 1;

              return (
                <Fragment key={step}>
                  <li
                    aria-current={active ? 'step' : undefined}
                    className="flex shrink-0 items-center gap-1.5"
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'inline-flex size-6 shrink-0 items-center justify-center rounded-full border font-code text-[11.5px] font-semibold tabular-nums transition-colors duration-150 motion-reduce:transition-none',
                        done
                          ? 'border-success/35 bg-success-tint text-success'
                          : active
                            ? 'border-accent bg-accent text-on-accent'
                            : 'border-border-strong bg-surface/75 text-text-muted',
                      )}
                    >
                      {done ? <CheckIcon className="size-3.5" /> : index + 1}
                    </span>
                    <span
                      className={cn(
                        'text-[11.5px] leading-none font-semibold tracking-[0.01em] whitespace-nowrap',
                        done
                          ? 'hidden text-success sm:inline'
                          : active
                            ? 'text-text'
                            : 'hidden text-text-muted sm:inline',
                      )}
                    >
                      {index + 1} {name}
                    </span>
                  </li>

                  {hasNext && (
                    <li
                      aria-hidden="true"
                      className={cn(
                        'h-px min-w-2 flex-1 transition-colors duration-150 motion-reduce:transition-none',
                        done ? 'bg-success/45' : 'bg-border-strong/70',
                      )}
                    />
                  )}
                </Fragment>
              );
            })}
          </ol>
        </nav>

        <motion.div
          key={state.step}
          initial={reduceMotion ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
          className="flex flex-col gap-4 will-change-transform"
        >
          <StepHeading
            headingRef={headingRef}
            eyebrow={stepEyebrow}
            title={t(STEP_TITLE_KEYS[state.step])}
            lead={t(STEP_LEAD_KEYS[state.step])}
          />
          {body}
        </motion.div>

        {submission.status === SUBMISSION_STATUSES.ERROR &&
          submission.failedAction === SUBMISSION_FAILED_ACTIONS.UPLOAD_PHOTOS && (
            <div
              role="alert"
              className="flex flex-col gap-3 rounded-xl border border-blocked/35 border-l-4 border-l-blocked bg-surface/75 p-4"
            >
              <div className="flex flex-col gap-1">
                <p className="text-[14.5px] font-semibold text-text">{modalCopy.uploadErrorTitle}</p>
                {submission.errorKey && (
                  <p className="text-sm text-text-muted">{tDynamic(submission.errorKey)}</p>
                )}
                <p className="text-sm text-text-muted">{modalCopy.uploadErrorBody}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <Button
                  type="button"
                  variant="primary"
                  disabled={busy}
                  onClick={() => void choose(retryChannel)}
                  className="min-h-11"
                >
                  {modalCopy.retryUploadCta}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void chooseWithoutPhotos(retryChannel)}
                  className="min-h-11"
                >
                  {modalCopy.submitWithoutPhotosCta}
                </Button>
              </div>
            </div>
          )}

        {submission.status === SUBMISSION_STATUSES.ERROR &&
          submission.failedAction !== SUBMISSION_FAILED_ACTIONS.UPLOAD_PHOTOS && (
            <div
              role="alert"
              className="flex flex-col gap-1 rounded-xl border border-blocked/35 border-l-4 border-l-blocked bg-surface/75 p-4"
            >
              <p className="text-[14.5px] font-semibold text-text">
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
          <div className="flex items-center justify-between border-t border-border pt-3">
            <Button
              variant="ghost"
              className="min-h-11 text-text-muted hover:bg-surface-sunken hover:text-text"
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
          </div>
        )}

        {showUrgent && <UrgentPanel onUrgent={() => dispatch({ type: 'urgent' })} />}
      </div>

      {/* Right Column: Compact Case Pass Summary Card (Desktop >= lg) */}
      <aside className="hidden lg:sticky lg:top-0 lg:col-span-5 lg:block">
        <ModalCasePass
          catalog={catalog}
          state={state}
          reservation={reservation}
          guestName={guestName}
          pendingPhotosCount={pendingPhotos.length}
          includePhotosTestAttr
        />
      </aside>
    </div>
  );
}
