import { useEffect, useRef, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { cn } from '../../lib/cn';
import { SPRING_SETTLE, TRANSITION_ENTER, TRANSITION_INSTANT } from './motion';

/**
 * Case pass (DESIGN.md › Components › Case pass): a travel-document card with a board-coloured
 * head, perforated segments and an optional code strip under the case reference.
 */
export function CasePass({
  children,
  className,
  label,
  reveal = false,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  /** Accessible name of the pass region. */
  readonly label: string;
  /** Set true on issued pass mount for a calm travel-document reveal (2 keyframes, reduced-motion safe). */
  readonly reveal?: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const baseClassName = cn(
    'relative overflow-hidden rounded-lg border border-border bg-surface-raised text-text shadow-raised',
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
      initial={reduceMotion ? false : { opacity: 0, y: 12 }}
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
    <header className="flex items-center justify-between gap-3 border-b border-board-border bg-board px-5 py-3.5 text-board-text">
      <div className="flex min-w-0 items-center gap-2.5">
        <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-signal" />
        <h2 className="truncate font-board text-lg font-bold tracking-[0.09em] uppercase">{title}</h2>
      </div>
      {meta && (
        <span className="shrink-0 rounded-xs border border-board-border bg-board-raised px-2 py-0.5 text-right font-code text-xs font-semibold tracking-wider text-signal tabular-nums">
          {meta}
        </span>
      )}
    </header>
  );
}

export function PassSegment({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  return <div className={cn('px-5 py-4', className)}>{children}</div>;
}

/** 2px dashed rule with two concave half-circle notches cut from the pass edges. */
export function Perforation() {
  return (
    <div aria-hidden="true" className="pass-perforation">
      <span className="mx-4 block w-full border-t-2 border-dashed border-border-strong/80" />
    </div>
  );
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
      <dt className="text-[11px] font-bold tracking-[0.08em] text-text-muted uppercase">{label}</dt>
      <dd className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3">
        <motion.span
          key={valueKey}
          initial={reduceMotion || !changedAfterMount ? false : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={reduceMotion ? TRANSITION_INSTANT : SPRING_SETTLE}
          className={cn(
            'min-w-0 break-words',
            empty
              ? 'font-board text-[21px] leading-tight text-text-subtle'
              : mono
                ? 'font-code text-[16px] font-semibold tracking-tight text-text tabular-nums'
                : 'font-board text-[21px] leading-tight font-semibold tracking-[0.03em] text-text uppercase',
          )}
        >
          {empty ? '—' : value}
        </motion.span>
        {action}
      </dd>
    </div>
  );
}

/** Deterministic decorative boarding-pass barcode generated from the reference (aria-hidden). */
export function CodeStrip({ value, className }: { readonly value: string; readonly className?: string }) {
  const bars: number[] = [];
  const source = value.length > 0 ? value : 'ARB-0000';
  for (const char of source) {
    const code = char.charCodeAt(0);
    bars.push((code % 3) + 1, ((code >> 2) % 2) + 1, ((code >> 4) % 2) + 1);
  }
  return (
    <div aria-hidden="true" className={cn('flex h-10 items-stretch gap-[2px] overflow-hidden', className)}>
      {bars.map((width, index) => (
        <span
          // Bars are static and derived from the reference string; index is stable.
          // eslint-disable-next-line react/no-array-index-key
          key={index}
          className={cn(
            'shrink-0 rounded-[0.5px] bg-text/85',
            index % 2 === 1 && 'opacity-0',
          )}
          style={{ width: `${width * 2}px` }}
        />
      ))}
    </div>
  );
}

/** Rotated outlined stamp: "Your statement · not yet verified" (only rotated element). */
export function Stamp({ children }: { readonly children: ReactNode }) {
  const reduceMotion = useReducedMotion();

  return (
    <motion.span
      initial={reduceMotion ? false : { opacity: 0, scale: 1.06, rotate: -1.5 }}
      animate={{ opacity: 1, scale: 1, rotate: -1.5 }}
      transition={reduceMotion ? TRANSITION_INSTANT : SPRING_SETTLE}
      className="inline-block -rotate-[1.5deg] rounded-sm border-[1.5px] border-border-strong bg-surface-sunken/70 px-2.5 py-1 font-code text-[11px] font-semibold tracking-[0.08em] text-text-muted uppercase"
    >
      {children}
    </motion.span>
  );
}
