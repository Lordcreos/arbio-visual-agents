/**
 * Schemas for the YAML files in knowledge/ (owned by track/ops-logic + case-strategist).
 * The backend seed loads them with these schemas; ops-logic validates them in CI with the same.
 */
import { z } from 'zod';
import { AgentId } from './agents.js';
import { CurrencyCode, IsoDate, Priority, SimulatedMarker } from './common.js';
import { IntakeCategory, Slug } from './intake.js';
import { SignalSource } from './signals.js';
import { HandlingClass } from './sla.js';
import { ResolutionMode } from './triage.js';
import { ToolName } from './tools.js';

const Version = z.number().int().positive();
/** Dataset situation ids S01..S14 or HOW_WE_WORK section ids HWW-1..HWW-11. */
export const SourceRef = z.string().regex(/^(S\d{2}|HWW-\d{1,2}|PRD-[\w.-]+)$/);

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
    city: z.enum(['Berlin', 'Vienna']).optional(),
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

export const Routing = z.object({ version: Version, rules: z.array(RoutingRule).min(1) });
export type Routing = z.infer<typeof Routing>;

// ---------- playbooks/*.yaml ----------

export const PLAYBOOK_STEP_KINDS = ['deterministic', 'model', 'external', 'human'] as const;
export const PLAYBOOK_STEP_TIMEOUT_ACTIONS = ['human_task', 'template_reply', 'skip', 'escalate'] as const;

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
});
export type Playbook = z.infer<typeof Playbook>;

// ---------- first_reply_templates.yaml (v2: deterministic first reply, AC31) ----------

/** Which template: one per triage mode + the 60 s failsafe + the honest 5-minute miss message. */
export const FIRST_REPLY_TEMPLATE_KINDS = ['autonomous', 'auditor_approval', 'human_escalation', 'failsafe', 'handling_missed'] as const;
export const FirstReplyTemplateKind = z.enum(FIRST_REPLY_TEMPLATE_KINDS);
export type FirstReplyTemplateKind = z.infer<typeof FirstReplyTemplateKind>;

/**
 * Deterministic guest text. Placeholders are limited to verified data: {guestFirstName},
 * {caseReference}, {nextUpdateBy}. No amounts, times of technicians or codes.
 */
export const FirstReplyTemplate = z.object({
  id: Slug,
  kind: FirstReplyTemplateKind,
  /** ISO-639-1. The reservation's language; falls back to `fallbackLanguage`. */
  language: z.string().regex(/^[a-z]{2}$/),
  /** Optional narrowing; null = any case type. */
  caseType: Slug.nullable().default(null),
  body: z.string().min(1).max(600),
});
export type FirstReplyTemplate = z.infer<typeof FirstReplyTemplate>;

export const FirstReplyTemplates = z
  .object({
    version: Version,
    fallbackLanguage: z.string().regex(/^[a-z]{2}$/),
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

/** Pure lookup: case-type + language → generic + language → generic + fallback language. */
export function pickFirstReplyTemplate(
  file: FirstReplyTemplates,
  want: { kind: FirstReplyTemplateKind; language: string | null; caseType: string | null },
): FirstReplyTemplate {
  const ofKind = file.templates.filter((t) => t.kind === want.kind);
  const pick = (language: string, caseType: string | null) =>
    ofKind.find((t) => t.language === language && t.caseType === caseType);
  const found =
    (want.language && want.caseType ? pick(want.language, want.caseType) : undefined) ??
    (want.language ? pick(want.language, null) : undefined) ??
    pick(file.fallbackLanguage, null);
  if (!found) throw new Error(`no first-reply template for kind ${want.kind}`);
  return found;
}

// ---------- compensation_policy.yaml (labelled demo policy) ----------

export const ApproverLevel = z.enum(['auto', 'auditor', 'guest_experience', 'senior_finance']);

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
  tiers: z.array(z.object({ level: ApproverLevel, maxAmountMinor: z.number().int().nonnegative() })).min(1),
  /** Factors that must NOT change the amount (e.g. review threats). */
  ignoredFactors: z.array(z.string()),
  /** Refunds always need human approval in the demo. */
  refundsRequireApproval: z.literal(true),
  rules: z.array(CompensationRule).min(1),
});
export type CompensationPolicy = z.infer<typeof CompensationPolicy>;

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

// ---------- evals/ ----------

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
});
export type EvalResult = z.infer<typeof EvalResult>;
