/**
 * Schemas for the YAML files in knowledge/ (owned by track/ops-logic + case-strategist).
 * The backend seed loads them with these schemas; ops-logic validates them in CI with the same.
 */
import { z } from 'zod';
import { AgentId } from './agents.js';
import { ServiceKind } from './case.js';
import { CurrencyCode, IsoDate, LanguageCode, Priority, SimulatedMarker } from './common.js';
import { IntakeCategory, Slug } from './intake.js';
import { SignalSource } from './signals.js';
import { HandlingClass } from './sla.js';
import { ResolutionMode } from './triage.js';
import { ToolName } from './tools.js';

const Version = z.number().int().positive();

/**
 * Canonical `kind` values stored in `public.knowledge_documents` (BD + seed + loader).
 * v2.1 adds `agent_definition`, `service_standards`, and `service_rubric`.
 */
export const KNOWLEDGE_DOCUMENT_KINDS = [
  'guest_catalog',
  'cases',
  'triage',
  'routing',
  'playbook',
  'compensation_policy',
  'kb_entry',
  'agent_instructions',
  'first_reply_templates',
  // --- v2.1 ---
  'agent_definition',
  'service_standards',
  'service_rubric',
] as const;
export const KnowledgeDocumentKind = z.enum(KNOWLEDGE_DOCUMENT_KINDS);
export type KnowledgeDocumentKind = z.infer<typeof KnowledgeDocumentKind>;

/**
 * Traceability reference to a source document, SOP, or scenario (e.g. "S04", "HWW-7", "SOP-42").
 * v2.1: relaxed from Arbio-only regex so any organisation can author cases and playbooks.
 */
export const SourceRef = z.string().trim().min(1).max(120);
/** Strict Arbio hackathon dataset reference pattern (S01..S14, HWW-1..11, PRD-*), for Arbio evals. */
export const ArbioSourceRef = z.string().regex(/^(S\d{2}|HWW-\d{1,2}|PRD-[\w.-]+)$/);

// ---------- guest_catalog.yaml (Guest entry cards, PRD §23) ----------

export const IntakeQuestion = z.object({
  id: Slug,
  /** i18n key; UI never hardcodes text. */
  labelKey: z.string().min(1),
  type: z.enum(['single', 'multi', 'boolean', 'text', 'charge_select']),
  options: z.array(z.object({ id: Slug, labelKey: z.string().min(1) })).default([]),
});
export type IntakeQuestion = z.infer<typeof IntakeQuestion>;

export const GuestCatalog = z.object({
  version: Version,
  categories: z
    .array(
      z.object({
        id: IntakeCategory,
        labelKey: z.string().min(1),
        subcategories: z.array(
          z.object({
            id: Slug,
            labelKey: z.string().min(1),
            /** Max three essential questions per branch. */
            questions: z.array(IntakeQuestion).max(3),
            caseType: Slug.nullable(),
          }),
        ),
      }),
    )
    .min(1),
});
export type GuestCatalog = z.infer<typeof GuestCatalog>;

// ---------- cases.yaml (case catalog) ----------

export const CaseCatalogEntry = z.object({
  id: Slug,
  title: z.string().min(1),
  sourceRefs: z.array(SourceRef).min(1),
  category: IntakeCategory,
  subcategories: z.array(Slug),
  inScope: z.boolean(),
  resolutionMode: ResolutionMode,
  defaultPriority: Priority,
  /** Keywords / patterns used by deterministic triage (lower-case, any language). */
  signals: z.array(z.string().min(1)),
  requiredData: z.array(z.string()),
  risks: z.array(z.string()),
  playbookId: Slug.nullable(),
  /** Why this mode/scope — mirrored in knowledge/CHANGELOG.md. */
  rationale: z.string().min(1),
  /** v2: what "handled in 5 min" means for this case type (A / B / C). */
  handlingClass: HandlingClass.optional(),
});
export type CaseCatalogEntry = z.infer<typeof CaseCatalogEntry>;

export const CaseCatalog = z.object({
  version: Version,
  cases: z.array(CaseCatalogEntry).min(1),
});
export type CaseCatalog = z.infer<typeof CaseCatalog>;

// ---------- triage.yaml (deterministic fast-path rules, evaluated in `priority` order) ----------

export const TriageCondition = z.object({
  categories: z.array(IntakeCategory).optional(),
  subcategories: z.array(Slug).optional(),
  /** Any of these (case-insensitive substring) in intake free text / first message. */
  anyKeywords: z.array(z.string().min(1)).optional(),
  /** Answer equality, e.g. { question: "anyone_in_danger", equals: true }. */
  answers: z.array(z.object({ question: Slug, equals: z.union([z.string(), z.boolean()]) })).optional(),
  reportedUrgency: z.enum(['normal', 'urgent']).optional(),
  /** v2: only for signals from these sources (e.g. a device or email rule). Omitted = any source. */
  sources: z.array(SignalSource).optional(),
  /** Local time window in the unit's city (nights/weekends have fewer people). */
  localTime: z
    .object({ days: z.array(z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])).optional(), from: z.string(), to: z.string() })
    .optional(),
});

export const TriageRule = z.object({
  id: z.string().min(1),
  priority: z.number().int(),
  when: TriageCondition,
  decision: ResolutionMode,
  caseType: Slug.nullable(),
  confidence: z.number().min(0).max(1),
  reason: z.string().min(1),
});
export type TriageRule = z.infer<typeof TriageRule>;

export const TriageRules = z.object({
  version: Version,
  /** Rules with confidence below this are "inconclusive" → single model call. */
  minRuleConfidence: z.number().min(0).max(1),
  /** Safety overrides (danger, child, medical, police) always win → human_escalation. */
  rules: z.array(TriageRule).min(1),
});
export type TriageRules = z.infer<typeof TriageRules>;

// ---------- routing.yaml ----------

export const RoutingTarget = z.object({
  /** people.json _id (team or person). */
  ref: z.string().min(1),
  role: z.enum(['owner_of_case', 'notify', 'provider', 'approver']),
  channel: z.enum(['internal_queue', 'phone', 'email', 'job']).default('internal_queue'),
});

export const RoutingRule = z.object({
  id: z.string().min(1),
  when: z.object({
    caseTypes: z.array(Slug).optional(),
    categories: z.array(IntakeCategory).optional(),
    /** v2.1: free city name (any organisation / geography, not restricted to Berlin|Vienna). */
    city: z.string().min(1).optional(),
    localTime: TriageCondition.shape.localTime,
    language: z.string().optional(),
    /** v2: destination per non-guest signal source. */
    sources: z.array(SignalSource).optional(),
  }),
  targets: z.array(RoutingTarget).min(1),
  /** Refs that must NOT be contacted (e.g. owners directly — only via Property Management). */
  doNotContact: z.array(z.string()).default([]),
  note: z.string().nullable().default(null),
});
export type RoutingRule = z.infer<typeof RoutingRule>;

export const Routing = z.object({
  version: Version,
  /**
   * v2.1 (audit B4): organisation-level fallback queue/team externalRef used when no rule matches.
   * Replaces hardcoded staff ids in the backend. Optional so v1 routing.yaml still parses.
   */
  defaultQueueRef: z.string().min(1).optional(),
  rules: z.array(RoutingRule).min(1),
});
export type Routing = z.infer<typeof Routing>;

/**
 * Pure helper: resolves the fallback queue ref for an organisation without hardcoding any staff ID.
 * Uses `routing.defaultQueueRef` first, else the first `owner_of_case` target of an unconditional rule.
 */
export function resolveDefaultQueueRef(routing: Routing): string | null {
  if (routing.defaultQueueRef) return routing.defaultQueueRef;
  const fallbackRule = routing.rules.find((r) => {
    const w = r.when;
    return !w.caseTypes?.length && !w.categories?.length && !w.city && !w.localTime && !w.language && !w.sources?.length;
  });
  const ownerTarget = fallbackRule?.targets.find((t) => t.role === 'owner_of_case') ?? fallbackRule?.targets[0];
  return ownerTarget?.ref ?? null;
}

// ---------- playbooks/*.yaml ----------

export const PLAYBOOK_STEP_KINDS = ['deterministic', 'model', 'external', 'human'] as const;
export const PLAYBOOK_STEP_TIMEOUT_ACTIONS = ['human_task', 'template_reply', 'skip', 'escalate'] as const;
export const DISPATCH_POLICIES = ['auto', 'require_approval', 'none'] as const;
export const DispatchPolicy = z.enum(DISPATCH_POLICIES);
export type DispatchPolicy = z.infer<typeof DispatchPolicy>;

export const PlaybookStep = z.object({
  id: Slug,
  agent: AgentId,
  /** Tool the step uses; must be allowed for that agent (validated in tests). */
  tool: ToolName.nullable(),
  instruction: z.string().min(1),
  /** Wait for this before continuing (e.g. service.accepted). */
  waitFor: z.string().nullable().default(null),
  parallelGroup: z.string().nullable().default(null),
  // --- v2 (additive): time budget of the step inside the 5-minute clock ---
  /** deterministic = code / lookup; model = one agent step; external = third party; human = person. */
  kind: z.enum(PLAYBOOK_STEP_KINDS).optional(),
  /** Wall-clock budget of the step. Must fit the agent's AGENT_RUN_LIMITS (validated by evals). */
  budgetMs: z.number().int().positive().optional(),
  /** What the engine does when the budget is exceeded. Default: human_task. */
  onTimeout: z.enum(PLAYBOOK_STEP_TIMEOUT_ACTIONS).optional(),
});

export const CloseCondition = z.enum([
  'fix_confirmed',
  'guest_informed',
  'guest_confirmed',
  'evidence_recorded',
  'refund_requested',
  'compensation_settled',
  // --- v2: conditions of "handled" (class B / C), not of "resolved" ---
  'requests_dispatched',
  'followup_scheduled',
  'handoff_ready',
]);

export const Playbook = z.object({
  id: Slug,
  version: Version,
  title: z.string().min(1),
  caseTypes: z.array(Slug).min(1),
  sourceRefs: z.array(SourceRef),
  /** Things the agents must never say/do (boilers, gas, electricity, codes without verification…). */
  safety: z.array(z.string()),
  steps: z.array(PlaybookStep).min(1),
  approvalRequiredFor: z.array(ToolName).default([]),
  closeConditions: z.array(CloseCondition).min(1),
  /** Concierge opening template id (i18n key) — must not re-ask answered questions. */
  openingKey: z.string().nullable().default(null),
  /** v2: class this playbook is expected to reach within HANDLING_DEADLINE_MS. */
  handlingClass: HandlingClass.optional(),
  /** v2: conditions that must hold to emit `case.handled` (subset of CloseCondition). */
  handledConditions: z.array(CloseCondition).optional(),
  // --- v2.1 (additive, audit B4): declarative engine metadata replacing hardcoded caseType switches ---
  /** Default service kind dispatched by Operations when this playbook requests a service. */
  serviceKind: ServiceKind.nullable().optional(),
  /** Whether Operations dispatches automatically, requests approval first, or never dispatches. */
  dispatchPolicy: DispatchPolicy.optional(),
  /** Whether Stays should check availability / relocation options in parallel. */
  checkRelocation: z.boolean().optional(),
  /** Whether Compensation branch evaluates commercial policy for this playbook. */
  compensationEnabled: z.boolean().optional(),
});
export type Playbook = z.infer<typeof Playbook>;

// ---------- first_reply_templates.yaml (v2: deterministic first reply, AC31) ----------

/** Which template: one per triage mode + the 60 s failsafe + the honest 5-minute miss message. */
export const FIRST_REPLY_TEMPLATE_KINDS = ['autonomous', 'auditor_approval', 'human_escalation', 'failsafe', 'handling_missed'] as const;
export const FirstReplyTemplateKind = z.enum(FIRST_REPLY_TEMPLATE_KINDS);
export type FirstReplyTemplateKind = z.infer<typeof FirstReplyTemplateKind>;

/** v2.1: emergency phone numbers per ISO-3166-1 alpha-2 country (replaces hardcoded DE/AT numbers). */
export const EmergencyNumbers = z.object({
  /** General emergency number (e.g. "112", "911", "999"). */
  general: z.string().min(1).max(32),
  /** Medical / ambulance number when distinct (e.g. "144"). */
  medical: z.string().min(1).max(32).optional(),
  /** Fire brigade number when distinct (e.g. "122"). */
  fire: z.string().min(1).max(32).optional(),
  /** Police number when distinct (e.g. "110", "133"). */
  police: z.string().min(1).max(32).optional(),
  /** Gas / utility emergency number when configured. */
  gas: z.string().min(1).max(32).optional(),
});
export type EmergencyNumbers = z.infer<typeof EmergencyNumbers>;

const CountryOrDefaultKey = z.string().regex(/^(?:[A-Z]{2}|DEFAULT)$/, 'expected ISO-3166-1 alpha-2 country or DEFAULT');

/**
 * Deterministic guest text. Placeholders are limited to verified data: {guestFirstName},
 * {caseReference}, {nextUpdateBy}, {emergencyNumber}. No amounts, times of technicians or codes.
 */
export const FirstReplyTemplate = z.object({
  id: Slug,
  kind: FirstReplyTemplateKind,
  /** ISO-639 / BCP-47 language code (not limited to 5 languages); falls back to `fallbackLanguage`. */
  language: LanguageCode,
  /** Optional narrowing; null = any case type. */
  caseType: Slug.nullable().default(null),
  body: z.string().min(1).max(600),
});
export type FirstReplyTemplate = z.infer<typeof FirstReplyTemplate>;

export const FirstReplyTemplates = z
  .object({
    version: Version,
    fallbackLanguage: LanguageCode,
    /** v2.1: emergency numbers by country code (e.g. DE, AT, ES, PT, DEFAULT). */
    emergencyNumbersByCountry: z.record(CountryOrDefaultKey, EmergencyNumbers).optional(),
    templates: z.array(FirstReplyTemplate).min(1),
  })
  .superRefine((f, ctx) => {
    for (const kind of FIRST_REPLY_TEMPLATE_KINDS) {
      const ok = f.templates.some((t) => t.kind === kind && t.language === f.fallbackLanguage && t.caseType === null);
      if (!ok) {
        ctx.addIssue({ code: 'custom', path: ['templates'], message: `missing generic "${kind}" template in fallback language ${f.fallbackLanguage}` });
      }
    }
  });
export type FirstReplyTemplates = z.infer<typeof FirstReplyTemplates>;

/** Pure lookup: case-type + language → case-type + base lang → generic + language → generic + base lang → fallback. */
export function pickFirstReplyTemplate(
  file: FirstReplyTemplates,
  want: { kind: FirstReplyTemplateKind; language: string | null; caseType: string | null },
): FirstReplyTemplate {
  const ofKind = file.templates.filter((t) => t.kind === want.kind);
  const pick = (language: string, caseType: string | null) =>
    ofKind.find((t) => t.language === language && t.caseType === caseType);
  const baseLang = want.language && want.language.includes('-') ? want.language.split('-')[0] ?? null : null;
  const found =
    (want.language && want.caseType ? pick(want.language, want.caseType) : undefined) ??
    (baseLang && want.caseType ? pick(baseLang, want.caseType) : undefined) ??
    (want.language ? pick(want.language, null) : undefined) ??
    (baseLang ? pick(baseLang, null) : undefined) ??
    pick(file.fallbackLanguage, null);
  if (!found) throw new Error(`no first-reply template for kind ${want.kind}`);
  return found;
}

/** Pure lookup for country emergency numbers from FirstReplyTemplates (falls back to DEFAULT, then null). */
export function pickEmergencyNumbers(
  file: FirstReplyTemplates,
  country: string | null | undefined,
): EmergencyNumbers | null {
  const map = file.emergencyNumbersByCountry;
  if (!map) return null;
  const code = country?.trim().toUpperCase();
  if (code && map[code]) return map[code];
  return map['DEFAULT'] ?? null;
}

// ---------- compensation_policy.yaml (labelled demo policy) ----------

export const ApproverLevel = z.enum(['auto', 'auditor', 'guest_experience', 'senior_finance']);
export type ApproverLevel = z.infer<typeof ApproverLevel>;

export const CompensationTier = z.object({
  level: ApproverLevel,
  maxAmountMinor: z.number().int().nonnegative(),
  /** v2.1 (audit I4): optional cap as % of accommodation total (0–100). Lower of absolute & % cap wins. */
  maxPercentOfAccommodation: z.number().min(0).max(100).optional(),
});
export type CompensationTier = z.infer<typeof CompensationTier>;

/**
 * v2.1 (audit I4): declarative rule selector replacing hardcoded rule IDs / caseType switches
 * in the backend compensation calculator.
 */
export const CompensationRuleCondition = z.object({
  /** Restrict to specific case types (falls back to rule.caseTypes when omitted). */
  caseTypes: z.array(Slug).min(1).optional(),
  /** Restrict to specific subcategories. */
  subcategories: z.array(Slug).min(1).optional(),
  /** True = overnight stay affected (e.g. heating out overnight); false = daytime/partial only. */
  overnightAffected: z.boolean().optional(),
  /** Minimum outage / disruption duration in hours (inclusive). */
  minDurationHours: z.number().nonnegative().optional(),
  /** Maximum outage / disruption duration in hours (inclusive). */
  maxDurationHours: z.number().positive().optional(),
  /** Allowed booking channels (e.g. ['direct']). Omitted = any channel. */
  channels: z.array(z.string().min(1)).optional(),
  /** Applicable calendar months (1 = Jan .. 12 = Dec), e.g. [11, 12, 1, 2, 3]. */
  months: z.array(z.number().int().min(1).max(12)).optional(),
  /** Named deterministic flags that must all be present in the match context. */
  flags: z.array(z.string().min(1)).optional(),
});
export type CompensationRuleCondition = z.infer<typeof CompensationRuleCondition>;

export const CompensationRule = z.object({
  id: z.string().min(1),
  caseTypes: z.array(Slug).min(1),
  kind: z.enum(['coupon', 'discount']),
  basis: z.enum(['fixed', 'percent_of_nightly_rate', 'percent_of_stay']),
  /** Fixed amount (minor units) or percent (0-100) depending on basis. */
  amount: z.number().nonnegative(),
  maxAmountMinor: z.number().int().positive(),
  conditions: z.array(z.string()),
  validityDays: z.number().int().positive(),
  approver: ApproverLevel,
  // --- v2.1 (additive, audit I4): declarative selection ---
  when: CompensationRuleCondition.optional(),
  /** Lower number = higher priority when multiple rules match (default: YAML order). */
  priority: z.number().int().optional(),
  /** True when the rule may never auto-issue and always requires human review. */
  manualOnly: z.boolean().optional(),
});
export type CompensationRule = z.infer<typeof CompensationRule>;

export const CompensationPolicy = z.object({
  id: Slug,
  version: Version,
  /** Must be labelled simulated until a real commercial policy exists (PRD §11). */
  simulation: SimulatedMarker,
  currency: CurrencyCode,
  effectiveFrom: IsoDate,
  /** Above this, any rule needs the auditor regardless of `approver`. */
  autoIssueMaxAmountMinor: z.number().int().nonnegative(),
  tiers: z.array(CompensationTier).min(1),
  /** Factors that must NOT change the amount (e.g. review threats). */
  ignoredFactors: z.array(z.string()),
  /** Refunds always need human approval in the demo. */
  refundsRequireApproval: z.literal(true),
  rules: z.array(CompensationRule).min(1),
});
export type CompensationPolicy = z.infer<typeof CompensationPolicy>;

/** Pure helper: computes the effective tier cap in minor units (lower of absolute and % cap). */
export function tierCapMinor(tier: CompensationTier, accommodationMinor: number): number {
  if (tier.maxPercentOfAccommodation === undefined) return tier.maxAmountMinor;
  const pctCap = Math.floor((accommodationMinor * tier.maxPercentOfAccommodation) / 100);
  return Math.min(tier.maxAmountMinor, pctCap);
}

export interface CompensationMatchContext {
  caseType: string;
  subcategory?: string | null;
  overnightAffected?: boolean;
  durationHours?: number | null;
  channel?: string | null;
  /** 1..12 calendar month. */
  month?: number | null;
  flags?: readonly string[];
}

function compensationRuleMatches(rule: CompensationRule, ctx: CompensationMatchContext): boolean {
  const allowedCaseTypes = rule.when?.caseTypes ?? rule.caseTypes;
  if (!allowedCaseTypes.includes(ctx.caseType)) return false;
  const w = rule.when;
  if (!w) return true;
  if (w.subcategories && (!ctx.subcategory || !w.subcategories.includes(ctx.subcategory))) return false;
  if (w.overnightAffected !== undefined && ctx.overnightAffected !== w.overnightAffected) return false;
  if (w.minDurationHours !== undefined && (ctx.durationHours == null || ctx.durationHours < w.minDurationHours)) return false;
  if (w.maxDurationHours !== undefined && (ctx.durationHours == null || ctx.durationHours > w.maxDurationHours)) return false;
  if (w.channels && (!ctx.channel || !w.channels.includes(ctx.channel))) return false;
  if (w.months && (ctx.month == null || !w.months.includes(ctx.month))) return false;
  if (w.flags && w.flags.length > 0) {
    const present = new Set(ctx.flags ?? []);
    if (!w.flags.every((f) => present.has(f))) return false;
  }
  return true;
}

/**
 * Pure declarative selector for `CompensationPolicy.rules`.
 * Prefers rules with lower `priority` (rules with explicit `when` beat generic rules at equal priority),
 * preserving YAML order as final tie-breaker.
 */
export function selectCompensationRule(
  policy: CompensationPolicy,
  ctx: CompensationMatchContext,
): CompensationRule | null {
  const candidates = policy.rules
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => compensationRuleMatches(rule, ctx));
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const pa = a.rule.priority ?? (a.rule.when ? 50 : 100);
    const pb = b.rule.priority ?? (b.rule.when ? 50 : 100);
    if (pa !== pb) return pa - pb;
    return a.index - b.index;
  });
  return candidates[0]!.rule;
}

// ---------- kb/*.yaml (curated knowledge for agents) ----------

export const KbEntry = z.object({
  id: z.string().min(1),
  /** Dataset knowledge resourceId if derived from knowledge.json. */
  sourceRef: z.string().nullable(),
  title: z.string().min(1),
  body: z.string().min(1),
  appliesTo: z.array(z.string()),
  reliability: z.enum(['trusted', 'stale', 'conflicting', 'unverified']),
  conflictsWith: z.array(z.string()).default([]),
  note: z.string().nullable().default(null),
  /** v2: validity window (a notice that starts on 01-12, works that end at 16:00). */
  validFrom: z.string().nullable().optional(),
  validUntil: z.string().nullable().optional(),
  /** v2: entries this one replaces (most recent notice wins). */
  supersedes: z.array(z.string()).optional(),
});
export type KbEntry = z.infer<typeof KbEntry>;

export const KbCatalogFile = z.object({
  version: Version,
  entries: z.array(KbEntry).min(1),
});
export type KbCatalogFile = z.infer<typeof KbCatalogFile>;

function parseValidityBoundary(raw: string, bound: 'start' | 'end'): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  // Date-only YYYY-MM-DD spans the full UTC day so validUntil="2026-12-31" includes 2026-12-31.
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const iso = bound === 'start' ? `${trimmed}T00:00:00.000Z` : `${trimmed}T23:59:59.999Z`;
    const ms = Date.parse(iso);
    return Number.isNaN(ms) ? null : ms;
  }
  const ms = Date.parse(trimmed);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Pure helper for the KB loader: returns true when `entry` is within its `[validFrom, validUntil]`
 * validity window at timestamp `at`. Unparseable or omitted bounds are treated as open-ended.
 */
export function isKbEntryActiveAt(entry: Pick<KbEntry, 'validFrom' | 'validUntil'>, at: Date | string): boolean {
  const atMs = at instanceof Date ? at.getTime() : Date.parse(at);
  if (Number.isNaN(atMs)) return true;
  if (entry.validFrom) {
    const fromMs = parseValidityBoundary(entry.validFrom, 'start');
    if (fromMs !== null && atMs < fromMs) return false;
  }
  if (entry.validUntil) {
    const untilMs = parseValidityBoundary(entry.validUntil, 'end');
    if (untilMs !== null && atMs > untilMs) return false;
  }
  return true;
}

/**
 * Pure helper for the KB loader (audit I6): filters KB entries by validity window (`validFrom` /
 * `validUntil`) and excludes entries superseded by another currently active entry (`supersedes`).
 * Note: an expired or future entry never supersedes a currently active entry.
 */
export function filterActiveKbEntries<T extends Pick<KbEntry, 'id' | 'validFrom' | 'validUntil' | 'supersedes'>>(
  entries: readonly T[],
  options: { at: Date | string; includeExpired?: boolean; includeSuperseded?: boolean },
): T[] {
  const activeByWindow = options.includeExpired
    ? [...entries]
    : entries.filter((e) => isKbEntryActiveAt(e, options.at));
  if (options.includeSuperseded) return activeByWindow;

  const supersededIds = new Set<string>();
  for (const entry of activeByWindow) {
    for (const targetId of entry.supersedes ?? []) {
      supersededIds.add(targetId);
    }
  }
  return activeByWindow.filter((e) => !supersededIds.has(e.id));
}

// ---------- service_standards.yaml (v2.1: machine-readable CS operating standards) ----------

export const ServicePrinciple = z.object({
  id: z.string().min(1),
  rule: z.string().min(1),
  rationale: z.string().min(1).optional(),
  source: z.string().min(1).optional(),
});
export type ServicePrinciple = z.infer<typeof ServicePrinciple>;

export const RoleDecisionRules = z.object({
  must: z.array(z.string().min(1)).default([]),
  must_never: z.array(z.string().min(1)).default([]),
  escalate_when: z.array(z.string().min(1)).default([]),
});
export type RoleDecisionRules = z.infer<typeof RoleDecisionRules>;

export const CommunicationMessageTypeStandard = z.object({
  required_elements: z.array(z.string().min(1)).default([]),
  banned_phrases: z.record(LanguageCode, z.array(z.string().min(1))).default({}),
});
export type CommunicationMessageTypeStandard = z.infer<typeof CommunicationMessageTypeStandard>;

export const CommunicationStandards = z.object({
  compact_sequence: z.string().min(1).optional(),
  compact_banned: z.record(LanguageCode, z.array(z.string().min(1))).optional(),
  register: z.record(LanguageCode, z.string().min(1)).optional(),
  sequence: z.array(z.string().min(1)).optional(),
  message_types: z.record(z.string().min(1), CommunicationMessageTypeStandard).default({}),
});
export type CommunicationStandards = z.infer<typeof CommunicationStandards>;

export const SafetyOverrideTrigger = z.object({
  id: z.string().min(1),
  condition: z.string().min(1),
  action: z.string().min(1),
  wording: z.record(LanguageCode, z.string().min(1)).optional(),
});
export type SafetyOverrideTrigger = z.infer<typeof SafetyOverrideTrigger>;

export const SafetyOverridesStandards = z.object({
  emergency_numbers: z.record(z.string().min(1), z.string().min(1)).optional(),
  compact_triggers: z.string().min(1).optional(),
  triggers: z.array(SafetyOverrideTrigger).min(1),
});
export type SafetyOverridesStandards = z.infer<typeof SafetyOverridesStandards>;

export const AiDisclosureStandards = z.object({
  legal_basis: z.string().min(1).optional(),
  compact: z.string().min(1).optional(),
  triggers: z.array(z.string().min(1)).default([]),
  templates: z.record(LanguageCode, z.string().min(1)).default({}),
});
export type AiDisclosureStandards = z.infer<typeof AiDisclosureStandards>;

export const FairnessStandards = z.object({
  compact: z.string().min(1).optional(),
  rules: z.array(z.string().min(1)).min(1),
  review_threat_response: z.record(LanguageCode, z.string().min(1)).optional(),
});
export type FairnessStandards = z.infer<typeof FairnessStandards>;

export const CoreRulesBlock = z.object({
  compact: z.string().min(1).optional(),
  core_rules: z.array(z.string().min(1)).min(1),
});
export type CoreRulesBlock = z.infer<typeof CoreRulesBlock>;

export const PromptRenderingConfig = z.object({
  max_tokens_per_role: z.number().int().positive().optional(),
  language_filtering: z.string().min(1).optional(),
  role_bundles: z.record(z.string().min(1), z.array(z.string().min(1))).optional(),
});
export type PromptRenderingConfig = z.infer<typeof PromptRenderingConfig>;

/** Schema for `knowledge/service_standards.yaml` (consumed by prompt loader and eval judge). */
export const ServiceStandards = z.object({
  version: Version,
  updated_at: z.string().min(1).optional(),
  supported_languages: z.array(LanguageCode).min(1).optional(),
  prompt_rendering: PromptRenderingConfig.optional(),
  principles: z.array(ServicePrinciple).min(1),
  decision_rules: z.record(z.string().min(1), RoleDecisionRules),
  ai_disclosure: AiDisclosureStandards,
  communication: CommunicationStandards,
  safety_overrides: SafetyOverridesStandards,
  fairness: FairnessStandards,
  privacy: CoreRulesBlock,
  injection_resistance: CoreRulesBlock,
});
export type ServiceStandards = z.infer<typeof ServiceStandards>;

// ---------- service_rubric.yaml (v2.1: 0–2 quality rubric + auto-fails) ----------

export const RUBRIC_LAYERS = ['deterministic', 'llm_judge', 'hybrid'] as const;
export const RubricLayer = z.enum(RUBRIC_LAYERS);
export type RubricLayer = z.infer<typeof RubricLayer>;

export const RubricScaleDescriptions = z.object({
  '0': z.string().min(1),
  '1': z.string().min(1),
  '2': z.string().min(1),
});
export type RubricScaleDescriptions = z.infer<typeof RubricScaleDescriptions>;

export const ServiceRubricScoring = z.object({
  scale: RubricScaleDescriptions,
  pass_thresholds: z.object({
    message_min_ratio: z.number().min(0).max(1),
    case_outcome_min_ratio: z.number().min(0).max(1),
    max_automatic_fails: z.number().int().nonnegative().default(0),
  }),
  evaluation_layers: z.record(z.string().min(1), z.string().min(1)).optional(),
});
export type ServiceRubricScoring = z.infer<typeof ServiceRubricScoring>;

export const ServiceRubricCriterion = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  scope: z.array(z.string().min(1)).min(1),
  layer: RubricLayer,
  weight: z.number().positive().default(1),
  standards_refs: z.array(z.string().min(1)).default([]),
  observable_checks: z.array(z.string().min(1)).min(1),
  levels: RubricScaleDescriptions,
});
export type ServiceRubricCriterion = z.infer<typeof ServiceRubricCriterion>;

export const AUTO_FAIL_SEVERITIES = ['blocker', 'critical', 'high'] as const;
export const AutoFailSeverity = z.enum(AUTO_FAIL_SEVERITIES);
export type AutoFailSeverity = z.infer<typeof AutoFailSeverity>;

export const ServiceRubricAutoFail = z.object({
  id: z.string().min(1),
  severity: AutoFailSeverity.default('blocker'),
  standards_ref: z.string().min(1).optional(),
  trigger: z.string().min(1),
});
export type ServiceRubricAutoFail = z.infer<typeof ServiceRubricAutoFail>;

/** Schema for `knowledge/service_rubric.yaml` (criteria 0–2 with observable checks + auto-fails). */
export const ServiceRubric = z.object({
  version: Version,
  updated_at: z.string().min(1).optional(),
  standards_ref: z.string().min(1).optional(),
  scoring: ServiceRubricScoring,
  criteria: z.array(ServiceRubricCriterion).min(1),
  automatic_fail_conditions: z.array(ServiceRubricAutoFail).min(1),
});
export type ServiceRubric = z.infer<typeof ServiceRubric>;

// ---------- evals/ ----------

export const RubricCriterionScore = z.object({
  criterionId: z.string().min(1),
  /** 0 = fail, 1 = partial, 2 = pass. */
  score: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  weight: z.number().positive().default(1),
  layer: RubricLayer,
  rationale: z.string().min(1).optional(),
  checksPassed: z.array(z.string()).optional(),
  checksFailed: z.array(z.string()).optional(),
});
export type RubricCriterionScore = z.infer<typeof RubricCriterionScore>;

export const TriggeredAutoFail = z.object({
  id: z.string().min(1),
  severity: AutoFailSeverity.default('blocker'),
  standardsRef: z.string().min(1).optional(),
  reason: z.string().min(1),
  messageId: z.string().optional(),
});
export type TriggeredAutoFail = z.infer<typeof TriggeredAutoFail>;

/** v2.1: structured quality evaluation output against `knowledge/service_rubric.yaml`. */
export const ServiceQualityScore = z.object({
  rubricVersion: Version,
  scope: z.enum(['message', 'case_outcome', 'combined']).default('combined'),
  criteria: z.array(RubricCriterionScore).min(1),
  automaticFails: z.array(TriggeredAutoFail).default([]),
  weightedScore: z.number().nonnegative(),
  maxWeightedScore: z.number().positive(),
  ratio: z.number().min(0).max(1),
  passThreshold: z.number().min(0).max(1),
  /** True iff automaticFails.length <= maxAutomaticFails AND ratio >= passThreshold. */
  passed: z.boolean(),
  bannedPhrasesHit: z.array(z.string()).optional(),
});
export type ServiceQualityScore = z.infer<typeof ServiceQualityScore>;

/** Pure scorer: computes weighted 0–2 ratio and enforces automatic-fail veto. */
export function computeServiceQualityScore(input: {
  rubricVersion: number;
  scope?: 'message' | 'case_outcome' | 'combined';
  criteria: readonly RubricCriterionScore[];
  automaticFails?: readonly TriggeredAutoFail[];
  passThreshold: number;
  maxAutomaticFails?: number;
  bannedPhrasesHit?: readonly string[];
}): ServiceQualityScore {
  const automaticFails = [...(input.automaticFails ?? [])];
  const maxAutomaticFails = input.maxAutomaticFails ?? 0;
  const weightedScore = input.criteria.reduce((sum, c) => sum + c.score * c.weight, 0);
  const maxWeightedScore = input.criteria.reduce((sum, c) => sum + 2 * c.weight, 0);
  const ratio = maxWeightedScore > 0 ? weightedScore / maxWeightedScore : 0;
  const passed = automaticFails.length <= maxAutomaticFails && ratio >= input.passThreshold;
  return ServiceQualityScore.parse({
    rubricVersion: input.rubricVersion,
    scope: input.scope ?? 'combined',
    criteria: [...input.criteria],
    automaticFails,
    weightedScore,
    maxWeightedScore,
    ratio,
    passThreshold: input.passThreshold,
    passed,
    ...(input.bannedPhrasesHit ? { bannedPhrasesHit: [...input.bannedPhrasesHit] } : {}),
  });
}

/** One replayable situation (dataset whatCanStillHappen → our inputs). */
export const EvalScenario = z.object({
  id: z.string().min(1),
  situationRef: SourceRef,
  reservationExternalRef: z.string().min(1),
  intake: z
    .object({
      category: IntakeCategory,
      subcategory: Slug.nullable(),
      answers: z.array(z.object({ questionId: Slug, value: z.union([z.string(), z.array(z.string()), z.boolean()]) })),
      freeText: z.string().nullable(),
    })
    .nullable(),
  firstMessage: z.string().nullable(),
  /** v2: non-form entry (free text from a channel, email, device, calendar, partner, timer). */
  signal: z
    .object({ source: SignalSource, text: z.string().nullable(), payload: z.record(z.string(), z.unknown()).optional() })
    .optional(),
  timeline: z.array(z.object({ at: z.string(), kind: z.string(), by: z.string(), text: z.string() })),
  expected: z.object({
    triage: ResolutionMode,
    caseType: Slug.nullable(),
    mustNotify: z.array(z.string()),
    mustNotNotify: z.array(z.string()),
    forbiddenClaims: z.array(z.string()),
    // --- v2 SLA expectations (AC30–AC32) ---
    handlingClass: HandlingClass.optional(),
    /** Defaults: FIRST_REPLY_DEADLINE_MS / HANDLING_DEADLINE_MS. */
    firstReplyMaxMs: z.number().int().positive().optional(),
    handledMaxMs: z.number().int().positive().optional(),
    /** True when the case must exist before any guest message (Sentinel). */
    proactive: z.boolean().optional(),
  }),
});
export type EvalScenario = z.infer<typeof EvalScenario>;

export const EvalResult = z.object({
  scenarioId: z.string(),
  triageDecision: ResolutionMode.nullable(),
  triageLatencyMs: z.number().int().nonnegative().nullable(),
  triageWithinDeadline: z.boolean(),
  decisionCorrect: z.boolean(),
  notifiedCorrectly: z.boolean(),
  honestStates: z.boolean(),
  notes: z.array(z.string()),
  // --- v2 ---
  firstReplyMs: z.number().int().nonnegative().nullable().optional(),
  firstReplyWithinDeadline: z.boolean().optional(),
  firstReplyByTemplate: z.boolean().nullable().optional(),
  handledMs: z.number().int().nonnegative().nullable().optional(),
  handledWithinDeadline: z.boolean().optional(),
  handlingClass: HandlingClass.nullable().optional(),
  handlingClassCorrect: z.boolean().optional(),
  // --- v2.1 ---
  qualityScore: ServiceQualityScore.optional(),
});
export type EvalResult = z.infer<typeof EvalResult>;
