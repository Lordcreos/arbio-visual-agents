import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'quiet';

const VARIANT_CLASSES: Readonly<Record<ButtonVariant, string>> = {
  primary: 'bg-accent text-on-accent hover:bg-accent-hover border border-transparent shadow-xs',
  secondary:
    'bg-surface-raised text-text border border-border-strong hover:border-text/45 hover:bg-surface-sunken',
  ghost: 'bg-transparent text-text-muted border border-transparent hover:bg-surface-sunken hover:text-text',
  quiet:
    'bg-transparent text-text border border-dashed border-border-strong hover:border-text/50 hover:bg-surface-sunken',
};

export interface ButtonProps extends ComponentProps<'button'> {
  readonly variant?: ButtonVariant;
  /** `md` = 48px (primary actions and options), `sm` = 44px minimum target. */
  readonly size?: 'md' | 'sm';
}

/** Gate Board button: 48px, radius 10px, Atkinson 700, scale(.98) on press (DESIGN.md › Buttons). */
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
        'inline-flex cursor-pointer items-center justify-center gap-2 rounded-md font-bold tracking-[0.01em] select-none',
        'transition-[background-color,border-color,color,transform] duration-150 ease-standard',
        'active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100',
        'disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100',
        size === 'md' ? 'min-h-12 px-5 text-base' : 'min-h-11 px-4 text-sm',
        VARIANT_CLASSES[variant],
        className,
      )}
      {...props}
    />
  );
}
