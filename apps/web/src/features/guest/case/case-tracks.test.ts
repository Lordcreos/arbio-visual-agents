import { describe, expect, it } from 'vitest';
import { buildPublicCase } from '../__tests__/fixtures';
import {
  COMPENSATION_CHIP_KEYS,
  compensationSteps,
  compensationSummary,
  handledByKey,
  isGenericUpdateKey,
  repairSteps,
  repairTone,
} from './case-tracks';

describe('repair track (honest state)', () => {
  it('shows triage as pending without handler or time', () => {
    const c = buildPublicCase();
    expect(handledByKey(c)).toBe('guest.triage.pending');
    expect(repairSteps(c).find((s) => s.id === 'triage')).toMatchObject({
      state: 'current',
      at: null,
      text: { key: 'guest.track.step.triage_pending' },
    });
  });

  it('shows who handles it and when, once decided', () => {
    const c = buildPublicCase({
      status: 'being_handled',
      triage: { state: 'decided', handledBy: 'assistant_with_staff_review', decidedAt: '2026-11-28T09:03:40+01:00' },
    });
    expect(repairSteps(c).find((s) => s.id === 'triage')).toMatchObject({
      state: 'done',
      at: '2026-11-28T09:03:40+01:00',
      text: { key: 'guest.triage.assistant_with_staff_review' },
    });
  });

  it('never presents a requested service as confirmed or with a time', () => {
    const c = buildPublicCase({
      status: 'service_requested',
      services: [{ kind: 'maintenance', status: 'requested', scheduledFor: null, simulated: true }],
    });
    const step = repairSteps(c).find((s) => s.id === 'service-0');
    expect(step).toMatchObject({ state: 'current', at: null, simulated: true, text: { key: 'guest.track.step.service_requested' } });
    expect(step?.text.dateTime).toBeUndefined();
    expect(repairTone(c.status)).toBe('waiting');
  });

  it('shows the confirmed time only from scheduledFor', () => {
    const c = buildPublicCase({
      status: 'service_confirmed',
      services: [{ kind: 'maintenance', status: 'confirmed', scheduledFor: '2026-11-28T14:00:00+01:00', simulated: false }],
    });
    expect(repairSteps(c).find((s) => s.id === 'service-0')?.text).toMatchObject({
      key: 'guest.track.step.service_confirmed',
      dateTime: '2026-11-28T14:00:00+01:00',
    });
    // A confirmed visit is still not the fix.
    expect(repairTone(c.status)).toBe('waiting');
  });

  it('only resolved is success and has no future step', () => {
    const c = buildPublicCase({ status: 'resolved' });
    expect(repairTone(c.status)).toBe('success');
    expect(repairSteps(c).some((s) => s.state === 'future')).toBe(false);
  });
});

describe('compensation track', () => {
  it('is empty and "none" when nothing is assessed', () => {
    const c = buildPublicCase();
    expect(compensationSteps(c)).toEqual([]);
    expect(compensationSummary(c)).toBe('none');
  });

  it('never shows an amount, code or expiry while under review', () => {
    const c = buildPublicCase({
      benefits: [{ kind: 'coupon', status: 'under_review', value: null, code: null, expiresAt: null, simulated: true }],
    });
    const [step] = compensationSteps(c);
    expect(step).toMatchObject({ state: 'current', text: { key: 'guest.track.benefit.under_review' } });
    expect(step?.text.money).toBeUndefined();
    expect(step?.code).toBeUndefined();
    expect(compensationSummary(c)).toBe('in_progress');
  });

  it('shows amount, code and test-provider flag once issued', () => {
    const c = buildPublicCase({
      benefits: [
        {
          kind: 'coupon',
          status: 'issued',
          value: { amountMinor: 2500, currency: 'EUR' },
          code: 'ARB-7Q2K',
          expiresAt: '2027-05-28T00:00:00+01:00',
          simulated: true,
        },
      ],
    });
    expect(compensationSteps(c)[0]).toMatchObject({
      state: 'done',
      code: 'ARB-7Q2K',
      simulated: true,
      text: { key: 'guest.track.benefit.issued', money: { amountMinor: 2500, currency: 'EUR' } },
    });
    expect(compensationSummary(c)).toBe('issued');
  });

  it('a requested or processing refund shows "Processing" (in flight, not "Being assessed" or "money returned")', () => {
    const requested = buildPublicCase({
      refunds: [{ amount: { amountMinor: 4000, currency: 'EUR' }, status: 'requested', reference: null, simulated: true }],
    });
    expect(compensationSteps(requested)[0]).toMatchObject({ state: 'current', text: { key: 'guest.track.refund.requested' } });
    expect(compensationSummary(requested)).toBe('processing');
    expect(COMPENSATION_CHIP_KEYS[compensationSummary(requested)]).toBe('guest.track.chip.comp_processing');

    const processing = buildPublicCase({
      refunds: [{ amount: { amountMinor: 7317, currency: 'EUR' }, status: 'processing', reference: 'REF-42', simulated: true }],
    });
    expect(compensationSteps(processing)[0]).toMatchObject({ state: 'current', text: { key: 'guest.track.refund.processing' } });
    expect(compensationSummary(processing)).toBe('processing');
  });
});

describe('repair track times (GUEST_STATUS_UX §3.4)', () => {
  it('uses persisted v2 timestamps and keeps the visit time unconfirmed', () => {
    const steps = repairSteps(
      buildPublicCase({
        status: 'service_requested',
        createdAt: '2026-11-28T10:00:00+01:00',
        triage: { state: 'decided', handledBy: 'assistant', decidedAt: '2026-11-28T10:01:00+01:00' },
        services: [{ kind: 'maintenance', status: 'requested', scheduledFor: null, simulated: true, requestedAt: '2026-11-28T10:04:00+01:00' }],
      }),
    );
    expect(steps.map((s) => [s.id, s.state, s.at])).toEqual([
      ['received', 'done', '2026-11-28T10:00:00+01:00'],
      ['triage', 'done', '2026-11-28T10:01:00+01:00'],
      ['service-0', 'current', '2026-11-28T10:04:00+01:00'],
      ['service-0-schedule', 'future', null],
      ['fix', 'future', null],
    ]);
  });

  it('builds past steps only from the public timeline when present (no invented times)', () => {
    const steps = repairSteps(
      buildPublicCase({
        status: 'being_handled',
        triage: { state: 'decided', handledBy: 'assistant', decidedAt: '2026-11-28T10:01:00+01:00' },
        timeline: [
          { id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a51', seq: 1, track: 'general', at: '2026-11-28T10:00:00+01:00', summary: { key: 'guest.timeline.case_created', params: {} } },
          { id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a52', seq: 4, track: 'compensation', at: '2026-11-28T10:02:00+01:00', summary: { key: 'x', params: {} } },
        ],
      }),
    );
    expect(steps[0]).toMatchObject({ state: 'done', at: '2026-11-28T10:00:00+01:00', text: { dynamicKey: 'guest.timeline.case_created' } });
    expect(steps.some((s) => s.text.dynamicKey === 'x')).toBe(false);
    expect(steps.filter((s) => s.state === 'future').every((s) => s.at === null)).toBe(true);
  });

  it('collapses consecutive duplicate generic "Case updated" steps in the same minute/stage while preserving distinct milestones', () => {
    const steps = repairSteps(
      buildPublicCase({
        status: 'escalated_to_team',
        triage: { state: 'decided', handledBy: 'staff_team', decidedAt: '2026-11-28T10:01:00+01:00' },
        timeline: [
          {
            id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a61',
            seq: 1,
            track: 'general',
            at: '2026-11-28T10:00:05+01:00',
            summary: { key: 'guest.updates.case_created', params: {} },
          },
          {
            id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a62',
            seq: 2,
            track: 'general',
            at: '2026-11-28T10:01:05+01:00',
            summary: { key: 'guest.timeline.updated', params: {} },
          },
          {
            id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a63',
            seq: 3,
            track: 'general',
            at: '2026-11-28T10:01:20+01:00',
            summary: { key: 'guest.updates.unknown_internal_a', params: {} },
          },
          {
            id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a64',
            seq: 4,
            track: 'general',
            at: '2026-11-28T10:01:45+01:00',
            summary: { key: 'guest.updates.unknown_internal_b', params: {} },
          },
          {
            id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a65',
            seq: 5,
            track: 'repair',
            at: '2026-11-28T10:01:50+01:00',
            summary: { key: 'guest.updates.service_requested', params: { kind: 'maintenance' } },
          },
          {
            id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a66',
            seq: 6,
            track: 'general',
            at: '2026-11-28T10:01:55+01:00',
            summary: { key: 'guest.updates.escalated_to_team', params: {} },
          },
          {
            id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a67',
            seq: 7,
            track: 'general',
            at: '2026-11-28T10:15:00+01:00',
            summary: { key: 'guest.timeline.updated', params: {} },
          },
          {
            id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a68',
            seq: 8,
            track: 'general',
            at: '2026-11-28T10:30:00+01:00',
            summary: { key: 'guest.timeline.updated', params: {} },
          },
        ],
      }),
    );

    const timelineSteps = steps.filter((s) => s.state === 'done');
    expect(timelineSteps).toHaveLength(6);
    expect(timelineSteps[0]).toMatchObject({
      text: { dynamicKey: 'guest.updates.case_created' },
    });
    expect(timelineSteps[0]?.repeatCount).toBeUndefined();
    // The 3 consecutive generic updates at 10:01 collapse into a single entry with repeatCount = 3.
    expect(timelineSteps[1]).toMatchObject({
      id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a62',
      at: '2026-11-28T10:01:45+01:00',
      text: { dynamicKey: 'guest.timeline.updated' },
      repeatCount: 3,
    });
    // Distinct milestones in the same minute are preserved untouched.
    expect(timelineSteps[2]).toMatchObject({
      text: { dynamicKey: 'guest.updates.service_requested', params: { kind: 'maintenance' } },
    });
    expect(timelineSteps[2]?.repeatCount).toBeUndefined();
    expect(timelineSteps[3]).toMatchObject({
      text: { dynamicKey: 'guest.updates.escalated_to_team' },
    });
    expect(timelineSteps[3]?.repeatCount).toBeUndefined();
    // Separate generic updates 15 minutes apart stay distinct.
    expect(timelineSteps[4]).toMatchObject({
      at: '2026-11-28T10:15:00+01:00',
      text: { dynamicKey: 'guest.timeline.updated' },
    });
    expect(timelineSteps[4]?.repeatCount).toBeUndefined();
    expect(timelineSteps[5]).toMatchObject({
      at: '2026-11-28T10:30:00+01:00',
      text: { dynamicKey: 'guest.timeline.updated' },
    });
    expect(timelineSteps[5]?.repeatCount).toBeUndefined();
  });

  it('recognizes server-emitted guest.updates.* milestones instead of treating them as generic updates (W1-P1)', () => {
    const keys = [
      'guest.updates.first_reply_sent',
      'guest.updates.next_update_scheduled',
      'guest.updates.handled_A_closed',
      'guest.updates.handled_B_handled_fix_pending',
      'guest.updates.handled_C_needs_person',
      'guest.updates.triage_autonomous',
      'guest.updates.triage_auditor_approval',
      'guest.updates.triage_human_escalation',
      'guest.updates.resolution_confirmed',
      'guest.updates.case_reopened',
    ];
    for (const key of keys) {
      expect(isGenericUpdateKey(key), `${key} should be a distinct translated milestone`).toBe(false);
    }
  });
});
