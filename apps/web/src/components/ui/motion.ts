/**
 * Motion tokens from DESIGN.md › Motion, for the `motion` package (seconds).
 * CSS counterparts live in styles/tokens.css (--dur-*, --ease-*). Every use must honour
 * prefers-reduced-motion (useReducedMotion → no transform, final state immediately).
 */
export const DURATION_PRESS_S = 0.12;
export const DURATION_STATE_S = 0.18;
export const DURATION_ENTER_S = 0.32;
export const DURATION_FLASH_S = 1.4;

export const EASE_OUT = [0.16, 1, 0.3, 1] as const;
export const EASE_STANDARD = [0.2, 0, 0, 1] as const;

/** --spring-settle ≈ Motion spring (≈3% overshoot): chips, badges. */
export const SPRING_SETTLE = { type: 'spring', stiffness: 420, damping: 30, mass: 1 } as const;
/** --spring-travel ≈ Motion spring (no overshoot): moving items. */
export const SPRING_TRAVEL = { type: 'spring', stiffness: 220, damping: 30, mass: 1 } as const;
