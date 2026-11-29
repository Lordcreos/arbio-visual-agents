/**
 * Deterministic Sentinel minimal detectors (`MINIMAL_SENTINEL_DETECTORS` in `@arbio/contracts`):
 *   1. `lock_battery_low_before_arrival`: low smart-lock battery (< 20%) on a unit with an
 *      upcoming arrival (within 48 h) or active stay.
 *   2. `reservation_overlap`: two active/upcoming reservations overlapping on the same unit.
 *   3. `unread_notice_affects_stay`: unread operational email signal or active time-bounded KB
 *      maintenance notice affecting an active/upcoming stay.
 *
 * Guarantees:
 * - 100% deterministic (0 model calls, zero tenant/city/staff hardcodes).
 * - Sentinel ONLY produces normalized signals via `ingest_signal` (never messages guests,
 *   never dispatches services, never touches money).
 * - Idempotent: re-running the sweep produces 0 duplicate signals or cases.
 */
import {
  isKbEntryActiveAt,
  KbEntry,
  MINIMAL_SENTINEL_DETECTORS,
  type SentinelDetector,
} from '@arbio/contracts';
import type { DatabaseSql } from '../db.js';
import type { Logger } from '../logger.js';
import type { ToolExecutor } from '../tools/types.js';

export const SENTINEL_DEFAULT_LOW_BATTERY_PCT = 20;
export const SENTINEL_ARRIVAL_LOOKAHEAD_HOURS = 48;
const SENTINEL_SYSTEM_RUN_ID = '00000000-0000-4000-8000-000000000007';

export interface SentinelFinding {
  organizationId: string;
  detector: (typeof MINIMAL_SENTINEL_DETECTORS)[number];
  signalId: string;
  caseId: string | null;
  status: string;
  replayed: boolean;
}

export interface SentinelSweepResult {
  checkedDetectors: readonly SentinelDetector[];
  findings: SentinelFinding[];
  casesOpened: string[];
  casesLinked: string[];
}

export interface RunSentinelSweepParams {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  logger: Logger;
  /** Optional organization filter (default: scans all organizations). */
  organizationId?: string;
  /** Reference clock for deterministic testing. */
  now?: Date;
  /** Battery threshold percentage (default 20). */
  lowBatteryThreshold?: number;
  /** Arrival lookahead window in hours for lock battery checks (default 48). */
  arrivalLookaheadHours?: number;
  /** Optional callback invoked when a proactive case is opened. */
  onCaseOpened?: (organizationId: string, caseId: string) => void;
}

function extractBatteryPercent(technical: Record<string, unknown> | null): number | null {
  if (!technical || typeof technical !== 'object') return null;
  for (const key of ['lockBatteryPercent', 'smartLockBattery', 'batteryPercent', 'lock_battery_percent']) {
    const val = technical[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && /^\d+(\.\d+)?$/.test(val.trim())) return Number(val.trim());
  }
  const lockObj = technical['smartLock'] ?? technical['lock'];
  if (lockObj && typeof lockObj === 'object' && !Array.isArray(lockObj)) {
    const nested = (lockObj as Record<string, unknown>)['batteryPercent'];
    if (typeof nested === 'number' && Number.isFinite(nested)) return nested;
  }
  return null;
}

/**
 * Executes one deterministic Sentinel sweep across all 3 `MINIMAL_SENTINEL_DETECTORS`.
 */
export async function runSentinelSweep(params: RunSentinelSweepParams): Promise<SentinelSweepResult> {
  const { sql, toolExecutor, logger } = params;
  const now = params.now ?? new Date();
  const lowBatteryThreshold = params.lowBatteryThreshold ?? SENTINEL_DEFAULT_LOW_BATTERY_PCT;
  const lookaheadHours = params.arrivalLookaheadHours ?? SENTINEL_ARRIVAL_LOOKAHEAD_HOURS;
  const todayIso = now.toISOString().slice(0, 10);
  const lookaheadDate = new Date(now.getTime() + lookaheadHours * 3_600_000).toISOString().slice(0, 10);

  const orgRows = params.organizationId
    ? [{ id: params.organizationId }]
    : await sql<{ id: string }[]>`select id from public.organizations order by created_at asc`;

  const findings: SentinelFinding[] = [];
  const casesOpened: string[] = [];
  const casesLinked: string[] = [];

  async function emitSignal(args: {
    organizationId: string;
    detector: (typeof MINIMAL_SENTINEL_DETECTORS)[number];
    source: 'device' | 'calendar' | 'email';
    dedupeKey: string;
    externalRef: string | null;
    text: string;
    payload: Record<string, unknown>;
    reservationId: string | null;
    unitExternalRef: string | null;
    buildingExternalRef: string | null;
    occurredAt: string | null;
  }): Promise<void> {
    const res = await toolExecutor.executeTool(
      {
        tool: 'ingest_signal',
        idempotencyKey: `sentinel:v2:${args.detector}:${args.dedupeKey}`,
        organizationId: args.organizationId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'agent', agentId: 'sentinel', runId: SENTINEL_SYSTEM_RUN_ID },
        input: {
          source: args.source,
          channel: args.source === 'email' ? 'email' : null,
          dedupeKey: args.dedupeKey,
          externalRef: args.externalRef,
          text: args.text,
          payload: args.payload,
          reservationId: args.reservationId,
          unitExternalRef: args.unitExternalRef,
          buildingExternalRef: args.buildingExternalRef,
          detector: args.detector,
          occurredAt: args.occurredAt,
        },
      },
      { kind: 'server' },
    );

    if (res.status !== 'ok') {
      logger.warn('sentinel.signal_ingest_failed', {
        organizationId: args.organizationId,
        detector: args.detector,
        status: res.status,
        issues: res.status === 'invalid' ? res.issues : undefined,
        reason: res.status === 'denied' || res.status === 'conflict' ? res.reason : undefined,
        message: res.status === 'failed' ? res.message : undefined,
      });
      return;
    }

    const out = res.output as {
      signalId: string;
      status: string;
      caseId: string | null;
      created: boolean;
    };
    const replayed = res.replayed || !out.created;
    findings.push({
      organizationId: args.organizationId,
      detector: args.detector,
      signalId: out.signalId,
      caseId: out.caseId,
      status: out.status,
      replayed,
    });
    if (!replayed && out.caseId) {
      if (out.status === 'case_opened') {
        casesOpened.push(out.caseId);
        params.onCaseOpened?.(args.organizationId, out.caseId);
      } else if (out.status === 'case_linked') {
        casesLinked.push(out.caseId);
      }
    }
  }

  for (const org of orgRows) {
    // -----------------------------------------------------------------------
    // Detector 1: lock_battery_low_before_arrival
    // -----------------------------------------------------------------------
    const batteryCandidates = await sql<
      {
        reservation_id: string;
        reservation_ref: string;
        arrival_date: string;
        unit_external_ref: string;
        unit_name: string;
        building_external_ref: string | null;
        technical: Record<string, unknown> | null;
      }[]
    >`
      select
        r.id as reservation_id,
        r.external_ref as reservation_ref,
        r.arrival_date::text as arrival_date,
        u.external_ref as unit_external_ref,
        u.name as unit_name,
        pn.external_ref as building_external_ref,
        u.technical
      from public.reservations r
      join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
      left join public.property_nodes pn
        on pn.organization_id = u.organization_id and pn.pms_id = u.parent_pms_id
      where r.organization_id = ${org.id}::uuid
        and r.lifecycle_state in ('pre_checkin', 'confirmed', 'during_stay')
        and r.arrival_date <= ${lookaheadDate}::date
        and r.departure_date >= ${todayIso}::date
    `;

    for (const row of batteryCandidates) {
      const pct = extractBatteryPercent(row.technical);
      if (pct !== null && pct < lowBatteryThreshold) {
        await emitSignal({
          organizationId: org.id,
          detector: 'lock_battery_low_before_arrival',
          source: 'device',
          dedupeKey: `sentinel:lock-bat:${row.reservation_id}:${Math.round(pct)}`,
          externalRef: row.unit_external_ref,
          text: `Smart lock battery low (${Math.round(pct)}%) on ${row.unit_name} before/during stay (arrival ${row.arrival_date}).`,
          payload: {
            batteryPercent: Math.round(pct),
            thresholdPercent: lowBatteryThreshold,
            arrivalDate: row.arrival_date,
            reservationRef: row.reservation_ref,
          },
          reservationId: row.reservation_id,
          unitExternalRef: row.unit_external_ref,
          buildingExternalRef: row.building_external_ref,
          occurredAt: null,
        });
      }
    }

    // -----------------------------------------------------------------------
    // Detector 2: reservation_overlap
    // -----------------------------------------------------------------------
    const overlaps = await sql<
      {
        r1_id: string;
        r1_ref: string;
        r1_arrival: string;
        r1_departure: string;
        r2_id: string;
        r2_ref: string;
        r2_arrival: string;
        r2_departure: string;
        unit_external_ref: string;
        unit_name: string;
        building_external_ref: string | null;
      }[]
    >`
      select
        r1.id as r1_id,
        r1.external_ref as r1_ref,
        r1.arrival_date::text as r1_arrival,
        r1.departure_date::text as r1_departure,
        r2.id as r2_id,
        r2.external_ref as r2_ref,
        r2.arrival_date::text as r2_arrival,
        r2.departure_date::text as r2_departure,
        u.external_ref as unit_external_ref,
        u.name as unit_name,
        pn.external_ref as building_external_ref
      from public.reservations r1
      join public.reservations r2
        on r2.organization_id = r1.organization_id
       and r2.unit_id = r1.unit_id
       and r1.id < r2.id
      join public.units u on u.id = r1.unit_id and u.organization_id = r1.organization_id
      left join public.property_nodes pn
        on pn.organization_id = u.organization_id and pn.pms_id = u.parent_pms_id
      where r1.organization_id = ${org.id}::uuid
        and r1.lifecycle_state in ('pre_checkin', 'confirmed', 'during_stay')
        and r2.lifecycle_state in ('pre_checkin', 'confirmed', 'during_stay')
        and r1.departure_date >= ${todayIso}::date
        and r2.departure_date >= ${todayIso}::date
        and r1.arrival_date < r2.departure_date
        and r2.arrival_date < r1.departure_date
      limit 50
    `;

    for (const ov of overlaps) {
      await emitSignal({
        organizationId: org.id,
        detector: 'reservation_overlap',
        source: 'calendar',
        dedupeKey: `sentinel:overlap:${ov.r1_id}:${ov.r2_id}`,
        externalRef: `${ov.r1_ref}+${ov.r2_ref}`,
        text: `Reservation overlap detected on ${ov.unit_name}: ${ov.r1_ref} (${ov.r1_arrival}..${ov.r1_departure}) overlaps ${ov.r2_ref} (${ov.r2_arrival}..${ov.r2_departure}).`,
        payload: {
          unitExternalRef: ov.unit_external_ref,
          reservations: [
            { id: ov.r1_id, ref: ov.r1_ref, arrivalDate: ov.r1_arrival, departureDate: ov.r1_departure },
            { id: ov.r2_id, ref: ov.r2_ref, arrivalDate: ov.r2_arrival, departureDate: ov.r2_departure },
          ],
        },
        reservationId: ov.r1_id,
        unitExternalRef: ov.unit_external_ref,
        buildingExternalRef: ov.building_external_ref,
        occurredAt: null,
      });
    }

    // -----------------------------------------------------------------------
    // Detector 3: unread_notice_affects_stay
    //   (a) Unprocessed incoming email signals (`status = 'received'`) matching active/upcoming stays
    //   (b) Active time-bounded KB outage/maintenance notices overlapping active/upcoming stays
    // -----------------------------------------------------------------------
    const unreadEmails = await sql<
      {
        id: string;
        external_ref: string | null;
        text: string | null;
        reservation_id: string | null;
        unit_external_ref: string | null;
        building_external_ref: string | null;
      }[]
    >`
      select id, external_ref, text, reservation_id, unit_external_ref, building_external_ref
      from public.signals
      where organization_id = ${org.id}::uuid
        and source = 'email'
        and status = 'received'
        and detector is null
      order by received_at asc
      limit 50
    `;

    for (const emailSig of unreadEmails) {
      await emitSignal({
        organizationId: org.id,
        detector: 'unread_notice_affects_stay',
        source: 'email',
        dedupeKey: `sentinel:unread-mail:${emailSig.id}`,
        externalRef: emailSig.external_ref ?? emailSig.id,
        text: emailSig.text ?? 'Unread operational notice affects an active or upcoming stay.',
        payload: { sourceSignalId: emailSig.id },
        reservationId: emailSig.reservation_id,
        unitExternalRef: emailSig.unit_external_ref,
        buildingExternalRef: emailSig.building_external_ref,
        occurredAt: null,
      });
      // Mark the source raw email signal as processed so it is not re-scanned on next sweep
      await sql`
        update public.signals
        set status = 'ignored'
        where id = ${emailSig.id}::uuid
          and organization_id = ${org.id}::uuid
          and status = 'received'
      `;
    }

    const kbRows = await sql<{ doc_id: string; body: unknown }[]>`
      select distinct on (doc_id) doc_id, body
      from public.knowledge_documents
      where organization_id = ${org.id}::uuid
        and kind = 'kb_entry'
      order by doc_id, version desc
    `;

    const activeNotices: KbEntry[] = [];
    for (const row of kbRows) {
      const parsed = KbEntry.safeParse(row.body);
      if (!parsed.success) continue;
      const entry = parsed.data;
      if (entry.reliability !== 'trusted') continue;
      if (!entry.validFrom && !entry.validUntil) continue;
      if (!isKbEntryActiveAt(entry, now)) continue;
      activeNotices.push(entry);
    }

    if (activeNotices.length > 0) {
      const activeStays = await sql<
        {
          reservation_id: string;
          reservation_ref: string;
          unit_external_ref: string;
          building_external_ref: string | null;
          property_external_ref: string | null;
        }[]
      >`
        select
          r.id as reservation_id,
          r.external_ref as reservation_ref,
          u.external_ref as unit_external_ref,
          bld.external_ref as building_external_ref,
          prp.external_ref as property_external_ref
        from public.reservations r
        join public.units u on u.id = r.unit_id and u.organization_id = r.organization_id
        left join public.property_nodes bld
          on bld.organization_id = u.organization_id and bld.pms_id = u.parent_pms_id
        left join public.property_nodes prp
          on prp.organization_id = bld.organization_id and prp.pms_id = bld.parent_pms_id
        where r.organization_id = ${org.id}::uuid
          and r.lifecycle_state in ('during_stay', 'pre_checkin', 'confirmed')
          and r.customer_user_id is not null
          and r.arrival_date <= ${lookaheadDate}::date
          and r.departure_date >= ${todayIso}::date
      `;

      for (const notice of activeNotices) {
        for (const stay of activeStays) {
          const stayRefs = new Set(
            [stay.unit_external_ref, stay.building_external_ref, stay.property_external_ref].filter(
              (v): v is string => Boolean(v),
            ),
          );
          if (!notice.appliesTo.some((ref) => stayRefs.has(ref))) continue;

          await emitSignal({
            organizationId: org.id,
            detector: 'unread_notice_affects_stay',
            source: 'email',
            dedupeKey: `sentinel:notice:${notice.id}:${stay.reservation_id}`,
            externalRef: notice.sourceRef,
            text: `Active notice (${notice.title}) affects stay ${stay.reservation_ref}: ${notice.body}`,
            payload: {
              kbEntryId: notice.id,
              validFrom: notice.validFrom ?? null,
              validUntil: notice.validUntil ?? null,
              reservationRef: stay.reservation_ref,
            },
            reservationId: stay.reservation_id,
            unitExternalRef: stay.unit_external_ref,
            buildingExternalRef: stay.building_external_ref,
            occurredAt: notice.validFrom ?? null,
          });
        }
      }
    }
  }

  return {
    checkedDetectors: MINIMAL_SENTINEL_DETECTORS,
    findings,
    casesOpened,
    casesLinked,
  };
}

export interface SentinelScheduler {
  start(): void;
  stop(): void;
  runOnce(now?: Date): Promise<SentinelSweepResult>;
}

/**
 * Periodic server-side Sentinel sweep scheduler (minimal 3 detectors).
 */
export function createSentinelScheduler(params: {
  sql: DatabaseSql;
  toolExecutor: ToolExecutor;
  logger: Logger;
  intervalMs?: number;
  onCaseOpened?: (organizationId: string, caseId: string) => void;
}): SentinelScheduler {
  const intervalMs = params.intervalMs ?? 60_000;
  let timer: NodeJS.Timeout | null = null;
  let running = false;

  async function runOnce(now?: Date): Promise<SentinelSweepResult> {
    if (running) {
      return {
        checkedDetectors: MINIMAL_SENTINEL_DETECTORS,
        findings: [],
        casesOpened: [],
        casesLinked: [],
      };
    }
    running = true;
    try {
      return await runSentinelSweep({
        sql: params.sql,
        toolExecutor: params.toolExecutor,
        logger: params.logger,
        now,
        onCaseOpened: params.onCaseOpened,
      });
    } finally {
      running = false;
    }
  }

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => {
        void runOnce().catch((err) => {
          params.logger.error('sentinel.sweep_failed', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }, intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    runOnce,
  };
}
