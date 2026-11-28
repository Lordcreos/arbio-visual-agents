import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

export interface OptionPillProps extends Omit<ComponentProps<'button'>, 'type'> {
  readonly pressed: boolean;
}

/** Answer option: 48px pill, 1.5px border-strong; pressed = text fill (DESIGN.md › Option pills). */
export function OptionPill({ pressed, className, ...props }: OptionPillProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn(
        'inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-pill border-[1.5px] px-5 text-base font-bold tracking-[0.01em] select-none',
        'transition-[background-color,border-color,color,transform] duration-150 ease-standard',
        'active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100',
        'disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100',
        pressed
          ? 'border-text bg-text text-surface-raised shadow-xs'
          : 'border-border-strong bg-surface-raised text-text hover:border-text/50 hover:bg-surface-sunken',
        className,
      )}
      {...props}
    />
  );
}
