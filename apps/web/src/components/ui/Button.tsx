import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'quiet';

const VARIANT_CLASSES: Readonly<Record<ButtonVariant, string>> = {
  primary: 'bg-accent text-on-accent hover:bg-accent-hover border border-transparent shadow-xs',
  secondary:
    'bg-surface-sunken text-text border border-border hover:border-border-strong hover:bg-border/45',
  ghost: 'bg-transparent text-text-muted border border-transparent hover:bg-surface-sunken/80 hover:text-text',
  quiet:
    'bg-surface-raised text-text border border-border hover:border-border-strong hover:bg-surface-sunken/65',
};

export interface ButtonProps extends ComponentProps<'button'> {
  readonly variant?: ButtonVariant;
  /** `md` = 48px (primary actions and options), `sm` = 44px minimum target. */
  readonly size?: 'md' | 'sm';
}

/** Apple HIG button: rounded-xl, crisp semibold label, gentle scale(.98) press feedback. */
export function Button({
  variant = 'primary',
  size = 'md',
  type = 'button',
  className,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        'inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl font-semibold tracking-[-0.01em] select-none',
        'transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-standard',
        'active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100',
        'disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100',
        size === 'md' ? 'min-h-12 px-5 text-[15px]' : 'min-h-11 px-4 text-sm',
        VARIANT_CLASSES[variant],
        className,
      )}
      {...props}
    />
  );
}
