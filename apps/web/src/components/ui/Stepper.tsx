import { cn } from '../../lib/cn';

export interface StepperProps {
  readonly steps: readonly string[];
  /** Zero-based index of the current step. */
  readonly current: number;
  readonly label: string;
}

/** Progress pills: the current step shows its name; others show their number (labels stay for SR). */
export function Stepper({ steps, current, label }: StepperProps) {
  return (
    <ol aria-label={label} className="flex flex-wrap items-center gap-2">
      {steps.map((name, index) => {
        const active = index === current;
        const done = index < current;
        return (
          <li
            key={name}
            aria-current={active ? 'step' : undefined}
            className={cn(
              'inline-flex min-h-9 items-center gap-2 rounded-pill text-sm font-bold',
              active ? 'bg-surface-raised py-1 pr-4 pl-1 text-text shadow-raised' : 'text-text-muted',
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'inline-flex size-7 items-center justify-center rounded-full border-[1.5px] font-code text-xs',
                active ? 'border-text bg-text text-surface-raised' : done ? 'border-text text-text' : 'border-border-strong',
              )}
            >
              {index + 1}
            </span>
            <span className={cn(active ? '' : 'sr-only md:not-sr-only')}>{name}</span>
          </li>
        );
      })}
    </ol>
  );
}
