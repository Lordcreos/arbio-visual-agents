import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

const buttonVariants = cva(
  [
    'inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl font-semibold tracking-[-0.01em] whitespace-nowrap select-none',
    'transition-[background-color,border-color,color,box-shadow,transform,opacity] duration-150 ease-standard',
    'active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100',
    'disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100',
  ].join(' '),
  {
    variants: {
      variant: {
        primary:
          'border border-transparent bg-accent text-on-accent shadow-[0_1px_2px_oklch(0_0_0/0.14),0_1px_0_oklch(1_0_0/0.16)_inset] hover:bg-accent-hover',
        secondary:
          'border border-border-strong/90 bg-surface-raised text-text shadow-2xs hover:border-border-strong hover:bg-surface-sunken/70',
        ghost:
          'border border-transparent bg-transparent text-text-muted hover:bg-surface-sunken/80 hover:text-text',
        quiet:
          'border border-border/80 bg-surface-sunken/70 text-text hover:border-border-strong hover:bg-surface-sunken',
        urgent:
          'border border-changed/35 bg-changed-tint text-changed-text hover:border-changed/55 hover:bg-changed/18',
      },
      size: {
        md: 'min-h-11 px-4.5 py-2.5 text-[14px]',
        sm: 'min-h-10 px-3.5 py-2 text-[13px]',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'md',
    },
  },
);

export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>['variant']>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>['size']>;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly children: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', type = 'button', className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      {...rest}
    >
      {children}
    </button>
  );
});

export { buttonVariants };
