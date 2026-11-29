import { describe, expect, it } from 'vitest';
import { buildPublicCase } from '../__tests__/fixtures';
import {
  collapseRepeatedTrackSteps,
  compensationSteps,
  compensationSummary,
  handledByKey,
  repairSteps,
  repairTone,
  type TrackStepModel,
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

  it('a requested refund is in flight, not "money returned"', () => {
    const c = buildPublicCase({
      refunds: [{ amount: { amountMinor: 4000, currency: 'EUR' }, status: 'requested', reference: null, simulated: true }],
    });
    expect(compensationSteps(c)[0]).toMatchObject({ state: 'current', text: { key: 'guest.track.refund.requested' } });
    expect(compensationSummary(c)).toBe('in_progress');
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

  it('collapses consecutive identical steps into one row with repeatCount and preserves simulated flag', () => {
    const raw: TrackStepModel[] = [
      { id: '1', state: 'done', at: '2026-11-28T10:00:00Z', text: { key: 'guest.timeline.case_created' } },
      { id: '2', state: 'done', at: '2026-11-28T10:01:00Z', text: { key: 'guest.timeline.updated' } },
      { id: '3', state: 'done', at: '2026-11-28T10:02:00Z', text: { key: 'guest.timeline.updated' }, simulated: true },
      { id: '4', state: 'done', at: '2026-11-28T10:03:00Z', text: { key: 'guest.timeline.updated' } },
      { id: '5', state: 'future', at: null, text: { key: 'guest.track.step.fix_future' } },
    ];
    const collapsed = collapseRepeatedTrackSteps(raw, (step) => step.text.key);
    expect(collapsed).toHaveLength(3);
    expect(collapsed[0]).toMatchObject({ id: '1', repeatCount: 1 });
    expect(collapsed[1]).toMatchObject({
      id: '2',
      at: '2026-11-28T10:03:00Z',
      simulated: true,
      repeatCount: 3,
    });
    expect(collapsed[2]).toMatchObject({ id: '5', repeatCount: 1 });
  });
});
