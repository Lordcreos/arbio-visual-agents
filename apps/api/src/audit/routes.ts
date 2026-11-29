/**
 * Auditor HTTP routes (WP-B7). Mounted under `/api/audit` behind `requireAuth` +
 * `requireRole('auditor', 'admin')`.
 *
 * Security invariants:
 * - Organization and auditor identity come strictly from the verified JWT/profile (`c.get('auth')`).
 * - Every read and write scopes to `session.organizationId`; resources of another org return 404.
 * - Mutating operations with a contract tool execute through `toolExecutor` (idempotent, versioned,
 *   transactional).
 * - Review approvals notify the resolution engine via `onReviewDecided(caseId, decision)` AFTER commit.
 */
import {
  ConversationControl,
  ConversationControlOutput,
  DecisionCard,
  EscalateRequest,
  EscalationQueuesResponse,
  EscalateToHumanOutput,
  MarkCaseSeenRequest,
  MarkCaseSeenResponse,
  MessageVisibility,
  PublicMessage,
  RecordReviewDecisionOutput,
  RecordServiceAcceptanceOutput,
  ReleaseRequest,
  ReviewDecisionInput,
  SendMessageRequest,
  SendMessageResponse,
  ServiceAcceptanceRequest,
  SignalStatus,
  TakeoverRequest,
  Uuid,
  type ReviewableAction,
  type ToolResult,
} from '@arbio/contracts';
import { Hono, type Context } from 'hono';
import type postgres from 'postgres';
import { z } from 'zod';
import type { AppVariables } from '../app.js';
import type { DatabaseSql } from '../db.js';
import { AppError } from '../errors.js';
import type { Logger } from '../logger.js';
import type { MediaStorageAdapter } from '../media/storage.js';
import type { ToolExecutor, ToolPrincipal } from '../tools/types.js';
import { loadEscalationQueues } from './queues.js';
import {
  loadAuditBoard,
  loadAuditCase,
  loadAuditEventsPage,
  loadAuditSignals,
  upsertCaseSeen,
  type AuditScope,
} from './read-models.js';
import { onReviewDecided, type ReviewDecidedNotification } from './review-hook.js';

export interface AuditRouteDeps {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  logger?: Logger;
  /** Optional media storage adapter used to attach short-lived signed URLs to photo evidence. */
  mediaStorage?: MediaStorageAdapter;
}

type AuditContext = Context<{ Variables: AppVariables }>;

const notFound = (): AppError => new AppError({ code: 'not_found', messageKey: 'errors.not_found' });

const AuditEventsQuery = z.object({
  afterSeq: z.coerce.number().int().nonnegative().default(0),
  caseId: Uuid.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

const EscalateRouteBody = EscalateRequest.extend({
  decisionCard: DecisionCard.nullable().optional(),
});

const AuditorMessageBody = SendMessageRequest.extend({
  visibility: MessageVisibility.optional().default('public'),
  caseId: Uuid.optional(),
});

const TakeoverRouteBody = TakeoverRequest.extend({
  caseId: Uuid.optional(),
});

const ReleaseRouteBody = ReleaseRequest.extend({
  caseId: Uuid.optional(),
});

function scopeOf(c: AuditContext): AuditScope {
  const { session } = c.get('auth');
  return { organizationId: session.organizationId, auditorUserId: session.userId };
}

function principalOf(c: AuditContext): ToolPrincipal {
  const { session } = c.get('auth');
  return {
    kind: 'user',
    userId: session.userId,
    organizationId: session.organizationId,
    role: session.role,
  };
}

function pathUuid(c: AuditContext, name: string): string {
  const parsed = Uuid.safeParse(c.req.param(name));
  if (!parsed.success) throw notFound();
  return parsed.data;
}

async function inTx<T>(sql: DatabaseSql, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  const result = await sql.begin(async (tx) => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    return fn(tx);
  });
  return result as T;
}

function toolResultError(result: Exclude<ToolResult, { status: 'ok' }>): AppError {
  switch (result.status) {
    case 'denied':
      // Foreign-org or missing resource => 404 (no cross-tenant existence oracle).
      return notFound();
    case 'conflict':
      return new AppError({
        code: 'conflict',
        messageKey: 'errors.conflict',
        detail: result.reason,
        currentVersion: result.currentCaseVersion,
      });
    case 'invalid': {
      const detail = result.issues.join('; ').slice(0, 500);
      // F-01: distinguish incomplete/unprocessable approval proposals (422) from version conflicts (409) and malformed input (400)
      const isUnprocessableProposal = /proposal is missing|incomplete proposal/i.test(detail);
      return new AppError({
        code: 'invalid',
        messageKey: 'errors.invalid',
        detail,
        ...(isUnprocessableProposal ? { status: 422 } : {}),
      });
    }
    case 'failed':
      return new AppError({
        code: 'internal',
        messageKey: 'errors.internal',
        status: result.retryable ? 503 : 500,
      });
    case 'pending_approval':
      return new AppError({ code: 'internal', messageKey: 'errors.internal' });
  }
}

export function createAuditRoutes(deps: AuditRouteDeps): Hono<{ Variables: AppVariables }> {
  const { sql, toolExecutor, logger } = deps;
  const routes = new Hono<{ Variables: AppVariables }>();

  // 1. GET /api/audit/board
  routes.get('/board', async (c) => {
    const board = await loadAuditBoard(sql, scopeOf(c));
    return c.json(board, 200);
  });

  // 2. GET /api/audit/cases/:caseId
  routes.get('/cases/:caseId', async (c) => {
    const caseId = pathUuid(c, 'caseId');
    const detail = await loadAuditCase(sql, scopeOf(c), caseId, {
      mediaStorage: deps.mediaStorage,
    });
    if (!detail) throw notFound();
    return c.json(detail, 200);
  });

  // 3. GET /api/audit/events?afterSeq=
  routes.get('/events', async (c) => {
    const scope = scopeOf(c);
    const query = AuditEventsQuery.parse({
      afterSeq: c.req.query('afterSeq') || undefined,
      caseId: c.req.query('caseId') || undefined,
      limit: c.req.query('limit') || undefined,
    });
    const page = await loadAuditEventsPage(sql, {
      organizationId: scope.organizationId,
      afterSeq: query.afterSeq,
      ...(query.caseId !== undefined ? { caseId: query.caseId } : {}),
      limit: query.limit,
    });
    return c.json(page, 200);
  });

  // 4. POST /api/audit/reviews/:requestId/decision
  routes.post('/reviews/:requestId/decision', async (c) => {
    const scope = scopeOf(c);
    const requestId = pathUuid(c, 'requestId');
    const raw = (await c.req.json()) as Record<string, unknown>;
    if (
      typeof raw === 'object' &&
      raw !== null &&
      raw['requestId'] !== undefined &&
      raw['requestId'] !== requestId
    ) {
      throw new AppError({
        code: 'invalid',
        messageKey: 'errors.invalid',
        detail: 'requestId in body must match path parameter',
      });
    }
    const body = ReviewDecisionInput.parse({
      ...(typeof raw === 'object' && raw !== null ? raw : {}),
      requestId,
    });

    const result = await toolExecutor.executeTool(
      {
        tool: 'record_review_decision',
        idempotencyKey: body.idempotencyKey,
        organizationId: scope.organizationId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId: scope.auditorUserId },
        input: body,
      },
      principalOf(c),
    );
    if (result.status !== 'ok') throw toolResultError(result);

    const output = RecordReviewDecisionOutput.parse(result.output);

    // Notify resolution engine listeners AFTER commit (never on idempotent replay).
    if (!result.replayed) {
      const committed = await sql<
        {
          case_id: string;
          action: ReviewableAction;
          decision_id: string;
          proposal_version: number;
          reason: string | null;
        }[]
      >`
        select ar.case_id, ar.action, rd.id as decision_id, rd.proposal_version, rd.reason
        from public.approval_requests ar
        join public.review_decisions rd
          on rd.request_id = ar.id and rd.organization_id = ar.organization_id
        where ar.id = ${requestId}::uuid
          and ar.organization_id = ${scope.organizationId}::uuid
          and rd.correlation_id = ${body.idempotencyKey}
        order by rd.created_at desc
        limit 1
      `;
      const row = committed[0];
      if (row) {
        const notification: ReviewDecidedNotification = {
          organizationId: scope.organizationId,
          caseId: row.case_id,
          requestId,
          decisionId: row.decision_id,
          action: row.action,
          decision: body.decision,
          auditorUserId: scope.auditorUserId,
          proposalVersion: Number(row.proposal_version),
          reason: row.reason,
          executed: output.executed,
          caseVersion: result.caseVersion,
        };
        await onReviewDecided(row.case_id, notification, logger);
      }
    }

    return c.json(
      {
        ...output,
        caseVersion: result.caseVersion,
        replayed: result.replayed,
      },
      200,
    );
  });

  // 5. POST /api/audit/cases/:caseId/escalate
  routes.post('/cases/:caseId/escalate', async (c) => {
    const scope = scopeOf(c);
    const caseId = pathUuid(c, 'caseId');
    const body = EscalateRouteBody.parse(await c.req.json());

    const result = await toolExecutor.executeTool(
      {
        tool: 'escalate_to_human',
        idempotencyKey: body.idempotencyKey,
        organizationId: scope.organizationId,
        caseId,
        expectedCaseVersion: body.expectedCaseVersion,
        actor: { type: 'user', userId: scope.auditorUserId },
        input: {
          caseId,
          reason: body.reason,
          queue: body.queue,
          ...(body.decisionCard !== undefined ? { decisionCard: body.decisionCard } : {}),
        },
      },
      principalOf(c),
    );
    if (result.status !== 'ok') throw toolResultError(result);

    const output = EscalateToHumanOutput.parse(result.output);
    return c.json(
      {
        ...output,
        caseVersion: result.caseVersion,
        replayed: result.replayed,
      },
      200,
    );
  });

  async function executeTakeover(
    c: AuditContext,
    conversationId: string,
    idempotencyKey: string,
    caseId?: string,
  ) {
    const scope = scopeOf(c);
    const result = await toolExecutor.executeTool(
      {
        tool: 'take_conversation_control',
        idempotencyKey,
        organizationId: scope.organizationId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId: scope.auditorUserId },
        input: caseId ? { conversationId, caseId } : { conversationId },
      },
      principalOf(c),
    );
    if (result.status !== 'ok') throw toolResultError(result);

    const output = ConversationControlOutput.parse(result.output);
    const ctrlRows = await sql<
      {
        conversation_id: string;
        organization_id: string;
        mode: 'agents' | 'human';
        owner_user_id: string | null;
        control_version: number;
        lease_expires_at: Date | null;
        handback_summary: string | null;
        updated_at: Date;
      }[]
    >`
      select conversation_id, organization_id, mode, owner_user_id, control_version,
             lease_expires_at, handback_summary, updated_at
      from public.conversation_controls
      where conversation_id = ${conversationId}::uuid
        and organization_id = ${scope.organizationId}::uuid
      limit 1
    `;
    const row = ctrlRows[0];
    if (row) {
      const fullControl = ConversationControl.parse({
        conversationId: row.conversation_id,
        organizationId: row.organization_id,
        mode: output.mode,
        ownerUserId: output.ownerUserId,
        controlVersion: output.controlVersion,
        leaseExpiresAt: row.lease_expires_at ? new Date(row.lease_expires_at).toISOString() : null,
        handbackSummary: row.handback_summary,
        updatedAt: new Date(row.updated_at).toISOString(),
      });
      return c.json({ ...fullControl, replayed: result.replayed }, 200);
    }
    return c.json({ ...output, replayed: result.replayed }, 200);
  }

  async function executeRelease(
    c: AuditContext,
    conversationId: string,
    idempotencyKey: string,
    handbackSummary: string,
    caseId?: string,
  ) {
    const scope = scopeOf(c);
    const result = await toolExecutor.executeTool(
      {
        tool: 'release_conversation_control',
        idempotencyKey,
        organizationId: scope.organizationId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId: scope.auditorUserId },
        input: {
          conversationId,
          handbackSummary,
          ...(caseId ? { caseId } : {}),
        },
      },
      principalOf(c),
    );
    if (result.status !== 'ok') throw toolResultError(result);

    const output = ConversationControlOutput.parse(result.output);
    const ctrlRows = await sql<
      {
        conversation_id: string;
        organization_id: string;
        mode: 'agents' | 'human';
        owner_user_id: string | null;
        control_version: number;
        lease_expires_at: Date | null;
        handback_summary: string | null;
        updated_at: Date;
      }[]
    >`
      select conversation_id, organization_id, mode, owner_user_id, control_version,
             lease_expires_at, handback_summary, updated_at
      from public.conversation_controls
      where conversation_id = ${conversationId}::uuid
        and organization_id = ${scope.organizationId}::uuid
      limit 1
    `;
    const row = ctrlRows[0];
    if (row) {
      const fullControl = ConversationControl.parse({
        conversationId: row.conversation_id,
        organizationId: row.organization_id,
        mode: output.mode,
        ownerUserId: output.ownerUserId,
        controlVersion: output.controlVersion,
        leaseExpiresAt: row.lease_expires_at ? new Date(row.lease_expires_at).toISOString() : null,
        handbackSummary: row.handback_summary,
        updatedAt: new Date(row.updated_at).toISOString(),
      });
      return c.json({ ...fullControl, replayed: result.replayed }, 200);
    }
    return c.json({ ...output, replayed: result.replayed }, 200);
  }

  // 6. POST /api/audit/conversations/:conversationId/takeover (optional body.caseId binds strictly to that case)
  routes.post('/conversations/:conversationId/takeover', async (c) => {
    const conversationId = pathUuid(c, 'conversationId');
    const body = TakeoverRouteBody.parse(await c.req.json());
    return executeTakeover(c, conversationId, body.idempotencyKey, body.caseId);
  });

  // 6b. POST /api/audit/cases/:caseId/takeover (case-bound convenience alias)
  routes.post('/cases/:caseId/takeover', async (c) => {
    const scope = scopeOf(c);
    const caseId = pathUuid(c, 'caseId');
    const body = TakeoverRouteBody.parse(await c.req.json());
    const rows = await sql<{ conversation_id: string }[]>`
      select conversation_id from public.cases
      where id = ${caseId}::uuid and organization_id = ${scope.organizationId}::uuid
      limit 1
    `;
    const convId = rows[0]?.conversation_id;
    if (!convId) throw notFound();
    return executeTakeover(c, convId, body.idempotencyKey, caseId);
  });

  // 7. POST /api/audit/conversations/:conversationId/release (optional body.caseId binds strictly to that case)
  routes.post('/conversations/:conversationId/release', async (c) => {
    const conversationId = pathUuid(c, 'conversationId');
    const body = ReleaseRouteBody.parse(await c.req.json());
    return executeRelease(c, conversationId, body.idempotencyKey, body.handbackSummary, body.caseId);
  });

  // 7b. POST /api/audit/cases/:caseId/release (case-bound convenience alias)
  routes.post('/cases/:caseId/release', async (c) => {
    const scope = scopeOf(c);
    const caseId = pathUuid(c, 'caseId');
    const body = ReleaseRouteBody.parse(await c.req.json());
    const rows = await sql<{ conversation_id: string }[]>`
      select conversation_id from public.cases
      where id = ${caseId}::uuid and organization_id = ${scope.organizationId}::uuid
      limit 1
    `;
    const convId = rows[0]?.conversation_id;
    if (!convId) throw notFound();
    return executeRelease(c, convId, body.idempotencyKey, body.handbackSummary, caseId);
  });

  // 8. POST /api/audit/conversations/:conversationId/messages
  routes.post('/conversations/:conversationId/messages', async (c) => {
    const scope = scopeOf(c);
    const { session } = c.get('auth');
    const conversationId = pathUuid(c, 'conversationId');
    const body = AuditorMessageBody.parse(await c.req.json());

    const outcome = await inTx(sql, async (tx) => {
      const conv = await tx<{ id: string }[]>`
        select id
        from public.conversations
        where id = ${conversationId}::uuid
          and organization_id = ${scope.organizationId}::uuid
        for update
      `;
      if (conv.length === 0) throw notFound();

      // Public auditor messages require active human control owned by this auditor (PRD §24, AC16).
      if (body.visibility === 'public') {
        const ctrlRows = await tx<
          { mode: string; owner_user_id: string | null; lease_expires_at: Date | null }[]
        >`
          select mode, owner_user_id, lease_expires_at
          from public.conversation_controls
          where conversation_id = ${conversationId}::uuid
            and organization_id = ${scope.organizationId}::uuid
          for update
        `;
        const ctrl = ctrlRows[0];
        const leaseActive =
          ctrl !== undefined &&
          ctrl.mode === 'human' &&
          ctrl.owner_user_id === scope.auditorUserId &&
          (ctrl.lease_expires_at === null || new Date(ctrl.lease_expires_at).getTime() > Date.now());
        if (!leaseActive) {
          throw new AppError({
            code: 'conflict',
            messageKey: 'errors.conflict',
            detail: 'You must hold active human control of this conversation to message the guest',
          });
        }
      }

      type MsgRow = {
        id: string;
        author_user_id: string | null;
        body: string;
        channel: 'chat' | 'voice';
        seq: string;
        created_at: Date;
      };
      const existing = await tx<MsgRow[]>`
        select id, author_user_id, body, channel, seq::text, created_at
        from public.messages
        where conversation_id = ${conversationId}::uuid
          and organization_id = ${scope.organizationId}::uuid
          and client_message_id = ${body.clientMessageId}
      `;
      const prior = existing[0];
      if (prior) {
        if (prior.author_user_id !== scope.auditorUserId || prior.body !== body.body) {
          throw new AppError({
            code: 'conflict',
            messageKey: 'errors.conflict',
            detail: 'clientMessageId reused with different author or body',
          });
        }
        return { row: prior, replayed: true, caseId: body.caseId ?? null };
      }

      let linkedCaseId: string | null = null;
      let linkedCaseVersion: number | null = null;
      if (body.caseId) {
        const target = await tx<{ id: string; version: number }[]>`
          select id, version
          from public.cases
          where id = ${body.caseId}::uuid
            and conversation_id = ${conversationId}::uuid
            and organization_id = ${scope.organizationId}::uuid
          limit 1
        `;
        if (!target[0]) throw notFound();
        linkedCaseId = target[0].id;
        linkedCaseVersion = Number(target[0].version);
      } else {
        const open = await tx<{ id: string; version: number }[]>`
          select id, version
          from public.cases
          where conversation_id = ${conversationId}::uuid
            and organization_id = ${scope.organizationId}::uuid
            and operational_status <> 'resolved'
          order by (case when control_mode = 'human' then 0 else 1 end) asc, updated_at desc
          limit 1
        `;
        if (open[0]) {
          linkedCaseId = open[0].id;
          linkedCaseVersion = Number(open[0].version);
        }
      }

      const inserted = await tx<MsgRow[]>`
        insert into public.messages (
          organization_id, conversation_id, case_id, author_type, author_user_id,
          channel, visibility, body, client_message_id, delivery_status, seq
        )
        values (
          ${scope.organizationId}::uuid,
          ${conversationId}::uuid,
          ${linkedCaseId}::uuid,
          'auditor',
          ${scope.auditorUserId}::uuid,
          ${body.channel},
          ${body.visibility},
          ${body.body},
          ${body.clientMessageId},
          'sent',
          0
        )
        returning id, author_user_id, body, channel, seq::text, created_at
      `;
      const row = inserted[0];
      if (!row) throw new AppError({ code: 'internal', messageKey: 'errors.internal' });

      const actor = tx.json({ type: 'user', userId: scope.auditorUserId, role: session.role });
      const payload = tx.json({
        messageId: row.id,
        channel: body.channel,
        visibility: body.visibility,
      });
      await tx`
        insert into public.action_events (
          organization_id, conversation_id, case_id, actor, type, target_ref, status, payload, case_version
        )
        values (
          ${scope.organizationId}::uuid,
          ${conversationId}::uuid,
          ${linkedCaseId}::uuid,
          ${actor},
          'message.sent',
          ${linkedCaseId ? `case:${linkedCaseId}` : `conversation:${conversationId}`},
          'ok',
          ${payload},
          ${linkedCaseVersion}
        )
      `;

      return { row, replayed: false, caseId: linkedCaseId };
    });

    const message = PublicMessage.parse({
      id: outcome.row.id,
      author: 'staff',
      channel: outcome.row.channel,
      body: outcome.row.body,
      seq: Number(outcome.row.seq),
      createdAt: new Date(outcome.row.created_at).toISOString(),
    });
    return c.json(
      SendMessageResponse.parse({
        message,
        replayed: outcome.replayed,
        caseId: outcome.caseId,
      }),
      outcome.replayed ? 200 : 201,
    );
  });

  // 9. POST /api/audit/service-requests/:serviceRequestId/acceptance
  routes.post('/service-requests/:serviceRequestId/acceptance', async (c) => {
    const scope = scopeOf(c);
    const serviceRequestId = pathUuid(c, 'serviceRequestId');
    const body = ServiceAcceptanceRequest.parse(await c.req.json());

    const result = await toolExecutor.executeTool(
      {
        tool: 'record_service_acceptance',
        idempotencyKey: body.idempotencyKey,
        organizationId: scope.organizationId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId: scope.auditorUserId },
        input: {
          serviceRequestId,
          outcome: body.outcome,
          scheduledFor: body.scheduledFor,
          note: body.note,
        },
      },
      principalOf(c),
    );
    if (result.status !== 'ok') throw toolResultError(result);

    const output = RecordServiceAcceptanceOutput.parse(result.output);
    return c.json(
      {
        ...output,
        caseVersion: result.caseVersion,
        replayed: result.replayed,
      },
      200,
    );
  });

  // 10. PUT /api/audit/cases/:caseId/seen
  routes.put('/cases/:caseId/seen', async (c) => {
    const scope = scopeOf(c);
    const caseId = pathUuid(c, 'caseId');
    const body = MarkCaseSeenRequest.parse(await c.req.json());
    const seen = await upsertCaseSeen(sql, {
      organizationId: scope.organizationId,
      auditorUserId: scope.auditorUserId,
      caseId,
      seenCaseVersion: body.seenCaseVersion,
      seenEventSeq: body.seenEventSeq,
    });
    if (!seen) throw notFound();
    return c.json(MarkCaseSeenResponse.parse({ seen }), 200);
  });

  // 11. GET /api/audit/queues
  routes.get('/queues', async (c) => {
    const scope = scopeOf(c);
    const queues = await loadEscalationQueues(sql, scope.organizationId);
    return c.json(EscalationQueuesResponse.parse({ queues }), 200);
  });

  // 12. GET /api/audit/signals?status=
  routes.get('/signals', async (c) => {
    const scope = scopeOf(c);
    const rawStatus = c.req.query('status');
    let status: SignalStatus | undefined;
    if (rawStatus !== undefined && rawStatus !== '') {
      status = SignalStatus.parse(rawStatus);
    }
    const response = await loadAuditSignals(sql, {
      organizationId: scope.organizationId,
      ...(status !== undefined ? { status } : {}),
    });
    return c.json(response, 200);
  });

  return routes;
}
