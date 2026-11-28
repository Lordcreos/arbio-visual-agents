import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] leading-tight font-medium whitespace-nowrap transition-colors duration-150',
  {
    variants: {
      variant: {
        default: 'border-border/80 bg-surface-sunken text-text-muted',
        secondary: 'border-transparent bg-surface-sunken text-text',
        outline: 'border-border bg-transparent text-text-muted',
        accent: 'border-accent/25 bg-accent/10 text-accent-text',
        success: 'border-success/25 bg-success-tint text-success',
        changed: 'border-changed/30 bg-changed-tint text-changed-text',
        waiting: 'border-border bg-waiting-tint text-waiting',
        solid: 'border-transparent bg-human text-on-human',
        blocked: 'border-transparent bg-blocked text-on-blocked',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { badgeVariants };
