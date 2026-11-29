import {
  Money,
  type AgentStatus,
  type ApprovalStatus,
  type CommercialStatus,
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
import type { AgentKey } from './agents';
import type { AuditExtraKey } from './audit-extras-i18n';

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
  const root = Money.safeParse(params);
  if (root.success) return root.data;
  for (const key of ['amount', 'value']) {
    const parsed = Money.safeParse(params[key]);
    if (parsed.success) return parsed.data;
  }
  return null;
}

/** Localizes a catalog `caseType` slug via `audit.case_type.<slug>`, falling back to humanized text. */
export function localizeCaseType(
  slug: string,
  t: (key: TranslationKey) => string,
): string {
  const normalized = slug.trim().toLowerCase();
  if (!normalized) return '';
  const key = `audit.case_type.${normalized}`;
  if (isTranslationKey(key)) {
    return t(key);
  }
  const cleaned = slug.replace(/[_-]+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

const HEX_OBJECT_ID_RE = /^[0-9a-f]{24}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRP_SCOPED_REF_RE = /^prp-[0-9a-f]+:(.+)$/i;

/** Formats a raw provider ref (24-hex ObjectId, UUID, or `prp-xxx:role`) into a human-friendly label. */
export function formatProviderRef(providerRef: string, fallbackLabel: string): string {
  const trimmed = providerRef.trim();
  if (!trimmed) return fallbackLabel;
  if (HEX_OBJECT_ID_RE.test(trimmed) || UUID_RE.test(trimmed)) {
    return `${fallbackLabel} (#${trimmed.slice(0, 6)})`;
  }
  const prpMatch = PRP_SCOPED_REF_RE.exec(trimmed);
  if (prpMatch?.[1]) {
    const cleaned = prpMatch[1].replace(/[_-]+/g, ' ').trim();
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }
  return trimmed;
}

/** Truncates long UUIDs / sha hashes for compact audit badges while preserving full string in title. */
export function truncateHash(value: string, head = 8, tail = 4): string {
  const trimmed = value.trim();
  if (trimmed.length <= head + tail + 3) return trimmed;
  return `${trimmed.slice(0, head)}…${trimmed.slice(-tail)}`;
}

/** Formats percentage values stored as 0–100 (e.g. `12.5` → `"12.5%"` / `"12,5 %"`). */
export function formatPercentPoints(percentPoints: number, locale: UiLocale): string {
  return new Intl.NumberFormat(resolveIntlLocale(locale), {
    style: 'percent',
    minimumFractionDigits: 0,
    maximumFractionDigits: 1,
  }).format(percentPoints / 100);
}

/** Humanizes Verifier check strings such as `"OK: triage_within_60s"` → `"Triage within 60s"`. */
export function humanizeVerifierReason(reason: string): string {
  const trimmed = reason.trim();
  if (!trimmed) return '';
  const stripped = trimmed.replace(/^(?:OK|PASS)\s*:\s*/i, '');
  const failMatch = /^(FAIL|WARN)\s*:\s*(.+)$/i.exec(stripped);
  const body = failMatch?.[2] ? failMatch[2].trim() : stripped;

  if (/^[a-z0-9]+(?:_[a-z0-9]+)+$/i.test(body)) {
    const words = body.replace(/_/g, ' ').trim();
    const humanized = words.charAt(0).toUpperCase() + words.slice(1);
    return failMatch ? `${humanized}` : humanized;
  }
  return body;
}

const AGENT_CURSOR_VERB_KEY: Readonly<Record<string, AuditExtraKey>> = {
  triage: 'cursor.verb.triage',
  concierge: 'cursor.verb.concierge',
  operations: 'cursor.verb.operations',
  stays: 'cursor.verb.stays',
  compensation: 'cursor.verb.compensation',
  verifier: 'cursor.verb.verifier',
  sentinel: 'cursor.verb.sentinel',
};

export function cursorVerbKeyForAgent(agentId: AgentKey): AuditExtraKey {
  return AGENT_CURSOR_VERB_KEY[agentId] ?? 'cursor.verb.default';
}

const RAW_INTERNAL_ACTION_RE =
  /\bR-[A-Z0-9_-]{2,}|\b[0-9a-f]{24}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b(?:prp|unt|rsv|bld|cty)-[0-9a-f]{6,}\b|\b(?:floor|lift|elevator|attic|stairs|keybox)\b/i;

/**
 * Replaces noisy internal rule codes (`R-HEATING-NIGHT:...`), raw ObjectIds, or property description
 * dumps with a crisp localized verb for floating board cursors, while keeping short clean summaries.
 */
export function formatCursorAction(
  rawAction: string | null | undefined,
  fallbackVerb: string,
): string {
  const trimmed = rawAction?.trim() ?? '';
  if (!trimmed) return fallbackVerb;
  if (
    trimmed.length > 52 ||
    trimmed.includes('\n') ||
    trimmed.includes('—') ||
    RAW_INTERNAL_ACTION_RE.test(trimmed)
  ) {
    return fallbackVerb;
  }
  return trimmed;
}
