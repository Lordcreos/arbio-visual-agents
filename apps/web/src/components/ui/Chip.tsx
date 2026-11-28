import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/**
 * Status chip tones (DESIGN.md › Honest-state rules).
 * - neutral/waiting: waiting on someone, being assessed
 * - success: only persisted, verified facts
 * - changed: ONLY "changed since you last looked" (held until Seen)
 * - blocked: inverted ink chip for blocked/error
 */
export type ChipTone = 'neutral' | 'waiting' | 'success' | 'changed' | 'blocked';

const TONE_CLASSES: Readonly<Record<ChipTone, string>> = {
  neutral: 'border-border bg-surface-sunken text-text-muted',
  waiting: 'border-border bg-waiting-tint text-waiting',
  success: 'border-success/30 bg-success-tint text-success',
  changed: 'border-changed/35 bg-changed-tint text-changed-text',
  blocked: 'border-blocked bg-blocked text-on-blocked',
};

export interface ChipProps {
  readonly tone?: ChipTone;
  readonly children: ReactNode;
  readonly className?: string;
}

export function Chip({ tone = 'neutral', children, className }: ChipProps) {
  return (
    <span
      data-tone={tone}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 font-code text-xs leading-tight font-semibold tracking-[0.02em] tabular-nums',
        'transition-colors duration-150 ease-standard motion-reduce:transition-none',
        TONE_CLASSES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Small "test provider" tag required on every simulated service, benefit and refund (PRD §18). */
export function SimulatedTag({ children }: { readonly children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-xs border border-dashed border-border-strong bg-surface-sunken/70 px-1.5 py-0.5 font-code text-[11px] font-semibold tracking-[0.06em] text-text-muted uppercase">
      {children}
    </span>
  );
}
