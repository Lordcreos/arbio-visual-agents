import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/**
 * Status chip tones (honest-state rules):
 * - neutral/waiting: waiting on someone, being assessed
 * - success: only persisted, verified facts
 * - changed: ONLY "changed since you last looked" (held until Seen)
 * - blocked: inverted ink pill for blocked/error
 */
export type ChipTone = 'neutral' | 'waiting' | 'success' | 'changed' | 'blocked';

const TONE_CLASSES: Readonly<Record<ChipTone, string>> = {
  neutral: 'border-border/80 bg-surface-sunken text-text-muted',
  waiting: 'border-border/80 bg-waiting-tint text-waiting',
  success: 'border-success/25 bg-success-tint text-success',
  changed: 'border-changed/30 bg-changed-tint text-changed-text',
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
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs leading-tight font-medium tracking-[-0.005em] tabular-nums',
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
    <span className="inline-flex items-center rounded-full border border-border bg-surface-sunken px-2 py-0.5 text-[11px] font-medium tracking-[0.01em] text-text-muted">
      {children}
    </span>
  );
}
