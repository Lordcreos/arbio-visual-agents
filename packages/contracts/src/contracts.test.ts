import { describe, expect, it } from 'vitest';
import {
  AGENT_IDS,
  AGENT_TOOL_PERMISSIONS,
  AGENTS,
  CaseTriagedPayload,
  EVENT_TYPES,
  EVENT_TYPES as ALL_EVENTS,
  Message,
  ReviewDecisionInput,
  TOOL_NAMES,
  TOOL_SCHEMAS,
  TriageDecision,
  agentMayUse,
  parseEventPayload,
  toKanbanColumn,
  OPERATIONAL_STATUSES,
} from './index.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const now = '2026-11-28T10:00:00+01:00';

describe('agents', () => {
  it('agent identities follow the registry roster, not a fixed count (AC05 v0.8)', () => {
    expect(Object.keys(AGENTS)).toEqual([...AGENT_IDS]);
    for (const id of AGENT_IDS) expect(AGENTS[id].id).toBe(id);
  });

  it('only the Concierge speaks to the guest and publishes updates', () => {
    expect(AGENT_IDS.filter((a) => AGENTS[a].speaksToGuest)).toEqual(['concierge']);
    expect(AGENT_IDS.filter((a) => agentMayUse(a, 'publish_customer_update'))).toEqual(['concierge']);
  });

  it('no agent may record service acceptance, decide reviews or take control', () => {
    for (const a of AGENT_IDS) {
      for (const t of ['record_service_acceptance', 'record_review_decision', 'take_conversation_control', 'triage_case'] as const) {
        expect(AGENT_TOOL_PERMISSIONS[a]).not.toContain(t);
      }
    }
  });

  it('every tool has input and output schemas', () => {
    expect(Object.keys(TOOL_SCHEMAS).sort()).toEqual([...TOOL_NAMES].sort());
  });
});

describe('messages', () => {
  const base = {
    id: uuid(1),
    organizationId: uuid(2),
    conversationId: uuid(3),
    caseId: null,
    authorUserId: null,
    channel: 'chat' as const,
    body: 'hello',
    clientMessageId: null,
    deliveryStatus: 'sent' as const,
    seq: 1,
    createdAt: now,
  };
  it('rejects a public message from a specialist agent', () => {
    expect(Message.safeParse({ ...base, authorType: 'agent', agentId: 'operations', visibility: 'public' }).success).toBe(false);
    expect(Message.safeParse({ ...base, authorType: 'agent', agentId: 'operations', visibility: 'internal' }).success).toBe(true);
    expect(Message.safeParse({ ...base, authorType: 'agent', agentId: 'concierge', visibility: 'public' }).success).toBe(true);
  });
});

describe('reviews', () => {
  it('requires a reason unless approving', () => {
    const b = { requestId: uuid(1), expectedProposalVersion: 1, idempotencyKey: 'decision-key-1' };
    expect(ReviewDecisionInput.safeParse({ ...b, decision: 'approve', reason: null }).success).toBe(true);
    expect(ReviewDecisionInput.safeParse({ ...b, decision: 'reject', reason: null }).success).toBe(false);
    expect(ReviewDecisionInput.safeParse({ ...b, decision: 'request_changes', reason: 'wrong amount' }).success).toBe(true);
  });
});

describe('triage', () => {
  const decision = {
    id: uuid(10),
    organizationId: uuid(2),
    caseId: uuid(11),
    trigger: 'intake_submitted',
    decision: 'human_escalation',
    reason: 'no decision within 60s',
    caseType: null,
    matchedRuleIds: [],
    confidence: 0,
    decidedBy: 'timeout_failsafe',
    startedAt: now,
    decidedAt: '2026-11-28T10:01:00+01:00',
    latencyMs: 60_000,
    deadlineMissed: false,
    caseVersion: 1,
  };
  it('accepts a failsafe escalation', () => {
    expect(TriageDecision.safeParse(decision).success).toBe(true);
  });
  it('rejects a failsafe that does not escalate', () => {
    expect(TriageDecision.safeParse({ ...decision, decision: 'autonomous' }).success).toBe(false);
  });
  it('case.triaged is a typed event', () => {
    expect(ALL_EVENTS).toContain('case.triaged');
    expect(() => parseEventPayload('case.triaged', { decision: 'autonomous' })).toThrow();
    expect(
      CaseTriagedPayload.safeParse({
        triageId: uuid(10),
        startedAt: now,
        decidedAt: now,
        latencyMs: 120,
        decision: 'autonomous',
        reason: 'rule hot_water',
        caseType: 'hot_water',
        confidence: 0.9,
        decidedBy: 'rules',
        deadlineMissed: false,
      }).success,
    ).toBe(true);
  });
});

describe('kanban', () => {
  it('maps every operational status to a column', () => {
    for (const s of OPERATIONAL_STATUSES) expect(toKanbanColumn(s)).toBeTypeOf('string');
    expect(toKanbanColumn('waiting_provider')).toBe('waiting');
    expect(toKanbanColumn('reopened')).toBe('in_progress');
  });
  it('event catalog includes the PRD §10 minimum', () => {
    for (const t of [
      'intake.submitted',
      'task.delegated',
      'service.requested',
      'service.accepted',
      'compensation.issued',
      'approval.requested',
      'review.approved',
      'human.escalated',
      'conversation.takeover_started',
      'refund.requested',
      'message.sent',
      'verification.failed',
      'case.resolved',
      'run.failed',
    ]) {
      expect(EVENT_TYPES).toContain(t);
    }
  });
});
