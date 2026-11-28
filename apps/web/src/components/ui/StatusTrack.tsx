import { useEffect, useRef, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { cn } from '../../lib/cn';
import {
  DURATION_FLASH_S,
  EASE_STANDARD,
  SPRING_SETTLE,
  TRANSITION_ENTER,
  TRANSITION_INSTANT,
} from './motion';

export type TrackStepState = 'done' | 'current' | 'future';

export interface TrackStep {
  readonly id: string;
  readonly state: TrackStepState;
  /** Formatted time from a persisted record, or null ("—"). Never invented. */
  readonly time: string | null;
  readonly text: ReactNode;
  readonly extra?: ReactNode;
}

export interface StatusTrackProps {
  readonly title: ReactNode;
  readonly chip: ReactNode;
  readonly steps: readonly TrackStep[];
  readonly note?: ReactNode;
  /** Screen-reader labels for step states (i18n). */
  readonly stateLabels: Readonly<Record<TrackStepState, string>>;
  readonly className?: string;
  readonly headingRef?: React.RefObject<HTMLHeadingElement | null>;
}

const MARKER: Readonly<Record<TrackStepState, string>> = {
  done: 'bg-text border-text',
  current: 'bg-changed border-changed ring-3 ring-changed-tint',
  future: 'bg-surface-raised border-border-strong',
};

/**
 * One status track (Repair or Compensation). Steps show only what really happened; future steps
 * show "—" for time (DESIGN.md › Status tracks). Newly arrived persisted steps slide in with a
 * GPU-composited opacity highlight; advancing step markers settle with SPRING_SETTLE.
 */
export function StatusTrack({ title, chip, steps, note, stateLabels, className, headingRef }: StatusTrackProps) {
  const reduceMotion = useReducedMotion();
  const prevStatesRef = useRef<Map<string, TrackStepState> | null>(null);
  const isFirstPaint = prevStatesRef.current === null;
  const prevStates = prevStatesRef.current ?? new Map<string, TrackStepState>();

  useEffect(() => {
    prevStatesRef.current = new Map(steps.map((s) => [s.id, s.state]));
  }, [steps]);

  return (
    <section className={cn('flex flex-col gap-3', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 pb-2">
        <h3
          ref={headingRef}
          tabIndex={headingRef ? -1 : undefined}
          className="font-board text-[17px] font-bold tracking-[0.09em] text-text uppercase outline-none"
        >
          {title}
        </h3>
        {chip}
      </div>
      <ol className="flex flex-col gap-2.5">
        {steps.map((step, index) => {
          const prevState = prevStates.get(step.id);
          const isNew = !isFirstPaint && prevState === undefined;
          const stateAdvanced = !isFirstPaint && prevState !== undefined && prevState !== step.state;
          const hasNext = index < steps.length - 1;
          return (
            <motion.li
              key={step.id}
              data-track-step={step.id}
              data-track-state={step.state}
              initial={reduceMotion || !isNew ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={reduceMotion ? TRANSITION_INSTANT : TRANSITION_ENTER}
              className="relative grid grid-cols-[14px_3.5rem_1fr] items-baseline gap-x-3 rounded-xs py-0.5 text-sm"
            >
              {(isNew || stateAdvanced) && !reduceMotion && (
                <motion.span
                  aria-hidden="true"
                  initial={{ opacity: 1 }}
                  animate={{ opacity: 0 }}
                  transition={{ duration: DURATION_FLASH_S, ease: EASE_STANDARD }}
                  className="pointer-events-none absolute -inset-x-1.5 inset-y-0 rounded-xs bg-changed-tint"
                />
              )}
              {hasNext && (
                <span
                  aria-hidden="true"
                  className={cn(
                    'pointer-events-none absolute top-[18px] bottom-[-14px] left-[6px] w-[1.5px]',
                    step.state === 'done' ? 'bg-border-strong' : 'bg-border',
                  )}
                />
              )}
              <motion.span
                key={`${step.id}:${step.state}`}
                aria-hidden="true"
                initial={reduceMotion || !stateAdvanced ? false : { scale: 0.7 }}
                animate={{ scale: 1 }}
                transition={reduceMotion ? TRANSITION_INSTANT : SPRING_SETTLE}
                className={cn(
                  'relative z-10 size-3 translate-y-0.5 justify-self-center rounded-full border-2 transition-colors duration-150 ease-standard motion-reduce:transition-none',
                  MARKER[step.state],
                )}
              />
              <span
                className={cn(
                  'relative font-code text-xs font-semibold tabular-nums',
                  step.time ? 'text-text-muted' : 'text-text-subtle',
                )}
              >
                {step.time ?? '—'}
              </span>
              <span
                className={cn(
                  'relative min-w-0 leading-snug break-words',
                  step.state === 'future' ? 'text-text-muted' : 'font-medium text-text',
                )}
              >
                <span className="sr-only">{stateLabels[step.state]}: </span>
                {step.text}
                {step.extra && <span className="mt-1.5 flex flex-wrap items-center gap-2">{step.extra}</span>}
              </span>
            </motion.li>
          );
        })}
      </ol>
      {note && <p className="border-t border-border/60 pt-2 text-xs leading-relaxed text-text-muted">{note}</p>}
    </section>
  );
}
