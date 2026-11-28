import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface StatePanelProps {
  readonly kind: 'loading' | 'error' | 'empty';
  readonly title: ReactNode;
  readonly body?: ReactNode;
  readonly action?: ReactNode;
  readonly className?: string;
}

/**
 * Honest loading / error / empty state. Errors use the inverted `blocked` rule (never the change
 * hue); loading is announced politely.
 */
export function StatePanel({ kind, title, body, action, className }: StatePanelProps) {
  return (
    <section
      role={kind === 'error' ? 'alert' : 'status'}
      aria-busy={kind === 'loading' ? true : undefined}
      className={cn(
        'flex flex-col gap-3 rounded-lg border bg-surface-raised p-5',
        kind === 'error' ? 'border-blocked border-l-4' : 'border-border',
        className,
      )}
    >
      <div className="flex items-center gap-3">
        {kind === 'loading' && (
          <span
            aria-hidden="true"
            className="size-4 shrink-0 animate-spin rounded-full border-2 border-border-strong border-t-text motion-reduce:animate-none"
          />
        )}
        <h2 className="font-board text-[22px] leading-tight font-semibold tracking-[0.03em] uppercase">{title}</h2>
      </div>
      {body && <p className="max-w-[60ch] text-base text-text-muted">{body}</p>}
      {action && <div className="flex flex-wrap gap-3">{action}</div>}
    </section>
  );
}
