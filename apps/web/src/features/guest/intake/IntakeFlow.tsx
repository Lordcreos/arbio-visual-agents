import { Fragment, useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { LayoutGroup, motion, useReducedMotion } from 'motion/react';
import type { Channel, GuestCatalog } from '@arbio/contracts';
import { Button } from '../../../components/ui/Button';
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
import type { GuestReservation } from '../StayBand';
import { ArrowLeftIcon, CheckIcon, ChevronIcon } from './CategoryIcon';
import { DraftPass, PassStub } from './DraftPass';
import {
  createIntakeReducer,
  INITIAL_INTAKE_STATE,
  INTAKE_STEPS,
  stepIndex,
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
import { PhotoAttachStrip } from '../media/PhotoAttachStrip';
import {
  INITIAL_PHOTO_QUEUE_STATE,
  PHOTO_ITEM_STATUS,
  photoQueueReducer,
  uploadQueuedPhotos,
  type QueuedPhoto,
} from '../media/photo-upload-model';
import { readStoredDraft, useIntakeSubmission, writeStoredDraft } from './use-intake-submission';

export interface IntakeFlowProps {
  readonly api: ApiClient;
  readonly catalog: GuestCatalog | null;
  /** Catalog failed to load: show an honest error, keep the urgent path available. */
  readonly catalogFailed: boolean;
  readonly onRetryCatalog: () => void;
  readonly reservation: GuestReservation;
  readonly guestName: string | null;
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
  onSubmitted,
}: IntakeFlowProps) {
  const { t, tDynamic, locale } = useI18n();
  const reservationId = reservation.reservationId;
  const [stored] = useState(() => readStoredDraft(reservationId));
  const [state, dispatch] = useReducer(createIntakeReducer(catalog), stored?.state ?? INITIAL_INTAKE_STATE);
  const [photoQueue, dispatchPhoto] = useReducer(photoQueueReducer, INITIAL_PHOTO_QUEUE_STATE);
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const submission = useIntakeSubmission({ api, reservationId, locale, catalog, initialMeta: stored?.meta ?? null });
  const reduceMotion = useReducedMotion();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const previousStepRef = useRef<IntakeStep>(state.step);
  const [stepAnnouncement, setStepAnnouncement] = useState('');

  const currentIdx = stepIndex(state.step);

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

  const retryPhoto = async (item: QueuedPhoto) => {
    if (uploadingPhotos) return;
    setUploadingPhotos(true);
    try {
      const ok = await submission.saveDraft(state);
      if (!ok) return;
      await uploadQueuedPhotos({
        api,
        targetType: 'intake',
        targetId: submission.meta().intakeId,
        items: [item],
        dispatch: dispatchPhoto,
      });
    } finally {
      setUploadingPhotos(false);
    }
  };

  const confirmSummary = async () => {
    if (uploadingPhotos) return;
    const ok = await submission.saveDraft(state);
    if (!ok) return;

    const hasPendingPhotos = photoQueue.items.some(
      (item) => item.status === PHOTO_ITEM_STATUS.QUEUED || item.status === PHOTO_ITEM_STATUS.ERROR,
    );
    if (hasPendingPhotos) {
      setUploadingPhotos(true);
      try {
        const result = await uploadQueuedPhotos({
          api,
          targetType: 'intake',
          targetId: submission.meta().intakeId,
          items: photoQueue.items,
          dispatch: dispatchPhoto,
        });
        if (!result.allSucceeded) return;
      } finally {
        setUploadingPhotos(false);
      }
    }

    dispatch({ type: 'summary_confirmed' });
  };

  const choose = async (channel: Channel) => {
    const response = await submission.submit(state, channel);
    if (response) onSubmitted(response, channel);
  };

  const needsCatalog = CATALOG_STEPS.has(state.step);
  const showUrgent = needsCatalog && !state.urgent;
  const busy = submission.status === 'saving' || submission.status === 'submitting' || uploadingPhotos;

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
    body = <QuestionsStep catalog={catalog} state={state} dispatch={dispatch} />;
  } else if (state.step === 'check') {
    body = (
      <CheckStep
        catalog={catalog}
        state={state}
        dispatch={dispatch}
        saving={submission.status === 'saving' || uploadingPhotos}
        photoSlot={
          <PhotoAttachStrip
            variant="intake"
            state={photoQueue}
            dispatch={dispatchPhoto}
            disabled={busy}
            onRetryItem={(item) => void retryPhoto(item)}
          />
        }
        onConfirm={() => void confirmSummary()}
      />
    );
  } else if (state.step === 'channel') {
    body = <ChannelStep pendingChannel={submission.pendingChannel} disabled={busy} onChoose={(c) => void choose(c)} />;
  }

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

      <div className="min-[1100px]:hidden">
        <PassStub reservation={reservation} catalog={catalog} state={state} guestName={guestName} />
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

          {submission.status === 'error' && (
            <div
              role="alert"
              className="flex flex-col gap-1 rounded-2xl border border-blocked/35 border-l-4 border-l-blocked bg-surface-raised p-4 shadow-raised"
            >
              <p className="text-[15px] font-semibold text-text">
                {t(submission.failedAction === 'save' ? 'guest.intake.save_error' : 'guest.intake.submit_error')}
              </p>
              {submission.errorKey && <p className="text-sm text-text-muted">{tDynamic(submission.errorKey)}</p>}
            </div>
          )}

          {state.step !== 'category' && (
            <Button
              variant="ghost"
              className="self-start text-accent-text hover:bg-accent/10 hover:text-accent-text"
              disabled={busy}
              onClick={() => dispatch({ type: 'back' })}
            >
              <ArrowLeftIcon className="size-4" />
              {t('guest.intake.back')}
            </Button>
          )}

          {showUrgent && <UrgentPanel onUrgent={() => dispatch({ type: 'urgent' })} />}
        </div>

        <aside className="hidden min-[1100px]:block">
          <div className="sticky top-22">
            <DraftPass
              catalog={catalog}
              state={state}
              reservation={reservation}
              guestName={guestName}
              photoCount={photoQueue.items.length}
            />
          </div>
        </aside>
      </div>
    </div>
  );
}
