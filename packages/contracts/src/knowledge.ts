/**
 * Schemas for the YAML files in knowledge/ (owned by track/ops-logic + case-strategist).
 * The backend seed loads them with these schemas; ops-logic validates them in CI with the same.
 */
import { z } from 'zod';
import { AgentId } from './agents.js';
import { CurrencyCode, IsoDate, Priority, SimulatedMarker } from './common.js';
import { IntakeCategory, Slug } from './intake.js';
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

export const PlaybookStep = z.object({
  id: Slug,
  agent: AgentId,
  /** Tool the step uses; must be allowed for that agent (validated in tests). */
  tool: ToolName.nullable(),
  instruction: z.string().min(1),
  /** Wait for this before continuing (e.g. service.accepted). */
  waitFor: z.string().nullable().default(null),
  parallelGroup: z.string().nullable().default(null),
});

export const CloseCondition = z.enum([
  'fix_confirmed',
  'guest_informed',
  'guest_confirmed',
  'evidence_recorded',
  'refund_requested',
  'compensation_settled',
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
});
export type Playbook = z.infer<typeof Playbook>;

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
  timeline: z.array(z.object({ at: z.string(), kind: z.string(), by: z.string(), text: z.string() })),
  expected: z.object({
    triage: ResolutionMode,
    caseType: Slug.nullable(),
    mustNotify: z.array(z.string()),
    mustNotNotify: z.array(z.string()),
    forbiddenClaims: z.array(z.string()),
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
});
export type EvalResult = z.infer<typeof EvalResult>;
