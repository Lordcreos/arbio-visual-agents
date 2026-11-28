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
import type { TranslationKey } from '../../../i18n';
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
