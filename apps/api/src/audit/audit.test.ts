import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildStructuredServiceDescription,
  formatHumanRefLabel,
  isPlaybookDirectiveText,
  replaceRawRefsInText,
} from '../engine/ref-labels.js';
import type { PendingEventInput, ToolTxContext } from '../tools/types.js';
import { evaluateAvailability } from './queues.js';
import { loadAuditBoard } from './read-models.js';
import {
  clearReviewDecidedListeners,
  onReviewDecided,
  registerReviewDecidedListener,
  type ReviewDecidedNotification,
} from './review-hook.js';
import { auditRecordServiceAcceptanceHandler } from './tools.js';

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

describe('auditRecordServiceAcceptanceHandler service completion transition', () => {
  const orgId = '00000000-0000-4000-a000-000000000001';
  const caseId = '00000000-0000-4000-8000-000000000010';
  const convId = '00000000-0000-4000-8000-000000000011';
  const taskId = '00000000-0000-4000-8000-000000000012';
  const srId = '00000000-0000-4000-8000-000000000013';
  const auditorId = '00000000-0000-4000-b000-000000000002';

  it('transitions a non-resolved case (even from in_progress) to verifying on outcome=completed when no open services or pending approvals remain', async () => {
    const caseUpdates: string[] = [];
    const emitted: PendingEventInput[] = [];
    const tx = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join(' ');
        if (q.includes('from public.cases c')) {
          return [{ id: caseId, conversation_id: convId, version: 3, operational_status: 'in_progress' }];
        }
        if (q.includes('from public.service_requests') && q.includes('for update')) {
          return [
            {
              id: srId,
              case_id: caseId,
              task_id: taskId,
              status: 'scheduled',
              provider_ref: 'maint-1',
              scheduled_for: null,
              accepted_at: new Date(),
              simulation: null,
            },
          ];
        }
        if (q.includes('insert into public.evidence')) {
          return [{ id: '00000000-0000-4000-8000-000000000099' }];
        }
        if (q.includes('update public.cases')) {
          caseUpdates.push(q);
          return [{ version: 4 }];
        }
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as ToolTxContext<'record_service_acceptance'>['tx'];

    const res = await auditRecordServiceAcceptanceHandler({
      tx,
      organizationId: orgId,
      actorRole: 'auditor',
      lockedCase: null,
      envelope: {
        tool: 'record_service_acceptance',
        idempotencyKey: 'idem-svc-complete-1',
        organizationId: orgId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId: auditorId },
        input: {},
      },
      input: {
        serviceRequestId: srId,
        outcome: 'completed',
        scheduledFor: null,
        note: 'Boiler replaced and tested',
      },
      emitEvent: (ev) => emitted.push(ev),
      enqueueOutbox: () => undefined,
    });

    expect(res.kind).toBe('ok');
    expect(caseUpdates.some((q) => q.includes("operational_status = 'verifying'"))).toBe(true);
    expect(caseUpdates.some((q) => q.includes('waiting_reason = null'))).toBe(true);
    const completedEv = emitted.find((e) => e.type === 'service.completed');
    expect(completedEv?.publicSummary).toEqual({ key: 'guest.updates.service_completed', params: {} });
  });

  it('does not transition to verifying when another open service request still exists', async () => {
    const caseUpdates: string[] = [];
    const tx = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join(' ');
        if (q.includes('from public.cases c')) {
          return [{ id: caseId, conversation_id: convId, version: 3, operational_status: 'waiting_provider' }];
        }
        if (q.includes('from public.service_requests') && q.includes('for update')) {
          return [
            {
              id: srId,
              case_id: caseId,
              task_id: taskId,
              status: 'scheduled',
              provider_ref: 'maint-1',
              scheduled_for: null,
              accepted_at: new Date(),
              simulation: null,
            },
          ];
        }
        if (q.includes('select 1 as ok') && q.includes('from public.service_requests')) {
          return [{ ok: 1 }];
        }
        if (q.includes('insert into public.evidence')) {
          return [{ id: '00000000-0000-4000-8000-000000000099' }];
        }
        if (q.includes('update public.cases')) {
          caseUpdates.push(q);
          return [{ version: 4 }];
        }
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as ToolTxContext<'record_service_acceptance'>['tx'];

    const res = await auditRecordServiceAcceptanceHandler({
      tx,
      organizationId: orgId,
      actorRole: 'auditor',
      lockedCase: null,
      envelope: {
        tool: 'record_service_acceptance',
        idempotencyKey: 'idem-svc-complete-2',
        organizationId: orgId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId: auditorId },
        input: {},
      },
      input: {
        serviceRequestId: srId,
        outcome: 'completed',
        scheduledFor: null,
        note: 'First visit completed',
      },
      emitEvent: () => undefined,
      enqueueOutbox: () => undefined,
    });

    expect(res.kind).toBe('ok');
    expect(caseUpdates.some((q) => q.includes("operational_status = 'verifying'"))).toBe(false);
  });
});

describe('W2-I3 + W2-I7: human-readable provider/team labels & structured service descriptions', () => {
  it('resolves 24-hex ObjectIds and prp-*:role refs to human labels and never emits raw 24-hex IDs', () => {
    const dir = new Map<string, string>([
      ['9b16942684b928b98f33f5f4', 'Property Management Berlin'],
      ['6213096e4461829f8814e3d4', 'Guest Communication'],
    ]);

    expect(formatHumanRefLabel('9b16942684b928b98f33f5f4', dir, 'maintenance')).toBe(
      'Property Management Berlin',
    );
    expect(formatHumanRefLabel('prp-0efd576848a5:property_manager_external', dir, 'building_management')).toBe(
      'Building Management',
    );
    // Unmapped 24-hex falls back cleanly by service kind (never raw hex)
    const fallback = formatHumanRefLabel('abcdef0123456789abcdef01', dir, 'maintenance');
    expect(fallback).toBe('Local Maintenance Partner');
    expect(fallback).not.toMatch(/[0-9a-f]{24}/i);

    expect(
      replaceRawRefsInText('routed via rule compensation_and_payments to 6213096e4461829f8814e3d4', dir),
    ).toBe('routed via rule compensation_and_payments to Guest Communication');
  });

  it('detects leaked routing.yaml playbook directives and builds clean structured service descriptions', () => {
    expect(
      isPlaybookDirectiveText(
        "If an in-unit hardware fault is confirmed, open a maintenance request to the city's Property Management team in routing.yaml... Do NOT dispatch an electrician for an upstream ISP outa",
      ),
    ).toBe(true);
    expect(
      isPlaybookDirectiveText(
        "Log a building_management service request to the property's external building management target in routing.yaml",
      ),
    ).toBe(true);

    const desc = buildStructuredServiceDescription({
      category: 'apartment_equipment',
      subcategory: 'no_hot_water',
      unitName: 'Balcony 21',
      locationInBuilding: 'Front building 2nd floor',
      caseReference: 'TST-1115',
      symptom: 'No hot water in the shower since 08:00.',
    });
    expect(desc).toContain('Apartment equipment (no hot water)');
    expect(desc).toContain('Balcony 21');
    expect(desc).toContain('TST-1115');
    expect(desc).toContain('No hot water in the shower since 08:00');
    expect(desc).not.toContain('routing.yaml');
    expect(isPlaybookDirectiveText(desc)).toBe(false);
  });

  it('W2-B4: orders pendingReviews newest-first with caseReference and backfills missing review cases into board.cases', async () => {
    const orgId = '00000000-0000-4000-a000-000000000001';
    const auditorId = '00000000-0000-4000-b000-000000000002';
    const recentCaseId = '00000000-0000-4000-8000-000000000101';
    const olderReviewCaseId = '00000000-0000-4000-8000-000000000102';
    const reviewId = '00000000-0000-4000-8000-000000000201';
    const now = new Date('2026-11-29T08:00:00Z');
    let approvalOrderQuery = '';

    const makeCaseRow = (id: string, ref: string, waitingOn: string | null) => ({
      id,
      organization_id: orgId,
      reference: ref,
      conversation_id: '00000000-0000-4000-8000-000000000301',
      reservation_id: '00000000-0000-4000-8000-000000000401',
      intake_id: null,
      category: 'wifi',
      subcategory: null,
      case_type: 'wifi_outage',
      playbook_id: 'wifi_outage',
      playbook_version: 1,
      priority: 'high',
      triage_mode: 'auditor_approval',
      operational_status: 'awaiting_review',
      commercial_status: 'pending_approval',
      control_mode: 'agents',
      waiting_reason: 'Awaiting provider confirmation (9b16942684b928b98f33f5f4)',
      waiting_on: waitingOn,
      version: 2,
      created_at: now,
      updated_at: now,
      resolved_at: null,
      unit_name: 'Balcony 21',
      guest_json: { fullName: 'Dev Guest' },
    });

    const fakeSql = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join(' ');
        if (q.includes('information_schema')) return [];
        if (q.includes('from public.approval_requests ar')) {
          approvalOrderQuery = q;
          return [
            {
              id: reviewId,
              organization_id: orgId,
              case_id: olderReviewCaseId,
              case_reference: 'ARB-1116',
              task_id: null,
              run_id: null,
              requested_by_agent: 'compensation',
              action: 'request_refund',
              params: { amountMinor: 7317, currency: 'EUR' },
              summary: 'Refund 73.17 EUR',
              proposal_hash: '0123456789abcdef0123456789abcdef',
              proposal_version: 1,
              policy_id: 'policy-1',
              policy_version: 1,
              evidence_ids: [],
              verifier_result: { passed: true, reasons: [] },
              status: 'pending',
              created_at: now,
              decided_at: null,
            },
          ];
        }
        if (q.includes('from public.cases c') && q.includes('limit 200')) {
          return [makeCaseRow(recentCaseId, 'ARB-2558', '9b16942684b928b98f33f5f4')];
        }
        if (q.includes('from public.cases c') && q.includes('c.id = any')) {
          return [makeCaseRow(olderReviewCaseId, 'ARB-1116', 'prp-0efd576848a5:property_manager_external')];
        }
        if (q.includes('from public.staff_members') && !q.includes('active = true')) {
          return [{ external_ref: '9b16942684b928b98f33f5f4', name: 'Property Management Berlin' }];
        }
        if (q.includes('max(seq)')) return [{ max_seq: '42' }];
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as Parameters<typeof loadAuditBoard>[0];

    const board = await loadAuditBoard(fakeSql, { organizationId: orgId, auditorUserId: auditorId });
    expect(approvalOrderQuery).toMatch(/order by ar\.created_at desc/i);
    expect(board.pendingReviews[0]?.caseReference).toBe('ARB-1116');
    expect(board.cases.map((c) => c.case.id)).toContain(olderReviewCaseId);
    // W2-I3: waitingOn & waitingReason resolved to clean labels (zero raw 24-hex / prp-*:role)
    const c1 = board.cases.find((c) => c.case.id === recentCaseId);
    const c2 = board.cases.find((c) => c.case.id === olderReviewCaseId);
    expect(c1?.case.waitingOn).toBe('Property Management Berlin');
    expect(c1?.case.waitingReason).toBe('Awaiting provider confirmation (Property Management Berlin)');
    expect(c2?.case.waitingOn).toBe('Building Management');
  });
});
