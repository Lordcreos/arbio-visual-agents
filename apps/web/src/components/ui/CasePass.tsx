import { useEffect, useRef, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { cn } from '../../lib/cn';
import { SPRING_SETTLE, TRANSITION_ENTER, TRANSITION_INSTANT } from './motion';

/**
 * Grouped Apple-grade card/sheet with calm header bar, hairline dividers and clean metadata fields.
 */
export function CasePass({
  children,
  className,
  label,
  reveal = false,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  /** Accessible name of the card region. */
  readonly label: string;
  /** Set true on issued sheet mount for a calm entrance reveal (reduced-motion safe). */
  readonly reveal?: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const baseClassName = cn(
    'relative overflow-hidden rounded-2xl border border-border/90 bg-surface-raised text-text shadow-raised',
    className,
  );

  if (!reveal) {
    return (
      <article aria-label={label} className={baseClassName}>
        {children}
      </article>
    );
  }

  return (
    <motion.article
      aria-label={label}
      data-pass-reveal
      initial={reduceMotion ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduceMotion ? TRANSITION_INSTANT : TRANSITION_ENTER}
      className={cn(baseClassName, 'will-change-transform')}
    >
      {children}
    </motion.article>
  );
}

export function PassHead({ title, meta }: { readonly title: ReactNode; readonly meta?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border/80 bg-surface-raised px-4 py-3.5 text-text sm:px-6 sm:py-4">
      <h2 className="min-w-0 text-[16px] leading-snug font-semibold tracking-[-0.02em] break-words text-text sm:text-[17px]">
        {title}
      </h2>
      {meta && (
        <span className="shrink-0 rounded-full border border-border bg-surface-sunken px-2.5 py-0.5 text-right font-code text-xs font-medium text-text-muted tabular-nums">
          {meta}
        </span>
      )}
    </header>
  );
}

export function PassSegment({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  return <div className={cn('px-6 py-5', className)}>{children}</div>;
}

/** Clean Apple hairline divider between grouped sheet sections. */
export function Perforation() {
  return <div aria-hidden="true" className="mx-6 border-t border-border/70" />;
}

export interface PassFieldProps {
  readonly label: ReactNode;
  /** null/empty renders the honest empty value "—", never a fake placeholder. */
  readonly value: ReactNode | null;
  readonly mono?: boolean;
  readonly className?: string;
  readonly action?: ReactNode;
}

export function PassField({ label, value, mono = false, className, action }: PassFieldProps) {
  const reduceMotion = useReducedMotion();
  const empty = value === null || value === undefined || value === '';
  const prevValueRef = useRef<ReactNode | null | undefined>(undefined);
  const changedAfterMount =
    prevValueRef.current !== undefined && prevValueRef.current !== value && !empty;

  useEffect(() => {
    prevValueRef.current = value;
  }, [value]);

  const valueKey = typeof value === 'string' || typeof value === 'number' ? String(value) : empty ? 'empty' : 'filled';

  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-xs font-medium text-text-muted">{label}</dt>
      <dd className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3">
        <motion.span
          key={valueKey}
          initial={reduceMotion || !changedAfterMount ? false : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={reduceMotion ? TRANSITION_INSTANT : SPRING_SETTLE}
          className={cn(
            'min-w-0 break-words',
            empty
              ? 'text-base leading-snug text-text-subtle'
              : mono
                ? 'font-code text-[15px] font-medium tracking-[-0.01em] text-text tabular-nums'
                : 'text-[16px] leading-snug font-semibold tracking-[-0.015em] text-text',
          )}
        >
          {empty ? '—' : value}
        </motion.span>
        {action}
      </dd>
    </div>
  );
}

/** Subtle decorative hairline divider replacing legacy boarding-pass barcode (aria-hidden). */
export function CodeStrip({ value, className }: { readonly value: string; readonly className?: string }) {
  return (
    <div
      aria-hidden="true"
      data-reference-strip={value ? 'present' : 'empty'}
      className={cn('flex items-center', className)}
    >
      <span className="block h-px w-full bg-border/60" />
    </div>
  );
}

/** Quiet Apple status pill for unverified guest statements. */
export function Stamp({ children }: { readonly children: ReactNode }) {
  const reduceMotion = useReducedMotion();

  return (
    <motion.span
      initial={reduceMotion ? false : { opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={reduceMotion ? TRANSITION_INSTANT : SPRING_SETTLE}
      className="inline-flex items-center rounded-full border border-border bg-surface-sunken px-2.5 py-1 text-xs font-medium text-text-muted"
    >
      {children}
    </motion.span>
  );
}
