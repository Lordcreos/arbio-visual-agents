import { LayoutGroup, motion, useReducedMotion } from 'motion/react';
import { cn } from '../../lib/cn';
import { SPRING_SETTLE, TRANSITION_INSTANT } from './motion';

export interface StepperProps {
  readonly steps: readonly string[];
  /** Zero-based index of the current step. */
  readonly current: number;
  readonly label: string;
}

/** Progress pills: the current step shows its name with a shared spring pill; others keep SR labels. */
export function Stepper({ steps, current, label }: StepperProps) {
  const reduceMotion = useReducedMotion();

  return (
    <LayoutGroup id="intake-stepper">
      <ol aria-label={label} className="flex flex-wrap items-center gap-2">
        {steps.map((name, index) => {
          const active = index === current;
          const done = index < current;
          return (
            <li
              key={name}
              aria-current={active ? 'step' : undefined}
              className={cn(
                'relative inline-flex min-h-9 items-center gap-2 rounded-pill text-sm font-bold',
                active ? 'py-1 pr-4 pl-1 text-text' : 'text-text-muted',
              )}
            >
              {active && (
                <motion.span
                  aria-hidden="true"
                  layoutId={reduceMotion ? undefined : 'stepper-active-pill'}
                  transition={reduceMotion ? TRANSITION_INSTANT : SPRING_SETTLE}
                  className="pointer-events-none absolute inset-0 rounded-pill bg-surface-raised shadow-raised"
                />
              )}
              <span
                aria-hidden="true"
                className={cn(
                  'relative inline-flex size-7 items-center justify-center rounded-full border-[1.5px] font-code text-xs transition-colors duration-[180ms] motion-reduce:transition-none',
                  active ? 'border-text bg-text text-surface-raised' : done ? 'border-text text-text' : 'border-border-strong',
                )}
              >
                {index + 1}
              </span>
              <span className={cn('relative', active ? '' : 'sr-only md:not-sr-only')}>{name}</span>
            </li>
          );
        })}
      </ol>
    </LayoutGroup>
  );
}
