import { Check, CheckCircle2, Clock, Loader2, MessageSquare, UserCheck } from 'lucide-react';
import type { PublicCase, PublicCaseStatus } from '@arbio/contracts';
import { useI18n, type TranslationKey } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { isDelayed } from './status-model';

export const PROGRESS_STAGE = {
  RECEIVED: 'received',
  TRIAGING: 'triaging',
  IN_PROGRESS: 'in_progress',
  RESOLVED: 'resolved',
} as const;

export type ProgressStageId = (typeof PROGRESS_STAGE)[keyof typeof PROGRESS_STAGE];

export const PROGRESS_STAGE_STATE = {
  DONE: 'done',
  ACTIVE: 'active',
  UPCOMING: 'upcoming',
} as const;

export type ProgressStageState = (typeof PROGRESS_STAGE_STATE)[keyof typeof PROGRESS_STAGE_STATE];

export const ACTIVITY_TONE = {
  ACTIVE: 'active',
  SUCCESS: 'success',
  WAITING_GUEST: 'waiting_guest',
  HUMAN: 'human',
  BLOCKED: 'blocked',
  NEUTRAL: 'neutral',
} as const;

export type ActivityTone = (typeof ACTIVITY_TONE)[keyof typeof ACTIVITY_TONE];

export interface ProgressStageItem {
  readonly id: ProgressStageId;
  readonly labelKey: TranslationKey;
  readonly state: ProgressStageState;
}

export interface LiveProgressModel {
  readonly activeStage: ProgressStageId;
  readonly stages: readonly ProgressStageItem[];
  readonly activityKey: TranslationKey;
  readonly activityTone: ActivityTone;
  readonly showSpinner: boolean;
  readonly isResolved: boolean;
}

const STAGE_ORDER: readonly { readonly id: ProgressStageId; readonly labelKey: TranslationKey }[] = [
  { id: PROGRESS_STAGE.RECEIVED, labelKey: 'guest.progress.stage.received' },
  { id: PROGRESS_STAGE.TRIAGING, labelKey: 'guest.progress.stage.triaging' },
  { id: PROGRESS_STAGE.IN_PROGRESS, labelKey: 'guest.progress.stage.in_progress' },
  { id: PROGRESS_STAGE.RESOLVED, labelKey: 'guest.progress.stage.resolved' },
];

const IN_PROGRESS_STATUSES = new Set<PublicCaseStatus>([
  'being_handled',
  'service_requested',
  'service_confirmed',
  'awaiting_staff_review',
  'escalated_to_team',
  'human_agent',
  'waiting_on_you',
  'verifying',
  'reopened',
]);

const SPINNER_STAGE_3_STATUSES = new Set<PublicCaseStatus>([
  'being_handled',
  'service_requested',
  'awaiting_staff_review',
  'escalated_to_team',
  'verifying',
  'reopened',
]);

const ACTIVITY_KEY_BY_STATUS: Readonly<Record<PublicCaseStatus, TranslationKey>> = {
  received: 'guest.progress.activity.received',
  triaging: 'guest.progress.activity.triaging',
  being_handled: 'guest.progress.activity.being_handled',
  service_requested: 'guest.progress.activity.service_requested',
  service_confirmed: 'guest.progress.activity.service_confirmed',
  awaiting_staff_review: 'guest.progress.activity.awaiting_staff_review',
  escalated_to_team: 'guest.progress.activity.escalated_to_team',
  human_agent: 'guest.progress.activity.human_agent',
  waiting_on_you: 'guest.progress.activity.waiting_on_you',
  verifying: 'guest.progress.activity.verifying',
  reopened: 'guest.progress.activity.reopened',
  resolved: 'guest.progress.activity.resolved',
};

/**
 * Pure 4-stage live progress derivation from persisted `PublicCase` fields only (PRD §11).
 * Never invents percentages, ETAs, or synthetic completion states.
 */
export function deriveLiveProgress(publicCase: PublicCase): LiveProgressModel {
  const { status, triage, humanInControl } = publicCase;

  if (status === 'resolved') {
    return {
      activeStage: PROGRESS_STAGE.RESOLVED,
      stages: STAGE_ORDER.map((stage) => ({
        ...stage,
        state: PROGRESS_STAGE_STATE.DONE,
      })),
      activityKey: ACTIVITY_KEY_BY_STATUS.resolved,
      activityTone: ACTIVITY_TONE.SUCCESS,
      showSpinner: false,
      isResolved: true,
    };
  }

  let activeIndex: number;
  if (IN_PROGRESS_STATUSES.has(status)) {
    activeIndex = 2;
  } else if (status === 'triaging' || triage.state === 'pending') {
    activeIndex = 1;
  } else {
    activeIndex = 0;
  }

  const activeStage = STAGE_ORDER[activeIndex]?.id ?? PROGRESS_STAGE.RECEIVED;
  const stages: ProgressStageItem[] = STAGE_ORDER.map((stage, index) => ({
    ...stage,
    state:
      index < activeIndex
        ? PROGRESS_STAGE_STATE.DONE
        : index === activeIndex
          ? PROGRESS_STAGE_STATE.ACTIVE
          : PROGRESS_STAGE_STATE.UPCOMING,
  }));

  const showSpinner =
    activeStage === PROGRESS_STAGE.TRIAGING ||
    (activeStage === PROGRESS_STAGE.IN_PROGRESS && SPINNER_STAGE_3_STATUSES.has(status));

  const activityKey =
    activeStage === PROGRESS_STAGE.TRIAGING && status === 'received'
      ? ACTIVITY_KEY_BY_STATUS.triaging
      : ACTIVITY_KEY_BY_STATUS[status];

  let activityTone: ActivityTone = ACTIVITY_TONE.ACTIVE;
  if (isDelayed(publicCase)) {
    activityTone = ACTIVITY_TONE.BLOCKED;
  } else if (humanInControl || status === 'human_agent') {
    activityTone = ACTIVITY_TONE.HUMAN;
  } else if (status === 'service_confirmed') {
    activityTone = ACTIVITY_TONE.SUCCESS;
  } else if (status === 'waiting_on_you') {
    activityTone = ACTIVITY_TONE.WAITING_GUEST;
  } else if (!showSpinner) {
    activityTone = ACTIVITY_TONE.NEUTRAL;
  }

  return {
    activeStage,
    stages,
    activityKey,
    activityTone,
    showSpinner,
    isResolved: false,
  };
}

const PILL_TONE_CLASS: Readonly<Record<ActivityTone, string>> = {
  active: 'border-accent/25 bg-accent/10 text-accent-text',
  success: 'border-success/30 bg-success-tint text-success',
  waiting_guest: 'border-changed/35 bg-changed-tint text-changed-text',
  human: 'border-human/20 bg-human text-on-human',
  blocked: 'border-blocked bg-blocked text-on-blocked',
  neutral: 'border-border/80 bg-surface-raised text-text-muted',
};

const STATE_LABEL_KEY: Readonly<Record<ProgressStageState, TranslationKey>> = {
  done: 'guest.progress.state.done',
  active: 'guest.progress.state.active',
  upcoming: 'guest.progress.state.upcoming',
};

export interface LiveProgressRailProps {
  readonly publicCase: PublicCase;
  readonly className?: string;
}

/**
 * 4-stage visual progress guide derived strictly from persisted `PublicCase` state.
 * Renders an honest live activity pill with an animated spinner during active triage/resolution.
 */
export function LiveProgressRail({ publicCase, className }: LiveProgressRailProps) {
  const { t } = useI18n();
  const model = deriveLiveProgress(publicCase);

  const renderPillIcon = () => {
    if (model.showSpinner) {
      return (
        <Loader2
          data-progress-spinner
          className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
      );
    }
    if (model.isResolved || publicCase.status === 'service_confirmed') {
      return <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />;
    }
    if (publicCase.status === 'waiting_on_you') {
      return <MessageSquare className="size-3.5 shrink-0" aria-hidden="true" />;
    }
    if (publicCase.humanInControl || publicCase.status === 'human_agent') {
      return <UserCheck className="size-3.5 shrink-0" aria-hidden="true" />;
    }
    return <Clock className="size-3.5 shrink-0" aria-hidden="true" />;
  };

  return (
    <div
      role="region"
      aria-label={t('guest.progress.aria_label')}
      data-live-progress-rail
      data-progress-stage={model.activeStage}
      className={cn(
        'mt-3 rounded-xl border border-border/80 bg-surface-sunken/45 px-3 py-2.5',
        className,
      )}
    >
      <ol className="grid grid-cols-4 items-start">
        {model.stages.map((stage, index) => {
          const isFirst = index === 0;
          const isLast = index === model.stages.length - 1;
          const prevDone = index > 0 && model.stages[index - 1]?.state === PROGRESS_STAGE_STATE.DONE;
          const isDone = stage.state === PROGRESS_STAGE_STATE.DONE;
          const isActive = stage.state === PROGRESS_STAGE_STATE.ACTIVE;

          return (
            <li
              key={stage.id}
              data-progress-step={stage.id}
              data-progress-state={stage.state}
              aria-current={isActive ? 'step' : undefined}
              className="relative flex flex-col items-center text-center"
            >
              <div className="flex w-full items-center">
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-0.5 flex-1 rounded-full transition-colors duration-150 motion-reduce:transition-none',
                    isFirst ? 'invisible' : prevDone ? 'bg-success' : 'bg-border-strong/70',
                  )}
                />
                <span
                  aria-hidden="true"
                  className={cn(
                    'relative z-10 inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold transition-colors duration-150 motion-reduce:transition-none',
                    isDone && 'bg-success text-on-accent',
                    isActive &&
                      (publicCase.humanInControl
                        ? 'bg-human text-on-human ring-4 ring-human/15'
                        : 'bg-accent text-on-accent ring-4 ring-accent/20'),
                    stage.state === PROGRESS_STAGE_STATE.UPCOMING &&
                      'border-2 border-border-strong bg-surface-raised text-text-subtle',
                  )}
                >
                  {isDone ? (
                    <Check className="size-3.5" strokeWidth={2.5} />
                  ) : isActive && model.showSpinner ? (
                    <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
                  ) : isActive ? (
                    <span className="size-2 rounded-full bg-current" />
                  ) : (
                    <span className="font-code text-[10px] tabular-nums">{index + 1}</span>
                  )}
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-0.5 flex-1 rounded-full transition-colors duration-150 motion-reduce:transition-none',
                    isLast ? 'invisible' : isDone ? 'bg-success' : 'bg-border-strong/70',
                  )}
                />
              </div>

              <span
                className={cn(
                  'mt-1.5 px-0.5 text-[11px] leading-tight break-words',
                  isDone && 'font-medium text-text',
                  isActive && 'font-semibold text-text',
                  stage.state === PROGRESS_STAGE_STATE.UPCOMING && 'font-medium text-text-subtle',
                )}
              >
                <span className="sr-only">{t(STATE_LABEL_KEY[stage.state])}: </span>
                {t(stage.labelKey)}
              </span>
            </li>
          );
        })}
      </ol>

      <div className="mt-2.5 flex justify-center border-t border-border/70 pt-2">
        <span
          data-live-activity-pill
          className={cn(
            'inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs leading-snug font-semibold',
            PILL_TONE_CLASS[model.activityTone],
          )}
        >
          {renderPillIcon()}
          <span className="min-w-0 break-words">{t(model.activityKey)}</span>
        </span>
      </div>
    </div>
  );
}
