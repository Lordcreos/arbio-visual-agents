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
 * Honest loading / error / empty state.
 * Errors use a crisp blocked accent rule; loading uses a calm static waiting marker
 * instead of a decorative spinner loop, and enters with a one-shot opacity fade.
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
        'flex flex-col gap-3 rounded-2xl border bg-surface-raised p-6 shadow-raised',
        kind === 'error' ? 'border-blocked/60 border-l-4 border-l-blocked' : 'border-border/90',
        className,
      )}
    >
      <div className="flex items-center gap-3">
        {kind === 'loading' && (
          <span
            aria-hidden="true"
            data-waiting-marker
            className="size-2.5 shrink-0 rounded-full border-2 border-accent bg-transparent"
          />
        )}
        <h2 className="text-lg leading-snug font-semibold tracking-[-0.02em] text-text">{title}</h2>
      </div>
      {body && <p className="max-w-[60ch] text-[15px] leading-relaxed text-text-muted">{body}</p>}
      {action && <div className="mt-1 flex flex-wrap gap-3">{action}</div>}
    </motion.section>
  );
}
