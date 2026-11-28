/**
 * Guest HTTP routes (WP-B4). Mounted under /api/guest behind requireAuth + requireRole('guest').
 *
 * Rules:
 * - Identity and organization come ONLY from the verified session (c.get('auth')).
 * - Every query is scoped by organization AND ownership; ids of other guests answer 404, never 403.
 * - Responses are server-built projections parsed with contract schemas; raw rows never leave.
 * - Writes run on the server connection in one transaction with their events/outbox.
 */
import { createHash } from 'node:crypto';
import {
  ActionEvent,
  GUEST_VISIBLE_EVENT_TYPES,
  GuestCaseResponse,
  GuestCatalog,
  GuestReservationsResponse,
  GuestUpdatesResponse,
  PublicMessage,
  SaveIntakeDraftRequest,
  SaveIntakeDraftResponse,
  SendMessageRequest,
  SendMessageResponse,
  SubmitGuestIntakeOutput,
  SubmitIntakeRequest,
  SubmitIntakeResponse,
  Uuid,
  toPublicUpdate,
  type PublicUpdate,
  type ToolResult,
} from '@arbio/contracts';
import { Hono, type Context } from 'hono';
import type postgres from 'postgres';
import type { AppVariables } from '../app.js';
import type { DatabaseSql } from '../db.js';
import { AppError } from '../errors.js';
import { RateLimiter, rateLimitByUser } from '../rate-limit.js';
import type { ToolExecutor, ToolPrincipal } from '../tools/types.js';
import { loadGuestCatalog, sanitizeSummary } from './catalog.js';
import { listOwnedCaseIds, loadOwnedPublicCase, type GuestScope } from './case-view.js';
import { GuestCasesResponse, GuestUpdatesQuery } from './schemas.js';
import { CONCIERGE_OUTBOX_DESTINATION, SUBMIT_INTAKE_TOOL } from './submit-intake-tool.js';

export interface GuestRouteDeps {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  /** Per-user limit on guest chat messages (default 30/min). */
  messageLimiter?: RateLimiter;
  /** Per-user limit on intake draft/submit writes (default 60/min). */
  intakeLimiter?: RateLimiter;
}

type GuestContext = Context<{ Variables: AppVariables }>;

const notFound = (): AppError => new AppError({ code: 'not_found', messageKey: 'errors.not_found' });

function scopeOf(c: GuestContext): GuestScope {
  const { session } = c.get('auth');
  return { userId: session.userId, organizationId: session.organizationId };
}

function principalOf(c: GuestContext): ToolPrincipal {
  const { session } = c.get('auth');
  return { kind: 'user', userId: session.userId, organizationId: session.organizationId, role: session.role };
}

/** Malformed ids are indistinguishable from foreign ids: both are 404. */
function pathUuid(c: GuestContext, name: string): string {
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
      // Ownership failures are reported as not found (no existence oracle).
      return notFound();
    case 'conflict':
      return new AppError({
        code: 'conflict',
        messageKey: 'errors.conflict',
        detail: result.reason,
        currentVersion: result.currentCaseVersion,
      });
    case 'invalid':
      return new AppError({ code: 'invalid', messageKey: 'errors.invalid', detail: result.issues.join('; ').slice(0, 500) });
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

export function createGuestRoutes(deps: GuestRouteDeps): Hono<{ Variables: AppVariables }> {
  const { sql } = deps;
  const routes = new Hono<{ Variables: AppVariables }>();
  const messageLimit = rateLimitByUser({
    limiter: deps.messageLimiter ?? new RateLimiter({ maxRequests: 30, windowMs: 60_000 }),
    keyPrefix: 'guest-message',
  });
  const intakeLimit = rateLimitByUser({
    limiter: deps.intakeLimiter ?? new RateLimiter({ maxRequests: 60, windowMs: 60_000 }),
    keyPrefix: 'guest-intake',
  });

  // ---------- Home: own reservations + open case ids ----------
  routes.get('/reservations', async (c) => {
    const scope = scopeOf(c);
    const reservations = await sql<
      {
        id: string;
        unit_name: string;
        city: string | null;
        arrival_date: string;
        departure_date: string;
        lifecycle_state: string;
        guest: { firstName?: unknown; fullName?: unknown } | null;
      }[]
    >`
      select r.id, u.name as unit_name, n.city,
             r.arrival_date::text as arrival_date, r.departure_date::text as departure_date,
             r.lifecycle_state, r.guest
      from public.reservations r
      join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
      left join public.property_nodes n
        on n.organization_id = u.organization_id and n.pms_id = u.parent_pms_id
      where r.organization_id = ${scope.organizationId}::uuid
        and r.customer_user_id = ${scope.userId}::uuid
      order by r.arrival_date desc
      limit 50
    `;
    const openCases = await sql<{ id: string; reservation_id: string }[]>`
      select c.id, c.reservation_id
      from public.cases c
      join public.conversations v
        on v.id = c.conversation_id and v.organization_id = c.organization_id
      where c.organization_id = ${scope.organizationId}::uuid
        and v.customer_user_id = ${scope.userId}::uuid
        and c.operational_status <> 'resolved'
      order by c.created_at desc
    `;
    const body = GuestReservationsResponse.parse({
      reservations: reservations.map((r) => {
        const guestFirstName =
          typeof r.guest?.firstName === 'string' && r.guest.firstName.trim().length > 0
            ? r.guest.firstName.trim()
            : typeof r.guest?.fullName === 'string' && r.guest.fullName.trim().length > 0
              ? r.guest.fullName.trim().split(/\s+/)[0]
              : undefined;
        return {
          reservationId: r.id,
          unitName: r.unit_name,
          city: r.city,
          arrivalDate: r.arrival_date,
          departureDate: r.departure_date,
          lifecycleState: r.lifecycle_state,
          openCaseIds: openCases.filter((oc) => oc.reservation_id === r.id).map((oc) => oc.id),
          ...(guestFirstName !== undefined ? { guestFirstName } : {}),
        };
      }),
    });
    return c.json(body, 200);
  });

  // ---------- Catalog (knowledge guest_catalog) ----------
  routes.get('/catalog', async (c) => {
    const catalog = await loadGuestCatalog(sql, scopeOf(c).organizationId);
    return c.json(GuestCatalog.parse(catalog), 200);
  });

  // ---------- Intake draft (no case, no tools) ----------
  routes.put('/intakes/:intakeId', intakeLimit, async (c) => {
    const scope = scopeOf(c);
    const intakeId = pathUuid(c, 'intakeId');
    const body = SaveIntakeDraftRequest.parse(await c.req.json());
    const catalog = await loadGuestCatalog(sql, scope.organizationId);
    const { summary } = sanitizeSummary(body.summary, catalog);
    const summaryJson = sql.json(summary as unknown as postgres.JSONValue);

    const intakeVersion = await inTx(sql, async (tx) => {
      const owned = await tx<{ id: string }[]>`
        select id from public.reservations
        where id = ${body.reservationId}::uuid
          and organization_id = ${scope.organizationId}::uuid
          and customer_user_id = ${scope.userId}::uuid
      `;
      if (owned.length === 0) throw notFound();

      const existingRows = await tx<
        { organization_id: string; customer_user_id: string; status: string; intake_version: number }[]
      >`
        select organization_id, customer_user_id, status, intake_version
        from public.guest_intakes
        where id = ${intakeId}::uuid
          and organization_id = ${scope.organizationId}::uuid
        for update
      `;
      const existing = existingRows[0];
      if (!existing) {
        if (body.intakeVersion !== 0) throw notFound();
        const inserted = await tx<{ intake_version: number }[]>`
          insert into public.guest_intakes (
            id, organization_id, customer_user_id, reservation_id, summary,
            reported_urgency, preferred_language, client_request_id
          )
          values (
            ${intakeId}::uuid, ${scope.organizationId}::uuid, ${scope.userId}::uuid, ${body.reservationId}::uuid,
            ${summaryJson}, ${body.reportedUrgency}, ${body.preferredLanguage}, ${`draft:${intakeId}`}
          )
          on conflict (id) do nothing
          returning intake_version
        `;
        const row = inserted[0];
        if (!row) {
          // Differentiate a same-user concurrent insert (409) from a foreign-org UUID collision (404).
          const ownRace = await tx<{ id: string }[]>`
            select id from public.guest_intakes
            where id = ${intakeId}::uuid
              and organization_id = ${scope.organizationId}::uuid
              and customer_user_id = ${scope.userId}::uuid
            limit 1
          `;
          if (ownRace.length > 0) {
            throw new AppError({ code: 'conflict', messageKey: 'errors.conflict', currentVersion: null });
          }
          throw notFound();
        }
        return Number(row.intake_version);
      }
      if (existing.customer_user_id !== scope.userId) {
        throw notFound();
      }
      if (existing.status === 'submitted') {
        throw new AppError({
          code: 'conflict',
          messageKey: 'errors.intake_already_submitted',
          currentVersion: Number(existing.intake_version),
        });
      }
      if (Number(existing.intake_version) !== body.intakeVersion) {
        throw new AppError({
          code: 'conflict',
          messageKey: 'errors.conflict',
          currentVersion: Number(existing.intake_version),
        });
      }
      const updated = await tx<{ intake_version: number }[]>`
        update public.guest_intakes
        set summary = ${summaryJson},
            reservation_id = ${body.reservationId}::uuid,
            reported_urgency = ${body.reportedUrgency},
            preferred_language = ${body.preferredLanguage},
            intake_version = intake_version + 1
        where id = ${intakeId}::uuid
          and organization_id = ${scope.organizationId}::uuid
          and customer_user_id = ${scope.userId}::uuid
        returning intake_version
      `;
      return Number(updated[0]?.intake_version);
    });

    return c.json(SaveIntakeDraftResponse.parse({ intakeId, intakeVersion }), 200);
  });

  // ---------- Submit intake (tool submit_guest_intake, idempotent) ----------
  routes.post('/intakes/:intakeId/submit', intakeLimit, async (c) => {
    const scope = scopeOf(c);
    const intakeId = pathUuid(c, 'intakeId');
    const body = SubmitIntakeRequest.parse(await c.req.json());

    const rows = await sql<
      {
        reservation_id: string;
        status: string;
        summary: unknown;
        reported_urgency: string;
        preferred_language: string;
        intake_version: number;
        conversation_id: string | null;
        case_id: string | null;
        reference: string | null;
      }[]
    >`
      select i.reservation_id, i.status, i.summary, i.reported_urgency, i.preferred_language,
             i.intake_version, i.conversation_id, i.case_id, c.reference
      from public.guest_intakes i
      left join public.cases c on c.id = i.case_id and c.organization_id = i.organization_id
      where i.id = ${intakeId}::uuid
        and i.organization_id = ${scope.organizationId}::uuid
        and i.customer_user_id = ${scope.userId}::uuid
    `;
    const intake = rows[0];
    if (!intake) throw notFound();

    // Reload / second click / other channel after a committed submit: same case, no new effect.
    if (intake.status === 'submitted' && intake.case_id && intake.conversation_id && intake.reference) {
      return c.json(
        SubmitIntakeResponse.parse({
          intakeId,
          conversationId: intake.conversation_id,
          caseId: intake.case_id,
          caseReference: intake.reference,
          replayed: true,
        }),
        200,
      );
    }

    const idempotencyKey = `intake-submit:${createHash('sha256').update(`${intakeId}:${body.clientRequestId}`).digest('hex')}`;
    const result = await deps.toolExecutor.executeTool(
      {
        tool: SUBMIT_INTAKE_TOOL,
        idempotencyKey,
        organizationId: scope.organizationId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId: scope.userId },
        input: {
          intakeId,
          reservationId: intake.reservation_id,
          summary: intake.summary,
          reportedUrgency: intake.reported_urgency,
          preferredLanguage: intake.preferred_language,
          channel: body.channel,
          // Extras not yet in SubmitGuestIntakeInput (contract gap), read by the handler.
          clientRequestId: body.clientRequestId,
          intakeVersion: body.intakeVersion,
        },
      },
      principalOf(c),
    );
    if (result.status !== 'ok') throw toolResultError(result);

    const output = SubmitGuestIntakeOutput.parse(result.output);
    return c.json(
      SubmitIntakeResponse.parse({
        intakeId,
        conversationId: output.conversationId,
        caseId: output.caseId,
        caseReference: output.caseReference,
        // No events written ⇒ the intake had already been turned into a case by a concurrent call.
        replayed: result.replayed || result.eventIds.length === 0,
      }),
      200,
    );
  });

  // ---------- Cases (public projection only) ----------
  routes.get('/cases', async (c) => {
    const scope = scopeOf(c);
    const ids = await listOwnedCaseIds(sql, scope);
    const cases = [];
    for (const id of ids) {
      const pc = await loadOwnedPublicCase(sql, scope, id);
      if (pc) cases.push(pc);
    }
    return c.json(GuestCasesResponse.parse({ cases }), 200);
  });

  routes.get('/cases/:caseId', async (c) => {
    const pc = await loadOwnedPublicCase(sql, scopeOf(c), pathUuid(c, 'caseId'));
    if (!pc) throw notFound();
    return c.json(GuestCaseResponse.parse(pc), 200);
  });

  routes.get('/cases/:caseId/updates', async (c) => {
    const scope = scopeOf(c);
    const caseId = pathUuid(c, 'caseId');
    const query = GuestUpdatesQuery.parse({
      afterSeq: c.req.query('afterSeq') || undefined,
    });
    const pc = await loadOwnedPublicCase(sql, scope, caseId);
    if (!pc) throw notFound();

    // Filter to candidate guest-visible event types in SQL, then project strictly through toPublicUpdate (AC17).
    const candidateTypes: string[] = [...GUEST_VISIBLE_EVENT_TYPES, 'message.sent'];
    const eventRows = await sql<
      {
        id: string;
        seq: string;
        organization_id: string;
        conversation_id: string | null;
        case_id: string | null;
        task_id: string | null;
        run_id: string | null;
        parent_run_id: string | null;
        actor: unknown;
        type: string;
        target_ref: string | null;
        tool: string | null;
        status: string;
        public_summary: unknown;
        payload: unknown;
        case_version: number | null;
        created_at: Date;
      }[]
    >`
      select
        id, seq::text, organization_id, conversation_id, case_id, task_id, run_id, parent_run_id,
        actor, type, target_ref, tool, status, public_summary, payload, case_version, created_at
      from public.action_events
      where case_id = ${caseId}::uuid
        and organization_id = ${scope.organizationId}::uuid
        and seq > ${query.afterSeq}
        and type = any(${candidateTypes})
      order by seq asc
      limit 200
    `;

    const updates: PublicUpdate[] = [];
    for (const row of eventRows) {
      const parsed = ActionEvent.safeParse({
        id: row.id,
        seq: Number(row.seq),
        organizationId: row.organization_id,
        conversationId: row.conversation_id,
        caseId: row.case_id,
        taskId: row.task_id,
        runId: row.run_id,
        parentRunId: row.parent_run_id,
        actor: row.actor,
        type: row.type,
        targetRef: row.target_ref,
        tool: row.tool,
        status: row.status,
        publicSummary: row.public_summary,
        payload: row.payload ?? {},
        caseVersion: row.case_version === null ? null : Number(row.case_version),
        createdAt: new Date(row.created_at).toISOString(),
      });
      if (!parsed.success) continue;
      const update = toPublicUpdate(parsed.data);
      if (update) updates.push(update);
    }

    const lastUpdate = updates.at(-1);
    return c.json(
      GuestUpdatesResponse.parse({
        updates,
        nextAfterSeq: lastUpdate ? lastUpdate.seq : query.afterSeq,
      }),
      200,
    );
  });

  // ---------- Guest message (linked to the open case, idempotent on clientMessageId) ----------
  routes.post('/conversations/:conversationId/messages', messageLimit, async (c) => {
    const scope = scopeOf(c);
    const conversationId = pathUuid(c, 'conversationId');
    // Unknown body keys (agentId, status, authorType...) are stripped by the schema and ignored.
    const body = SendMessageRequest.parse(await c.req.json());

    const outcome = await inTx(sql, async (tx) => {
      const conv = await tx<{ id: string }[]>`
        select id from public.conversations
        where id = ${conversationId}::uuid
          and organization_id = ${scope.organizationId}::uuid
          and customer_user_id = ${scope.userId}::uuid
        for update
      `;
      if (conv.length === 0) throw notFound();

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
        if (prior.author_user_id !== scope.userId || prior.body !== body.body) {
          throw new AppError({ code: 'conflict', messageKey: 'errors.conflict', detail: 'clientMessageId reused' });
        }
        return { row: prior, replayed: true };
      }

      // Link to the open case of this conversation (most recently updated); none ⇒ unlinked.
      const openCase = await tx<{ id: string; version: number }[]>`
        select id, version from public.cases
        where conversation_id = ${conversationId}::uuid
          and organization_id = ${scope.organizationId}::uuid
          and operational_status <> 'resolved'
        order by updated_at desc
        limit 1
      `;
      const caseRef = openCase[0] ?? null;

      const inserted = await tx<MsgRow[]>`
        insert into public.messages (
          organization_id, conversation_id, case_id, author_type, author_user_id,
          channel, visibility, body, client_message_id, delivery_status, seq
        )
        values (
          ${scope.organizationId}::uuid, ${conversationId}::uuid, ${caseRef?.id ?? null}::uuid, 'guest',
          ${scope.userId}::uuid, ${body.channel}, 'public', ${body.body}, ${body.clientMessageId}, 'sent', 0
        )
        returning id, author_user_id, body, channel, seq::text, created_at
      `;
      const row = inserted[0];
      if (!row) throw new AppError({ code: 'internal', messageKey: 'errors.internal' });

      // Queue the Concierge turn unless a human holds the conversation (AC16).
      const control = await tx<{ mode: string; control_version: number }[]>`
        select mode, control_version from public.conversation_controls
        where conversation_id = ${conversationId}::uuid
          and organization_id = ${scope.organizationId}::uuid
      `;
      const ctl = control[0];
      if (!ctl || ctl.mode === 'agents') {
        const payload = tx.json({
          kind: 'guest_message',
          conversationId,
          caseId: caseRef?.id ?? null,
          messageId: row.id,
        });
        await tx`
          insert into public.outbox_messages (organization_id, case_id, destination, dedupe_key, payload, control_version)
          values (
            ${scope.organizationId}::uuid, ${caseRef?.id ?? null}::uuid, ${CONCIERGE_OUTBOX_DESTINATION},
            ${`concierge-turn:${row.id}`}, ${payload}, ${ctl ? Number(ctl.control_version) : 0}
          )
          on conflict (organization_id, dedupe_key) do nothing
        `;
      }

      // Event last: keeps the per-organization seq lock short.
      const actor = tx.json({ type: 'user', userId: scope.userId, role: 'guest' });
      const eventPayload = tx.json({ messageId: row.id, channel: body.channel, visibility: 'public' });
      await tx`
        insert into public.action_events (
          organization_id, conversation_id, case_id, actor, type, target_ref, status, payload, case_version
        )
        values (
          ${scope.organizationId}::uuid, ${conversationId}::uuid, ${caseRef?.id ?? null}::uuid, ${actor},
          'message.sent', ${caseRef ? `case:${caseRef.id}` : `conversation:${conversationId}`}, 'ok',
          ${eventPayload}, ${caseRef ? Number(caseRef.version) : null}
        )
      `;
      return { row, replayed: false };
    });

    const message = PublicMessage.parse({
      id: outcome.row.id,
      author: 'guest',
      channel: outcome.row.channel,
      body: outcome.row.body,
      seq: Number(outcome.row.seq),
      createdAt: new Date(outcome.row.created_at).toISOString(),
    });
    return c.json(SendMessageResponse.parse({ message, replayed: outcome.replayed }), outcome.replayed ? 200 : 201);
  });

  return routes;
}
