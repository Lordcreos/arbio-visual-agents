/**
 * Signal ingestion & linking tools (`ingest_signal`, `link_signal_to_case`) plus
 * `POST /api/signals` HTTP route (`API_ROUTES.ingestSignal`).
 *
 * - Single entry queue for non-guest and channel signals (AC32, PRD §27).
 * - Strictly scoped to `organizationId` (never trusts IDs from another organization).
 * - Idempotent on `(organization_id, source, dedupe_key)`.
 * - Opens proactive cases (`origin = 'proactive'`) when a reservation is resolved and no open case
 *   exists, links to an existing open case (queuing re-triage when appropriate), or stores as
 *   `needs_person` when no reservation/guest link can be resolved.
 */
import {
  IngestSignalRequest,
  IngestSignalResponse,
  type IntakeCategory,
  type SignalSource,
  type TriageTrigger,
} from '@arbio/contracts';
import { Hono, type Context } from 'hono';
import type { AppVariables } from '../app.js';
import type { DatabaseSql } from '../db.js';
import { AppError } from '../errors.js';
import { CONCIERGE_OUTBOX_DESTINATION } from '../guest/submit-intake-tool.js';
import type { Logger } from '../logger.js';
import type { ToolExecutor, ToolHandler, ToolRegistry } from '../tools/types.js';
import { detectGuestLanguage } from '../agents/service-standards.js';

function mapSourceToTrigger(source: SignalSource): TriageTrigger {
  switch (source) {
    case 'device':
      return 'device_event';
    case 'email':
      return 'email_received';
    case 'calendar':
      return 'calendar_event';
    case 'partner':
      return 'partner_update';
    case 'system_timer':
      return 'system_timer';
    case 'channel_message':
      return 'channel_message';
    case 'guest_form':
      return 'intake_submitted';
    case 'guest_message':
    default:
      return 'first_message';
  }
}

function inferSignalCategory(input: {
  source: SignalSource;
  detector: string | null;
  text: string | null;
}): IntakeCategory {
  if (input.detector === 'lock_battery_low_before_arrival' || input.detector === 'access_code_expiring') {
    return 'access_checkin';
  }
  if (input.detector === 'reservation_overlap' || input.detector === 'late_checkout_vs_turnover') {
    return 'booking_schedule';
  }
  if (input.detector === 'arrival_unpaid') return 'payments';
  if (input.source === 'device') return 'access_checkin';
  if (input.source === 'calendar') return 'booking_schedule';

  const t = (input.text ?? '').toLowerCase();
  if (/heating|hot water|boiler|pump|water|appliance|heizung|wasser|agua|calefacc/i.test(t)) {
    return 'apartment_equipment';
  }
  if (/wi-?fi|wlan|router|internet/i.test(t)) return 'wifi';
  if (/lock|key|door|code|battery|schloss|tür|llave/i.test(t)) return 'access_checkin';
  if (/clean|housekeep|towel|linen|reinig|limpiez/i.test(t)) return 'cleaning';
  if (/noise|quiet|lärm|ruido/i.test(t)) return 'noise';
  if (/payment|refund|charge|pago|zahlung/i.test(t)) return 'payments';
  if (/overlap|double book|check-?out|check-?in|exten/i.test(t)) return 'booking_schedule';
  return 'other';
}

export const ingestSignalHandler: ToolHandler<'ingest_signal'> = async (ctx) => {
  const { tx, input, organizationId: org } = ctx;
  const producedByAgent = ctx.envelope.actor.type === 'agent' ? ctx.envelope.actor.agentId : null;

  // 1. Idempotent dedupe check on (organization_id, source, dedupe_key)
  const existingRows = await tx<
    {
      id: string;
      status: 'received' | 'case_opened' | 'case_linked' | 'needs_person' | 'ignored';
      case_id: string | null;
    }[]
  >`
    select id, status, case_id
    from public.signals
    where organization_id = ${org}::uuid
      and source = ${input.source}
      and dedupe_key = ${input.dedupeKey}
    limit 1
  `;
  const existing = existingRows[0];
  if (existing) {
    return {
      kind: 'ok',
      output: {
        signalId: existing.id,
        status: existing.status,
        caseId: existing.case_id,
        created: false,
      },
      caseId: existing.case_id,
    };
  }

  // 2. Resolve reservation & unit scope strictly inside this organization
  let resolvedReservationId: string | null = input.reservationId;
  let resolvedUnitRef: string | null = input.unitExternalRef;
  let resolvedBuildingRef: string | null = input.buildingExternalRef;
  let customerUserId: string | null = null;
  let guestLanguage = 'en';

  interface ResolvedRsvRow {
    id: string;
    customer_user_id: string | null;
    unit_external_ref: string;
    building_external_ref: string | null;
    guest: { preferredLanguage?: unknown } | null;
  }

  let rsv: ResolvedRsvRow | null = null;

  if (resolvedReservationId) {
    const rows = await tx<ResolvedRsvRow[]>`
      select r.id, r.customer_user_id, u.external_ref as unit_external_ref,
             pn.external_ref as building_external_ref, r.guest
      from public.reservations r
      join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
      left join public.property_nodes pn
        on pn.organization_id = u.organization_id and pn.pms_id = u.parent_pms_id
      where r.id = ${resolvedReservationId}::uuid
        and r.organization_id = ${org}::uuid
      limit 1
    `;
    rsv = rows[0] ?? null;
    if (!rsv) {
      // Never leak or link cross-org reservation IDs
      resolvedReservationId = null;
    }
  } else if (resolvedUnitRef) {
    const rows = await tx<ResolvedRsvRow[]>`
      select r.id, r.customer_user_id, u.external_ref as unit_external_ref,
             pn.external_ref as building_external_ref, r.guest
      from public.reservations r
      join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
      left join public.property_nodes pn
        on pn.organization_id = u.organization_id and pn.pms_id = u.parent_pms_id
      where r.organization_id = ${org}::uuid
        and u.external_ref = ${resolvedUnitRef}
        and r.lifecycle_state in ('during_stay', 'pre_checkin', 'confirmed')
      order by
        case r.lifecycle_state when 'during_stay' then 0 when 'pre_checkin' then 1 else 2 end,
        r.arrival_date asc
      limit 1
    `;
    rsv = rows[0] ?? null;
  } else if (resolvedBuildingRef) {
    const rows = await tx<ResolvedRsvRow[]>`
      select r.id, r.customer_user_id, u.external_ref as unit_external_ref,
             pn.external_ref as building_external_ref, r.guest
      from public.reservations r
      join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
      join public.property_nodes pn
        on pn.organization_id = u.organization_id and pn.pms_id = u.parent_pms_id
      where r.organization_id = ${org}::uuid
        and pn.external_ref = ${resolvedBuildingRef}
        and r.lifecycle_state in ('during_stay', 'pre_checkin', 'confirmed')
      order by
        case r.lifecycle_state when 'during_stay' then 0 when 'pre_checkin' then 1 else 2 end,
        r.arrival_date asc
      limit 1
    `;
    rsv = rows[0] ?? null;
  }

  if (rsv) {
    resolvedReservationId = rsv.id;
    resolvedUnitRef = resolvedUnitRef ?? rsv.unit_external_ref;
    resolvedBuildingRef = resolvedBuildingRef ?? rsv.building_external_ref;
    customerUserId = rsv.customer_user_id;
    const prefLang =
      typeof rsv.guest?.preferredLanguage === 'string' && rsv.guest.preferredLanguage.trim().length >= 2
        ? rsv.guest.preferredLanguage.trim()
        : 'en';
    guestLanguage = detectGuestLanguage(input.text, prefLang).slice(0, 2);
  } else {
    guestLanguage = detectGuestLanguage(input.text, 'en').slice(0, 2);
  }
  const validLang = /^[a-z]{2}$/.test(guestLanguage) ? guestLanguage : 'en';

  // 3. Insert persisted signal (T0 = received_at)
  const payloadJson = tx.json(input.payload as unknown as Parameters<typeof tx.json>[0]);
  const insertedSig = await tx<{ id: string; received_at: Date }[]>`
    insert into public.signals (
      organization_id, source, channel, dedupe_key, external_ref, text, language, payload,
      reservation_id, unit_external_ref, building_external_ref, status, produced_by_agent,
      detector, occurred_at
    )
    values (
      ${org}::uuid, ${input.source}, ${input.channel}, ${input.dedupeKey}, ${input.externalRef},
      ${input.text}, ${validLang}, ${payloadJson},
      ${resolvedReservationId}::uuid, ${resolvedUnitRef}, ${resolvedBuildingRef},
      'received', ${producedByAgent}, ${input.detector},
      ${input.occurredAt ? input.occurredAt : null}::timestamptz
    )
    returning id, received_at
  `;
  const sig = insertedSig[0];
  if (!sig) {
    return { kind: 'failed', errorCode: 'signal_insert_failed', message: 'Failed to insert signal', retryable: true };
  }

  // 4. If no reservation was resolved, route to auditor signal inbox (`needs_person`)
  if (!resolvedReservationId) {
    await tx`
      update public.signals
      set status = 'needs_person'
      where id = ${sig.id}::uuid and organization_id = ${org}::uuid
    `;
    ctx.emitEvent({
      type: 'signal.received',
      runId: null,
      targetRef: `signal:${sig.id}`,
      payload: {
        signalId: sig.id,
        source: input.source,
        detector: input.detector,
        receivedAt: new Date(sig.received_at).toISOString(),
        reservationResolved: false,
      },
    });
    return {
      kind: 'ok',
      output: { signalId: sig.id, status: 'needs_person' as const, caseId: null, created: true },
    };
  }

  // 5. Check for an existing open case on this reservation -> link signal & queue re-triage
  const openCases = await tx<{ id: string; conversation_id: string; reference: string; version: number }[]>`
    select id, conversation_id, reference, version
    from public.cases
    where organization_id = ${org}::uuid
      and reservation_id = ${resolvedReservationId}::uuid
      and operational_status <> 'resolved'
    order by updated_at desc
    limit 1
    for update
  `;
  const openCase = openCases[0];
  const trigger = mapSourceToTrigger(input.source);

  if (openCase) {
    await tx`
      update public.signals
      set case_id = ${openCase.id}::uuid,
          conversation_id = ${openCase.conversation_id}::uuid,
          status = 'case_linked'
      where id = ${sig.id}::uuid and organization_id = ${org}::uuid
    `;

    const seqRows = await tx<{ next_seq: number }[]>`
      select coalesce(max(sequence), 0)::int + 1 as next_seq
      from public.triage_jobs
      where case_id = ${openCase.id}::uuid and organization_id = ${org}::uuid
    `;
    const nextSeq = Number(seqRows[0]?.next_seq ?? 2);
    await tx`
      insert into public.triage_jobs (organization_id, case_id, trigger, sequence, signal_id)
      values (${org}::uuid, ${openCase.id}::uuid, ${trigger}, ${nextSeq}, ${sig.id}::uuid)
    `;

    ctx.emitEvent({
      type: 'signal.received',
      runId: null,
      conversationId: openCase.conversation_id,
      caseId: openCase.id,
      targetRef: `signal:${sig.id}`,
      payload: {
        signalId: sig.id,
        source: input.source,
        detector: input.detector,
        receivedAt: new Date(sig.received_at).toISOString(),
        reservationResolved: true,
      },
    });
    ctx.emitEvent({
      type: 'case.signal_linked',
      runId: null,
      conversationId: openCase.conversation_id,
      caseId: openCase.id,
      targetRef: `case:${openCase.id}`,
      payload: {
        signalId: sig.id,
        source: input.source,
        effect: 'new_fact',
        retriage: true,
      },
    });
    ctx.enqueueOutbox({
      caseId: openCase.id,
      destination: CONCIERGE_OUTBOX_DESTINATION,
      dedupeKey: `signal-linked:${sig.id}`,
      payload: { kind: 'signal_linked', caseId: openCase.id, signalId: sig.id, retriageSequence: nextSeq },
    });

    return {
      kind: 'ok',
      output: { signalId: sig.id, status: 'case_linked' as const, caseId: openCase.id, created: true },
      caseId: openCase.id,
      caseVersion: Number(openCase.version),
    };
  }

  // 6. No open case -> open a proactive case if a conversation can be attached
  let conversationId: string | null = null;
  const existingConv = await tx<{ id: string }[]>`
    select id from public.conversations
    where reservation_id = ${resolvedReservationId}::uuid
      and organization_id = ${org}::uuid
    order by created_at asc
    limit 1
  `;
  if (existingConv[0]) {
    conversationId = existingConv[0].id;
  } else if (customerUserId) {
    await tx`
      insert into public.conversations (organization_id, customer_user_id, reservation_id, started_on, language)
      values (${org}::uuid, ${customerUserId}::uuid, ${resolvedReservationId}::uuid, 'chat', ${validLang})
      on conflict (reservation_id, customer_user_id) do nothing
    `;
    const createdConv = await tx<{ id: string }[]>`
      select id from public.conversations
      where reservation_id = ${resolvedReservationId}::uuid
        and customer_user_id = ${customerUserId}::uuid
        and organization_id = ${org}::uuid
      limit 1
    `;
    conversationId = createdConv[0]?.id ?? null;
  } else {
    // Fallback to an org guest profile only if one is NOT required — keep unlinked reservations in `needs_person`
    await tx`
      update public.signals
      set status = 'needs_person'
      where id = ${sig.id}::uuid and organization_id = ${org}::uuid
    `;
    ctx.emitEvent({
      type: 'signal.received',
      runId: null,
      targetRef: `signal:${sig.id}`,
      payload: {
        signalId: sig.id,
        source: input.source,
        detector: input.detector,
        receivedAt: new Date(sig.received_at).toISOString(),
        reservationResolved: true,
      },
    });
    return {
      kind: 'ok',
      output: { signalId: sig.id, status: 'needs_person' as const, caseId: null, created: true },
    };
  }

  if (!conversationId) {
    return { kind: 'failed', errorCode: 'conversation_missing', message: 'Could not resolve conversation', retryable: true };
  }

  await tx`
    insert into public.conversation_controls (conversation_id, organization_id)
    values (${conversationId}::uuid, ${org}::uuid)
    on conflict (conversation_id) do nothing
  `;

  const category = inferSignalCategory({
    source: input.source,
    detector: input.detector,
    text: input.text,
  });
  const origin = input.source === 'guest_message' || input.source === 'guest_form' ? 'guest' : 'proactive';

  const insertedCase = await tx<{ id: string; reference: string; version: number }[]>`
    insert into public.cases (
      organization_id, conversation_id, reservation_id, category, subcategory,
      origin, opened_by_signal_id, sla_started_at,
      first_reply_deadline_at, handling_deadline_at
    )
    values (
      ${org}::uuid, ${conversationId}::uuid, ${resolvedReservationId}::uuid,
      ${category}, null, ${origin}, ${sig.id}::uuid, ${sig.received_at},
      ${sig.received_at}::timestamptz + interval '60 seconds',
      ${sig.received_at}::timestamptz + interval '300 seconds'
    )
    returning id, reference, version
  `;
  const createdCase = insertedCase[0];
  if (!createdCase) {
    return { kind: 'failed', errorCode: 'case_insert_failed', message: 'Failed to open proactive case', retryable: true };
  }

  await tx`
    insert into public.triage_jobs (organization_id, case_id, trigger, sequence, signal_id)
    values (${org}::uuid, ${createdCase.id}::uuid, ${trigger}, 1, ${sig.id}::uuid)
  `;

  await tx`
    update public.signals
    set case_id = ${createdCase.id}::uuid,
        conversation_id = ${conversationId}::uuid,
        status = 'case_opened'
    where id = ${sig.id}::uuid and organization_id = ${org}::uuid
  `;

  ctx.emitEvent({
    type: 'signal.received',
    runId: null,
    conversationId,
    caseId: createdCase.id,
    targetRef: `signal:${sig.id}`,
    payload: {
      signalId: sig.id,
      source: input.source,
      detector: input.detector,
      receivedAt: new Date(sig.received_at).toISOString(),
      reservationResolved: true,
    },
  });
  ctx.emitEvent({
    type: 'case.created',
    runId: null,
    conversationId,
    caseId: createdCase.id,
    targetRef: `case:${createdCase.id}`,
    publicSummary: { key: 'guest.updates.case_created', params: { reference: createdCase.reference } },
    payload: {
      signalId: sig.id,
      origin,
      category,
      detector: input.detector,
    },
  });
  ctx.enqueueOutbox({
    caseId: createdCase.id,
    destination: CONCIERGE_OUTBOX_DESTINATION,
    dedupeKey: `signal-opened:${sig.id}`,
    payload: { kind: 'proactive_signal', caseId: createdCase.id, signalId: sig.id, detector: input.detector },
  });

  return {
    kind: 'ok',
    output: { signalId: sig.id, status: 'case_opened' as const, caseId: createdCase.id, created: true },
    caseId: createdCase.id,
    caseVersion: Number(createdCase.version),
  };
};

export const linkSignalToCaseHandler: ToolHandler<'link_signal_to_case'> = async (ctx) => {
  const { tx, input, organizationId: org } = ctx;

  const sigRows = await tx<{ id: string; source: SignalSource; text: string | null }[]>`
    select id, source, text
    from public.signals
    where id = ${input.signalId}::uuid
      and organization_id = ${org}::uuid
    for update
  `;
  const sig = sigRows[0];
  if (!sig) return { kind: 'denied', reason: 'Signal not found in organization' };

  const caseRows = await tx<{ id: string; conversation_id: string; version: number }[]>`
    select id, conversation_id, version
    from public.cases
    where id = ${input.caseId}::uuid
      and organization_id = ${org}::uuid
    for update
  `;
  const c = caseRows[0];
  if (!c) return { kind: 'denied', reason: 'Case not found in organization' };

  await tx`
    update public.signals
    set case_id = ${c.id}::uuid,
        conversation_id = ${c.conversation_id}::uuid,
        status = 'case_linked'
    where id = ${sig.id}::uuid and organization_id = ${org}::uuid
  `;

  let evidenceId: string | null = null;
  let retriageQueued = false;

  if (input.effect === 'confirmation') {
    const ev = await tx<{ id: string }[]>`
      insert into public.evidence (
        organization_id, case_id, kind, source, summary, data, guest_visible
      )
      values (
        ${org}::uuid, ${c.id}::uuid, 'guest_confirmation',
        ${tx.json({ type: 'guest', signalId: sig.id })},
        ${(sig.text ?? 'Guest confirmed via follow-up signal').slice(0, 500)},
        ${tx.json({ signalId: sig.id, effect: input.effect })},
        true
      )
      returning id
    `;
    evidenceId = ev[0]?.id ?? null;
  } else if (input.effect === 'new_fact' || input.effect === 'aggravation') {
    const seqRows = await tx<{ next_seq: number }[]>`
      select coalesce(max(sequence), 0)::int + 1 as next_seq
      from public.triage_jobs
      where case_id = ${c.id}::uuid and organization_id = ${org}::uuid
    `;
    const nextSeq = Number(seqRows[0]?.next_seq ?? 2);
    await tx`
      insert into public.triage_jobs (organization_id, case_id, trigger, sequence, signal_id)
      values (${org}::uuid, ${c.id}::uuid, ${mapSourceToTrigger(sig.source)}, ${nextSeq}, ${sig.id}::uuid)
    `;
    retriageQueued = true;
  }

  ctx.emitEvent({
    type: 'case.signal_linked',
    runId: null,
    conversationId: c.conversation_id,
    caseId: c.id,
    targetRef: `case:${c.id}`,
    payload: {
      signalId: sig.id,
      source: sig.source,
      effect: input.effect,
      retriage: retriageQueued,
    },
  });

  return {
    kind: 'ok',
    output: { linked: true, retriageQueued, evidenceId },
    caseId: c.id,
    caseVersion: Number(c.version),
  };
};

export function registerSignalTools(registry: ToolRegistry): void {
  if (!registry.get('ingest_signal')) {
    registry.register('ingest_signal', ingestSignalHandler);
  }
  if (!registry.get('link_signal_to_case')) {
    registry.register('link_signal_to_case', linkSignalToCaseHandler);
  }
}

export interface SignalRouteDeps {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  logger: Logger;
  onCaseQueued?: (organizationId: string, caseId: string) => void;
}

/**
 * Staff / server-integration HTTP route for `POST /api/signals` (`API_ROUTES.ingestSignal`).
 * Mounted behind `requireAuth` + `requireRole('auditor', 'admin')`.
 */
export function createSignalRoutes(deps: SignalRouteDeps): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.post('/', async (c: Context<{ Variables: AppVariables }>) => {
    const { session } = c.get('auth');
    const org = session.organizationId;
    const body = IngestSignalRequest.parse(await c.req.json());

    // Resolve reservationExternalRef strictly inside the authenticated organization
    let reservationId: string | null = null;
    if (body.reservationExternalRef) {
      const rsvRows = await deps.sql<{ id: string }[]>`
        select id from public.reservations
        where organization_id = ${org}::uuid
          and external_ref = ${body.reservationExternalRef}
        limit 1
      `;
      reservationId = rsvRows[0]?.id ?? null;
    }

    const runId = '00000000-0000-4000-8000-000000000000';
    const result = await deps.toolExecutor.executeTool(
      {
        tool: 'ingest_signal',
        idempotencyKey: `signal:${body.source}:${body.dedupeKey}`,
        organizationId: org,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'agent', agentId: 'sentinel', runId },
        input: {
          source: body.source,
          channel: body.channel ?? null,
          dedupeKey: body.dedupeKey,
          externalRef: body.externalRef ?? null,
          text: body.text ?? null,
          payload: body.payload,
          reservationId,
          unitExternalRef: body.unitExternalRef ?? null,
          buildingExternalRef: body.buildingExternalRef ?? null,
          detector: body.detector ?? null,
          occurredAt: body.occurredAt ?? null,
        },
      },
      { kind: 'server' },
    );

    if (result.status !== 'ok') {
      throw new AppError({
        code: result.status === 'invalid' ? 'invalid' : result.status === 'conflict' ? 'conflict' : 'internal',
        messageKey: result.status === 'invalid' ? 'errors.invalid' : 'errors.internal',
        detail: result.status === 'invalid' ? result.issues.join('; ') : null,
      });
    }

    const out = result.output as {
      signalId: string;
      status: 'received' | 'case_opened' | 'case_linked' | 'needs_person' | 'ignored';
      caseId: string | null;
      created: boolean;
    };
    const replayed = result.replayed || !out.created;

    if (!replayed && out.caseId && deps.onCaseQueued) {
      deps.onCaseQueued(org, out.caseId);
    }

    return c.json(
      IngestSignalResponse.parse({
        signalId: out.signalId,
        status: out.status,
        caseId: out.caseId,
        replayed,
        ...(out.status === 'case_linked' && !replayed ? { retriageQueued: true } : {}),
      }),
      replayed ? 200 : 201,
    );
  });

  return routes;
}
