import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/**
 * Case pass (DESIGN.md › Components › Case pass): a travel-document card with a board-coloured
 * head, perforated segments and an optional code strip under the case reference.
 */
export function CasePass({
  children,
  className,
  label,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  /** Accessible name of the pass region. */
  readonly label: string;
}) {
  return (
    <article
      aria-label={label}
      className={cn(
        'relative overflow-hidden rounded-lg border border-border bg-surface-raised text-text shadow-raised',
        className,
      )}
    >
      {children}
    </article>
  );
}

export function PassHead({ title, meta }: { readonly title: ReactNode; readonly meta?: ReactNode }) {
  return (
    <header className="flex items-center justify-between gap-3 bg-board px-5 py-3.5 text-board-text">
      <h2 className="font-board text-lg font-bold tracking-[0.08em] uppercase">{title}</h2>
      {meta && <span className="text-right font-code text-[13px] text-signal tabular-nums">{meta}</span>}
    </header>
  );
}

export function PassSegment({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  return <div className={cn('px-5 py-4', className)}>{children}</div>;
}

/** 2px dashed rule with two half-circle notches cut from the pass edges. */
export function Perforation() {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'relative mx-4 border-t-2 border-dashed border-border-strong',
        "before:absolute before:top-[-12px] before:left-[calc(-1rem-11px)] before:size-[22px] before:rounded-full before:border before:border-border before:bg-surface before:content-['']",
        "after:absolute after:top-[-12px] after:right-[calc(-1rem-11px)] after:size-[22px] after:rounded-full after:border after:border-border after:bg-surface after:content-['']",
      )}
    />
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
  const empty = value === null || value === undefined || value === '';
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-xs font-bold tracking-[0.06em] text-text-muted uppercase">{label}</dt>
      <dd className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3">
        <span
          className={cn(
            'min-w-0 break-words',
            empty
              ? 'font-board text-[21px] text-text-subtle'
              : mono
                ? 'font-code text-[17px] font-semibold tabular-nums'
                : 'font-board text-[21px] leading-tight font-semibold tracking-[0.03em] uppercase',
          )}
        >
          {empty ? '—' : value}
        </span>
        {action}
      </dd>
    </div>
  );
}

/** Deterministic decorative barcode generated from the reference (aria-hidden). */
export function CodeStrip({ value, className }: { readonly value: string; readonly className?: string }) {
  const bars: number[] = [];
  for (const char of value) {
    const code = char.charCodeAt(0);
    bars.push((code % 3) + 1, ((code >> 2) % 2) + 1);
  }
  return (
    <div aria-hidden="true" className={cn('flex h-12 items-stretch gap-[3px] overflow-hidden', className)}>
      {bars.map((width, index) => (
        <span
          // Bars are static and derived from the reference string; index is stable.
          // eslint-disable-next-line react/no-array-index-key
          key={index}
          className={cn('shrink-0 bg-text', index % 2 === 1 && 'opacity-0')}
          style={{ width: `${width * 3}px` }}
        />
      ))}
    </div>
  );
}

/** Rotated outlined stamp: "Your statement · not yet verified" (only rotated element). */
export function Stamp({ children }: { readonly children: ReactNode }) {
  return (
    <span className="inline-block -rotate-[1.5deg] rounded-sm border-[1.5px] border-text-muted px-2 py-1 text-xs font-bold tracking-[0.06em] text-text-muted uppercase">
      {children}
    </span>
  );
}
