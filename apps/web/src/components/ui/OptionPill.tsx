import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

export interface OptionPillProps extends Omit<ComponentProps<'button'>, 'type'> {
  readonly pressed: boolean;
}

/** Apple HIG choice pill: 48px target, rounded-full, crisp accent fill when selected. */
export function OptionPill({ pressed, className, ...props }: OptionPillProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn(
        'inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-full border px-5 text-[15px] font-medium tracking-[-0.01em] select-none',
        'transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-standard',
        'active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100',
        'disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100',
        pressed
          ? 'border-accent bg-accent text-on-accent shadow-xs'
          : 'border-border bg-surface-raised text-text hover:border-border-strong hover:bg-surface-sunken/70',
        className,
      )}
      {...props}
    />
  );
}
