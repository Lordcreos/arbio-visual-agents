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
        'inline-flex min-h-12 items-center justify-center rounded-pill border-[1.5px] px-5 text-base font-bold',
        'transition-[background-color,color,transform] duration-[180ms] ease-[var(--ease-standard)]',
        'active:scale-[.98] motion-reduce:transition-none motion-reduce:active:scale-100',
        pressed
          ? 'border-text bg-text text-surface-raised'
          : 'border-border-strong bg-surface-raised text-text hover:bg-surface-sunken',
        className,
      )}
      {...props}
    />
  );
}
