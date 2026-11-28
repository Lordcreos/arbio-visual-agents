import { describe, expect, it } from 'vitest';
import { PublicCase, toPublicCase, type InternalCaseView } from './index.js';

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
});
