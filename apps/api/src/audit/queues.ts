/**
 * Server-side derivation of escalation queues (GET /api/audit/queues and AuditBoardResponse.queues).
 * Combines knowledge_documents(kind='routing'), staff_members, property/organization IANA timezones
 * via `@arbio/contracts` `resolveTimezone`, and open human_tasks counts.
 */
import { EscalationQueue, resolveTimezone, Routing } from '@arbio/contracts';
import type postgres from 'postgres';
import { getLocalClock } from '../providers/routing-resolver.js';

type Queryable = postgres.Sql | postgres.TransactionSql;

const DAY_INDEX = {
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
  sun: 7,
} as const;
type DayKey = keyof typeof DAY_INDEX;

function slugifyQueueId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug.length > 0 ? slug : 'general';
}

function isInTimeRange(hhmm: string, from: string, to: string): boolean {
  return from <= to ? hhmm >= from && hhmm < to : hhmm >= from || hhmm < to;
}

function isDayInRange(day: DayKey, startDay: DayKey, endDay: DayKey): boolean {
  const d = DAY_INDEX[day];
  const s = DAY_INDEX[startDay];
  const e = DAY_INDEX[endDay];
  return s <= e ? d >= s && d <= e : d >= s || d <= e;
}

/**
 * Evaluates a human-readable availability note (e.g. "24/7", "Mon-Fri 09:00-18:00", "Daily 08:00-22:00")
 * against the resolved IANA timezone (defaults to UTC when omitted).
 */
export function evaluateAvailability(
  availability: string | null,
  now: Date = new Date(),
  timeZone?: string | null,
): boolean {
  if (!availability || availability.trim().length === 0) return true;
  const text = availability.trim().toLowerCase();
  if (text.includes('24/7') || text.includes('always') || text.includes('on-call') || text.includes('on call')) {
    return true;
  }

  const resolvedTz = resolveTimezone([{ timezone: timeZone }], 'UTC');
  const clock = getLocalClock(resolvedTz, now);

  // Check day range like "mon-fri" or "sat-sun"
  const dayRangeMatch = /\b(mon|tue|wed|thu|fri|sat|sun)\s*[-–]\s*(mon|tue|wed|thu|fri|sat|sun)\b/.exec(text);
  if (dayRangeMatch?.[1] && dayRangeMatch[2]) {
    const start = dayRangeMatch[1] as DayKey;
    const end = dayRangeMatch[2] as DayKey;
    if (!isDayInRange(clock.day, start, end)) {
      return false;
    }
  } else if (text.includes('weekday') && (clock.day === 'sat' || clock.day === 'sun')) {
    return false;
  } else if (text.includes('weekend') && clock.day !== 'sat' && clock.day !== 'sun') {
    return false;
  }

  // Check HH:MM-HH:MM window
  const timeMatch = /\b(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})\b/.exec(text);
  if (timeMatch?.[1] && timeMatch[2]) {
    const pad = (t: string) => (t.length === 4 ? `0${t}` : t);
    return isInTimeRange(clock.hhmm, pad(timeMatch[1]), pad(timeMatch[2]));
  }

  return true;
}

interface StaffRow {
  external_ref: string;
  type: string;
  name: string;
  city: string | null;
  availability: string | null;
}

interface QueueCountRow {
  queue: string;
  cnt: string;
}

interface PropertyTzRow {
  city: string | null;
  name: string;
  timezone: string | null;
}

interface OrgTzRow {
  default_timezone: string | null;
}

export async function loadEscalationQueues(
  sql: Queryable,
  organizationId: string,
  now: Date = new Date(),
  caseTimeZone?: string | null,
): Promise<EscalationQueue[]> {
  const [staffRows, routingRows, countRows, propertyTzRows, orgTzRows] = await Promise.all([
    sql<StaffRow[]>`
      select external_ref, type, name, city, availability
      from public.staff_members
      where organization_id = ${organizationId}::uuid
        and active = true
      order by type, name
    `,
    sql<{ body: unknown }[]>`
      select body
      from public.knowledge_documents
      where organization_id = ${organizationId}::uuid
        and kind = 'routing'
      order by version desc
      limit 1
    `,
    sql<QueueCountRow[]>`
      select queue, count(*)::text as cnt
      from public.human_tasks
      where organization_id = ${organizationId}::uuid
        and status in ('open', 'assigned')
      group by queue
    `,
    sql<PropertyTzRow[]>`
      select city, name, timezone
      from public.property_nodes
      where organization_id = ${organizationId}::uuid
        and timezone is not null
    `.catch(() => [] as PropertyTzRow[]),
    sql<OrgTzRow[]>`
      select default_timezone
      from public.organizations
      where id = ${organizationId}::uuid
      limit 1
    `.catch(() => [] as OrgTzRow[]),
  ]);

  const counts = new Map<string, number>();
  for (const row of countRows) {
    counts.set(row.queue, Number(row.cnt));
  }

  // Build city -> IANA timezone lookup purely from property_nodes & routing.yaml data
  const cityTzMap = new Map<string, string>();
  for (const prop of propertyTzRows) {
    if (!prop.timezone) continue;
    if (prop.city) cityTzMap.set(prop.city.trim().toLowerCase(), prop.timezone);
    cityTzMap.set(prop.name.trim().toLowerCase(), prop.timezone);
  }

  // Collect refs mentioned as owner_of_case / approver in routing.yaml
  const routingTargetRefs = new Set<string>();
  let routingDefaultTz: string | null = null;
  const routingBody = routingRows[0]?.body;
  if (routingBody && typeof routingBody === 'object') {
    const rawRouting = routingBody as Record<string, unknown>;
    if (typeof rawRouting['defaultTimezone'] === 'string' && rawRouting['defaultTimezone'].trim().length > 0) {
      routingDefaultTz = rawRouting['defaultTimezone'].trim();
    }
    const rawCityTzs = rawRouting['cityTimezones'];
    if (rawCityTzs && typeof rawCityTzs === 'object' && !Array.isArray(rawCityTzs)) {
      for (const [cityKey, tz] of Object.entries(rawCityTzs as Record<string, unknown>)) {
        if (typeof tz !== 'string' || tz.trim().length === 0) continue;
        const norm = cityKey.trim().toLowerCase();
        if (!cityTzMap.has(norm)) cityTzMap.set(norm, tz.trim());
      }
    }
    const parsed = Routing.safeParse(routingBody);
    if (parsed.success) {
      for (const rule of parsed.data.rules) {
        for (const target of rule.targets) {
          if (target.role === 'owner_of_case' || target.role === 'approver') {
            routingTargetRefs.add(target.ref);
          }
        }
      }
    }
  }

  const orgDefaultTz = orgTzRows[0]?.default_timezone ?? null;
  const queues: EscalationQueue[] = [];
  const seenIds = new Set<string>();

  for (const member of staffRows) {
    const isTeam = member.type === 'Team';
    const isRoutingTarget = routingTargetRefs.has(member.external_ref);
    if (!isTeam && !isRoutingTarget) continue;

    const id = slugifyQueueId(member.name);
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const openTasks = (counts.get(id) ?? 0) + (id !== member.external_ref ? (counts.get(member.external_ref) ?? 0) : 0);
    const memberCityTz = member.city ? (cityTzMap.get(member.city.trim().toLowerCase()) ?? null) : null;
    const memberTz = resolveTimezone(
      [
        { timezone: caseTimeZone },
        { timezone: memberCityTz },
        { timezone: routingDefaultTz },
        { timezone: orgDefaultTz },
      ],
      'UTC',
    );

    queues.push(
      EscalationQueue.parse({
        id,
        labelKey: `queues.${id}`,
        ref: member.external_ref,
        city: member.city,
        availableNow: evaluateAvailability(member.availability, now, memberTz),
        openTasks,
      }),
    );
  }

  // Include any active human_tasks queue that isn't mapped to a staff_member yet
  for (const [queueId, openTasks] of counts) {
    if (seenIds.has(queueId)) continue;
    // Also skip if already counted via ref
    if (queues.some((q) => q.ref === queueId)) continue;
    seenIds.add(queueId);
    queues.push(
      EscalationQueue.parse({
        id: queueId,
        labelKey: `queues.${queueId}`,
        ref: queueId,
        city: null,
        availableNow: true,
        openTasks,
      }),
    );
  }

  return queues;
}
