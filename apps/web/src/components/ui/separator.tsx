import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

export function Separator({
  orientation = 'horizontal',
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & { readonly orientation?: 'horizontal' | 'vertical' }) {
  return (
    <div
      role="separator"
      aria-orientation={orientation}
      className={cn(
        'shrink-0 bg-border/80',
        orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px',
        className,
      )}
      {...props}
    />
  );
}
