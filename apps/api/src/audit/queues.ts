/**
 * Server-side derivation of escalation queues (GET /api/audit/queues and AuditBoardResponse.queues).
 * Combines knowledge_documents(kind='routing'), staff_members, Europe/Berlin working hours,
 * and open human_tasks counts.
 */
import { EscalationQueue, Routing } from '@arbio/contracts';
import type postgres from 'postgres';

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

interface BerlinClock {
  day: DayKey;
  hhmm: string;
}

function getBerlinClock(now: Date): BerlinClock {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const rawDay = (parts.find((p) => p.type === 'weekday')?.value ?? 'mon').toLowerCase().slice(0, 3);
  const day: DayKey = rawDay in DAY_INDEX ? (rawDay as DayKey) : 'mon';
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '10';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return { day, hhmm: `${hour === '24' ? '00' : hour}:${minute}` };
}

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
 * against Europe/Berlin local time.
 */
export function evaluateAvailability(availability: string | null, now: Date = new Date()): boolean {
  if (!availability || availability.trim().length === 0) return true;
  const text = availability.trim().toLowerCase();
  if (text.includes('24/7') || text.includes('always') || text.includes('on-call') || text.includes('on call')) {
    return true;
  }

  const clock = getBerlinClock(now);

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

export async function loadEscalationQueues(
  sql: Queryable,
  organizationId: string,
  now: Date = new Date(),
): Promise<EscalationQueue[]> {
  const [staffRows, routingRows, countRows] = await Promise.all([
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
  ]);

  const counts = new Map<string, number>();
  for (const row of countRows) {
    counts.set(row.queue, Number(row.cnt));
  }

  // Collect refs mentioned as owner_of_case / approver in routing.yaml
  const routingTargetRefs = new Set<string>();
  const routingBody = routingRows[0]?.body;
  if (routingBody) {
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

    queues.push(
      EscalationQueue.parse({
        id,
        labelKey: `queues.${id}`,
        ref: member.external_ref,
        city: member.city,
        availableNow: evaluateAvailability(member.availability, now),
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
