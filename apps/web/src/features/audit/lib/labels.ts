import {
  Money,
  type AgentStatus,
  type ApprovalStatus,
  type CommercialStatus,
  type EscalationQueue,
  type EventType,
  type HandlingClass,
  type IntakeCategory,
  type KanbanColumn,
  type OperationalStatus,
  type Priority,
  type ResolutionMode,
  type ReviewableAction,
  type TaskStatus,
  type TriageDecidedBy,
  type UiLocale,
} from '@arbio/contracts';
import { isTranslationKey, type TranslationKey } from '../../../i18n';
import { resolveIntlLocale } from '../../../lib/format';

/** Typed key builders: every contract enum value has a key (checked by audit-lib.test.ts). */
export const keys = {
  column: (c: KanbanColumn) => `audit.column.${c}` as const satisfies TranslationKey,
  op: (s: OperationalStatus) => `audit.op.${s}` as const satisfies TranslationKey,
  com: (s: CommercialStatus) => `audit.com.${s}` as const satisfies TranslationKey,
  priority: (p: Priority) => `audit.priority.${p}` as const satisfies TranslationKey,
  category: (c: IntakeCategory) => `audit.category.${c}` as const satisfies TranslationKey,
  event: (e: EventType) => `audit.event.${e}` as const satisfies TranslationKey,
  eventStatus: (s: 'ok' | 'pending' | 'waiting' | 'blocked' | 'failed' | 'conflict') =>
    `audit.event_status.${s}` as const satisfies TranslationKey,
  agentStatus: (s: AgentStatus) => `agents.status.${s}` as const satisfies TranslationKey,
  action: (a: ReviewableAction) => `audit.action.${a}` as const satisfies TranslationKey,
  approval: (s: ApprovalStatus) => `audit.approval_status.${s}` as const satisfies TranslationKey,
  triageDecision: (d: ResolutionMode) => `audit.triage.decision.${d}` as const satisfies TranslationKey,
  triageBy: (d: TriageDecidedBy) => `audit.triage.by.${d}` as const satisfies TranslationKey,
  taskStatus: (s: TaskStatus) => `audit.task_status.${s}` as const satisfies TranslationKey,
  handlingClass: (c: HandlingClass) => `audit.handling_class.${c}` as const satisfies TranslationKey,
};

/** Seconds with one decimal, localised ("4.2 s" / "4,2 s"). */
export function formatSeconds(ms: number, locale: UiLocale): string {
  return new Intl.NumberFormat(resolveIntlLocale(locale), {
    style: 'unit',
    unit: 'second',
    unitDisplay: 'narrow',
    maximumFractionDigits: 1,
    minimumFractionDigits: ms < 10_000 ? 1 : 0,
  }).format(ms / 1000);
}

export function formatPercent(value: number, locale: UiLocale): string {
  return new Intl.NumberFormat(resolveIntlLocale(locale), { style: 'percent', maximumFractionDigits: 0 }).format(
    value,
  );
}

export function formatList(items: readonly string[], locale: UiLocale): string {
  return new Intl.ListFormat(resolveIntlLocale(locale), { style: 'long', type: 'conjunction' }).format(items);
}

/** The exact amount a proposal would move, if its params carry one (Money in minor units). */
export function proposalAmount(params: Record<string, unknown>): Money | null {
  for (const key of ['amount', 'value']) {
    const parsed = Money.safeParse(params[key]);
    if (parsed.success) return parsed.data;
  }
  return null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_ID_PATTERN = /^[0-9a-f]{12,}$/i;
const PREFIXED_HEX_ID_PATTERN = /^[a-z]{2,8}[-_][0-9a-f]{8,}$/i;
const OPAQUE_TOKEN_PATTERN = /^(?=.*\d)(?=.*[a-z])[a-z0-9_-]{16,}$/i;

/** True when a string looks like a raw database/provider ID rather than a human-readable label. */
export function isOpaqueId(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  return (
    UUID_PATTERN.test(trimmed) ||
    HEX_ID_PATTERN.test(trimmed) ||
    PREFIXED_HEX_ID_PATTERN.test(trimmed) ||
    OPAQUE_TOKEN_PATTERN.test(trimmed)
  );
}

const KNOWN_WAITING_KEYS: Readonly<Record<string, TranslationKey>> = {
  provider: 'audit.waiting_on.provider',
  maintenance_provider: 'audit.waiting_on.provider',
  guest: 'audit.waiting_on.guest',
  customer: 'audit.waiting_on.guest',
  auditor: 'audit.waiting_on.review',
  review: 'audit.waiting_on.review',
  staff: 'audit.waiting_on.team',
  staff_review: 'audit.waiting_on.team',
  team: 'audit.waiting_on.team',
};

function neutralWaitingOnKey(status: OperationalStatus): TranslationKey {
  switch (status) {
    case 'waiting_provider':
      return 'audit.waiting_on.provider';
    case 'waiting_customer':
      return 'audit.waiting_on.guest';
    case 'awaiting_review':
      return 'audit.waiting_on.review';
    case 'waiting_human':
      return 'audit.waiting_on.team';
    default:
      return 'audit.waiting_on.assigned_party';
  }
}

/**
 * Resolves `case.waitingOn` into a human-readable label for board cards.
 * Uses matching queue labels or known i18n keys when available, passes through human names,
 * and replaces raw database/hex/UUID IDs with an honest neutral i18n label.
 */
export function resolveWaitingOnLabel(
  waitingOn: string,
  operationalStatus: OperationalStatus,
  queues: readonly EscalationQueue[],
  t: (key: TranslationKey) => string,
): string {
  const trimmed = waitingOn.trim();
  if (!trimmed) return t(neutralWaitingOnKey(operationalStatus));

  const matchedQueue = queues.find((q) => q.id === trimmed || q.ref === trimmed);
  if (matchedQueue) {
    if (isTranslationKey(matchedQueue.labelKey)) {
      return t(matchedQueue.labelKey);
    }
    if (!isOpaqueId(matchedQueue.id)) {
      const words = matchedQueue.id.replace(/[_-]+/g, ' ').trim();
      return words.charAt(0).toUpperCase() + words.slice(1);
    }
  }

  const normalized = trimmed.toLowerCase();
  const knownKey = KNOWN_WAITING_KEYS[normalized];
  if (knownKey) return t(knownKey);

  const serviceKey = `guest.service.kind.${normalized}`;
  if (isTranslationKey(serviceKey)) return t(serviceKey as TranslationKey);

  if (isOpaqueId(trimmed)) {
    return t(neutralWaitingOnKey(operationalStatus));
  }

  return trimmed;
}
