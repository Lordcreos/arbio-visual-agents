/**
 * `submit_guest_intake` tool handler (WP-B4, AC21/AC22/AC23).
 *
 * Runs inside the executor's single transaction, so the conversation, case, triage clock
 * (triage_jobs, deadline = now + 60 s), intake update, action events, outbox handoff and the
 * idempotency record commit or roll back together.
 *
 * Idempotency layers:
 *   1. executor idempotency key (same intake + clientRequestId ⇒ stored result, `replayed`);
 *   2. intake row lock: an intake already submitted returns its case without effects (double
 *      click with a new key, reload, channel switch);
 *   3. one conversation per guest+reservation (DB unique) and reuse of an open case of the same
 *      category in that conversation.
 *
 * The triage decision itself belongs to WP-B5: the case stays `triaging` until it is decided.
 */
import { canonicalJson } from '../tools/executor.js';
import {
  ConciergeHandoffContext,
  ConfirmedSummary,
  IdempotencyKey,
  type ToolName,
} from '@arbio/contracts';
import { z } from 'zod';
import type { ToolHandler, ToolRegistry } from '../tools/types.js';
import {
  detectGuestLanguage,
  detectSafetyOrVulnerabilityOverride,
} from '../agents/service-standards.js';
import { linkIntakeMediaToCase } from '../media/service.js';
import { loadGuestCatalog, sanitizeSummary } from './catalog.js';

export const SUBMIT_INTAKE_TOOL: ToolName = 'submit_guest_intake';

/**
 * Fields the route adds to the raw tool input because `SubmitGuestIntakeInput` (contracts) does
 * not carry them yet (reported as a contract gap). They are read from the raw envelope input.
 */
export const SubmitIntakeExtras = z.object({
  clientRequestId: IdempotencyKey,
  intakeVersion: z.number().int().min(1),
});

/** Outbox destination consumed by the agent runtime (WP-B6) to open the Concierge turn. */
export const CONCIERGE_OUTBOX_DESTINATION = 'agent_concierge';


interface IntakeRow {
  id: string;
  reservation_id: string;
  status: 'draft' | 'submitted';
  summary: unknown;
  intake_version: number;
  conversation_id: string | null;
  case_id: string | null;
}

export const submitGuestIntakeHandler: ToolHandler<'submit_guest_intake'> = async (ctx) => {
  const { tx, input, organizationId: org } = ctx;
  const actor = ctx.envelope.actor;
  if (actor.type !== 'user') {
    return { kind: 'denied', reason: 'Only the guest can submit their intake' };
  }
  const extras = SubmitIntakeExtras.safeParse(ctx.envelope.input);
  if (!extras.success) {
    return { kind: 'invalid', issues: ['clientRequestId and intakeVersion are required'] };
  }
  const userId = actor.userId;

  const intakeRows = await tx<IntakeRow[]>`
    select id, reservation_id, status, summary, intake_version, conversation_id, case_id
    from public.guest_intakes
    where id = ${input.intakeId}::uuid
      and organization_id = ${org}::uuid
      and customer_user_id = ${userId}::uuid
    for update
  `;
  const intake = intakeRows[0];
  if (!intake) {
    return { kind: 'denied', reason: 'Resource not found' };
  }

  // Already submitted (concurrent double click / channel switch): return the same case, no effects.
  if (intake.status === 'submitted' && intake.case_id && intake.conversation_id) {
    const existing = await tx<{ reference: string; version: number }[]>`
      select reference, version from public.cases
      where id = ${intake.case_id}::uuid and organization_id = ${org}::uuid
    `;
    const row = existing[0];
    if (!row) return { kind: 'failed', errorCode: 'intake_case_missing', message: 'Case missing', retryable: false };
    return {
      kind: 'ok',
      output: {
        conversationId: intake.conversation_id,
        caseId: intake.case_id,
        caseReference: row.reference,
        created: false,
      },
      caseId: intake.case_id,
      caseVersion: Number(row.version),
    };
  }

  if (Number(intake.intake_version) !== extras.data.intakeVersion) {
    return {
      kind: 'conflict',
      currentCaseVersion: Number(intake.intake_version),
      reason: 'intake_version_mismatch',
    };
  }
  const storedSummary = ConfirmedSummary.safeParse(intake.summary);
  if (
    intake.reservation_id !== input.reservationId ||
    !storedSummary.success ||
    canonicalJson(storedSummary.data) !== canonicalJson(input.summary)
  ) {
    return { kind: 'conflict', currentCaseVersion: Number(intake.intake_version), reason: 'intake_changed' };
  }

  const reused = await tx<{ id: string }[]>`
    select id from public.guest_intakes
    where organization_id = ${org}::uuid
      and customer_user_id = ${userId}::uuid
      and client_request_id = ${extras.data.clientRequestId}
      and id <> ${input.intakeId}::uuid
    limit 1
  `;
  if (reused.length > 0) {
    return { kind: 'invalid', issues: ['clientRequestId already used for another intake'] };
  }

  // Server-side AC21: re-sanitize against the current catalog.
  const catalog = await loadGuestCatalog(tx, org);
  const summary = sanitizeSummary(input.summary, catalog).summary;

  // Verified data (DB), kept separate from guest statements (AC22).
  const reservationRows = await tx<
    {
      external_ref: string;
      guest: { firstName?: unknown; fullName?: unknown };
      unit_name: string;
      city: string | null;
      arrival_date: string;
      departure_date: string;
      lifecycle_state: string;
    }[]
  >`
    select r.external_ref, r.guest, u.name as unit_name, n.city,
           r.arrival_date::text as arrival_date, r.departure_date::text as departure_date,
           r.lifecycle_state
    from public.reservations r
    join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
    left join public.property_nodes n
      on n.organization_id = u.organization_id and n.pms_id = u.parent_pms_id
    where r.id = ${input.reservationId}::uuid
      and r.organization_id = ${org}::uuid
      and r.customer_user_id = ${userId}::uuid
  `;
  const reservation = reservationRows[0];
  if (!reservation) {
    return { kind: 'denied', reason: 'Resource not found' };
  }

  // Detect language from guest freeText first, falling back to intake preferredLanguage.
  const effectiveLang = detectGuestLanguage(summary.freeText ?? '', input.preferredLanguage)
    .toLowerCase()
    .slice(0, 2);
  const validLang = /^[a-z]{2}$/.test(effectiveLang) ? effectiveLang : 'en';

  // One conversation per guest + reservation: chat and voice share it (AC14/AC23).
  await tx`
    insert into public.conversations (organization_id, customer_user_id, reservation_id, started_on, language)
    values (${org}::uuid, ${userId}::uuid, ${input.reservationId}::uuid, ${input.channel}, ${validLang})
    on conflict (reservation_id, customer_user_id) do nothing
  `;
  const convRows = await tx<{ id: string }[]>`
    select id from public.conversations
    where reservation_id = ${input.reservationId}::uuid
      and customer_user_id = ${userId}::uuid
      and organization_id = ${org}::uuid
    for update
  `;
  const conversationId = convRows[0]?.id;
  if (!conversationId) {
    return { kind: 'failed', errorCode: 'conversation_missing', message: 'Conversation missing', retryable: true };
  }
  await tx`
    insert into public.conversation_controls (conversation_id, organization_id)
    values (${conversationId}::uuid, ${org}::uuid)
    on conflict (conversation_id) do nothing
  `;

  // Safety/vulnerability check FIRST: never merge a safety/health emergency into an unrelated open case!
  const intakeSafety = detectSafetyOrVulnerabilityOverride({
    text: summary.freeText ?? '',
    answers: summary.answers,
  });

  // Collect all open cases on this conversation so we can link new cases via case_links
  // and ONLY reuse an existing open case when BOTH category AND subcategory match AND it's not
  // an unrelated 'other', a safety/health emergency, or an already-executed commercial claim.
  const allOpenRows = await tx<
    {
      id: string;
      reference: string;
      version: number;
      category: string;
      subcategory: string | null;
      commercial_status?: string | null;
    }[]
  >`
    select id, reference, version, category, subcategory, commercial_status from public.cases
    where conversation_id = ${conversationId}::uuid
      and organization_id = ${org}::uuid
      and operational_status <> 'resolved'
    order by created_at desc
    for update
  `;

  let caseRow: { id: string; reference: string; version: number } | undefined;
  if (!intakeSafety.triggered && summary.category !== 'other') {
    const exactMatch = allOpenRows.find(
      (r) =>
        r.category === summary.category &&
        (summary.subcategory === null || r.subcategory === summary.subcategory) &&
        !(summary.category === 'payments' && r.commercial_status === 'executed'),
    );
    if (exactMatch) {
      caseRow = exactMatch;
    }
  }

  const created = !caseRow;
  if (!caseRow) {
    const inserted = await tx<{ id: string; reference: string; version: number }[]>`
      insert into public.cases (
        organization_id, conversation_id, reservation_id, intake_id, category, subcategory,
        priority, sla_started_at, first_reply_deadline_at, handling_deadline_at
      )
      values (
        ${org}::uuid, ${conversationId}::uuid, ${input.reservationId}::uuid, ${input.intakeId}::uuid,
        ${summary.category}, ${summary.subcategory},
        ${intakeSafety.triggered || input.reportedUrgency === 'urgent' ? 'urgent' : 'medium'},
        now(), now() + interval '60 seconds', now() + interval '300 seconds'
      )
      returning id, reference, version
    `;
    caseRow = inserted[0];
    if (!caseRow) {
      return { kind: 'failed', errorCode: 'case_insert_failed', message: 'Case insert failed', retryable: true };
    }
    // Triage clock (AC29): deadline_at defaults to started_at + 60 s; the failsafe (WP-B5) scans it.
    await tx`
      insert into public.triage_jobs (organization_id, case_id, trigger, sequence)
      values (${org}::uuid, ${caseRow.id}::uuid, 'intake_submitted', 1)
    `;
    // Link new case to any sibling open cases on the same reservation
    for (const sibling of allOpenRows) {
      await tx`
        insert into public.case_links (organization_id, case_id, related_case_id, relation)
        values (${org}::uuid, ${caseRow.id}::uuid, ${sibling.id}::uuid, 'same_reservation')
        on conflict do nothing
      `;
    }
  } else {
    // Touch updated_at so subsequent conversation-level follow-up messages target this active case cleanly!
    await tx`
      update public.cases
      set updated_at = now()
      where id = ${caseRow.id}::uuid
        and organization_id = ${org}::uuid
    `;
  }

  const summaryJson = tx.json(summary as unknown as Parameters<typeof tx.json>[0]);
  await tx`
    update public.guest_intakes
    set status = 'submitted',
        submitted_at = now(),
        channel = ${input.channel},
        client_request_id = ${extras.data.clientRequestId},
        summary = ${summaryJson},
        conversation_id = ${conversationId}::uuid,
        case_id = ${caseRow.id}::uuid
    where id = ${input.intakeId}::uuid
      and organization_id = ${org}::uuid
      and customer_user_id = ${userId}::uuid
  `;

  await linkIntakeMediaToCase(tx, {
    organizationId: org,
    userId,
    intakeId: input.intakeId,
    caseId: caseRow.id,
    conversationId,
    caseVersion: Number(caseRow.version),
  });

  const handoff = ConciergeHandoffContext.parse({
    intakeId: input.intakeId,
    channel: input.channel,
    preferredLanguage: input.preferredLanguage,
    verified: {
      reservationExternalRef: reservation.external_ref,
      guestFirstName:
        typeof reservation.guest.firstName === 'string'
          ? reservation.guest.firstName
          : typeof reservation.guest.fullName === 'string'
            ? (reservation.guest.fullName.split(' ')[0] ?? '')
            : '',
      unitName: reservation.unit_name,
      city: reservation.city,
      arrivalDate: reservation.arrival_date,
      departureDate: reservation.departure_date,
      lifecycleState: reservation.lifecycle_state,
    },
    guestStatements: summary,
    answeredQuestionIds: summary.answers.map((a) => a.questionId),
    openCaseId: caseRow.id,
  });

  let mergedMessageId: string | null = null;
  let mergedNoteBody: string | null = null;

  if (!created) {
    // D-04: Never silently merge a new guided intake. Record the guest's new note as a public
    // guest message on the existing case and emit `message.sent` so it is preserved and answered.
    const trimmedFreeText = summary.freeText?.trim() ?? '';
    if (trimmedFreeText.length > 0) {
      mergedNoteBody = trimmedFreeText;
    } else {
      const answerBits = summary.answers
        .map((a) => `${a.questionId.replace(/_/g, ' ')}: ${String(a.value)}`)
        .join('; ');
      const topicLabel = (summary.subcategory ?? summary.category).replace(/_/g, ' ');
      mergedNoteBody = answerBits.length > 0
        ? `Additional report (${topicLabel}): ${answerBits}`
        : `Additional report submitted for ${topicLabel}.`;
    }

    const insertedMsg = await tx<{ id: string }[]>`
      insert into public.messages (
        organization_id, conversation_id, case_id, author_type, author_user_id,
        channel, visibility, body, delivery_status, seq
      )
      values (
        ${org}::uuid,
        ${conversationId}::uuid,
        ${caseRow.id}::uuid,
        'guest',
        ${userId}::uuid,
        ${input.channel},
        'public',
        ${mergedNoteBody},
        'sent',
        0
      )
      returning id
    `;
    mergedMessageId = insertedMsg[0]?.id ?? null;

    if (mergedMessageId) {
      ctx.emitEvent({
        type: 'message.sent',
        conversationId,
        caseId: caseRow.id,
        targetRef: `case:${caseRow.id}`,
        payload: { messageId: mergedMessageId, channel: input.channel, visibility: 'public', intakeMerged: true },
      });
    }
  }

  ctx.emitEvent({
    type: 'intake.submitted',
    conversationId,
    caseId: caseRow.id,
    publicSummary: { key: 'guest.updates.intake_submitted', params: { reference: caseRow.reference } },
    payload: {
      intakeId: input.intakeId,
      channel: input.channel,
      reportedUrgency: input.reportedUrgency,
      caseCreated: created,
    },
  });
  if (created) {
    ctx.emitEvent({
      type: 'case.created',
      conversationId,
      caseId: caseRow.id,
      publicSummary: { key: 'guest.updates.case_created', params: { reference: caseRow.reference } },
      payload: { intakeId: input.intakeId, category: summary.category, subcategory: summary.subcategory },
    });
  }
  ctx.enqueueOutbox({
    caseId: caseRow.id,
    destination: CONCIERGE_OUTBOX_DESTINATION,
    dedupeKey: `concierge-handoff:${input.intakeId}`,
    payload: created
      ? { kind: 'intake_handoff', conversationId, caseId: caseRow.id, context: handoff }
      : {
          kind: 'intake_merged',
          conversationId,
          caseId: caseRow.id,
          intakeId: input.intakeId,
          messageId: mergedMessageId,
          note: mergedNoteBody ?? '',
          preferredLanguage: validLang,
          context: handoff,
        },
  });

  return {
    kind: 'ok',
    output: { conversationId, caseId: caseRow.id, caseReference: caseRow.reference, created },
    caseId: caseRow.id,
    caseVersion: Number(caseRow.version),
  };
};

export function registerGuestTools(registry: ToolRegistry): void {
  registry.register('submit_guest_intake', submitGuestIntakeHandler);
}
