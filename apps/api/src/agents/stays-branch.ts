/**
 * Stays specialist read-only branch (`check_availability` + `get_turnover_window`).
 *
 * Guarantees:
 * - Zero `switch (caseType)` or tenant/city hardcodes; driven purely by playbook metadata
 *   (`playbook.checkRelocation`, `playbook.steps` assigned to `'stays'`), category, and guest text.
 * - Read-only calendar & turnover lookups via `ToolExecutor` (`agentId = 'stays'`).
 * - Never confirms a relocation, extension, late check-out, or rate without human approval + guest yes.
 */
import {
  CheckAvailabilityOutput,
  TurnoverWindow,
  type AvailabilityOption,
  type Playbook,
} from '@arbio/contracts';
import type { DatabaseSql } from '../db.js';
import type { Logger } from '../logger.js';
import type { ToolExecutor, ToolHandler, ToolRegistry } from '../tools/types.js';
import type { CaseContext } from '../triage/context-loader.js';

const DEFAULT_CLEANING_DURATION_MINUTES = 216;
const DEFAULT_CHECKOUT_TIME = '11:00';
const DEFAULT_CHECKIN_TIME = '15:00';

function toDateTimeIso(dateYmd: string, timeHm: string | null | undefined, fallbackHm: string): string {
  const raw = (timeHm ?? fallbackHm).trim();
  const hhmm = /^\d{2}:\d{2}/.test(raw) ? raw.slice(0, 5) : fallbackHm;
  return new Date(`${dateYmd}T${hhmm}:00.000Z`).toISOString();
}

/**
 * Read-only `get_turnover_window` tool handler (`packages/contracts/src/stays.ts`).
 * Computes departure, next arrival, scheduled housekeeping job, latest safe check-out,
 * earliest safe check-in, and whether partner confirmation is required.
 */
export const getTurnoverWindowHandler: ToolHandler<'get_turnover_window'> = async (ctx) => {
  const { tx, input, organizationId: org } = ctx;

  const unitRows = await tx<{ id: string; external_ref: string }[]>`
    select id, external_ref
    from public.units
    where organization_id = ${org}::uuid
      and external_ref = ${input.unitExternalRef}
    limit 1
  `;
  const unit = unitRows[0];
  if (!unit) {
    return { kind: 'denied', reason: 'Unit not found in organization' };
  }

  const [depRows, arrRows, jobRows] = await Promise.all([
    tx<{ external_ref: string; check_out_time: string | null }[]>`
      select external_ref, check_out_time::text as check_out_time
      from public.reservations
      where organization_id = ${org}::uuid
        and unit_id = ${unit.id}::uuid
        and departure_date = ${input.date}::date
        and lifecycle_state in ('confirmed', 'during_stay', 'pre_checkin', 'completed')
      order by created_at asc
      limit 1
    `,
    tx<{ external_ref: string; check_in_time: string | null; guests: number }[]>`
      select external_ref, check_in_time::text as check_in_time,
             greatest(1, coalesce((guest -> 'composition' ->> 'numberOfGuests')::int, 1)) as guests
      from public.reservations
      where organization_id = ${org}::uuid
        and unit_id = ${unit.id}::uuid
        and arrival_date = ${input.date}::date
        and lifecycle_state in ('confirmed', 'during_stay', 'pre_checkin')
      order by created_at asc
      limit 1
    `,
    tx<{ external_ref: string; scheduled_time: string | null; assignees: string[] }[]>`
      select external_ref, scheduled_time::text as scheduled_time, assignees
      from public.service_jobs
      where organization_id = ${org}::uuid
        and unit_id = ${unit.id}::uuid
        and department = 'housekeeping'
        and status <> 'cancelled'
        and scheduled_date = ${input.date}::date
      order by scheduled_time asc nulls last
      limit 1
    `,
  ]);

  const dep = depRows[0] ?? null;
  const arr = arrRows[0] ?? null;
  const job = jobRows[0] ?? null;

  const departure = dep
    ? {
        reservationRef: dep.external_ref,
        checkOutAt: toDateTimeIso(input.date, dep.check_out_time, DEFAULT_CHECKOUT_TIME),
      }
    : null;
  const arrival = arr
    ? {
        reservationRef: arr.external_ref,
        checkInAt: toDateTimeIso(input.date, arr.check_in_time, DEFAULT_CHECKIN_TIME),
        guests: Number(arr.guests),
      }
    : null;
  const cleaning = job
    ? {
        jobRef: job.external_ref,
        scheduledAt: toDateTimeIso(input.date, job.scheduled_time, DEFAULT_CHECKOUT_TIME),
        assigneeRef: job.assignees[0] ?? null,
        expectedDurationMinutes: DEFAULT_CLEANING_DURATION_MINUTES,
      }
    : null;

  const durationMs = (cleaning?.expectedDurationMinutes ?? DEFAULT_CLEANING_DURATION_MINUTES) * 60_000;
  const latestCheckOutAt = arrival
    ? new Date(Date.parse(arrival.checkInAt) - durationMs).toISOString()
    : null;
  const earliestCheckInAt = cleaning
    ? new Date(Date.parse(cleaning.scheduledAt) + durationMs).toISOString()
    : departure
      ? new Date(Date.parse(departure.checkOutAt) + durationMs).toISOString()
      : null;

  const output = TurnoverWindow.parse({
    unitExternalRef: unit.external_ref,
    date: input.date,
    departure,
    arrival,
    cleaning,
    latestCheckOutAt,
    earliestCheckInAt,
    needsPartnerConfirmation: Boolean(cleaning),
  });

  return { kind: 'ok', output };
};

export function registerStaysTools(registry: ToolRegistry): void {
  if (!registry.get('get_turnover_window')) {
    registry.register('get_turnover_window', getTurnoverWindowHandler);
  }
}

const STAY_QUESTION_PATTERN =
  /(?<![\p{L}\p{N}])(?:late\s+check-?out|early\s+check-?in|extend(?:\s+my)?\s+stay|extension|extra\s+night|relocat|another\s+(?:flat|apartment|unit)|double\s+book|sp[aä]ter\s+auschecken|fr[uü]her\s+einchecken|verl[aä]ngern|umzug|salida\s+tard[ií]a|entrada\s+anticipada|extender\s+estancia|noche\s+extra|cambio\s+de\s+apartamento)(?![\p{L}\p{N}])/iu;

export function shouldRunStaysBranch(context: CaseContext, playbook: Playbook | null): boolean {
  if (playbook?.checkRelocation === true) return true;
  if (playbook?.steps.some((s) => s.agent === 'stays')) return true;
  if (context.caseData.category === 'booking_schedule') return true;
  const textParts = [
    context.intake?.summary.freeText ?? '',
    ...context.recentMessages.filter((m) => m.authorType === 'guest').map((m) => m.body),
  ].join(' ');
  return STAY_QUESTION_PATTERN.test(textParts);
}

export interface StaysBranchResult {
  status: 'ok' | 'skipped';
  availabilityOptions: AvailabilityOption[];
  turnoverWindow: TurnoverWindow | null;
  requiresApproval: boolean;
  summary: string;
}

/**
 * Executes the read-only Stays specialist branch using `check_availability` and
 * `get_turnover_window` through `ToolExecutor` (`agentId = 'stays'`).
 */
export async function executeStaysBranch(params: {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  context: CaseContext;
  logger: Logger;
  scope?: 'extension' | 'relocation';
  fromDate?: string;
  untilDate?: string;
  turnoverDate?: string;
  guests?: number | null;
}): Promise<StaysBranchResult> {
  const { sql, toolExecutor, context, logger } = params;

  const runRows = await sql<{ id: string }[]>`
    insert into public.agent_runs (
      organization_id, case_id, agent_id, status, model, summary, started_at
    )
    values (
      ${context.organizationId}::uuid,
      ${context.caseData.id}::uuid,
      'stays',
      'running',
      'deterministic-stays',
      'Read-only availability and turnover window lookup',
      now()
    )
    returning id
  `;
  const runId = runRows[0]?.id ?? '00000000-0000-4000-8000-000000000004';

  const fromDate = params.fromDate ?? context.reservation.departureDate;
  const untilDate =
    params.untilDate ??
    new Date(Date.parse(`${fromDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const turnoverDate = params.turnoverDate ?? context.reservation.departureDate;
  const scope = params.scope ?? 'extension';

  const [availRes, turnoverRes] = await Promise.all([
    toolExecutor.executeTool(
      {
        tool: 'check_availability',
        idempotencyKey: `stays-avail:${context.caseData.id}:${scope}:${fromDate}:${untilDate}`,
        organizationId: context.organizationId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'agent', agentId: 'stays', runId },
        input: {
          reservationId: context.reservation.id,
          from: fromDate,
          until: untilDate,
          guests: params.guests ?? context.reservation.composition.numberOfGuests,
          scope,
          limit: 5,
        },
      },
      { kind: 'server' },
    ),
    toolExecutor.executeTool(
      {
        tool: 'get_turnover_window',
        idempotencyKey: `stays-turnover:${context.caseData.id}:${turnoverDate}`,
        organizationId: context.organizationId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'agent', agentId: 'stays', runId },
        input: {
          unitExternalRef: context.unit.externalRef,
          date: turnoverDate,
        },
      },
      { kind: 'server' },
    ),
  ]);

  const availabilityOptions: AvailabilityOption[] =
    availRes.status === 'ok'
      ? CheckAvailabilityOutput.parse(availRes.output).options
      : [];
  const turnoverWindow: TurnoverWindow | null =
    turnoverRes.status === 'ok' ? TurnoverWindow.parse(turnoverRes.output) : null;

  const summaryParts: string[] = [];
  if (availabilityOptions.length > 0) {
    summaryParts.push(
      `Found ${availabilityOptions.length} candidate unit(s) for ${scope} (${fromDate}..${untilDate}): ${availabilityOptions
        .slice(0, 3)
        .map((o) => `${o.unitName} [${o.rank}]`)
        .join(', ')}.`,
    );
  } else {
    summaryParts.push(`No free units found for ${scope} (${fromDate}..${untilDate}).`);
  }

  if (turnoverWindow) {
    if (turnoverWindow.arrival) {
      summaryParts.push(
        `Same-day arrival on ${turnoverDate} (latest safe check-out ${turnoverWindow.latestCheckOutAt ?? 'restricted'}; partner confirmation needed: ${turnoverWindow.needsPartnerConfirmation}).`,
      );
    } else {
      summaryParts.push(
        `No same-day arrival scheduled on ${turnoverDate} (partner confirmation needed: ${turnoverWindow.needsPartnerConfirmation}).`,
      );
    }
  }

  if (runRows[0]?.id) {
    await sql`
      update public.agent_runs
      set status = 'succeeded',
          summary = ${summaryParts.join(' ').slice(0, 500)},
          finished_at = now()
      where id = ${runId}::uuid
        and organization_id = ${context.organizationId}::uuid
    `;
  }

  logger.info('stays.branch_completed', {
    caseId: context.caseData.id,
    optionsCount: availabilityOptions.length,
    hasSameDayArrival: Boolean(turnoverWindow?.arrival),
  });

  return {
    status: 'ok',
    availabilityOptions,
    turnoverWindow,
    requiresApproval: true,
    summary: summaryParts.join(' '),
  };
}
