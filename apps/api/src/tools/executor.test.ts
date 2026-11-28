import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Role } from '@arbio/contracts';
import type { TransactionSql } from '../db.js';
import { createLogger } from '../logger.js';
import { canonicalJson, createToolExecutor } from './executor.js';
import { createToolRegistry } from './registry.js';
import type {
  ActionEventInsert,
  IdempotencyRecord,
  LockedCaseRow,
  OutboxMessageInsert,
  ToolPrincipal,
  ToolTransactionRunner,
  ToolTxSession,
} from './types.js';

const ORG_A = '00000000-0000-4000-a000-000000000001';
const ORG_B = '00000000-0000-4000-a000-000000000002';
const CASE_A = '00000000-0000-4000-8000-000000000001';
const CONV_A = '00000000-0000-4000-8000-000000000002';
const RSV_A = '00000000-0000-4000-8000-000000000003';
const RUN_1 = '00000000-0000-4000-8000-000000000004';
const RUN_2 = '00000000-0000-4000-8000-000000000005';
const GUEST_USER = '00000000-0000-4000-b000-000000000001';
const AUDITOR_USER = '00000000-0000-4000-b000-000000000002';
const HUMAN_TASK_ID = '00000000-0000-4000-9000-000000000001';
const APPROVAL_ID = '00000000-0000-4000-9000-000000000002';

const GUEST_PRINCIPAL: ToolPrincipal = { kind: 'user', userId: GUEST_USER, organizationId: ORG_A, role: 'guest' };
const AUDITOR_PRINCIPAL: ToolPrincipal = {
  kind: 'user',
  userId: AUDITOR_USER,
  organizationId: ORG_A,
  role: 'auditor',
};
const OTHER_GUEST = '00000000-0000-4000-b000-000000000009';

interface InMemoryState {
  profiles: Map<string, { organizationId: string; role: Role }>;
  cases: Map<string, LockedCaseRow>;
  idempotency: Map<string, IdempotencyRecord>;
  events: (ActionEventInsert & { id: string })[];
  outbox: (OutboxMessageInsert & { id: string })[];
  effects: string[];
}

function cloneState(state: InMemoryState): InMemoryState {
  return {
    profiles: new Map([...state.profiles.entries()].map(([k, v]) => [k, { ...v }])),
    cases: new Map([...state.cases.entries()].map(([k, v]) => [k, { ...v }])),
    idempotency: new Map([...state.idempotency.entries()].map(([k, v]) => [k, structuredClone(v)])),
    events: structuredClone(state.events),
    outbox: structuredClone(state.outbox),
    effects: [...state.effects],
  };
}

function createInMemoryRunner(initial?: Partial<InMemoryState>): {
  state: InMemoryState;
  runner: ToolTransactionRunner;
} {
  let state: InMemoryState = {
    profiles: new Map([
      [GUEST_USER, { organizationId: ORG_A, role: 'guest' }],
      [AUDITOR_USER, { organizationId: ORG_A, role: 'auditor' }],
    ]),
    cases: new Map([
      [
        CASE_A,
        {
          id: CASE_A,
          organizationId: ORG_A,
          conversationId: CONV_A,
          reservationId: RSV_A,
          reference: 'ARB-1001',
          operationalStatus: 'new',
          commercialStatus: 'not_assessed',
          controlMode: 'agents',
          version: 0,
        },
      ],
    ]),
    idempotency: new Map(),
    events: [],
    outbox: [],
    effects: [],
    ...initial,
  };

  const runner: ToolTransactionRunner = {
    async runInTransaction<T>(fn: (session: ToolTxSession) => Promise<T>): Promise<T> {
      const draft = cloneState(state);

      const session: ToolTxSession = {
        // Unit-test stub: exposes draft.effects via cast for simulating domain writes inside the tx
        tx: { __draft: draft } as unknown as TransactionSql,

        async verifyGuestOwnership({ userId, organizationId, caseId, reservationId, conversationId }) {
          if (organizationId !== ORG_A || userId !== GUEST_USER) return false;
          if (caseId !== null && caseId !== CASE_A) return false;
          if (reservationId !== null && reservationId !== RSV_A) return false;
          if (conversationId !== null && conversationId !== CONV_A) return false;
          return true;
        },

        async lockConversationInOrg(conversationId, organizationId) {
          return conversationId === CONV_A && organizationId === ORG_A ? { id: CONV_A } : null;
        },

        async loadUserProfileInOrg(userId, organizationId) {
          const p = draft.profiles.get(userId);
          if (!p || p.organizationId !== organizationId) return null;
          return { role: p.role };
        },

        async reserveIdempotencyKey({ organizationId, key, tool, requestHash }) {
          const composite = `${organizationId}:${key}`;
          const existing = draft.idempotency.get(composite);
          if (existing) {
            return { acquired: false, existing };
          }
          draft.idempotency.set(composite, { tool, requestHash, result: null });
          return { acquired: true };
        },

        async completeIdempotencyKey({ organizationId, key, result }) {
          const composite = `${organizationId}:${key}`;
          const existing = draft.idempotency.get(composite);
          if (existing) {
            existing.result = result;
          }
        },

        async lockCaseInOrg(caseId, organizationId) {
          const row = draft.cases.get(caseId);
          if (!row || row.organizationId !== organizationId) return null;
          return { ...row };
        },

        async incrementCaseVersion(caseId, organizationId) {
          const row = draft.cases.get(caseId);
          if (!row || row.organizationId !== organizationId) {
            throw new Error('Case not found in organization');
          }
          row.version += 1;
          return row.version;
        },

        async insertActionEvents(events) {
          const ids: string[] = [];
          for (const ev of events) {
            const id = randomUUID();
            draft.events.push({ ...ev, id });
            ids.push(id);
          }
          return ids;
        },

        async insertOutboxMessages(messages) {
          const ids: string[] = [];
          for (const msg of messages) {
            const id = randomUUID();
            draft.outbox.push({ ...msg, id });
            ids.push(id);
          }
          return ids;
        },
      };

      const result = await fn(session);
      // Commit only when fn resolves without throwing
      state.profiles = draft.profiles;
      state.cases = draft.cases;
      state.idempotency = draft.idempotency;
      state.events = draft.events;
      state.outbox = draft.outbox;
      state.effects = draft.effects;
      return result;
    },
  };

  return { state, runner };
}

describe('tool executor', () => {
  it('canonicalizes JSON keys deterministically', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(
      canonicalJson({ a: { c: 3, d: 2 }, b: 1 }),
    );
  });

  it('rejects invalid input against contract Zod schemas before hitting the DB', async () => {
    const { state, runner } = createInMemoryRunner();
    const registry = createToolRegistry();
    const executor = createToolExecutor({ runner, registry, logger: createLogger(() => undefined) });

    const invalidInput = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: 'idem-invalid-001',
      organizationId: ORG_A,
      caseId: CASE_A,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'concierge', runId: RUN_1 },
      input: { caseId: CASE_A, reason: '', queue: '' },
    });

    expect(invalidInput.status).toBe('invalid');
    expect(state.events).toHaveLength(0);
    expect(state.idempotency.size).toBe(0);
  });

  it('rejects envelope.caseId and input.caseId mismatch as invalid', async () => {
    const { runner } = createInMemoryRunner();
    const registry = createToolRegistry();
    const executor = createToolExecutor({ runner, registry, logger: createLogger(() => undefined) });

    const otherCaseId = '00000000-0000-4000-8000-000000000099';
    const result = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: 'idem-mismatch-001',
      organizationId: ORG_A,
      caseId: CASE_A,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'concierge', runId: RUN_1 },
      input: { caseId: otherCaseId, reason: 'Urgent safety issue', queue: 'guest_experience' },
    });

    expect(result.status).toBe('invalid');
  });

  it('denies agents and users lacking permission in AGENT_TOOL_PERMISSIONS / ROLE_TOOL_PERMISSIONS', async () => {
    const { state, runner } = createInMemoryRunner();
    const registry = createToolRegistry();
    const handlerSpy = vi.fn();
    registry.register('escalate_to_human', async () => {
      handlerSpy();
      return { kind: 'ok', output: { humanTaskId: HUMAN_TASK_ID } };
    });

    const executor = createToolExecutor({ runner, registry, logger: createLogger(() => undefined) });

    // Operations agent cannot call escalate_to_human
    const agentDenied = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: 'idem-denied-agent-001',
      organizationId: ORG_A,
      caseId: CASE_A,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'operations', runId: RUN_1 },
      input: { caseId: CASE_A, reason: 'Need human', queue: 'guest_experience' },
    });
    expect(agentDenied.status).toBe('denied');

    // Guest user cannot call escalate_to_human
    const guestDenied = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: 'idem-denied-guest-001',
      organizationId: ORG_A,
      caseId: CASE_A,
      expectedCaseVersion: 0,
      actor: { type: 'user', userId: GUEST_USER },
      input: { caseId: CASE_A, reason: 'Need human', queue: 'guest_experience' },
    }, GUEST_PRINCIPAL);
    expect(guestDenied.status).toBe('denied');

    // System actor cannot call non-system tools
    const systemDenied = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: 'idem-denied-system-001',
      organizationId: ORG_A,
      caseId: CASE_A,
      expectedCaseVersion: 0,
      actor: { type: 'system', component: 'worker' },
      input: { caseId: CASE_A, reason: 'Need human', queue: 'guest_experience' },
    });
    expect(systemDenied.status).toBe('denied');

    expect(handlerSpy).not.toHaveBeenCalled();
    expect(state.events).toHaveLength(0);
    expect(state.idempotency.size).toBe(0);
  });

  it('denies cross-organization access to cases even for an authorized agent', async () => {
    const { state, runner } = createInMemoryRunner();
    const registry = createToolRegistry();
    const handlerSpy = vi.fn();
    registry.register('escalate_to_human', async () => {
      handlerSpy();
      return { kind: 'ok', output: { humanTaskId: HUMAN_TASK_ID } };
    });

    const executor = createToolExecutor({ runner, registry, logger: createLogger(() => undefined) });

    // CASE_A belongs to ORG_A, caller tries ORG_B
    const crossOrg = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: 'idem-cross-org-001',
      organizationId: ORG_B,
      caseId: CASE_A,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'concierge', runId: RUN_1 },
      input: { caseId: CASE_A, reason: 'Cross tenant attempt', queue: 'guest_experience' },
    });

    expect(crossOrg.status).toBe('denied');
    expect(handlerSpy).not.toHaveBeenCalled();
    expect(state.idempotency.size).toBe(0);
  });

  it('executes effect + event + outbox + version bump atomically and replays idempotently', async () => {
    const { state, runner } = createInMemoryRunner();
    const registry = createToolRegistry();
    const handlerSpy = vi.fn(async (ctx: Parameters<Parameters<typeof registry.register<'escalate_to_human'>>[1]>[0]) => {
      const draft = (ctx.tx as unknown as { __draft: InMemoryState }).__draft;
      draft.effects.push(`human_task:${HUMAN_TASK_ID}`);
      ctx.emitEvent({
        type: 'human.escalated',
        payload: { humanTaskId: HUMAN_TASK_ID, queue: ctx.input.queue },
      });
      ctx.enqueueOutbox({
        destination: 'staff_notification',
        dedupeKey: `escalate:${ctx.envelope.idempotencyKey}`,
        payload: { caseId: ctx.input.caseId },
      });
      return { kind: 'ok' as const, output: { humanTaskId: HUMAN_TASK_ID } };
    });
    registry.register('escalate_to_human', handlerSpy);

    const executor = createToolExecutor({ runner, registry, logger: createLogger(() => undefined) });

    // 1. First execution
    const first = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: 'idem-escalate-001',
      organizationId: ORG_A,
      caseId: CASE_A,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'concierge', runId: RUN_1 },
      input: { caseId: CASE_A, reason: 'Gas smell reported', queue: 'emergency' },
    });

    expect(first.status).toBe('ok');
    if (first.status !== 'ok') throw new Error('expected ok');
    expect(first.replayed).toBe(false);
    expect(first.caseVersion).toBe(1);
    expect(first.eventIds).toHaveLength(1);
    expect(first.output).toEqual({ humanTaskId: HUMAN_TASK_ID });
    expect(state.effects).toEqual([`human_task:${HUMAN_TASK_ID}`]);
    expect(state.events).toHaveLength(1);
    expect(state.outbox).toHaveLength(1);
    expect(state.cases.get(CASE_A)?.version).toBe(1);

    // 2. Idempotent replay (same key, same payload, even after version bumped & with a retry runId)
    const replay = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: 'idem-escalate-001',
      organizationId: ORG_A,
      caseId: CASE_A,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'concierge', runId: RUN_2 },
      input: { caseId: CASE_A, reason: 'Gas smell reported', queue: 'emergency' },
    });

    expect(replay.status).toBe('ok');
    if (replay.status !== 'ok') throw new Error('expected ok');
    expect(replay.replayed).toBe(true);
    expect(replay.caseVersion).toBe(1);
    expect(replay.eventIds).toEqual(first.eventIds);
    expect(handlerSpy).toHaveBeenCalledTimes(1);
    expect(state.effects).toHaveLength(1);
    expect(state.events).toHaveLength(1);
    expect(state.cases.get(CASE_A)?.version).toBe(1);

    // 3. Reusing the same idempotencyKey with a different payload => invalid
    const mismatch = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: 'idem-escalate-001',
      organizationId: ORG_A,
      caseId: CASE_A,
      expectedCaseVersion: 1,
      actor: { type: 'agent', agentId: 'concierge', runId: RUN_2 },
      input: { caseId: CASE_A, reason: 'Different reason', queue: 'emergency' },
    });
    expect(mismatch.status).toBe('invalid');
  });

  it('returns typed conflict on stale caseVersion without mutating state', async () => {
    const { state, runner } = createInMemoryRunner();
    state.cases.get(CASE_A)!.version = 3;

    const registry = createToolRegistry();
    const handlerSpy = vi.fn();
    registry.register('escalate_to_human', async () => {
      handlerSpy();
      return { kind: 'ok', output: { humanTaskId: HUMAN_TASK_ID } };
    });

    const executor = createToolExecutor({ runner, registry, logger: createLogger(() => undefined) });

    const conflict = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: 'idem-stale-ver-001',
      organizationId: ORG_A,
      caseId: CASE_A,
      expectedCaseVersion: 2,
      actor: { type: 'user', userId: AUDITOR_USER },
      input: { caseId: CASE_A, reason: 'Stale write', queue: 'guest_experience' },
    }, AUDITOR_PRINCIPAL);

    expect(conflict).toEqual({
      status: 'conflict',
      currentCaseVersion: 3,
      reason: 'Expected case version 2, but current version is 3',
    });
    expect(handlerSpy).not.toHaveBeenCalled();
    expect(state.cases.get(CASE_A)?.version).toBe(3);
    expect(state.events).toHaveLength(0);
    expect(state.idempotency.size).toBe(0);
  });

  it('rolls back domain effect, events, outbox, version, and idempotency key when handler fails', async () => {
    const { state, runner } = createInMemoryRunner();
    const registry = createToolRegistry();
    registry.register('escalate_to_human', async (ctx) => {
      const draft = (ctx.tx as unknown as { __draft: InMemoryState }).__draft;
      draft.effects.push('partial-write-that-must-rollback');
      ctx.emitEvent({ type: 'human.escalated', payload: { partial: true } });
      ctx.enqueueOutbox({
        destination: 'staff_notification',
        dedupeKey: 'rollback-dedupe-1',
        payload: {},
      });
      throw new Error('simulated database failure mid-transaction');
    });

    const executor = createToolExecutor({ runner, registry, logger: createLogger(() => undefined) });

    const failed = await executor.executeTool({
      tool: 'escalate_to_human',
      idempotencyKey: 'idem-rollback-001',
      organizationId: ORG_A,
      caseId: CASE_A,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'concierge', runId: RUN_1 },
      input: { caseId: CASE_A, reason: 'Failure test', queue: 'ops' },
    });

    expect(failed.status).toBe('failed');
    expect(state.effects).toHaveLength(0);
    expect(state.events).toHaveLength(0);
    expect(state.outbox).toHaveLength(0);
    expect(state.idempotency.size).toBe(0);
    expect(state.cases.get(CASE_A)?.version).toBe(0);
  });

  it('supports pending_approval outcomes and replays them idempotently', async () => {
    const { state, runner } = createInMemoryRunner();
    const registry = createToolRegistry();
    const spy = vi.fn(async (ctx: Parameters<Parameters<typeof registry.register<'propose_compensation'>>[1]>[0]) => {
      ctx.emitEvent({ type: 'approval.requested', payload: { approvalRequestId: APPROVAL_ID } });
      return { kind: 'pending_approval' as const, approvalRequestId: APPROVAL_ID };
    });
    registry.register('propose_compensation', spy);

    const executor = createToolExecutor({ runner, registry, logger: createLogger(() => undefined) });

    const first = await executor.executeTool({
      tool: 'propose_compensation',
      idempotencyKey: 'idem-comp-001',
      organizationId: ORG_A,
      caseId: CASE_A,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'compensation', runId: RUN_1 },
      input: {
        caseId: CASE_A,
        ruleId: 'L2_HOT_WATER',
        amountMinor: 15000,
        currency: 'EUR',
        rationale: 'Exceeds L1 threshold',
      },
    });
    expect(first).toEqual({
      status: 'pending_approval',
      approvalRequestId: APPROVAL_ID,
      caseVersion: 1,
    });

    const replay = await executor.executeTool({
      tool: 'propose_compensation',
      idempotencyKey: 'idem-comp-001',
      organizationId: ORG_A,
      caseId: CASE_A,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'compensation', runId: RUN_2 },
      input: {
        caseId: CASE_A,
        ruleId: 'L2_HOT_WATER',
        amountMinor: 15000,
        currency: 'EUR',
        rationale: 'Exceeds L1 threshold',
      },
    });
    expect(replay).toEqual(first);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(state.events).toHaveLength(1);
  });

  it('denies user actors that do not match the server principal (security B1)', async () => {
    const { state, runner } = createInMemoryRunner();
    const registry = createToolRegistry();
    const spy = vi.fn();
    registry.register('submit_guest_intake', async () => {
      spy();
      return { kind: 'denied', reason: 'unreachable' };
    });
    const executor = createToolExecutor({ runner, registry, logger: createLogger(() => undefined) });
    const envelope = {
      tool: 'submit_guest_intake',
      idempotencyKey: 'idem-principal-001',
      organizationId: ORG_A,
      caseId: null,
      expectedCaseVersion: null,
      actor: { type: 'user', userId: GUEST_USER },
      input: {
        intakeId: RUN_1,
        reservationId: RSV_A,
        summary: { category: 'wifi', subcategory: null, answers: [], freeText: null, attachmentRefs: [], partial: false },
        reportedUrgency: 'normal',
        preferredLanguage: 'en',
        channel: 'chat',
      },
    };

    // No principal (server default) cannot act as a user
    expect((await executor.executeTool(envelope)).status).toBe('denied');
    // Another authenticated user cannot impersonate GUEST_USER
    expect(
      (await executor.executeTool(envelope, { ...GUEST_PRINCIPAL, userId: OTHER_GUEST })).status,
    ).toBe('denied');
    // Org mismatch
    expect(
      (await executor.executeTool(envelope, { ...GUEST_PRINCIPAL, organizationId: ORG_B })).status,
    ).toBe('denied');
    // A user principal cannot drive an agent actor
    expect(
      (
        await executor.executeTool(
          { ...envelope, actor: { type: 'agent', agentId: 'concierge', runId: RUN_1 } },
          GUEST_PRINCIPAL,
        )
      ).status,
    ).toBe('denied');
    expect(spy).not.toHaveBeenCalled();
    expect(state.idempotency.size).toBe(0);
  });

  it('denies a guest referencing a reservation they do not own (security B1)', async () => {
    const { state, runner } = createInMemoryRunner({
      profiles: new Map([
        [GUEST_USER, { organizationId: ORG_A, role: 'guest' as const }],
        [OTHER_GUEST, { organizationId: ORG_A, role: 'guest' as const }],
      ]),
    });
    const registry = createToolRegistry();
    const spy = vi.fn();
    registry.register('submit_guest_intake', async () => {
      spy();
      return { kind: 'denied', reason: 'unreachable' };
    });
    const executor = createToolExecutor({ runner, registry, logger: createLogger(() => undefined) });

    // OTHER_GUEST (same org) points at GUEST_USER's reservation
    const result = await executor.executeTool(
      {
        tool: 'submit_guest_intake',
        idempotencyKey: 'idem-owner-001',
        organizationId: ORG_A,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId: OTHER_GUEST },
        input: {
          intakeId: RUN_1,
          reservationId: RSV_A,
          summary: { category: 'wifi', subcategory: null, answers: [], freeText: null, attachmentRefs: [], partial: false },
          reportedUrgency: 'normal',
          preferredLanguage: 'en',
          channel: 'chat',
        },
      },
      { kind: 'user', userId: OTHER_GUEST, organizationId: ORG_A, role: 'guest' },
    );
    expect(result).toEqual({ status: 'denied', reason: 'Resource not found' });
    expect(spy).not.toHaveBeenCalled();
    expect(state.idempotency.size).toBe(0);
  });

  it('returns typed not_implemented failure for registered-metadata tools without a handler (v2)', async () => {
    const { state, runner } = createInMemoryRunner();
    const registry = createToolRegistry();
    const executor = createToolExecutor({ runner, registry, logger: createLogger(() => undefined) });

    const res = await executor.executeTool({
      tool: 'propose_stay_change',
      idempotencyKey: 'idem-unimpl-001',
      organizationId: ORG_A,
      caseId: CASE_A,
      expectedCaseVersion: 0,
      actor: { type: 'agent', agentId: 'stays', runId: RUN_1 },
      input: {
        caseId: CASE_A,
        reservationId: RSV_A,
        kind: 'late_checkout',
        requested: {
          checkInAt: null,
          checkOutAt: '2026-11-30T14:00:00.000Z',
          arrivalDate: null,
          departureDate: null,
        },
        targetUnitExternalRef: null,
        consequences: [],
        rationale: 'Guest asked for late checkout',
      },
    });

    expect(res).toEqual({
      status: 'failed',
      errorCode: 'not_implemented',
      message: 'Tool "propose_stay_change" is not implemented',
      retryable: false,
    });
    expect(state.events).toHaveLength(0);
    expect(state.idempotency.size).toBe(0);
  });

  it('namespaces idempotency keys per actor', async () => {
    const { namespacedIdempotencyKey } = await import('./executor.js');
    const a = namespacedIdempotencyKey({ type: 'user', userId: GUEST_USER }, 'same-key-123');
    const b = namespacedIdempotencyKey({ type: 'user', userId: OTHER_GUEST }, 'same-key-123');
    const r1 = namespacedIdempotencyKey({ type: 'agent', agentId: 'compensation', runId: RUN_1 }, 'k-12345678');
    const r2 = namespacedIdempotencyKey({ type: 'agent', agentId: 'compensation', runId: RUN_2 }, 'k-12345678');
    expect(a).not.toBe(b);
    expect(r1).toBe(r2);
    expect(a.length).toBeLessThanOrEqual(200);
  });
});
