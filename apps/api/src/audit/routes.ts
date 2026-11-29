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
import { createHash } from 'node:crypto';
import {
  CaseVersion,
  ConversationControl,
  ConversationControlOutput,
  DecisionCard,
  EscalateRequest,
  EscalationQueuesResponse,
  EscalateToHumanOutput,
  IdempotencyKey,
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
import { canonicalJson } from '../tools/executor.js';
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

const ResolveAuditCaseBody = z.object({
  expectedCaseVersion: CaseVersion,
  resolutionSummary: z.string().trim().min(3).max(2000),
  notifyGuest: z.boolean().optional().default(true),
  idempotencyKey: IdempotencyKey,
});

function buildAuditResolutionMessage(language: string, reference: string, summary: string): string {
  const lang2 = language.toLowerCase().slice(0, 2);
  const prefixes: Record<string, string> = {
    en: `Case ${reference} has been resolved: `,
    es: `El caso ${reference} ha sido resuelto: `,
    de: `Vorgang ${reference} wurde gelöst: `,
    fr: `Le dossier ${reference} a été résolu : `,
    it: `La pratica ${reference} è stata risolta: `,
  };
  const prefix = prefixes[lang2] ?? prefixes['en']!;
  return `${prefix}${summary}`.slice(0, 8000);
}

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

  // 5b. POST /api/audit/cases/:caseId/resolve
  routes.post('/cases/:caseId/resolve', async (c) => {
    const scope = scopeOf(c);
    const { session } = c.get('auth');
    const caseId = pathUuid(c, 'caseId');
    const body = ResolveAuditCaseBody.parse(await c.req.json());

    const storedKey = `audit-resolve:${scope.auditorUserId}:${caseId}:${createHash('sha256')
      .update(body.idempotencyKey)
      .digest('hex')}`;
    const requestHash = createHash('sha256')
      .update(
        canonicalJson({
          caseId,
          expectedCaseVersion: body.expectedCaseVersion,
          resolutionSummary: body.resolutionSummary,
          notifyGuest: body.notifyGuest,
        }),
      )
      .digest('hex');

    interface ResolveAuditCaseResult {
      status: 'resolved';
      caseVersion: number;
      evidenceId: string | null;
      messageId: string | null;
      replayed: boolean;
    }

    const outcome = await inTx<ResolveAuditCaseResult>(sql, async (tx) => {
      // 1. Lock case strictly scoped to organization_id (foreign org => 404).
      const caseRows = await tx<
        {
          id: string;
          conversation_id: string;
          reference: string;
          operational_status: string;
          control_mode: string;
          version: number;
          language: string;
        }[]
      >`
        select
          c.id,
          c.conversation_id,
          c.reference,
          c.operational_status,
          c.control_mode,
          c.version,
          conv.language
        from public.cases c
        join public.conversations conv
          on conv.id = c.conversation_id and conv.organization_id = c.organization_id
        where c.id = ${caseId}::uuid
          and c.organization_id = ${scope.organizationId}::uuid
        for update of c
      `;
      const caseRow = caseRows[0];
      if (!caseRow) throw notFound();

      // 2. Idempotency check BEFORE version check so retries return 200 replayed instead of 409.
      const reserved = await tx<{ key: string }[]>`
        insert into public.idempotency_keys (organization_id, key, tool, request_hash, result)
        values (${scope.organizationId}::uuid, ${storedKey}, 'resolve_case', ${requestHash}, null)
        on conflict (organization_id, key) do nothing
        returning key
      `;
      if (reserved.length === 0) {
        const existingRows = await tx<{ request_hash: string; result: unknown }[]>`
          select request_hash, result
          from public.idempotency_keys
          where organization_id = ${scope.organizationId}::uuid
            and key = ${storedKey}
          limit 1
        `;
        const existing = existingRows[0];
        if (!existing || existing.request_hash !== requestHash) {
          throw new AppError({
            code: 'conflict',
            messageKey: 'errors.conflict',
            detail: 'idempotencyKey reused with different resolution payload',
          });
        }
        const stored = (existing.result ?? {}) as Partial<ResolveAuditCaseResult>;
        return {
          status: 'resolved',
          caseVersion: Number(stored.caseVersion ?? caseRow.version),
          evidenceId: stored.evidenceId ?? null,
          messageId: stored.messageId ?? null,
          replayed: true,
        };
      }

      // 3 & 4. Optimistic concurrency check.
      const currentVersion = Number(caseRow.version);
      if (body.expectedCaseVersion !== currentVersion) {
        throw new AppError({
          code: 'conflict',
          messageKey: 'errors.conflict',
          detail: `Expected case version ${body.expectedCaseVersion}, but current version is ${currentVersion}`,
          currentVersion,
        });
      }

      // Already resolved with matching version => idempotent 200 without duplicating writes.
      if (caseRow.operational_status === 'resolved') {
        const latestEvRows = await tx<{ id: string }[]>`
          select id
          from public.evidence
          where case_id = ${caseId}::uuid
            and organization_id = ${scope.organizationId}::uuid
          order by recorded_at desc
          limit 1
        `;
        const latestMsgRows = await tx<{ id: string }[]>`
          select id
          from public.messages
          where conversation_id = ${caseRow.conversation_id}::uuid
            and organization_id = ${scope.organizationId}::uuid
            and visibility = 'public'
          order by seq desc
          limit 1
        `;
        const alreadyResult: ResolveAuditCaseResult = {
          status: 'resolved',
          caseVersion: currentVersion,
          evidenceId: latestEvRows[0]?.id ?? null,
          messageId: latestMsgRows[0]?.id ?? null,
          replayed: true,
        };
        await tx`
          update public.idempotency_keys
          set result = ${tx.json(alreadyResult as unknown as postgres.JSONValue)}
          where organization_id = ${scope.organizationId}::uuid
            and key = ${storedKey}
        `;
        return alreadyResult;
      }

      // 5. Persist operator_report evidence row.
      const evidenceSource = tx.json({
        type: 'human',
        userId: scope.auditorUserId,
      } as unknown as postgres.JSONValue);
      const evidenceData = tx.json({
        resolutionSummary: body.resolutionSummary,
        notifyGuest: body.notifyGuest,
        resolvedByUserId: scope.auditorUserId,
      } as unknown as postgres.JSONValue);
      const insertedEv = await tx<{ id: string }[]>`
        insert into public.evidence (
          organization_id, case_id, kind, source, summary, data, guest_visible
        )
        values (
          ${scope.organizationId}::uuid,
          ${caseId}::uuid,
          'operator_report',
          ${evidenceSource},
          ${body.resolutionSummary.slice(0, 500)},
          ${evidenceData},
          true
        )
        returning id
      `;
      const evidenceId = insertedEv[0]?.id;
      if (!evidenceId) {
        throw new AppError({ code: 'internal', messageKey: 'errors.internal' });
      }

      // 6. Publish localized closing message (or reuse latest public message when notifyGuest is false).
      let messageId: string | null = null;
      if (body.notifyGuest) {
        const closingBody = buildAuditResolutionMessage(
          caseRow.language,
          caseRow.reference,
          body.resolutionSummary,
        );
        const insertedMsg = await tx<{ id: string }[]>`
          insert into public.messages (
            organization_id, conversation_id, case_id, author_type, author_user_id,
            channel, visibility, body, delivery_status, seq
          )
          values (
            ${scope.organizationId}::uuid,
            ${caseRow.conversation_id}::uuid,
            ${caseId}::uuid,
            'auditor',
            ${scope.auditorUserId}::uuid,
            'chat',
            'public',
            ${closingBody},
            'sent',
            0
          )
          returning id
        `;
        messageId = insertedMsg[0]?.id ?? null;
        if (!messageId) {
          throw new AppError({ code: 'internal', messageKey: 'errors.internal' });
        }
      } else {
        const latestMsgRows = await tx<{ id: string }[]>`
          select id
          from public.messages
          where conversation_id = ${caseRow.conversation_id}::uuid
            and organization_id = ${scope.organizationId}::uuid
            and visibility = 'public'
          order by seq desc
          limit 1
        `;
        messageId = latestMsgRows[0]?.id ?? null;
      }

      // 7. Transition case to resolved, release human control (W1-B2), bump version, and cancel scheduled timers.
      const updatedCase = await tx<{ version: number }[]>`
        update public.cases
        set operational_status = 'resolved',
            control_mode = 'agents',
            resolved_at = now(),
            waiting_reason = null,
            waiting_on = null,
            version = version + 1
        where id = ${caseId}::uuid
          and organization_id = ${scope.organizationId}::uuid
        returning version
      `;
      const newCaseVersion = Number(updatedCase[0]?.version ?? currentVersion + 1);

      // Release conversation human lease when no other open case on this conversation remains under human control.
      if (caseRow.control_mode === 'human') {
        await tx`
          update public.conversation_controls cc
          set mode = 'agents',
              owner_user_id = null,
              lease_expires_at = null,
              control_version = cc.control_version + 1
          where cc.conversation_id = ${caseRow.conversation_id}::uuid
            and cc.organization_id = ${scope.organizationId}::uuid
            and cc.mode = 'human'
            and not exists (
              select 1
              from public.cases c2
              where c2.conversation_id = cc.conversation_id
                and c2.organization_id = cc.organization_id
                and c2.id <> ${caseId}::uuid
                and c2.operational_status <> 'resolved'
                and c2.control_mode = 'human'
            )
        `;
      }

      await tx`
        update public.followup_timers
        set status = 'cancelled'
        where case_id = ${caseId}::uuid
          and organization_id = ${scope.organizationId}::uuid
          and status = 'scheduled'
      `;

      // Emit append-only action events atomically in the same transaction.
      const actor = tx.json({
        type: 'user',
        userId: scope.auditorUserId,
        role: session.role,
      } as unknown as postgres.JSONValue);

      await tx`
        insert into public.action_events (
          organization_id, conversation_id, case_id, actor, type, target_ref, tool, status,
          public_summary, payload, case_version
        )
        values (
          ${scope.organizationId}::uuid,
          ${caseRow.conversation_id}::uuid,
          ${caseId}::uuid,
          ${actor},
          'evidence.recorded',
          ${`evidence:${evidenceId}`},
          'record_evidence',
          'ok',
          null,
          ${tx.json({ evidenceId, kind: 'operator_report' })},
          ${newCaseVersion}
        )
      `;

      if (body.notifyGuest && messageId) {
        await tx`
          insert into public.action_events (
            organization_id, conversation_id, case_id, actor, type, target_ref, tool, status,
            public_summary, payload, case_version
          )
          values (
            ${scope.organizationId}::uuid,
            ${caseRow.conversation_id}::uuid,
            ${caseId}::uuid,
            ${actor},
            'message.sent',
            ${`case:${caseId}`},
            null,
            'ok',
            null,
            ${tx.json({ messageId, channel: 'chat', visibility: 'public' })},
            ${newCaseVersion}
          )
        `;
      }

      await tx`
        insert into public.action_events (
          organization_id, conversation_id, case_id, actor, type, target_ref, tool, status,
          public_summary, payload, case_version
        )
        values (
          ${scope.organizationId}::uuid,
          ${caseRow.conversation_id}::uuid,
          ${caseId}::uuid,
          ${actor},
          'case.resolved',
          ${`case:${caseId}`},
          'resolve_case',
          'ok',
          ${tx.json({ key: 'guest.updates.case_resolved', params: { reference: caseRow.reference } })},
          ${tx.json({
            evidenceIds: [evidenceId],
            guestInformedMessageId: messageId,
            resolutionSummary: body.resolutionSummary,
          })},
          ${newCaseVersion}
        )
      `;

      const committedResult: ResolveAuditCaseResult = {
        status: 'resolved',
        caseVersion: newCaseVersion,
        evidenceId,
        messageId,
        replayed: false,
      };
      await tx`
        update public.idempotency_keys
        set result = ${tx.json(committedResult as unknown as postgres.JSONValue)}
        where organization_id = ${scope.organizationId}::uuid
          and key = ${storedKey}
      `;

      return committedResult;
    });

    return c.json(outcome, 200);
  });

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
