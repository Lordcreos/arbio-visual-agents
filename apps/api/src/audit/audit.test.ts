import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateAvailability } from './queues.js';
import {
  clearReviewDecidedListeners,
  onReviewDecided,
  registerReviewDecidedListener,
  type ReviewDecidedNotification,
} from './review-hook.js';

const SAMPLE_DECISION: ReviewDecidedNotification = {
  organizationId: '00000000-0000-4000-a000-000000000001',
  caseId: '00000000-0000-4000-8000-000000000001',
  requestId: '00000000-0000-4000-9000-000000000001',
  decisionId: '00000000-0000-4000-9000-000000000002',
  action: 'issue_coupon',
  decision: 'approve',
  auditorUserId: '00000000-0000-4000-b000-000000000002',
  proposalVersion: 1,
  reason: null,
  executed: true,
  caseVersion: 2,
};

afterEach(() => {
  clearReviewDecidedListeners();
});

describe('audit review-hook', () => {
  it('notifies registered listeners and isolates listener failures', async () => {
    const received: ReviewDecidedNotification[] = [];
    const failingListener = vi.fn(async () => {
      throw new Error('engine worker unavailable');
    });
    const unsub1 = registerReviewDecidedListener(failingListener);
    const unsub2 = registerReviewDecidedListener((_caseId, d) => {
      received.push(d);
    });

    await expect(onReviewDecided(SAMPLE_DECISION.caseId, SAMPLE_DECISION)).resolves.toBeUndefined();
    expect(failingListener).toHaveBeenCalledTimes(1);
    expect(received).toEqual([SAMPLE_DECISION]);

    unsub1();
    unsub2();
    await onReviewDecided(SAMPLE_DECISION.caseId, SAMPLE_DECISION);
    expect(received).toHaveLength(1);
  });
});

describe('audit queue availability evaluator', () => {
  it('evaluates 24/7 and Mon-Fri working windows in Europe/Berlin time', () => {
    // Saturday 2026-11-28 10:00 CET (09:00 UTC)
    const satMorning = new Date('2026-11-28T09:00:00.000Z');
    // Monday 2026-11-30 10:00 CET (09:00 UTC)
    const monMorning = new Date('2026-11-30T09:00:00.000Z');
    // Monday 2026-11-30 22:00 CET (21:00 UTC)
    const monNight = new Date('2026-11-30T21:00:00.000Z');

    expect(evaluateAvailability('24/7', satMorning)).toBe(true);
    expect(evaluateAvailability('Mon-Fri 09:00-18:00', satMorning)).toBe(false);
    expect(evaluateAvailability('Mon-Fri 09:00-18:00', monMorning)).toBe(true);
    expect(evaluateAvailability('Mon-Fri 09:00-18:00', monNight)).toBe(false);
    expect(evaluateAvailability(null, satMorning)).toBe(true);
  });
});
