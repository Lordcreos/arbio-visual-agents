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
  GuestRequestHumanRequest,
  GuestRequestHumanResponse,
  GuestReservationsResponse,
  GuestResolutionFeedbackRequest,
  GuestResolutionFeedbackResponse,
  GuestUpdatesResponse,
  PublicMessage,
  SaveIntakeDraftRequest,
  SaveIntakeDraftResponse,
  SendMessageRequest,
  SendMessageResponse,
  StartGuestConversationRequest,
  StartGuestConversationResponse,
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
import { z } from 'zod';
import {
  detectGuestLanguage,
} from '../agents/service-standards.js';
import { createVersionAwareToolCaller } from '../agents/step-executors.js';
import type { AppVariables } from '../app.js';
import type { DatabaseSql } from '../db.js';
import { AppError } from '../errors.js';
import {
  FALLBACK_HUMAN_QUEUE_REF,
  resolveDefaultQueueRef,
} from '../providers/routing-resolver.js';
import { RateLimiter, rateLimitByUser } from '../rate-limit.js';
import type { ToolExecutor, ToolPrincipal } from '../tools/types.js';
import { loadOrgKnowledge } from '../triage/context-loader.js';
import { composeFirstReply } from '../triage/first-reply.js';
import {
  classifyIncomingMessageAgainstOpenCases,
  type OpenCaseSummary,
} from '../triage/incoming-intent.js';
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
  /** Optional hook invoked after a free-text/reopen case is queued (e.g. worker direct wakeup). */
  onCaseQueued?: (organizationId: string, caseId: string) => void;
  /** Optional hook invoked after a guest message is enqueued in outbox (instant status-inquiry / follow-up wakeup). */
  onOutboxQueued?: () => void;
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
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const result = await sql.begin(async (tx) => {
        await tx`set local lock_timeout = '3s'`;
        await tx`set local statement_timeout = '15s'`;
        return fn(tx);
      });
      return result as T;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if ((code === '40P01' || code === '40001') && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 30 * attempt));
        continue;
      }
      throw err;
    }
  }
  throw new Error('Transaction retry exhausted');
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
    const replayed = result.replayed || result.eventIds.length === 0;
    if (!replayed) {
      if (output.created && deps.onCaseQueued) {
        deps.onCaseQueued(scope.organizationId, output.caseId);
      } else if (deps.onOutboxQueued) {
        deps.onOutboxQueued();
      }
    }
    return c.json(
      SubmitIntakeResponse.parse({
        intakeId,
        conversationId: output.conversationId,
        caseId: output.caseId,
        caseReference: output.caseReference,
        // No events written ⇒ the intake had already been turned into a case by a concurrent call.
        replayed,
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

const GuestSendMessageBody = SendMessageRequest.extend({
  caseId: Uuid.optional(),
});

  // ---------- Guest message (case-bound when caseId supplied; safety first, status inquiry, same-topic follow-up, or new linked case) ----------
  async function handleGuestMessagePost(
    c: GuestContext,
    conversationId: string,
    explicitCaseIdFromRoute?: string,
  ) {
    const scope = scopeOf(c);
    // Unknown body keys (agentId, status, authorType...) are stripped by the schema and ignored.
    const body = GuestSendMessageBody.parse(await c.req.json());
    const queryCaseRaw = c.req.query('caseId');
    let explicitCaseId: string | null = explicitCaseIdFromRoute ?? body.caseId ?? null;
    if (!explicitCaseId && queryCaseRaw) {
      const parsedQueryCase = Uuid.safeParse(queryCaseRaw);
      if (!parsedQueryCase.success) throw notFound();
      explicitCaseId = parsedQueryCase.data;
    }

    const outcome = await inTx(sql, async (tx) => {
      const conv = await tx<{ id: string; reservation_id: string; language: string }[]>`
        select id, reservation_id, language from public.conversations
        where id = ${conversationId}::uuid
          and organization_id = ${scope.organizationId}::uuid
          and customer_user_id = ${scope.userId}::uuid
        for update
      `;
      const convRow = conv[0];
      if (!convRow) throw notFound();

      type MsgRow = {
        id: string;
        case_id: string | null;
        author_user_id: string | null;
        body: string;
        channel: 'chat' | 'voice';
        seq: string;
        created_at: Date;
      };
      const existing = await tx<MsgRow[]>`
        select id, case_id, author_user_id, body, channel, seq::text, created_at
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
        return {
          row: prior,
          replayed: true,
          triggerCaseId: null as string | null,
          outboxQueued: false,
          caseId: prior.case_id,
          retriageQueued: false,
        };
      }

      type CaseRow = {
        id: string;
        reference: string;
        version: number;
        control_mode: 'agents' | 'human';
        operational_status: string;
        category: OpenCaseSummary['category'];
        subcategory: string | null;
        case_type: string | null;
        triage_mode: OpenCaseSummary['triageMode'];
        initial_text: string | null;
      };

      // Validate explicit caseId belongs to this conversation + org (already verified owned by guest).
      let explicitCaseRow: CaseRow | null = null;
      if (explicitCaseId) {
        const explicitRows = await tx<CaseRow[]>`
          select
            c.id, c.reference, c.version, c.control_mode, c.operational_status,
            c.category, c.subcategory, c.case_type, c.triage_mode,
            coalesce(
              (select gi.summary ->> 'freeText' from public.guest_intakes gi
               where gi.id = c.intake_id and gi.organization_id = c.organization_id limit 1),
              (select m.body from public.messages m
               where m.case_id = c.id and m.organization_id = c.organization_id and m.author_type = 'guest'
               order by m.seq asc limit 1)
            ) as initial_text
          from public.cases c
          where c.id = ${explicitCaseId}::uuid
            and c.conversation_id = ${conversationId}::uuid
            and c.organization_id = ${scope.organizationId}::uuid
          for update
        `;
        explicitCaseRow = explicitRows[0] ?? null;
        if (!explicitCaseRow) throw notFound();
      }

      // Load all open cases on this conversation with their initial guest text for intent/topic routing.
      const openCaseRows = await tx<CaseRow[]>`
        select
          c.id, c.reference, c.version, c.control_mode, c.operational_status,
          c.category, c.subcategory, c.case_type, c.triage_mode,
          coalesce(
            (select gi.summary ->> 'freeText' from public.guest_intakes gi
             where gi.id = c.intake_id and gi.organization_id = c.organization_id limit 1),
            (select m.body from public.messages m
             where m.case_id = c.id and m.organization_id = c.organization_id and m.author_type = 'guest'
             order by m.seq asc limit 1)
          ) as initial_text
        from public.cases c
        where c.conversation_id = ${conversationId}::uuid
          and c.organization_id = ${scope.organizationId}::uuid
          and c.operational_status <> 'resolved'
        order by (case when c.control_mode = 'human' then 0 else 1 end) asc, c.updated_at desc, c.created_at desc
        for update
      `;
      const openCaseControlById = new Map(openCaseRows.map((r) => [r.id, r.control_mode]));
      if (explicitCaseRow) {
        openCaseControlById.set(explicitCaseRow.id, explicitCaseRow.control_mode);
      }

      const toSummary = (r: CaseRow): OpenCaseSummary => ({
        id: r.id,
        reference: r.reference,
        version: Number(r.version),
        category: r.category,
        subcategory: r.subcategory,
        caseType: r.case_type,
        triageMode: r.triage_mode,
        initialText: r.initial_text,
      });

      const allOpenSummaries = openCaseRows.map(toSummary);

      // D-01: When the guest is inside an explicit case, classify strictly against THAT case so
      // status inquiries, replies under takeover, and follow-ups NEVER jump to a sibling case,
      // while still allowing a genuinely different issue or safety emergency to open a new linked case.
      let route: ReturnType<typeof classifyIncomingMessageAgainstOpenCases>;
      if (explicitCaseRow) {
        const selectedSummary = toSummary(explicitCaseRow);
        const classified = classifyIncomingMessageAgainstOpenCases({
          text: body.body,
          openCases: [selectedSummary],
          isConversationStartEndpoint: false,
        });
        if (explicitCaseRow.control_mode === 'human' && classified.action !== 'new_safety_case') {
          route =
            classified.action === 'status_inquiry'
              ? classified
              : {
                  action: 'followup_same_case',
                  targetCase: selectedSummary,
                  effect: 'new_fact',
                  queueRetriage: false,
                  safety: classified.safety,
                };
        } else if (classified.action === 'new_safety_case' || classified.action === 'new_case') {
          const relatedIds = Array.from(
            new Set([explicitCaseRow.id, ...allOpenSummaries.map((c) => c.id)]),
          );
          route = { ...classified, relatedCaseIds: relatedIds };
        } else {
          route = classified;
        }
      } else {
        route = classifyIncomingMessageAgainstOpenCases({
          text: body.body,
          openCases: allOpenSummaries,
          isConversationStartEndpoint: false,
        });
      }

      const detectedLang = detectGuestLanguage(body.body, convRow.language || 'en')
        .toLowerCase()
        .slice(0, 2);
      const validLang = /^[a-z]{2}$/.test(detectedLang) ? detectedLang : 'en';

      let targetCaseId: string | null = null;
      let targetCaseVersion: number | null = null;
      let targetCaseRef: string | null = null;
      let triggerCaseId: string | null = null;
      let openedNewCase = false;
      let retriageQueued = false;

      if (route.action === 'new_safety_case' || route.action === 'new_case') {
        const isSafety = route.action === 'new_safety_case';
        const dedupeKey = `guest-conv:${createHash('sha256').update(`${scope.userId}:${conversationId}:${body.clientMessageId}`).digest('hex').slice(0, 40)}`;
        const sigRows = await tx<{ id: string; received_at: Date }[]>`
          insert into public.signals (
            organization_id, source, channel, dedupe_key, text, language, payload,
            reservation_id, conversation_id, status
          )
          values (
            ${scope.organizationId}::uuid, 'guest_message', 'guest_app', ${dedupeKey},
            ${body.body}, ${validLang}, ${tx.json({ channel: body.channel, isSafety })},
            ${convRow.reservation_id}::uuid, ${conversationId}::uuid, 'received'
          )
          returning id, received_at
        `;
        const sig = sigRows[0];
        const insertedCases = await tx<{ id: string; reference: string; version: number }[]>`
          insert into public.cases (
            organization_id, conversation_id, reservation_id, category, subcategory,
            priority, origin, opened_by_signal_id, sla_started_at,
            first_reply_deadline_at, handling_deadline_at
          )
          values (
            ${scope.organizationId}::uuid, ${conversationId}::uuid, ${convRow.reservation_id}::uuid,
            ${route.inferredCategory}, ${route.inferredSubcategory},
            ${isSafety ? 'urgent' : 'medium'}, 'guest', ${sig?.id ?? null}::uuid,
            ${sig?.received_at ?? new Date()},
            ${sig?.received_at ?? new Date()}::timestamptz + interval '60 seconds',
            ${sig?.received_at ?? new Date()}::timestamptz + interval '300 seconds'
          )
          returning id, reference, version
        `;
        const newCase = insertedCases[0];
        if (!newCase) throw new AppError({ code: 'internal', messageKey: 'errors.internal' });
        targetCaseId = newCase.id;
        targetCaseVersion = Number(newCase.version);
        targetCaseRef = newCase.reference;
        triggerCaseId = newCase.id;
        openedNewCase = true;

        await tx`
          insert into public.triage_jobs (organization_id, case_id, trigger, sequence, signal_id)
          values (${scope.organizationId}::uuid, ${newCase.id}::uuid, 'first_message', 1, ${sig?.id ?? null}::uuid)
        `;
        if (sig) {
          await tx`
            update public.signals
            set case_id = ${newCase.id}::uuid, status = 'case_opened'
            where id = ${sig.id}::uuid and organization_id = ${scope.organizationId}::uuid
          `;
        }
        // Link the newly opened case to existing open cases on the same reservation
        for (const relId of route.relatedCaseIds) {
          await tx`
            insert into public.case_links (organization_id, case_id, related_case_id, relation)
            values (${scope.organizationId}::uuid, ${newCase.id}::uuid, ${relId}::uuid, 'same_reservation')
            on conflict do nothing
          `;
        }
      } else {
        targetCaseId = route.targetCase.id;
        targetCaseVersion = route.targetCase.version;
        targetCaseRef = route.targetCase.reference;

        // Avoid locking `cases` inside a `conversations FOR UPDATE` transaction for read-only status inquiries
        // (prevents lock-order inversion deadlocks with concurrent `publish_customer_update` workers).
        if (route.action !== 'status_inquiry') {
          await tx`
            update public.cases
            set updated_at = now()
            where id = ${targetCaseId}::uuid
              and organization_id = ${scope.organizationId}::uuid
          `;
        }

        if (route.action === 'followup_same_case' && route.queueRetriage) {
          const seqRows = await tx<{ next_seq: number }[]>`
            select coalesce(max(sequence), 0)::int + 1 as next_seq
            from public.triage_jobs
            where case_id = ${targetCaseId}::uuid and organization_id = ${scope.organizationId}::uuid
          `;
          const nextSeq = Number(seqRows[0]?.next_seq ?? 2);
          await tx`
            insert into public.triage_jobs (organization_id, case_id, trigger, sequence)
            values (${scope.organizationId}::uuid, ${targetCaseId}::uuid, 'followup_message', ${nextSeq})
          `;
          triggerCaseId = targetCaseId;
          retriageQueued = true;
        }
      }

      const inserted = await tx<MsgRow[]>`
        insert into public.messages (
          organization_id, conversation_id, case_id, author_type, author_user_id,
          channel, visibility, body, client_message_id, delivery_status, seq
        )
        values (
          ${scope.organizationId}::uuid, ${conversationId}::uuid, ${targetCaseId}::uuid, 'guest',
          ${scope.userId}::uuid, ${body.channel}, 'public', ${body.body}, ${body.clientMessageId}, 'sent', 0
        )
        returning id, case_id, author_user_id, body, channel, seq::text, created_at
      `;
      const row = inserted[0];
      if (!row) throw new AppError({ code: 'internal', messageKey: 'errors.internal' });

      // Queue the Concierge turn unless THIS case is under live human takeover (AC16),
      // EXCEPT safety emergencies & brand-new cases which ALWAYS wake the handler (F-03).
      const control = await tx<{ mode: string; control_version: number }[]>`
        select mode, control_version from public.conversation_controls
        where conversation_id = ${conversationId}::uuid
          and organization_id = ${scope.organizationId}::uuid
      `;
      const ctl = control[0];
      const isSafetyNew = route.action === 'new_safety_case';
      const targetControlMode = targetCaseId ? (openCaseControlById.get(targetCaseId) ?? 'agents') : 'agents';
      let outboxQueued = false;
      if (isSafetyNew || openedNewCase || targetControlMode === 'agents') {
        const payload = tx.json({
          kind: 'guest_message',
          conversationId,
          caseId: targetCaseId,
          messageId: row.id,
        });
        await tx`
          insert into public.outbox_messages (organization_id, case_id, destination, dedupe_key, payload, control_version)
          values (
            ${scope.organizationId}::uuid, ${targetCaseId}::uuid, ${CONCIERGE_OUTBOX_DESTINATION},
            ${`concierge-turn:${row.id}`}, ${payload}, ${ctl ? Number(ctl.control_version) : 0}
          )
          on conflict (organization_id, dedupe_key) do nothing
        `;
        outboxQueued = true;
      }

      // Event last: keeps the per-organization seq lock short.
      const actor = tx.json({ type: 'user', userId: scope.userId, role: 'guest' });
      if (openedNewCase && targetCaseId && targetCaseRef) {
        await tx`
          insert into public.action_events (
            organization_id, conversation_id, case_id, actor, type, target_ref, status, public_summary, payload, case_version
          )
          values (
            ${scope.organizationId}::uuid, ${conversationId}::uuid, ${targetCaseId}::uuid, ${actor},
            'case.created', ${`case:${targetCaseId}`}, 'ok',
            ${tx.json({ key: 'guest.updates.case_created', params: { reference: targetCaseRef } })},
            ${tx.json({ category: route.action === 'new_safety_case' || route.action === 'new_case' ? route.inferredCategory : 'other', origin: 'guest' })},
            ${targetCaseVersion}
          )
        `;
      }
      const eventPayload = tx.json({ messageId: row.id, channel: body.channel, visibility: 'public' });
      await tx`
        insert into public.action_events (
          organization_id, conversation_id, case_id, actor, type, target_ref, status, payload, case_version
        )
        values (
          ${scope.organizationId}::uuid, ${conversationId}::uuid, ${targetCaseId}::uuid, ${actor},
          'message.sent', ${targetCaseId ? `case:${targetCaseId}` : `conversation:${conversationId}`}, 'ok',
          ${eventPayload}, ${targetCaseVersion}
        )
      `;
      return { row, replayed: false, triggerCaseId, outboxQueued, caseId: targetCaseId, retriageQueued };
    });

    if (!outcome.replayed) {
      if (outcome.triggerCaseId && deps.onCaseQueued) {
        deps.onCaseQueued(scope.organizationId, outcome.triggerCaseId);
      } else if (outcome.outboxQueued && deps.onOutboxQueued) {
        deps.onOutboxQueued();
      }
    }

    const message = PublicMessage.parse({
      id: outcome.row.id,
      author: 'guest',
      channel: outcome.row.channel,
      body: outcome.row.body,
      seq: Number(outcome.row.seq),
      createdAt: new Date(outcome.row.created_at).toISOString(),
    });
    return c.json(
      SendMessageResponse.parse({
        message,
        replayed: outcome.replayed,
        ...(outcome.caseId ? { caseId: outcome.caseId } : {}),
        ...(outcome.retriageQueued ? { retriageQueued: true } : {}),
      }),
      outcome.replayed ? 200 : 201,
    );
  }

  routes.post('/conversations/:conversationId/messages', messageLimit, async (c) => {
    const conversationId = pathUuid(c, 'conversationId');
    return handleGuestMessagePost(c, conversationId);
  });

  // Case-bound guest message route (D-01): validates guest ownership of caseId and binds directly to it.
  routes.post('/cases/:caseId/messages', messageLimit, async (c) => {
    const scope = scopeOf(c);
    const caseId = pathUuid(c, 'caseId');
    const owned = await sql<{ conversation_id: string }[]>`
      select c.conversation_id
      from public.cases c
      join public.conversations v
        on v.id = c.conversation_id and v.organization_id = c.organization_id
      where c.id = ${caseId}::uuid
        and c.organization_id = ${scope.organizationId}::uuid
        and v.customer_user_id = ${scope.userId}::uuid
      limit 1
    `;
    const convId = owned[0]?.conversation_id;
    if (!convId) throw notFound();
    return handleGuestMessagePost(c, convId, caseId);
  });

  // ---------- v2: Free-text conversation start without guided form (API_ROUTES.startGuestConversation) ----------
  routes.post('/reservations/:reservationId/messages', messageLimit, async (c) => {
    const scope = scopeOf(c);
    const reservationId = pathUuid(c, 'reservationId');
    const body = StartGuestConversationRequest.parse(await c.req.json());

    const outcome = await inTx(sql, async (tx) => {
      const rsvRows = await tx<
        {
          id: string;
          unit_external_ref: string;
          building_external_ref: string | null;
          guest: { preferredLanguage?: unknown } | null;
        }[]
      >`
        select
          r.id,
          u.external_ref as unit_external_ref,
          pn.external_ref as building_external_ref,
          r.guest
        from public.reservations r
        join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
        left join public.property_nodes pn
          on pn.organization_id = u.organization_id and pn.pms_id = u.parent_pms_id
        where r.id = ${reservationId}::uuid
          and r.organization_id = ${scope.organizationId}::uuid
          and r.customer_user_id = ${scope.userId}::uuid
        limit 1
      `;
      const rsv = rsvRows[0];
      if (!rsv) throw notFound();

      const rsvLang =
        typeof rsv.guest?.preferredLanguage === 'string' && rsv.guest.preferredLanguage.trim().length >= 2
          ? rsv.guest.preferredLanguage.trim()
          : 'en';
      // Always detect language from the guest's actual message text FIRST; fallback to preferredLanguage / reservation.
      const fallbackLang = body.preferredLanguage?.trim() || rsvLang;
      const detectedLang = detectGuestLanguage(body.body, fallbackLang).toLowerCase().slice(0, 2);
      const validLang = /^[a-z]{2}$/.test(detectedLang) ? detectedLang : 'en';

      // One conversation per guest + reservation (AC14/AC23).
      await tx`
        insert into public.conversations (organization_id, customer_user_id, reservation_id, started_on, language)
        values (${scope.organizationId}::uuid, ${scope.userId}::uuid, ${reservationId}::uuid, ${body.channel}, ${validLang})
        on conflict (reservation_id, customer_user_id) do nothing
      `;
      const convRows = await tx<{ id: string }[]>`
        select id from public.conversations
        where reservation_id = ${reservationId}::uuid
          and customer_user_id = ${scope.userId}::uuid
          and organization_id = ${scope.organizationId}::uuid
        for update
      `;
      const conversationId = convRows[0]?.id;
      if (!conversationId) throw new AppError({ code: 'internal', messageKey: 'errors.internal' });

      await tx`
        insert into public.conversation_controls (conversation_id, organization_id)
        values (${conversationId}::uuid, ${scope.organizationId}::uuid)
        on conflict (conversation_id) do nothing
      `;

      type MsgRow = {
        id: string;
        case_id: string | null;
        author_user_id: string | null;
        body: string;
        channel: 'chat' | 'voice';
        seq: string;
        created_at: Date;
        signal_id: string | null;
      };
      const existingMsg = await tx<MsgRow[]>`
        select id, case_id, author_user_id, body, channel, seq::text, created_at, signal_id
        from public.messages
        where conversation_id = ${conversationId}::uuid
          and organization_id = ${scope.organizationId}::uuid
          and client_message_id = ${body.clientMessageId}
        limit 1
      `;
      const prior = existingMsg[0];
      if (prior) {
        if (prior.author_user_id !== scope.userId || prior.body !== body.body) {
          throw new AppError({ code: 'conflict', messageKey: 'errors.conflict', detail: 'clientMessageId reused' });
        }
        const linkedCaseRows = prior.case_id
          ? await tx<{ id: string; reference: string }[]>`
              select id, reference from public.cases
              where id = ${prior.case_id}::uuid and organization_id = ${scope.organizationId}::uuid
              limit 1
            `
          : [];
        const linkedCase = linkedCaseRows[0];
        if (!linkedCase) throw new AppError({ code: 'internal', messageKey: 'errors.internal' });
        return {
          conversationId,
          caseId: linkedCase.id,
          caseReference: linkedCase.reference,
          row: prior,
          signalId: prior.signal_id ?? undefined,
          linkedExistingCase: false,
          retriageQueued: false,
          replayed: true,
        };
      }

      // Persist signal (T0 of every SLA clock, AC32).
      const dedupeKey = `guest-free:${createHash('sha256').update(`${scope.userId}:${reservationId}:${body.clientMessageId}`).digest('hex').slice(0, 40)}`;
      const signalPayload = tx.json({
        channel: body.channel,
        reportedUrgency: body.reportedUrgency ?? 'normal',
      });
      const sigRows = await tx<{ id: string; received_at: Date }[]>`
        insert into public.signals (
          organization_id, source, channel, dedupe_key, text, language, payload,
          reservation_id, unit_external_ref, building_external_ref, conversation_id, status
        )
        values (
          ${scope.organizationId}::uuid, 'guest_message', 'guest_app', ${dedupeKey},
          ${body.body}, ${validLang}, ${signalPayload},
          ${reservationId}::uuid, ${rsv.unit_external_ref}, ${rsv.building_external_ref},
          ${conversationId}::uuid, 'received'
        )
        returning id, received_at
      `;
      const signal = sigRows[0];
      if (!signal) throw new AppError({ code: 'internal', messageKey: 'errors.internal' });

      // Re-evaluate incoming message against ALL open cases on this reservation:
      // safety override ALWAYS first -> new urgent safety case; distinct topic -> new linked case;
      // status inquiry or contextual same-topic follow-up -> attach to matched case (+ re-triage if needed).
      const openCaseRows = await tx<
        {
          id: string;
          reference: string;
          version: number;
          control_mode: 'agents' | 'human';
          category: OpenCaseSummary['category'];
          subcategory: string | null;
          case_type: string | null;
          triage_mode: OpenCaseSummary['triageMode'];
          initial_text: string | null;
        }[]
      >`
        select
          c.id, c.reference, c.version, c.control_mode, c.category, c.subcategory, c.case_type, c.triage_mode,
          coalesce(
            (select gi.summary ->> 'freeText' from public.guest_intakes gi
             where gi.id = c.intake_id and gi.organization_id = c.organization_id limit 1),
            (select m.body from public.messages m
             where m.case_id = c.id and m.organization_id = c.organization_id and m.author_type = 'guest'
             order by m.seq asc limit 1)
          ) as initial_text
        from public.cases c
        where c.conversation_id = ${conversationId}::uuid
          and c.organization_id = ${scope.organizationId}::uuid
          and c.operational_status <> 'resolved'
        order by c.updated_at desc, c.created_at desc
        for update
      `;
      const openCaseControlById = new Map(openCaseRows.map((r) => [r.id, r.control_mode]));
      const openCases: OpenCaseSummary[] = openCaseRows.map((r) => ({
        id: r.id,
        reference: r.reference,
        version: Number(r.version),
        category: r.category,
        subcategory: r.subcategory,
        caseType: r.case_type,
        triageMode: r.triage_mode,
        initialText: r.initial_text,
      }));

      const route = classifyIncomingMessageAgainstOpenCases({
        text: body.body,
        reportedUrgency: body.reportedUrgency,
        openCases,
        isConversationStartEndpoint: true,
      });

      let caseRow: { id: string; reference: string; version: number };
      let linkedExistingCase = false;
      let retriageQueued = false;
      let linkEffect: 'status_question' | 'confirmation' | 'new_fact' | 'aggravation' | 'new_issue' = 'new_fact';

      if (route.action === 'new_safety_case' || route.action === 'new_case') {
        const isSafety = route.action === 'new_safety_case';
        // Leave category='other', subcategory=null when free-text has no form intake so triage rules & model
        // evaluate freely without premature category lock-in (except explicit urgency for safety).
        const insertedCases = await tx<{ id: string; reference: string; version: number }[]>`
          insert into public.cases (
            organization_id, conversation_id, reservation_id, category, subcategory,
            priority, origin, opened_by_signal_id, sla_started_at,
            first_reply_deadline_at, handling_deadline_at
          )
          values (
            ${scope.organizationId}::uuid, ${conversationId}::uuid, ${reservationId}::uuid,
            'other', null,
            ${isSafety || body.reportedUrgency === 'urgent' ? 'urgent' : 'medium'},
            'guest', ${signal.id}::uuid, ${signal.received_at},
            ${signal.received_at}::timestamptz + interval '60 seconds',
            ${signal.received_at}::timestamptz + interval '300 seconds'
          )
          returning id, reference, version
        `;
        const created = insertedCases[0];
        if (!created) throw new AppError({ code: 'internal', messageKey: 'errors.internal' });
        caseRow = created;

        await tx`
          insert into public.triage_jobs (organization_id, case_id, trigger, sequence, signal_id)
          values (${scope.organizationId}::uuid, ${caseRow.id}::uuid, 'first_message', 1, ${signal.id}::uuid)
        `;

        // Link to any open cases on the same reservation via case_links
        for (const relId of route.relatedCaseIds) {
          await tx`
            insert into public.case_links (organization_id, case_id, related_case_id, relation)
            values (${scope.organizationId}::uuid, ${caseRow.id}::uuid, ${relId}::uuid, 'same_reservation')
            on conflict do nothing
          `;
        }
      } else {
        linkedExistingCase = true;
        caseRow = {
          id: route.targetCase.id,
          reference: route.targetCase.reference,
          version: route.targetCase.version,
        };
        linkEffect = route.action === 'status_inquiry' ? 'status_question' : route.effect;

        await tx`
          update public.cases
          set updated_at = now()
          where id = ${caseRow.id}::uuid
            and organization_id = ${scope.organizationId}::uuid
        `;

        if (route.action === 'followup_same_case' && route.queueRetriage) {
          const seqRows = await tx<{ next_seq: number }[]>`
            select coalesce(max(sequence), 0)::int + 1 as next_seq
            from public.triage_jobs
            where case_id = ${caseRow.id}::uuid and organization_id = ${scope.organizationId}::uuid
          `;
          const nextSeq = Number(seqRows[0]?.next_seq ?? 2);
          await tx`
            insert into public.triage_jobs (organization_id, case_id, trigger, sequence, signal_id)
            values (${scope.organizationId}::uuid, ${caseRow.id}::uuid, 'followup_message', ${nextSeq}, ${signal.id}::uuid)
          `;
          retriageQueued = true;
        }
      }

      const insertedMsg = await tx<MsgRow[]>`
        insert into public.messages (
          organization_id, conversation_id, case_id, author_type, author_user_id,
          channel, visibility, body, client_message_id, delivery_status, seq, signal_id
        )
        values (
          ${scope.organizationId}::uuid, ${conversationId}::uuid, ${caseRow.id}::uuid, 'guest',
          ${scope.userId}::uuid, ${body.channel}, 'public', ${body.body}, ${body.clientMessageId},
          'sent', 0, ${signal.id}::uuid
        )
        returning id, case_id, author_user_id, body, channel, seq::text, created_at, signal_id
      `;
      const msgRow = insertedMsg[0];
      if (!msgRow) throw new AppError({ code: 'internal', messageKey: 'errors.internal' });

      await tx`
        update public.signals
        set case_id = ${caseRow.id}::uuid,
            message_id = ${msgRow.id}::uuid,
            status = ${linkedExistingCase ? 'case_linked' : 'case_opened'}
        where id = ${signal.id}::uuid
          and organization_id = ${scope.organizationId}::uuid
      `;

      const control = await tx<{ mode: string; control_version: number }[]>`
        select mode, control_version from public.conversation_controls
        where conversation_id = ${conversationId}::uuid
          and organization_id = ${scope.organizationId}::uuid
      `;
      const ctl = control[0];
      const isSafetyNew = route.action === 'new_safety_case';
      const targetControlMode = linkedExistingCase ? (openCaseControlById.get(caseRow.id) ?? 'agents') : 'agents';
      let outboxQueued = false;
      if (isSafetyNew || !linkedExistingCase || targetControlMode === 'agents') {
        const outboxPayload = tx.json({
          kind: 'guest_message',
          conversationId,
          caseId: caseRow.id,
          messageId: msgRow.id,
          signalId: signal.id,
        });
        await tx`
          insert into public.outbox_messages (organization_id, case_id, destination, dedupe_key, payload, control_version)
          values (
            ${scope.organizationId}::uuid, ${caseRow.id}::uuid, ${CONCIERGE_OUTBOX_DESTINATION},
            ${`concierge-turn:${msgRow.id}`}, ${outboxPayload}, ${ctl ? Number(ctl.control_version) : 0}
          )
          on conflict (organization_id, dedupe_key) do nothing
        `;
        outboxQueued = true;
      }

      const actor = tx.json({ type: 'user', userId: scope.userId, role: 'guest' });
      await tx`
        insert into public.action_events (
          organization_id, conversation_id, case_id, actor, type, target_ref, status, payload, case_version
        )
        values (
          ${scope.organizationId}::uuid, ${conversationId}::uuid, ${caseRow.id}::uuid, ${actor},
          'signal.received', ${`signal:${signal.id}`}, 'ok',
          ${tx.json({
            signalId: signal.id,
            source: 'guest_message',
            detector: null,
            receivedAt: new Date(signal.received_at).toISOString(),
            reservationResolved: true,
          })},
          ${Number(caseRow.version)}
        )
      `;
      if (!linkedExistingCase) {
        await tx`
          insert into public.action_events (
            organization_id, conversation_id, case_id, actor, type, target_ref, status, public_summary, payload, case_version
          )
          values (
            ${scope.organizationId}::uuid, ${conversationId}::uuid, ${caseRow.id}::uuid, ${actor},
            'case.created', ${`case:${caseRow.id}`}, 'ok',
            ${tx.json({ key: 'guest.updates.case_created', params: { reference: caseRow.reference } })},
            ${tx.json({ signalId: signal.id, category: 'other', subcategory: null, origin: 'guest' })},
            ${Number(caseRow.version)}
          )
        `;
      } else {
        await tx`
          insert into public.action_events (
            organization_id, conversation_id, case_id, actor, type, target_ref, status, payload, case_version
          )
          values (
            ${scope.organizationId}::uuid, ${conversationId}::uuid, ${caseRow.id}::uuid, ${actor},
            'case.signal_linked', ${`case:${caseRow.id}`}, 'ok',
            ${tx.json({
              signalId: signal.id,
              source: 'guest_message',
              effect: linkEffect,
              retriage: retriageQueued,
            })},
            ${Number(caseRow.version)}
          )
        `;
      }
      await tx`
        insert into public.action_events (
          organization_id, conversation_id, case_id, actor, type, target_ref, status, payload, case_version
        )
        values (
          ${scope.organizationId}::uuid, ${conversationId}::uuid, ${caseRow.id}::uuid, ${actor},
          'message.sent', ${`case:${caseRow.id}`}, 'ok',
          ${tx.json({ messageId: msgRow.id, channel: body.channel, visibility: 'public' })},
          ${Number(caseRow.version)}
        )
      `;

      return {
        conversationId,
        caseId: caseRow.id,
        caseReference: caseRow.reference,
        row: msgRow,
        signalId: signal.id,
        linkedExistingCase,
        retriageQueued,
        outboxQueued,
        replayed: false,
      };
    });

    if (!outcome.replayed) {
      if ((!outcome.linkedExistingCase || outcome.retriageQueued) && deps.onCaseQueued) {
        deps.onCaseQueued(scope.organizationId, outcome.caseId);
      } else if (outcome.outboxQueued && deps.onOutboxQueued) {
        deps.onOutboxQueued();
      }
    }

    const message = PublicMessage.parse({
      id: outcome.row.id,
      author: 'guest',
      channel: outcome.row.channel,
      body: outcome.row.body,
      seq: Number(outcome.row.seq),
      createdAt: new Date(outcome.row.created_at).toISOString(),
    });
    return c.json(
      StartGuestConversationResponse.parse({
        conversationId: outcome.conversationId,
        caseId: outcome.caseId,
        caseReference: outcome.caseReference,
        message,
        replayed: outcome.replayed,
        ...(outcome.signalId ? { signalId: outcome.signalId } : {}),
        linkedExistingCase: outcome.linkedExistingCase,
        retriageQueued: outcome.retriageQueued,
      }),
      outcome.replayed ? 200 : 201,
    );
  });

  // ---------- v2.1: Guest requests a human (API_ROUTES.guestRequestHuman, idempotent) ----------
  routes.post('/cases/:caseId/request-human', intakeLimit, async (c) => {
    const scope = scopeOf(c);
    const caseId = pathUuid(c, 'caseId');
    const body = GuestRequestHumanRequest.parse(await c.req.json());

    const ownedRows = await sql<
      {
        id: string;
        reference: string;
        conversation_id: string;
        version: number;
        control_mode: string;
        language: string;
        guest_first_name: string;
        org_name: string;
        timezone: string | null;
        country: string | null;
      }[]
    >`
      select
        c.id, c.reference, c.conversation_id, c.version, c.control_mode,
        coalesce(v.language, 'en') as language,
        coalesce(r.guest ->> 'firstName', split_part(coalesce(r.guest ->> 'fullName', 'Guest'), ' ', 1)) as guest_first_name,
        o.name as org_name,
        coalesce(u.timezone, pn.timezone, o.default_timezone) as timezone,
        coalesce(u.country, pn.country, o.default_country) as country
      from public.cases c
      join public.conversations v on v.id = c.conversation_id and v.organization_id = c.organization_id
      join public.reservations r on r.id = c.reservation_id and r.organization_id = c.organization_id
      join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
      left join public.property_nodes pn on pn.organization_id = u.organization_id and pn.pms_id = u.parent_pms_id
      join public.organizations o on o.id = c.organization_id
      where c.id = ${caseId}::uuid
        and c.organization_id = ${scope.organizationId}::uuid
        and v.customer_user_id = ${scope.userId}::uuid
      limit 1
    `;
    const owned = ownedRows[0];
    if (!owned) throw notFound();

    // Resolve organization's default escalation queue & templates from knowledge_documents
    let defaultQueue = FALLBACK_HUMAN_QUEUE_REF;
    let firstReplyTemplates = null;
    let serviceStandards = null;
    try {
      const knowledge = await loadOrgKnowledge(sql, scope.organizationId);
      defaultQueue = resolveDefaultQueueRef(knowledge.routing);
      firstReplyTemplates = knowledge.firstReplyTemplates;
      serviceStandards = knowledge.serviceStandards ?? null;
    } catch {
      // Fallback to neutral queue ref if routing doc is not loaded in minimal test orgs
    }

    const runRows = await sql<{ id: string }[]>`
      insert into public.agent_runs (
        organization_id, case_id, agent_id, status, model, summary, started_at
      )
      values (
        ${scope.organizationId}::uuid,
        ${caseId}::uuid,
        'concierge',
        'running',
        'guest-request-human',
        'Guest requested human colleague takeover',
        now()
      )
      returning id
    `;
    const runId = runRows[0]?.id;
    if (!runId) throw new AppError({ code: 'internal', messageKey: 'errors.internal' });

    const trimmedNote = body.note?.trim() || null;
    const reason = trimmedNote
      ? `Guest requested a human specialist: ${trimmedNote}`.slice(0, 500)
      : 'Guest requested a human specialist via case status view.';
    const escIdemKey = `guest-req-human:${scope.userId}:${caseId}:${body.idempotencyKey}`;

    let currentVersion = Number(owned.version);
    const escRes = await deps.toolExecutor.executeTool(
      {
        tool: 'escalate_to_human',
        idempotencyKey: escIdemKey,
        organizationId: scope.organizationId,
        caseId,
        expectedCaseVersion: currentVersion,
        actor: { type: 'agent', agentId: 'concierge', runId },
        input: {
          caseId,
          reason,
          queue: defaultQueue,
        },
      },
      { kind: 'server' },
    );

    if (escRes.status !== 'ok') {
      await sql`
        update public.agent_runs set status = 'failed', finished_at = now()
        where id = ${runId}::uuid and organization_id = ${scope.organizationId}::uuid
      `;
      throw toolResultError(escRes);
    }

    const humanTaskId = (escRes.output as { humanTaskId: string }).humanTaskId;
    if (escRes.caseVersion !== null) currentVersion = escRes.caseVersion;

    if (!escRes.replayed) {
      const now = new Date();
      const composed = composeFirstReply({
        language: owned.language,
        decision: 'human_escalation',
        caseReference: owned.reference,
        caseType: null,
        isSafetyEmergency: false,
        guestFirstName: owned.guest_first_name || 'Guest',
        organizationName: owned.org_name,
        templates: firstReplyTemplates,
        serviceStandards,
        timezone: owned.timezone,
        now,
        country: owned.country,
      });

      // Emit public guest.human_requested timeline milestone
      await sql`
        insert into public.action_events (
          organization_id, conversation_id, case_id, actor, type, target_ref, status,
          public_summary, payload, case_version
        )
        values (
          ${scope.organizationId}::uuid, ${owned.conversation_id}::uuid, ${caseId}::uuid,
          ${sql.json({ type: 'user', userId: scope.userId, role: 'guest' })},
          'guest.human_requested', ${`case:${caseId}`}, 'ok',
          ${sql.json({ key: 'guest.updates.human_requested', params: {} })},
          ${sql.json({ humanTaskId, queue: defaultQueue, noteProvided: Boolean(trimmedNote) })},
          ${currentVersion}
        )
      `;

      // Publish honest acknowledgement BEFORE pausing automated replies
      if (owned.control_mode === 'agents') {
        const pubRes = await deps.toolExecutor.executeTool(
          {
            tool: 'publish_customer_update',
            idempotencyKey: `guest-req-human-ack:${scope.userId}:${caseId}:${body.idempotencyKey}`,
            organizationId: scope.organizationId,
            caseId,
            expectedCaseVersion: currentVersion,
            actor: { type: 'agent', agentId: 'concierge', runId },
            input: {
              caseId,
              conversationId: owned.conversation_id,
              body: composed.body,
              language: composed.language,
              purpose: 'update',
              factRefs: [
                { type: 'human_task', id: humanTaskId },
                { type: 'case', id: caseId },
              ],
            },
          },
          { kind: 'server' },
        );
        if (pubRes.status === 'ok' && pubRes.caseVersion !== null) {
          currentVersion = pubRes.caseVersion;
        }
      }

      // Schedule follow-up timer so handling.nextUpdateBy is set for the human handoff
      const timerRes = await deps.toolExecutor.executeTool(
        {
          tool: 'set_followup_timer',
          idempotencyKey: `guest-req-human-timer:${scope.userId}:${caseId}:${body.idempotencyKey}`,
          organizationId: scope.organizationId,
          caseId,
          expectedCaseVersion: currentVersion,
          actor: { type: 'agent', agentId: 'concierge', runId },
          input: {
            caseId,
            kind: 'guest_update',
            dueAt: composed.nextUpdateDueAt,
            owner: { type: 'queue', queue: defaultQueue },
            note: `Human specialist follow-up after guest request (${composed.nextUpdateBy})`,
          },
        },
        { kind: 'server' },
      );
      if (timerRes.status === 'ok' && timerRes.caseVersion !== null) {
        currentVersion = timerRes.caseVersion;
      }

      // Pause automated agent replies on this conversation & case
      await inTx(sql, async (tx) => {
        const updatedCase = await tx<{ version: number }[]>`
          update public.cases
          set control_mode = 'human',
              operational_status = 'waiting_human',
              version = version + 1
          where id = ${caseId}::uuid
            and organization_id = ${scope.organizationId}::uuid
          returning version
        `;
        const nextVer = Number(updatedCase[0]?.version ?? currentVersion);

        // Drop pending automated concierge turns for this case
        await tx`
          update public.outbox_messages
          set status = 'dropped',
              last_error = 'guest_requested_human'
          where organization_id = ${scope.organizationId}::uuid
            and case_id = ${caseId}::uuid
            and destination = ${CONCIERGE_OUTBOX_DESTINATION}
            and status = 'pending'
        `;

        // Set conversation_controls to human mode if an org staff owner is available
        // (conversation_controls_owner_check requires owner_user_id when mode = 'human')
        const staffRows = await tx<{ id: string }[]>`
          select id from public.profiles
          where org_id = ${scope.organizationId}::uuid
            and role in ('auditor', 'admin')
          order by case role when 'auditor' then 0 else 1 end, created_at asc
          limit 1
        `;
        const staffOwnerId = staffRows[0]?.id ?? null;
        if (staffOwnerId) {
          const ctlRows = await tx<{ control_version: number }[]>`
            insert into public.conversation_controls (
              conversation_id, organization_id, mode, owner_user_id, control_version
            )
            values (${owned.conversation_id}::uuid, ${scope.organizationId}::uuid, 'human', ${staffOwnerId}::uuid, 1)
            on conflict (conversation_id) do update
            set mode = 'human',
                owner_user_id = coalesce(public.conversation_controls.owner_user_id, ${staffOwnerId}::uuid),
                control_version = public.conversation_controls.control_version + 1
            returning control_version
          `;
          const ctlVer = Number(ctlRows[0]?.control_version ?? 1);
          await tx`
            insert into public.action_events (
              organization_id, conversation_id, case_id, actor, type, target_ref, status,
              public_summary, payload, case_version
            )
            values (
              ${scope.organizationId}::uuid, ${owned.conversation_id}::uuid, ${caseId}::uuid,
              ${tx.json({ type: 'system', component: 'guest_request_human' })},
              'conversation.takeover_started', ${`conversation:${owned.conversation_id}`}, 'ok',
              ${tx.json({ key: 'guest.updates.human_paused_agents', params: {} })},
              ${tx.json({
                auditorUserId: staffOwnerId,
                controlVersion: ctlVer,
                summary: 'Guest requested human specialist takeover',
              })},
              ${nextVer}
            )
          `;
        }
      });
    }

    await sql`
      update public.agent_runs set status = 'succeeded', finished_at = now()
      where id = ${runId}::uuid and organization_id = ${scope.organizationId}::uuid
    `;

    const refreshed = await loadOwnedPublicCase(sql, scope, caseId);
    if (!refreshed) throw notFound();

    return c.json(
      GuestRequestHumanResponse.parse({
        case: refreshed.case,
        humanTaskId,
        replayed: escRes.replayed,
        serverTime: refreshed.serverTime,
      }),
      200,
    );
  });

  // ---------- v2.1: Guest resolution feedback (confirm close vs still_broken reopen, idempotent) ----------
  routes.post('/cases/:caseId/resolution-feedback', intakeLimit, async (c) => {
    const scope = scopeOf(c);
    const caseId = pathUuid(c, 'caseId');
    const body = GuestResolutionFeedbackRequest.parse(await c.req.json());

    const ownedRows = await sql<
      {
        id: string;
        reference: string;
        conversation_id: string;
        version: number;
        operational_status: string;
        control_mode: string;
        language: string;
      }[]
    >`
      select c.id, c.reference, c.conversation_id, c.version, c.operational_status, c.control_mode,
             coalesce(v.language, 'en') as language
      from public.cases c
      join public.conversations v on v.id = c.conversation_id and v.organization_id = c.organization_id
      where c.id = ${caseId}::uuid
        and c.organization_id = ${scope.organizationId}::uuid
        and v.customer_user_id = ${scope.userId}::uuid
      limit 1
    `;
    const owned = ownedRows[0];
    if (!owned) throw notFound();

    const rating = body.rating ?? null;
    const idemKey = `u:${scope.userId}:res-fb:${createHash('sha256').update(`${caseId}:${body.idempotencyKey}`).digest('hex')}`;
    const reqHash = createHash('sha256')
      .update(JSON.stringify({ caseId, outcome: body.outcome, note: body.note ?? null, rating }))
      .digest('hex');

    // Reserve idempotency key cleanly
    const existingIdem = await sql<{ request_hash: string; result: unknown }[]>`
      select request_hash, result
      from public.idempotency_keys
      where organization_id = ${scope.organizationId}::uuid
        and key = ${idemKey}
      limit 1
    `;
    if (existingIdem[0]) {
      if (existingIdem[0].request_hash !== reqHash) {
        throw new AppError({
          code: 'conflict',
          messageKey: 'errors.conflict',
          detail: 'idempotencyKey reused with different resolution feedback payload',
        });
      }
      const stored = (existingIdem[0].result ?? {}) as {
        evidenceId?: string | null;
        reopened?: boolean;
      };
      const refreshed = await loadOwnedPublicCase(sql, scope, caseId);
      if (!refreshed) throw notFound();
      return c.json(
        GuestResolutionFeedbackResponse.parse({
          case: refreshed.case,
          outcome: body.outcome,
          evidenceId: stored.evidenceId ?? null,
          reopened: Boolean(stored.reopened),
          replayed: true,
          serverTime: refreshed.serverTime,
        }),
        200,
      );
    }

    let evidenceId: string | null = null;
    let reopened = false;

    if (body.outcome === 'confirmed') {
      // 1. Record guest_confirmation evidence + check double confirmation (operational/fix evidence)
      const prep = await inTx(sql, async (tx) => {
        const summaryText = body.note?.trim() || 'Guest confirmed the issue is resolved.';
        const evRows = await tx<{ id: string }[]>`
          insert into public.evidence (
            organization_id, case_id, kind, source, summary, data, guest_visible
          )
          values (
            ${scope.organizationId}::uuid, ${caseId}::uuid, 'guest_confirmation',
            ${tx.json({ type: 'guest', userId: scope.userId })},
            ${summaryText.slice(0, 500)},
            ${tx.json({ outcome: 'confirmed', note: body.note?.trim() ?? null, rating })},
            true
          )
          returning id
        `;
        const guestEvId = evRows[0]?.id;
        if (!guestEvId) throw new AppError({ code: 'internal', messageKey: 'errors.internal' });

        // Check for operational/human/integration fix evidence (double confirmation: CS-12 / AC08)
        const fixEvidenceRows = await tx<{ id: string }[]>`
          select id from public.evidence
          where case_id = ${caseId}::uuid
            and organization_id = ${scope.organizationId}::uuid
            and kind in ('operator_report', 'verification', 'photo')
          order by recorded_at desc
          limit 1
        `;
        const completedServiceRows = await tx<{ id: string }[]>`
          select id from public.service_requests
          where case_id = ${caseId}::uuid
            and organization_id = ${scope.organizationId}::uuid
            and status = 'completed'
          limit 1
        `;
        const latestPublicMsgRows = await tx<{ id: string }[]>`
          select id from public.messages
          where conversation_id = ${owned.conversation_id}::uuid
            and organization_id = ${scope.organizationId}::uuid
            and visibility = 'public'
          order by seq desc
          limit 1
        `;
        const caseVerRows = await tx<{ version: number }[]>`
          select version from public.cases
          where id = ${caseId}::uuid and organization_id = ${scope.organizationId}::uuid
          for update
        `;
        const ver = Number(caseVerRows[0]?.version ?? owned.version);

        const guestActor = tx.json({ type: 'user', userId: scope.userId, role: 'guest' });
        await tx`
          insert into public.action_events (
            organization_id, conversation_id, case_id, actor, type, target_ref, status,
            public_summary, payload, case_version
          )
          values (
            ${scope.organizationId}::uuid, ${owned.conversation_id}::uuid, ${caseId}::uuid,
            ${guestActor}, 'evidence.recorded', ${`evidence:${guestEvId}`}, 'ok',
            null, ${tx.json({ evidenceId: guestEvId, kind: 'guest_confirmation' })}, ${ver}
          )
        `;
        await tx`
          insert into public.action_events (
            organization_id, conversation_id, case_id, actor, type, target_ref, status,
            public_summary, payload, case_version
          )
          values (
            ${scope.organizationId}::uuid, ${owned.conversation_id}::uuid, ${caseId}::uuid,
            ${guestActor}, 'guest.resolution_feedback', ${`case:${caseId}`}, 'ok',
            ${tx.json({ key: 'guest.updates.resolution_confirmed', params: {} })},
            ${tx.json({ outcome: 'confirmed', evidenceId: guestEvId, reopened: false, rating })}, ${ver}
          )
        `;

        return {
          guestEvId,
          fixEvId: fixEvidenceRows[0]?.id ?? null,
          hasCompletedService: completedServiceRows.length > 0,
          latestPublicMsgId: latestPublicMsgRows[0]?.id ?? null,
          caseVersion: ver,
        };
      });

      evidenceId = prep.guestEvId;
      const doubleConfirmed = Boolean(prep.fixEvId) || prep.hasCompletedService;

      // 2. When double confirmation holds, close via ToolExecutor (`resolve_case`)
      if (doubleConfirmed && owned.operational_status !== 'resolved') {
        const runRows = await sql<{ id: string }[]>`
          insert into public.agent_runs (
            organization_id, case_id, agent_id, status, model, summary, started_at
          )
          values (
            ${scope.organizationId}::uuid, ${caseId}::uuid, 'concierge', 'running',
            'guest-resolution-confirmed', 'Closing case after double confirmation', now()
          )
          returning id
        `;
        const runId = runRows[0]?.id;
        let currentVersion = prep.caseVersion;
        let informedMsgId = prep.latestPublicMsgId;

        if (runId) {
          const toolCaller = createVersionAwareToolCaller({
            sql,
            toolExecutor: deps.toolExecutor,
            organizationId: scope.organizationId,
            caseId,
            initialVersion: currentVersion,
          });
          if (owned.control_mode === 'agents') {
            const closingBodyByLang: Record<string, string> = {
              es: `Gracias por confirmar que el caso ${owned.reference} está resuelto. Cerramos el caso ahora; si el problema vuelve a aparecer, puedes reabrirlo en cualquier momento.`,
              de: `Vielen Dank für Ihre Bestätigung zu Vorgang ${owned.reference}. Wir schließen den Vorgang jetzt; sollte das Problem erneut auftreten, können Sie ihn jederzeit wieder öffnen.`,
              it: `Grazie per aver confermato che la pratica ${owned.reference} è risolta. Chiudiamo la pratica ora; se il problema dovesse ripresentarsi, può riaprirla in qualsiasi momento.`,
              fr: `Merci d'avoir confirmé que le dossier ${owned.reference} est résolu. Nous le clôturons maintenant ; si le problème réapparaît, vous pouvez le rouvrir à tout moment.`,
              en: `Thank you for confirming case ${owned.reference} is resolved. We are closing the case now; if the issue returns, you can reopen it anytime.`,
            };
            const langKey = owned.language.toLowerCase().slice(0, 2);
            const pubRes = await toolCaller.call({
              tool: 'publish_customer_update',
              idempotencyKey: `guest-confirm-close-msg:${scope.userId}:${caseId}:${body.idempotencyKey}`,
              actor: { type: 'agent', agentId: 'concierge', runId },
              input: {
                caseId,
                conversationId: owned.conversation_id,
                body: closingBodyByLang[langKey] ?? closingBodyByLang['en']!,
                language: langKey,
                purpose: 'closing',
                factRefs: [
                  { type: 'evidence', id: prep.guestEvId },
                  { type: 'case', id: caseId },
                ],
              },
            });
            if (pubRes.status === 'ok') {
              informedMsgId = (pubRes.output as { messageId: string }).messageId;
              if (pubRes.caseVersion !== null) currentVersion = pubRes.caseVersion;
            }
          }

          if (informedMsgId) {
            const evidenceIds = prep.fixEvId ? [prep.fixEvId, prep.guestEvId] : [prep.guestEvId];
            const resClose = await toolCaller.call({
              tool: 'resolve_case',
              idempotencyKey: `guest-confirm-resolve:${scope.userId}:${caseId}:${body.idempotencyKey}`,
              actor: { type: 'agent', agentId: 'concierge', runId },
              input: {
                caseId,
                evidenceIds,
                guestInformedMessageId: informedMsgId,
              },
            });
            if (resClose.status === 'ok') {
              // Cancel any pending follow-up timers once resolved
              await sql`
                update public.followup_timers
                set status = 'cancelled'
                where case_id = ${caseId}::uuid
                  and organization_id = ${scope.organizationId}::uuid
                  and status = 'scheduled'
              `;
            }
          }

          await sql`
            update public.agent_runs set status = 'succeeded', finished_at = now()
            where id = ${runId}::uuid and organization_id = ${scope.organizationId}::uuid
          `;
        }
      }
    } else {
      // outcome === 'still_broken': reopen the SAME case and queue re-triage (sequence + 1)
      await inTx(sql, async (tx) => {
        const updated = await tx<{ version: number }[]>`
          update public.cases
          set operational_status = 'reopened',
              resolved_at = null,
              handled_at = null,
              handling_class = null,
              version = version + 1
          where id = ${caseId}::uuid
            and organization_id = ${scope.organizationId}::uuid
          returning version
        `;
        const nextVer = Number(updated[0]?.version ?? Number(owned.version) + 1);

        const seqRows = await tx<{ next_seq: number }[]>`
          select coalesce(max(sequence), 0)::int + 1 as next_seq
          from public.triage_jobs
          where case_id = ${caseId}::uuid and organization_id = ${scope.organizationId}::uuid
        `;
        const nextSeq = Number(seqRows[0]?.next_seq ?? 2);
        await tx`
          insert into public.triage_jobs (organization_id, case_id, trigger, sequence)
          values (${scope.organizationId}::uuid, ${caseId}::uuid, 'followup_message', ${nextSeq})
        `;

        if (body.note && body.note.trim().length > 0) {
          await tx`
            insert into public.messages (
              organization_id, conversation_id, case_id, author_type, author_user_id,
              channel, visibility, body, delivery_status, seq
            )
            values (
              ${scope.organizationId}::uuid, ${owned.conversation_id}::uuid, ${caseId}::uuid,
              'guest', ${scope.userId}::uuid, 'chat', 'public', ${body.note.trim()}, 'sent', 0
            )
          `;
        }

        const guestActor = tx.json({ type: 'user', userId: scope.userId, role: 'guest' });
        await tx`
          insert into public.action_events (
            organization_id, conversation_id, case_id, actor, type, target_ref, status,
            public_summary, payload, case_version
          )
          values (
            ${scope.organizationId}::uuid, ${owned.conversation_id}::uuid, ${caseId}::uuid,
            ${guestActor}, 'guest.resolution_feedback', ${`case:${caseId}`}, 'ok',
            ${tx.json({ key: 'guest.updates.resolution_still_broken', params: {} })},
            ${tx.json({ outcome: 'still_broken', evidenceId: null, reopened: true, rating })},
            ${nextVer}
          )
        `;
        await tx`
          insert into public.action_events (
            organization_id, conversation_id, case_id, actor, type, target_ref, status,
            public_summary, payload, case_version
          )
          values (
            ${scope.organizationId}::uuid, ${owned.conversation_id}::uuid, ${caseId}::uuid,
            ${guestActor}, 'case.reopened', ${`case:${caseId}`}, 'ok',
            ${tx.json({ key: 'guest.updates.case_reopened', params: { reference: owned.reference } })},
            ${tx.json({ reason: 'guest_reported_still_broken', retriageSequence: nextSeq })},
            ${nextVer}
          )
        `;

        // Ensure a fresh follow-up timer exists so nextUpdateBy is set on the reopened case
        await tx`
          insert into public.followup_timers (
            organization_id, case_id, kind, due_at, owner, note, created_by_agent
          )
          select
            ${scope.organizationId}::uuid, ${caseId}::uuid, 'guest_update',
            now() + interval '30 minutes',
            ${tx.json({ type: 'agent', agentId: 'concierge' })},
            'Follow-up after guest reopened case (still_broken)',
            'concierge'
          where not exists (
            select 1 from public.followup_timers
            where case_id = ${caseId}::uuid
              and organization_id = ${scope.organizationId}::uuid
              and status = 'scheduled'
          )
        `;

        // Enqueue agent turn if conversation is under agents control
        const ctlRows = await tx<{ mode: string; control_version: number }[]>`
          select mode, control_version from public.conversation_controls
          where conversation_id = ${owned.conversation_id}::uuid
            and organization_id = ${scope.organizationId}::uuid
        `;
        const ctl = ctlRows[0];
        if (!ctl || ctl.mode === 'agents') {
          await tx`
            insert into public.outbox_messages (organization_id, case_id, destination, dedupe_key, payload, control_version)
            values (
              ${scope.organizationId}::uuid, ${caseId}::uuid, ${CONCIERGE_OUTBOX_DESTINATION},
              ${`guest-reopen:${caseId}:${nextSeq}`},
              ${tx.json({ kind: 'guest_reopen', conversationId: owned.conversation_id, caseId, retriageSequence: nextSeq })},
              ${ctl ? Number(ctl.control_version) : 0}
            )
            on conflict (organization_id, dedupe_key) do nothing
          `;
        }
      });
      reopened = true;
      deps.onCaseQueued?.(scope.organizationId, caseId);
    }

    // Store idempotency result
    await sql`
      insert into public.idempotency_keys (organization_id, key, tool, request_hash, result)
      values (
        ${scope.organizationId}::uuid, ${idemKey}, 'resolve_case', ${reqHash},
        ${sql.json({ evidenceId, reopened })}
      )
      on conflict (organization_id, key) do nothing
    `;

    const refreshed = await loadOwnedPublicCase(sql, scope, caseId);
    if (!refreshed) throw notFound();

    return c.json(
      GuestResolutionFeedbackResponse.parse({
        case: refreshed.case,
        outcome: body.outcome,
        evidenceId,
        reopened,
        replayed: false,
        serverTime: refreshed.serverTime,
      }),
      200,
    );
  });

  return routes;
}
