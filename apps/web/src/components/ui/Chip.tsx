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
  neutral: 'bg-surface-sunken text-text-muted',
  waiting: 'bg-waiting-tint text-waiting',
  success: 'bg-success-tint text-success',
  changed: 'bg-changed-tint text-changed-text',
  blocked: 'bg-blocked text-on-blocked',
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
        'inline-flex items-center rounded-sm px-2 py-1 font-code text-[12.5px] leading-tight font-semibold',
        'transition-colors duration-[180ms] motion-reduce:transition-none',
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
    <span className="inline-flex items-center rounded-xs border border-dashed border-border-strong px-1.5 py-0.5 text-[11px] font-bold tracking-[0.06em] text-text-muted uppercase">
      {children}
    </span>
  );
}
