/**
 * Internal hook notified after an auditor review decision commits (WP-B7).
 *
 * How the resolution engine worker wires its graph resume to this hook:
 *   import { registerReviewDecidedListener } from '../audit/review-hook.js';
 *
 *   const unsubscribe = registerReviewDecidedListener(async (caseId, decision) => {
 *     await engineWorker.resumeAfterReview(caseId, decision);
 *   });
 *
 * Durability guarantee: `record_review_decision` ALSO writes a `playbook_engine` outbox message
 * inside the same Postgres transaction, so if the process restarts between commit and callback,
 * the engine worker still picks up the resume signal from `outbox_messages`.
 */
import type { ReviewDecisionKind, ReviewableAction } from '@arbio/contracts';
import type { Logger } from '../logger.js';
import { errorLogFields } from '../logger.js';

export interface ReviewDecidedNotification {
  organizationId: string;
  caseId: string;
  requestId: string;
  decisionId: string;
  action: ReviewableAction;
  decision: ReviewDecisionKind;
  auditorUserId: string;
  proposalVersion: number;
  reason: string | null;
  executed: boolean;
  caseVersion: number | null;
}

export type ReviewDecidedListener = (
  caseId: string,
  decision: ReviewDecidedNotification,
) => void | Promise<void>;

const listeners = new Set<ReviewDecidedListener>();

/**
 * Registers an in-process listener invoked after every committed review decision.
 * Returns an unsubscribe function.
 */
export function registerReviewDecidedListener(listener: ReviewDecidedListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Removes all registered listeners (intended for unit/integration test cleanup). */
export function clearReviewDecidedListeners(): void {
  listeners.clear();
}

/**
 * Emits a committed review decision to all registered resolution-engine listeners.
 * Listener errors are logged and isolated so an in-process consumer failure never turns
 * an already-committed HTTP decision into a 500.
 */
export async function onReviewDecided(
  caseId: string,
  decision: ReviewDecidedNotification,
  logger?: Logger,
): Promise<void> {
  const snapshot = [...listeners];
  for (const listener of snapshot) {
    try {
      await listener(caseId, decision);
    } catch (err) {
      logger?.error('audit.review_decided_listener_failed', {
        caseId,
        requestId: decision.requestId,
        decision: decision.decision,
        ...errorLogFields(err),
      });
    }
  }
}
