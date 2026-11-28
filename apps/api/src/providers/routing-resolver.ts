/**
 * Pure deterministic resolver for organization routing rules (`knowledge_documents.kind = 'routing'`).
 * Uses `@arbio/contracts` v2.1 `Routing`, `RoutingRule`, and `resolveDefaultQueueRef`.
 * Evaluates free city string, property-specific IANA local time window, caseType, category,
 * and language, and exposes `doNotContact` enforcement.
 */
import {
  resolveDefaultQueueRef as contractResolveDefaultQueueRef,
  type IntakeCategory,
  type Routing,
  type RoutingRule,
} from '@arbio/contracts';

export type LocalDay = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export interface LocalClock {
  day: LocalDay;
  hhmm: string;
}

export interface RoutingQuery {
  caseType: string | null;
  category: IntakeCategory | null;
  city: string | null;
  language: string | null;
  local: LocalClock;
}

export interface ResolvedRouting {
  matchedRule: RoutingRule | null;
  primaryProviderRef: string;
  ownerQueueRef: string;
  approverRef: string | null;
  notifyRefs: string[];
  doNotContact: string[];
  note: string | null;
}

const WEEKDAY_MAP: Readonly<Record<string, LocalDay>> = {
  mon: 'mon',
  tue: 'tue',
  wed: 'wed',
  thu: 'thu',
  fri: 'fri',
  sat: 'sat',
  sun: 'sun',
};

/** Safe generic fallback queue identifier used only when an org defines neither `defaultQueueRef` nor a catch-all rule. */
export const FALLBACK_HUMAN_QUEUE_REF = 'default_human_queue';

/**
 * Returns local day + HH:MM in the given IANA timezone (e.g. `Europe/Lisbon`, `America/New_York`, `UTC`).
 * Falls back safely to `UTC` if the timezone string is missing or unrecognized by `Intl`.
 */
export function getLocalClock(timeZone: string | null | undefined, date: Date = new Date()): LocalClock {
  const tz = typeof timeZone === 'string' && timeZone.trim().length > 0 ? timeZone.trim() : 'UTC';
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  const parts = formatter.formatToParts(date);
  const weekdayRaw = (parts.find((p) => p.type === 'weekday')?.value ?? 'mon').toLowerCase().slice(0, 3);
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return {
    day: WEEKDAY_MAP[weekdayRaw] ?? 'mon',
    hhmm: `${hour === '24' ? '00' : hour}:${minute}`,
  };
}

function inTimeWindow(hhmm: string, from: string, to: string): boolean {
  return from <= to ? hhmm >= from && hhmm < to : hhmm >= from || hhmm < to;
}

function ruleMatches(rule: RoutingRule, query: RoutingQuery): boolean {
  const w = rule.when;
  if (w.caseTypes && (!query.caseType || !w.caseTypes.includes(query.caseType))) return false;
  if (w.categories && (!query.category || !w.categories.includes(query.category))) return false;
  if (w.city) {
    if (!query.city || query.city.trim().toLowerCase() !== w.city.trim().toLowerCase()) return false;
  }
  if (w.language) {
    if (!query.language || query.language.slice(0, 2).toLowerCase() !== w.language.slice(0, 2).toLowerCase()) {
      return false;
    }
  }
  if (w.localTime) {
    if (w.localTime.days && !w.localTime.days.includes(query.local.day)) return false;
    if (!inTimeWindow(query.local.hhmm, w.localTime.from, w.localTime.to)) return false;
  }
  return true;
}

function specificity(rule: RoutingRule): number {
  let score = 0;
  if (rule.when.caseTypes) score += 10;
  if (rule.when.categories) score += 6;
  if (rule.when.city) score += 5;
  if (rule.when.localTime) score += 4;
  if (rule.when.language) score += 2;
  return score;
}

/**
 * Resolves the organization's default escalation queue purely from routing data using
 * `@arbio/contracts` `resolveDefaultQueueRef(routing)`, falling back safely to
 * `'default_human_queue'` when neither `defaultQueueRef` nor an unconditional rule exists.
 */
export function resolveDefaultQueueRef(routing: Routing | null | undefined): string {
  if (!routing) return FALLBACK_HUMAN_QUEUE_REF;
  return contractResolveDefaultQueueRef(routing) ?? FALLBACK_HUMAN_QUEUE_REF;
}

export function resolveRouting(routing: Routing, query: RoutingQuery): ResolvedRouting {
  const defaultQueue = resolveDefaultQueueRef(routing);
  const matches = routing.rules
    .filter((r) => ruleMatches(r, query))
    .sort((a, b) => specificity(b) - specificity(a));

  const matchedRule = matches[0] ?? null;
  if (!matchedRule) {
    return {
      matchedRule: null,
      primaryProviderRef: defaultQueue,
      ownerQueueRef: defaultQueue,
      approverRef: null,
      notifyRefs: [],
      doNotContact: [],
      note: null,
    };
  }

  const provider = matchedRule.targets.find((t) => t.role === 'provider');
  const owner = matchedRule.targets.find((t) => t.role === 'owner_of_case');
  const approver = matchedRule.targets.find((t) => t.role === 'approver');
  const notifyRefs = matchedRule.targets.filter((t) => t.role === 'notify').map((t) => t.ref);

  return {
    matchedRule,
    primaryProviderRef: provider?.ref ?? owner?.ref ?? defaultQueue,
    ownerQueueRef: owner?.ref ?? approver?.ref ?? provider?.ref ?? defaultQueue,
    approverRef: approver?.ref ?? null,
    notifyRefs,
    doNotContact: [...matchedRule.doNotContact],
    note: matchedRule.note,
  };
}
