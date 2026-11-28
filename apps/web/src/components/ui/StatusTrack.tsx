import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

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
}

const MARKER: Readonly<Record<TrackStepState, string>> = {
  done: 'bg-text border-text',
  current: 'bg-changed border-changed',
  future: 'bg-transparent border-border-strong',
};

/**
 * One status track (Repair or Compensation). Steps show only what really happened; future steps
 * show "—" for time (DESIGN.md › Status tracks).
 */
export function StatusTrack({ title, chip, steps, note, stateLabels, className }: StatusTrackProps) {
  return (
    <section className={cn('flex flex-col gap-3', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-board text-[17px] font-bold tracking-[0.08em] uppercase">{title}</h3>
        {chip}
      </div>
      <ol className="flex flex-col gap-2">
        {steps.map((step) => (
          <li key={step.id} className="grid grid-cols-[12px_3.25rem_1fr] items-baseline gap-x-3 text-sm">
            <span aria-hidden="true" className={cn('size-3 translate-y-0.5 rounded-full border-2', MARKER[step.state])} />
            <span className="font-code text-[13px] text-text-muted tabular-nums">{step.time ?? '—'}</span>
            <span className={cn('min-w-0 break-words', step.state === 'future' ? 'text-text-muted' : 'text-text')}>
              <span className="sr-only">{stateLabels[step.state]}: </span>
              {step.text}
              {step.extra && <span className="mt-1 flex flex-wrap items-center gap-2">{step.extra}</span>}
            </span>
          </li>
        ))}
      </ol>
      {note && <p className="text-sm text-text-muted">{note}</p>}
    </section>
  );
}
