import type { Transition } from 'motion/react';

/**
 * Motion springs from DESIGN.md › Motion (two keyframes, interruptible, retargetable).
 * Reduced motion is handled by <MotionConfig reducedMotion="user"> at the screen root: layout
 * travel and transforms are skipped, identity, highlight and text stay.
 */
export const SPRING_TRAVEL: Transition = { type: 'spring', stiffness: 220, damping: 30, mass: 1 };
export const SPRING_SETTLE: Transition = { type: 'spring', stiffness: 420, damping: 30, mass: 1 };
/** --dur-enter 320ms with --ease-out, for feed rows. */
export const ENTER: Transition = { duration: 0.32, ease: [0.16, 1, 0.3, 1] };
