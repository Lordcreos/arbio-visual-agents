import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

/** Quiet surface pulse placeholder for honest loading states (never an infinite spinner). */
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn('rounded-lg bg-surface-sunken/90 animate-pulse motion-reduce:animate-none', className)}
      {...props}
    />
  );
}
