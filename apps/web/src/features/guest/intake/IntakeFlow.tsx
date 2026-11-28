import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import type { Channel, GuestCatalog } from '@arbio/contracts';
import { Button } from '../../../components/ui/Button';
import { DURATION_ENTER_S, EASE_OUT, TRANSITION_INSTANT } from '../../../components/ui/motion';
import { StatePanel } from '../../../components/ui/StatePanel';
import { Stepper } from '../../../components/ui/Stepper';
import { useI18n } from '../../../i18n';
import type { ApiClient, SubmitIntakeResponseType } from '../../../lib/api-client';
import type { GuestReservation } from '../StayBand';
import { ArrowLeftIcon } from './CategoryIcon';
import { DraftPass, PassStub } from './DraftPass';
import { createIntakeReducer, INITIAL_INTAKE_STATE, INTAKE_STEPS, stepIndex, type IntakeStep } from './intake-model';
import { CategoryStep, ChannelStep, CheckStep, QuestionsStep, StepHeading, SubcategoryStep, UrgentPanel } from './IntakeSteps';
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
  const submission = useIntakeSubmission({ api, reservationId, locale, catalog, initialMeta: stored?.meta ?? null });
  const reduceMotion = useReducedMotion();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const previousStepRef = useRef<IntakeStep>(state.step);
  const directionRef = useRef<1 | -1>(1);
  const [stepAnnouncement, setStepAnnouncement] = useState('');

  const currentIdx = stepIndex(state.step);
  const prevIdx = stepIndex(previousStepRef.current);
  if (previousStepRef.current !== state.step) {
    directionRef.current = currentIdx >= prevIdx ? 1 : -1;
  }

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
    const response = await submission.submit(state, channel);
    if (response) onSubmitted(response, channel);
  };

  const needsCatalog = CATALOG_STEPS.has(state.step);
  const showUrgent = needsCatalog && !state.urgent;
  const busy = submission.status === 'saving' || submission.status === 'submitting';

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
        saving={submission.status === 'saving'}
        onConfirm={() => void confirmSummary()}
      />
    );
  } else if (state.step === 'channel') {
    body = <ChannelStep pendingChannel={submission.pendingChannel} disabled={busy} onChoose={(c) => void choose(c)} />;
  }

  return (
    <div className="flex flex-col gap-6 pt-5">
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {stepAnnouncement}
      </div>

      <div className="border-b border-border pb-4">
        <Stepper
          label={t('guest.intake.steps_label')}
          steps={INTAKE_STEPS.map((step) => t(STEPPER_KEYS[step]))}
          current={currentIdx}
        />
      </div>

      <div className="min-[1100px]:hidden">
        <PassStub reservation={reservation} catalog={catalog} state={state} guestName={guestName} />
      </div>

      <div className="grid items-start gap-7 min-[1100px]:grid-cols-[minmax(0,1fr)_400px] min-[1100px]:gap-9">
        <div className="flex min-w-0 flex-col gap-6 @container">
          <motion.div
            key={state.step}
            initial={reduceMotion ? false : { opacity: 0, x: directionRef.current * 14 }}
            animate={{ opacity: 1, x: 0 }}
            transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
            className="flex flex-col gap-6 will-change-transform"
          >
            <StepHeading headingRef={headingRef} title={t(STEP_TITLE_KEYS[state.step])} lead={t(STEP_LEAD_KEYS[state.step])} />
            {body}
          </motion.div>

          {submission.status === 'error' && (
            <div role="alert" className="flex flex-col gap-1 rounded-md border border-border border-l-4 border-l-blocked bg-surface-raised p-4 shadow-raised">
              <p className="font-bold text-text">
                {t(submission.failedAction === 'save' ? 'guest.intake.save_error' : 'guest.intake.submit_error')}
              </p>
              {submission.errorKey && <p className="text-sm text-text-muted">{tDynamic(submission.errorKey)}</p>}
            </div>
          )}

          {state.step !== 'category' && (
            <Button variant="ghost" className="self-start" disabled={busy} onClick={() => dispatch({ type: 'back' })}>
              <ArrowLeftIcon className="size-4" />
              {t('guest.intake.back')}
            </Button>
          )}

          {showUrgent && <UrgentPanel onUrgent={() => dispatch({ type: 'urgent' })} />}
        </div>

        <aside className="hidden min-[1100px]:block">
          <div className="sticky top-6">
            <DraftPass catalog={catalog} state={state} reservation={reservation} guestName={guestName} />
          </div>
        </aside>
      </div>
    </div>
  );
}
