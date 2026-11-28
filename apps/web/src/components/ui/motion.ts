import type { Transition } from 'motion/react';

/**
 * Motion tokens from DESIGN.md › Motion, for the `motion` package (seconds).
 * CSS counterparts live in styles/tokens.css (--dur-*, --ease-*, --spring-*).
 * Every animation uses 2 keyframes (from → to, transform/opacity only) so it stays
 * interruptible, retargetable and 60fps, and honours prefers-reduced-motion.
 */
export const DURATION_PRESS_S = 0.12;
export const DURATION_STATE_S = 0.18;
export const DURATION_FLAP_S = 0.3;
export const DURATION_ENTER_S = 0.32;
export const DURATION_FLASH_S = 1.4;

export const EASE_OUT = [0.16, 1, 0.3, 1] as const;
export const EASE_STANDARD = [0.2, 0, 0, 1] as const;
export const EASE_IN = [0.4, 0, 1, 1] as const;

/** --spring-settle ≈ Motion spring (≈3% overshoot): presence-tab docking, Seen chip, badges. */
export const SPRING_SETTLE: Transition = { type: 'spring', stiffness: 420, damping: 30, mass: 1 };
/** --spring-travel ≈ Motion spring (critically damped, no overshoot): card FLIP + riding presence tab. */
export const SPRING_TRAVEL: Transition = { type: 'spring', stiffness: 220, damping: 30, mass: 1 };
/** --dur-enter 320ms with --ease-out: arrivals, step transitions, feed rows. */
export const TRANSITION_ENTER: Transition = { duration: DURATION_ENTER_S, ease: EASE_OUT };
/** --dur-state 180ms with --ease-in: exits only. */
export const TRANSITION_EXIT: Transition = { duration: DURATION_STATE_S, ease: EASE_IN };
/** Instant state swap for prefers-reduced-motion or layout-sync resizes/scrolls. */
export const TRANSITION_INSTANT: Transition = { duration: 0 };
