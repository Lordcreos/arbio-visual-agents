import { describe, expect, it } from 'vitest';
import { notificationKindForEvent, PublicCase, toPublicCase, toPublicUpdate, type ActionEvent, type InternalCaseView } from './index.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const now = '2026-11-28T10:00:00+01:00';
const sim = { simulated: true as const, kind: 'maintenance_provider' as const, label: 'Test maintenance provider' };

function view(overrides: Partial<InternalCaseView> = {}): InternalCaseView {
  return {
    case: {
      id: uuid(1),
      organizationId: uuid(2),
      reference: 'ARB-1042',
      conversationId: uuid(3),
      reservationId: uuid(4),
      intakeId: null,
      category: 'apartment_equipment',
      subcategory: 'no_hot_water',
      caseType: 'hot_water',
      playbookId: 'hot_water',
      playbookVersion: 1,
      priority: 'high',
      triageMode: 'autonomous',
      operationalStatus: 'waiting_provider',
      commercialStatus: 'executed',
      controlMode: 'agents',
      waitingReason: 'INTERNAL: Kowalczyk weekend surcharge 180 EUR',
      waitingOn: 'Haustechnik Kowalczyk',
      version: 7,
      createdAt: now,
      updatedAt: now,
      resolvedAt: null,
    },
    triage: {
      id: uuid(5),
      organizationId: uuid(2),
      caseId: uuid(1),
      trigger: 'intake_submitted',
      decision: 'autonomous',
      reason: 'INTERNAL triage reason',
      caseType: 'hot_water',
      matchedRuleIds: ['r-hot-water'],
      confidence: 0.92,
      decidedBy: 'rules',
      startedAt: now,
      decidedAt: now,
      latencyMs: 40,
      deadlineMissed: false,
      caseVersion: 2,
    },
    serviceRequests: [
      {
        id: uuid(6),
        organizationId: uuid(2),
        caseId: uuid(1),
        taskId: uuid(7),
        kind: 'maintenance',
        status: 'requested',
        providerRef: 'tech-1',
        description: 'INTERNAL description',
        scheduledFor: '2026-11-28T16:00:00+01:00',
        acceptedAt: null,
        simulation: sim,
        createdAt: now,
        updatedAt: now,
      },
    ],
    compensations: [
      {
        id: uuid(8),
        organizationId: uuid(2),
        caseId: uuid(1),
        reservationId: uuid(4),
        holderUserId: uuid(9),
        kind: 'coupon',
        value: { amountMinor: 2500, currency: 'EUR' },
        policyId: 'demo_policy',
        policyVersion: 1,
        ruleId: 'hot_water_coupon',
        status: 'issued',
        uniquenessKey: 'case-1:hot_water_coupon',
        code: 'ARB-CPN-1234',
        expiresAt: '2027-02-28T10:00:00+01:00',
        proposedBy: 'compensation',
        approvalRequestId: null,
        blockedReason: null,
        simulation: { simulated: true, kind: 'commercial_policy', label: 'Demo policy' },
        createdAt: now,
        updatedAt: now,
      },
    ],
    refunds: [],
    messages: [
      {
        id: uuid(20),
        organizationId: uuid(2),
        conversationId: uuid(3),
        caseId: uuid(1),
        authorType: 'agent',
        agentId: 'operations',
        authorUserId: null,
        channel: 'chat',
        visibility: 'internal',
        body: 'INTERNAL specialist note',
        clientMessageId: null,
        deliveryStatus: 'sent',
        seq: 2,
        createdAt: now,
      },
      {
        id: uuid(21),
        organizationId: uuid(2),
        conversationId: uuid(3),
        caseId: uuid(1),
        authorType: 'agent',
        agentId: 'concierge',
        authorUserId: null,
        channel: 'chat',
        visibility: 'public',
        body: 'I have requested maintenance.',
        clientMessageId: null,
        deliveryStatus: 'sent',
        seq: 1,
        createdAt: now,
      },
    ],
    ...overrides,
  };
}

describe('toPublicCase (AC17, AC07, AC10)', () => {
  it('never leaks internal text', () => {
    const json = JSON.stringify(toPublicCase(view()));
    expect(json).not.toContain('INTERNAL');
    expect(json).not.toContain('confidence');
    expect(json).not.toContain('Kowalczyk');
  });

  it('hides scheduled time until the service is accepted', () => {
    const p = toPublicCase(view());
    expect(p.status).toBe('service_requested');
    expect(p.services[0]?.scheduledFor).toBeNull();
    const accepted = view();
    accepted.serviceRequests[0] = { ...accepted.serviceRequests[0]!, status: 'accepted', acceptedAt: now };
    const q = toPublicCase(accepted);
    expect(q.status).toBe('service_confirmed');
    expect(q.services[0]?.scheduledFor).toBe('2026-11-28T16:00:00+01:00');
  });

  it('shows an issued coupon while the repair is still open', () => {
    const p = toPublicCase(view());
    expect(p.benefits[0]).toMatchObject({ status: 'issued', code: 'ARB-CPN-1234' });
    expect(p.status).not.toBe('resolved');
    expect(p.simulatedLabels).toEqual(['commercial_policy', 'maintenance_provider']);
  });

  it('does not reveal amount or code before issuance', () => {
    const v = view();
    v.compensations[0] = { ...v.compensations[0]!, status: 'pending_approval', code: null };
    const p = toPublicCase(v);
    expect(p.benefits[0]).toMatchObject({ status: 'under_review', value: null, code: null });
  });

  it('reports triage honestly while pending and after takeover', () => {
    expect(toPublicCase(view({ triage: null })).triage.state).toBe('pending');
    const v = view();
    v.case = { ...v.case, controlMode: 'human' };
    expect(toPublicCase(v).status).toBe('human_agent');
  });

  it('only returns public messages in seq order and the schema is strict', () => {
    const p = toPublicCase(view());
    expect(p.messages.map((m) => m.body)).toEqual(['I have requested maintenance.']);
    expect(PublicCase.safeParse({ ...p, internalNotes: 'x' }).success).toBe(false);
  });

  it('gives resolved and reopened precedence over human_agent controlMode (W1-B2)', () => {
    const resolvedHuman = view();
    resolvedHuman.case = {
      ...resolvedHuman.case,
      operationalStatus: 'resolved',
      controlMode: 'human',
      resolvedAt: now,
    };
    const pResolved = toPublicCase(resolvedHuman);
    expect(pResolved.status).toBe('resolved');
    expect(pResolved.humanInControl).toBe(false);
    expect(pResolved.handling?.currentStep).toBe('resolved');
    expect(pResolved.canReopen).toBe(true);
    expect(pResolved.canConfirmResolution).toBe(true);

    const reopenedHuman = view();
    reopenedHuman.case = {
      ...reopenedHuman.case,
      operationalStatus: 'reopened',
      controlMode: 'human',
      resolvedAt: null,
    };
    const pReopened = toPublicCase(reopenedHuman);
    expect(pReopened.status).toBe('reopened');
  });

  it('maps conversation.takeover_ended to a neutral update so human_joined never sticks after hand-back (W2-I6)', () => {
    const baseEv: ActionEvent = {
      id: uuid(50),
      seq: 10,
      organizationId: uuid(2),
      conversationId: uuid(3),
      caseId: uuid(1),
      taskId: null,
      runId: null,
      parentRunId: null,
      actor: { type: 'user', userId: uuid(9), role: 'auditor' },
      type: 'conversation.takeover_ended',
      targetRef: `case:${uuid(1)}`,
      tool: 'release_conversation_control',
      status: 'ok',
      publicSummary: { key: 'guest.updates.human_takeover_ended', params: {} },
      payload: { auditorUserId: uuid(9), controlVersion: 2, summary: 'Handed back' },
      caseVersion: 8,
      createdAt: now,
    };
    expect(notificationKindForEvent(baseEv)).toBe('heartbeat_update');
    expect(toPublicUpdate(baseEv)?.notificationKind).toBe('heartbeat_update');
  });

  it('persists resolution confirmation + rating and resets canConfirmResolution after reopen cycle (W1-B3 + W1-I3)', () => {
    const resolved = view();
    resolved.case = { ...resolved.case, operationalStatus: 'resolved', resolvedAt: '2026-11-28T10:00:00+01:00' };

    // Confirmed via explicit view fields (from public.evidence)
    const confirmed = toPublicCase({
      ...resolved,
      resolutionConfirmedAt: '2026-11-28T10:05:00+01:00',
      resolutionRating: 5,
    });
    expect(confirmed.canConfirmResolution).toBe(false);
    expect(confirmed.resolutionConfirmedAt).toBe('2026-11-28T10:05:00+01:00');
    expect(confirmed.resolutionRating).toBe(5);

    // Confirmed via events -> reopened -> re-resolved resets canConfirmResolution back to true
    const makeEv = (seq: number, type: ActionEvent['type'], payload: Record<string, unknown>, createdAt: string): ActionEvent => ({
      id: uuid(100 + seq),
      seq,
      organizationId: uuid(2),
      conversationId: uuid(3),
      caseId: uuid(1),
      taskId: null,
      runId: null,
      parentRunId: null,
      actor: { type: 'user', userId: uuid(9), role: 'guest' },
      type,
      targetRef: `case:${uuid(1)}`,
      tool: null,
      status: 'ok',
      publicSummary: null,
      payload,
      caseVersion: seq,
      createdAt,
    });

    const cycle1Confirmed = toPublicCase({
      ...resolved,
      events: [
        makeEv(1, 'case.resolved', { evidenceIds: [uuid(80)] }, '2026-11-28T10:00:00+01:00'),
        makeEv(2, 'guest.resolution_feedback', { outcome: 'confirmed', evidenceId: uuid(81), reopened: false, rating: 4 }, '2026-11-28T10:05:00+01:00'),
      ],
    });
    expect(cycle1Confirmed.canConfirmResolution).toBe(false);
    expect(cycle1Confirmed.resolutionRating).toBe(4);

    const cycle2ReResolved = toPublicCase({
      ...resolved,
      case: { ...resolved.case, resolvedAt: '2026-11-28T12:00:00+01:00' },
      events: [
        makeEv(1, 'case.resolved', { evidenceIds: [uuid(80)] }, '2026-11-28T10:00:00+01:00'),
        makeEv(2, 'guest.resolution_feedback', { outcome: 'confirmed', evidenceId: uuid(81), reopened: false, rating: 4 }, '2026-11-28T10:05:00+01:00'),
        makeEv(3, 'case.reopened', { reason: 'guest_reported_still_broken' }, '2026-11-28T11:00:00+01:00'),
        makeEv(4, 'case.resolved', { evidenceIds: [uuid(82)] }, '2026-11-28T12:00:00+01:00'),
      ],
    });
    expect(cycle2ReResolved.canConfirmResolution).toBe(true);
    expect(cycle2ReResolved.resolutionConfirmedAt).toBeNull();
    expect(cycle2ReResolved.resolutionRating).toBeNull();
  });
});
