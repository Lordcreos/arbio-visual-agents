import type { ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { cn } from '../../lib/cn';
import { TRANSITION_ENTER, TRANSITION_INSTANT } from './motion';

export interface StatePanelProps {
  readonly kind: 'loading' | 'error' | 'empty';
  readonly title: ReactNode;
  readonly body?: ReactNode;
  readonly action?: ReactNode;
  readonly className?: string;
}

/**
 * Honest loading / error / empty state (AC11, DESIGN.md › Honest-state rules).
 * Errors use the inverted `blocked` rule (never the change hue); loading uses a calm static
 * waiting marker instead of a decorative spinner loop, and enters with a one-shot opacity fade.
 */
export function StatePanel({ kind, title, body, action, className }: StatePanelProps) {
  const reduceMotion = useReducedMotion();

  return (
    <motion.section
      role={kind === 'error' ? 'alert' : 'status'}
      aria-busy={kind === 'loading' ? true : undefined}
      initial={reduceMotion ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduceMotion ? TRANSITION_INSTANT : TRANSITION_ENTER}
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
            data-waiting-marker
            className="size-3 shrink-0 rounded-full border-2 border-waiting bg-transparent"
          />
        )}
        <h2 className="font-board text-[22px] leading-tight font-semibold tracking-[0.03em] uppercase">{title}</h2>
      </div>
      {body && <p className="max-w-[60ch] text-base text-text-muted">{body}</p>}
      {action && <div className="flex flex-wrap gap-3">{action}</div>}
    </motion.section>
  );
}
