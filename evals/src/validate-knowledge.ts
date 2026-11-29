import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import {
  AGENT_IDS,
  AGENT_RUN_LIMITS,
  AGENT_TOOL_PERMISSIONS,
  AUTONOMOUS_HANDLING_CLASSES,
  CaseCatalog,
  CompensationPolicy,
  EvalScenario,
  FIRST_REPLY_DEADLINE_MS,
  FIRST_REPLY_TEMPLATE_KINDS,
  FirstReplyTemplates,
  GuestCatalog,
  HANDLING_DEADLINE_MS,
  KbEntry,
  Playbook,
  RESERVED_CASE_TYPES,
  Routing,
  TRIAGE_DECISION_BUDGET_MS,
  TriageRules,
  agentMayUse,
  type HandlingClass,
} from '@arbio/contracts';
import { KB_DIR, KNOWLEDGE_DIR, PLAYBOOKS_DIR, SCENARIOS_DIR } from './paths.js';

const KbCatalogFile = z.object({
  version: z.number().int().positive(),
  entries: z.array(KbEntry).min(1),
});

const EmergencyCountryEntry = z.object({
  general: z.string().min(1),
  fire: z.string().min(1).optional(),
  medical: z.string().min(1).optional(),
  police: z.string().min(1).optional(),
  gas: z.string().min(1).optional(),
});

const RoutingV21Extensions = z.object({
  defaultQueueRef: z.string().min(1),
  defaultTimezone: z.string().min(1),
  cityTimezones: z.record(z.string().min(1), z.string().min(1)),
  propertyTimezones: z.record(z.string().min(1), z.string().min(1)).optional(),
});

const CompensationPolicyV21Extensions = z.object({
  tiers: z
    .array(
      z.object({
        level: z.string().min(1),
        maxPercentOfAccommodation: z.number().gt(0).lte(100),
      }),
    )
    .min(1),
  rules: z
    .array(
      z.object({
        id: z.string().min(1),
        priority: z.number().int(),
        manualOnly: z.boolean(),
        when: z.record(z.string(), z.unknown()),
      }),
    )
    .min(1),
});

const FirstReplyTemplatesV21Extensions = z.object({
  emergencyNumbersByCountry: z.record(z.string().min(1), EmergencyCountryEntry),
});

export const REQUIRED_TEMPLATE_LANGUAGES = ['en', 'de', 'es', 'it'] as const;
export const REQUIRED_EMERGENCY_COUNTRIES = ['DEFAULT', 'DE', 'AT', 'ES', 'IT'] as const;
const ALLOWED_TEMPLATE_PLACEHOLDERS = new Set([
  'guestFirstName',
  'caseReference',
  'nextUpdateBy',
  'emergencyNumber',
  'guest_issue_summary',
  'guestIssueSummary',
  'ownerTeam',
]);
const GENERIC_HANDOFF_PLAYBOOK_ID = 'human_handoff_generic';
const HARDCODED_EMERGENCY_NUMBER_PATTERN = /\b(112|122|144|911|999)\b/;
const FORBIDDEN_TEMPLATE_PATTERNS = [
  /\btechnician\s+(is\s+on\s+the\s+way|will\s+arrive|confirmed)\b/i,
  /\brefund\s+(has\s+been\s+)?paid\b/i,
  /\bmoney\s+is\s+in\s+your\s+account\b/i,
  /\bpassed\s+this\s+on\s+to\s+my\s+colleagues\b/i,
] as const;

/**
 * I6 guard (ARCH_VALIDATION.md): playbooks and agent role docs must remain reusable across
 * organizations/properties and MUST NOT hardcode Arbio-specific incident names, staff, vendors,
 * properties, external IDs, or worked EUR incident figures.
 */
export const FORBIDDEN_TENANT_INCIDENT_PATTERNS: readonly { label: string; regex: RegExp }[] = [
  { label: 'external HV name', regex: /\bHV\s+(Brandl|Sommer|Pichler)\b/i },
  {
    label: 'Arbio staff/owner/guest name',
    regex:
      /\b(Sophie\s+Wendt|Katharina\s+Gruber|Marek\s+Nowak|Felix\s+Brandt|Jonas\s+Albrecht|Stefan\s+Huber|Priya\s+Menon|Nadia\s+Rossi|Frau\s+Weiß|Herr\s+Lechner|Robert\s+Kline|Olena\s+Shevchenko|Dario\s+Lukić)\b/i,
  },
  {
    label: 'Arbio vendor name',
    regex: /\b(Kowalczyk|ElektroBlitz|CleanCrew|Sauber\s*&\s*Co|Installateur\s+Wagner|Schädlingsfrei)\b/i,
  },
  {
    label: 'Arbio property/unit/local landmark',
    regex: /\b(Lindenhof|Kanalblick|Hofgarten|Stadtbahn|Waschsalon\s+Kanal|Kanalgasse|Hauptbahnhof|Trafik|KeyPoint|Neukölln|12047)\b/i,
  },
  {
    label: 'Arbio hardware/SSID',
    regex: /\b(FRITZ!Box|Vodafone\s+Station|KB12-5G|Kanalblick-12|Vaillant|Ei\s+Electronics|vendor_b)\b/i,
  },
  {
    label: 'Arbio dataset resource/KB ID',
    regex: /\b(rsv-|unt-|bld-|prp-|sml-|ame-|kne-|LIN-|KAN-|HOF-|STB-)[a-zA-Z0-9_-]+/,
  },
  {
    label: 'Arbio incident job/email/people ID',
    regex: /\b(31143390|31360996|31370298|31295767|31961140|9acba215|809c7b4d|521d6787|0c68605f|fea2743b|ee1603d1d91df0af67ac0065|0f4b0b0bd3d1d4ea1f71edbf|17f8847be6bf83c9f64c669a)\b/i,
  },
  {
    label: 'worked Arbio incident EUR figure',
    regex: /\b(448\s*EUR|44\.80|112\.00|121\.00|193\.60|484\s*EUR|47\.50|4,380|180\s*EUR|148\s*EUR|118\s*EUR)\b/i,
  },
];

/**
 * Security guard for knowledge/kb/*.yaml: raw Wi-Fi passwords, building door codes,
 * and backup key-box PINs MUST NEVER be committed in versioned KB files.
 */
export const FORBIDDEN_KB_SECRET_PATTERNS: readonly { label: string; regex: RegExp }[] = [
  {
    label: 'raw Wi-Fi password',
    regex:
      /\b(Kastanie-2203|Hofbalkon-8841|Gartenhof-5520|Dachboden-3376|Ufer-4410-Loft|Kanal-7419-Blick|Melange-3301|Sachertorte-7070|Dachterrasse-1212|westbahn14|Neukoelln2020)\b/i,
  },
  {
    label: 'raw door or key-box PIN',
    regex: /\b(1937|2580|4471#?|8124#?)\b/,
  },
];

export interface ValidationIssue {
  file: string;
  message: string;
}

export interface ValidationSummary {
  guestCategories: number;
  guestSubcategories: number;
  cases: number;
  triageRules: number;
  routingRules: number;
  playbooks: number;
  playbookStepsChecked: number;
  firstReplyTemplates: number;
  agentDocs: number;
  compensationRules: number;
  kbEntries: number;
  evalScenarios: number;
}

export interface ValidationReport {
  ok: boolean;
  issues: ValidationIssue[];
  summary: ValidationSummary;
}

export interface ValidateKnowledgeOptions {
  knowledgeDir?: string;
  scenariosDir?: string;
}

function readYamlFile(filePath: string, issues: ValidationIssue[]): unknown | null {
  if (!fs.existsSync(filePath)) {
    issues.push({ file: filePath, message: 'Required file does not exist' });
    return null;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return parseYaml(raw) as unknown;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    issues.push({ file: filePath, message: `YAML parse error: ${msg}` });
    return null;
  }
}

function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const loc = issue.path.length > 0 ? issue.path.join('.') : '<root>';
    return `${loc}: ${issue.message}`;
  });
}

function listYamlFiles(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return [];
  return fs
    .readdirSync(dirPath)
    .filter((entry) => entry.endsWith('.yaml') || entry.endsWith('.yml'))
    .sort()
    .map((entry) => path.join(dirPath, entry));
}

function collectDuplicateIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      duplicates.add(id);
    }
    seen.add(id);
  }
  return [...duplicates];
}

function isAutonomousHandlingClass(value: HandlingClass | undefined): boolean {
  if (!value) return false;
  return (AUTONOMOUS_HANDLING_CLASSES as readonly HandlingClass[]).includes(value);
}

function isValidIanaTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function checkNoTenantHardcodes(filePath: string, content: string, issues: ValidationIssue[]): void {
  for (const rule of FORBIDDEN_TENANT_INCIDENT_PATTERNS) {
    const match = content.match(rule.regex);
    if (match) {
      issues.push({
        file: filePath,
        message: `I6 tenant-specific hardcode (${rule.label}) found: "${match[0]}" — move building/incident facts to knowledge/kb/`,
      });
    }
  }
}

/**
 * Computes the worst-case in-clock wall time (deterministic + model steps, counting parallel
 * groups by their slowest per-agent branch, plus TRIAGE_DECISION_BUDGET_MS).
 */
export function computePlaybookCriticalPathMs(playbook: Playbook): number {
  let totalMs = TRIAGE_DECISION_BUDGET_MS;
  const parallelGroups = new Map<string, Map<string, number>>();
  const seenGroups = new Set<string>();

  for (const step of playbook.steps) {
    if (step.kind === 'external' || step.kind === 'human') continue;
    const budget = step.budgetMs ?? 0;
    if (step.parallelGroup === null) {
      totalMs += budget;
      continue;
    }
    let agentSums = parallelGroups.get(step.parallelGroup);
    if (!agentSums) {
      agentSums = new Map<string, number>();
      parallelGroups.set(step.parallelGroup, agentSums);
    }
    agentSums.set(step.agent, (agentSums.get(step.agent) ?? 0) + budget);
    seenGroups.add(step.parallelGroup);
  }

  for (const groupName of seenGroups) {
    const agentSums = parallelGroups.get(groupName);
    if (!agentSums) continue;
    let maxBranchMs = 0;
    for (const ms of agentSums.values()) {
      if (ms > maxBranchMs) maxBranchMs = ms;
    }
    totalMs += maxBranchMs;
  }

  return totalMs;
}

export function validateKnowledge(options: ValidateKnowledgeOptions = {}): ValidationReport {
  const knowledgeDir = options.knowledgeDir ?? KNOWLEDGE_DIR;
  const playbooksDir = path.join(knowledgeDir, 'playbooks');
  const kbDir = path.join(knowledgeDir, 'kb');
  const agentsDir = path.join(knowledgeDir, 'agents');
  const scenariosDir = options.scenariosDir ?? SCENARIOS_DIR;

  const issues: ValidationIssue[] = [];
  const summary: ValidationSummary = {
    guestCategories: 0,
    guestSubcategories: 0,
    cases: 0,
    triageRules: 0,
    routingRules: 0,
    playbooks: 0,
    playbookStepsChecked: 0,
    firstReplyTemplates: 0,
    agentDocs: 0,
    compensationRules: 0,
    kbEntries: 0,
    evalScenarios: 0,
  };

  // 1. Parse guest_catalog.yaml
  const guestCatalogPath = path.join(knowledgeDir, 'guest_catalog.yaml');
  const guestCatalogRaw = readYamlFile(guestCatalogPath, issues);
  let guestCatalog: GuestCatalog | null = null;
  if (guestCatalogRaw !== null) {
    const parsed = GuestCatalog.safeParse(guestCatalogRaw);
    if (!parsed.success) {
      for (const msg of formatZodIssues(parsed.error)) {
        issues.push({ file: guestCatalogPath, message: msg });
      }
    } else {
      guestCatalog = parsed.data;
      summary.guestCategories = guestCatalog.categories.length;
      summary.guestSubcategories = guestCatalog.categories.reduce(
        (acc, cat) => acc + cat.subcategories.length,
        0,
      );
    }
  }

  // 2. Parse cases.yaml
  const casesPath = path.join(knowledgeDir, 'cases.yaml');
  const casesRaw = readYamlFile(casesPath, issues);
  let caseCatalog: CaseCatalog | null = null;
  if (casesRaw !== null) {
    const parsed = CaseCatalog.safeParse(casesRaw);
    if (!parsed.success) {
      for (const msg of formatZodIssues(parsed.error)) {
        issues.push({ file: casesPath, message: msg });
      }
    } else {
      caseCatalog = parsed.data;
      summary.cases = caseCatalog.cases.length;
      for (const dup of collectDuplicateIds(caseCatalog.cases.map((c) => c.id))) {
        issues.push({ file: casesPath, message: `Duplicate caseType id: "${dup}"` });
      }

      // v2: Reserved minimal case types MUST be present and inScope
      const casesById = new Map(caseCatalog.cases.map((c) => [c.id, c]));
      for (const reservedId of RESERVED_CASE_TYPES.minimal) {
        const entry = casesById.get(reservedId);
        if (!entry) {
          issues.push({
            file: casesPath,
            message: `Missing reserved minimal caseType "${reservedId}" (RESERVED_CASE_TYPES.minimal)`,
          });
        } else if (!entry.inScope) {
          issues.push({
            file: casesPath,
            message: `Reserved minimal caseType "${reservedId}" must have inScope: true`,
          });
        }
      }

      // v2: Every case must declare handlingClass
      for (const entry of caseCatalog.cases) {
        if (!entry.handlingClass) {
          issues.push({
            file: casesPath,
            message: `Case "${entry.id}" is missing v2 handlingClass (A_closed | B_handled_fix_pending | C_needs_person)`,
          });
        }
      }
    }
  }

  // 3. Parse triage.yaml
  const triagePath = path.join(knowledgeDir, 'triage.yaml');
  const triageRaw = readYamlFile(triagePath, issues);
  let triageRules: TriageRules | null = null;
  if (triageRaw !== null) {
    const parsed = TriageRules.safeParse(triageRaw);
    if (!parsed.success) {
      for (const msg of formatZodIssues(parsed.error)) {
        issues.push({ file: triagePath, message: msg });
      }
    } else {
      triageRules = parsed.data;
      summary.triageRules = triageRules.rules.length;
      for (const dup of collectDuplicateIds(triageRules.rules.map((r) => r.id))) {
        issues.push({ file: triagePath, message: `Duplicate triage rule id: "${dup}"` });
      }
    }
  }

  // 4. Parse routing.yaml (+ v2.1 data-driven defaults & timezones)
  const routingPath = path.join(knowledgeDir, 'routing.yaml');
  const routingRaw = readYamlFile(routingPath, issues);
  let routing: Routing | null = null;
  if (routingRaw !== null) {
    const parsed = Routing.safeParse(routingRaw);
    if (!parsed.success) {
      for (const msg of formatZodIssues(parsed.error)) {
        issues.push({ file: routingPath, message: msg });
      }
    } else {
      routing = parsed.data;
      summary.routingRules = routing.rules.length;
      for (const dup of collectDuplicateIds(routing.rules.map((r) => r.id))) {
        issues.push({ file: routingPath, message: `Duplicate routing rule id: "${dup}"` });
      }

      const v21 = RoutingV21Extensions.safeParse(routingRaw);
      if (!v21.success) {
        for (const msg of formatZodIssues(v21.error)) {
          issues.push({ file: routingPath, message: `v2.1 routing extension: ${msg}` });
        }
      } else {
        if (!isValidIanaTimezone(v21.data.defaultTimezone)) {
          issues.push({
            file: routingPath,
            message: `Invalid defaultTimezone "${v21.data.defaultTimezone}"`,
          });
        }
        for (const [city, tz] of Object.entries(v21.data.cityTimezones)) {
          if (!isValidIanaTimezone(tz)) {
            issues.push({
              file: routingPath,
              message: `Invalid IANA timezone "${tz}" for city "${city}"`,
            });
          }
        }
        for (const [prop, tz] of Object.entries(v21.data.propertyTimezones ?? {})) {
          if (!isValidIanaTimezone(tz)) {
            issues.push({
              file: routingPath,
              message: `Invalid IANA timezone "${tz}" for property "${prop}"`,
            });
          }
        }
        for (const rule of routing.rules) {
          if (rule.when.city && !v21.data.cityTimezones[rule.when.city]) {
            issues.push({
              file: routingPath,
              message: `Routing rule "${rule.id}" references city "${rule.when.city}" missing from cityTimezones`,
            });
          }
        }
      }

      const hasOrgFallback = routing.rules.some(
        (r) =>
          !r.when.caseTypes &&
          !r.when.categories &&
          !r.when.city &&
          !r.when.localTime &&
          !r.when.language &&
          !r.when.sources,
      );
      if (!hasOrgFallback) {
        issues.push({
          file: routingPath,
          message: 'routing.yaml must include a generic city-agnostic fallback rule (when: {})',
        });
      }
    }
  }

  // 5. Parse compensation_policy.yaml (+ v2.1 maxPercentOfAccommodation & declarative selectors)
  const policyPath = path.join(knowledgeDir, 'compensation_policy.yaml');
  const policyRaw = readYamlFile(policyPath, issues);
  let policy: CompensationPolicy | null = null;
  if (policyRaw !== null) {
    const parsed = CompensationPolicy.safeParse(policyRaw);
    if (!parsed.success) {
      for (const msg of formatZodIssues(parsed.error)) {
        issues.push({ file: policyPath, message: msg });
      }
    } else {
      policy = parsed.data;
      summary.compensationRules = policy.rules.length;
      for (const dup of collectDuplicateIds(policy.rules.map((r) => r.id))) {
        issues.push({ file: policyPath, message: `Duplicate compensation rule id: "${dup}"` });
      }

      const v21 = CompensationPolicyV21Extensions.safeParse(policyRaw);
      if (!v21.success) {
        for (const msg of formatZodIssues(v21.error)) {
          issues.push({ file: policyPath, message: `v2.1 compensation_policy extension: ${msg}` });
        }
      } else {
        const hasManualFallback = v21.data.rules.some((r) => r.manualOnly);
        if (!hasManualFallback) {
          issues.push({
            file: policyPath,
            message: 'compensation_policy.yaml must include at least one manualOnly: true fallback rule',
          });
        }
      }
    }
  }

  // 6. Parse first_reply_templates.yaml (v2 AC31 + v2.1 emergencyNumbersByCountry)
  const templatesPath = path.join(knowledgeDir, 'first_reply_templates.yaml');
  const templatesRaw = readYamlFile(templatesPath, issues);
  let firstReplyTemplates: FirstReplyTemplates | null = null;
  if (templatesRaw !== null) {
    const parsed = FirstReplyTemplates.safeParse(templatesRaw);
    if (!parsed.success) {
      for (const msg of formatZodIssues(parsed.error)) {
        issues.push({ file: templatesPath, message: msg });
      }
    } else {
      firstReplyTemplates = parsed.data;
      summary.firstReplyTemplates = firstReplyTemplates.templates.length;
      for (const dup of collectDuplicateIds(firstReplyTemplates.templates.map((t) => t.id))) {
        issues.push({ file: templatesPath, message: `Duplicate template id: "${dup}"` });
      }

      const v21 = FirstReplyTemplatesV21Extensions.safeParse(templatesRaw);
      if (!v21.success) {
        for (const msg of formatZodIssues(v21.error)) {
          issues.push({ file: templatesPath, message: `v2.1 first_reply_templates extension: ${msg}` });
        }
      } else {
        for (const country of REQUIRED_EMERGENCY_COUNTRIES) {
          if (!v21.data.emergencyNumbersByCountry[country]) {
            issues.push({
              file: templatesPath,
              message: `Missing emergencyNumbersByCountry entry for required key "${country}"`,
            });
          }
        }
      }

      // Completeness check: every kind in every required guest language (en, de, es, it)
      for (const lang of REQUIRED_TEMPLATE_LANGUAGES) {
        for (const kind of FIRST_REPLY_TEMPLATE_KINDS) {
          const generic = firstReplyTemplates.templates.find(
            (t) => t.language === lang && t.kind === kind && t.caseType === null,
          );
          if (!generic) {
            issues.push({
              file: templatesPath,
              message: `Missing generic template for kind "${kind}" in required language "${lang}"`,
            });
          } else if (
            (kind === 'human_escalation' || kind === 'failsafe') &&
            !generic.body.includes('{emergencyNumber}')
          ) {
            issues.push({
              file: templatesPath,
              message: `Template "${generic.id}" must reference {emergencyNumber} from emergencyNumbersByCountry`,
            });
          }
        }
      }

      // Placeholder hygiene, no hardcoded country emergency numbers, and forbidden-claim guard
      for (const tpl of firstReplyTemplates.templates) {
        const placeholderMatches = tpl.body.matchAll(/\{\{([a-zA-Z0-9_]+)\}\}|\{([a-zA-Z0-9_]+)\}/g);
        for (const match of placeholderMatches) {
          const rawPlaceholder = match[0];
          const key = match[1] ?? match[2] ?? '';
          if (!ALLOWED_TEMPLATE_PLACEHOLDERS.has(key)) {
            issues.push({
              file: templatesPath,
              message: `Template "${tpl.id}" uses disallowed placeholder ${rawPlaceholder}`,
            });
          }
        }
        if (HARDCODED_EMERGENCY_NUMBER_PATTERN.test(tpl.body)) {
          issues.push({
            file: templatesPath,
            message: `Template "${tpl.id}" hardcodes a country emergency number in prose; use {emergencyNumber} instead`,
          });
        }
        for (const pattern of FORBIDDEN_TEMPLATE_PATTERNS) {
          if (pattern.test(tpl.body)) {
            issues.push({
              file: templatesPath,
              message: `Template "${tpl.id}" contains forbidden promise or brush-off matching ${pattern}`,
            });
          }
        }
      }
    }
  }

  // 7. Parse playbooks/*.yaml (permissions + v2 budgets & critical path + I6 generic guard)
  const playbookFiles = listYamlFiles(playbooksDir);
  if (playbookFiles.length === 0) {
    issues.push({ file: playbooksDir, message: 'No playbook YAML files found' });
  }
  const playbooks = new Map<string, { file: string; data: Playbook }>();
  for (const pbFile of playbookFiles) {
    const rawContent = fs.existsSync(pbFile) ? fs.readFileSync(pbFile, 'utf8') : '';
    checkNoTenantHardcodes(pbFile, rawContent, issues);

    const raw = readYamlFile(pbFile, issues);
    if (raw === null) continue;
    const parsed = Playbook.safeParse(raw);
    if (!parsed.success) {
      for (const msg of formatZodIssues(parsed.error)) {
        issues.push({ file: pbFile, message: msg });
      }
      continue;
    }
    const pb = parsed.data;
    const stem = path.basename(pbFile, path.extname(pbFile));
    if (pb.id !== stem) {
      issues.push({
        file: pbFile,
        message: `Playbook id "${pb.id}" does not match filename stem "${stem}"`,
      });
    }
    if (playbooks.has(pb.id)) {
      issues.push({ file: pbFile, message: `Duplicate playbook id "${pb.id}"` });
    }
    playbooks.set(pb.id, { file: pbFile, data: pb });
    summary.playbooks += 1;

    for (const dup of collectDuplicateIds(pb.steps.map((s) => s.id))) {
      issues.push({ file: pbFile, message: `Duplicate step id "${dup}" in playbook "${pb.id}"` });
    }

    if (!pb.handlingClass) {
      issues.push({
        file: pbFile,
        message: `Playbook "${pb.id}" is missing v2 handlingClass`,
      });
    }

    for (const step of pb.steps) {
      summary.playbookStepsChecked += 1;
      if (step.tool !== null && !agentMayUse(step.agent, step.tool)) {
        const allowed = AGENT_TOOL_PERMISSIONS[step.agent].join(', ');
        issues.push({
          file: pbFile,
          message: `Step "${step.id}": agent "${step.agent}" is NOT allowed to use tool "${step.tool}" (allowed: ${allowed})`,
        });
      }

      // v2 budget checks
      const limit = AGENT_RUN_LIMITS[step.agent];
      if (!step.kind) {
        issues.push({
          file: pbFile,
          message: `Step "${step.id}" in playbook "${pb.id}" is missing v2 kind`,
        });
      }
      if (!step.onTimeout) {
        issues.push({
          file: pbFile,
          message: `Step "${step.id}" in playbook "${pb.id}" is missing v2 onTimeout`,
        });
      }
      if (step.budgetMs === undefined) {
        issues.push({
          file: pbFile,
          message: `Step "${step.id}" in playbook "${pb.id}" is missing v2 budgetMs`,
        });
      } else {
        if (step.budgetMs > limit.branchTimeoutMs) {
          issues.push({
            file: pbFile,
            message: `Step "${step.id}" budgetMs (${step.budgetMs}) exceeds ${step.agent} branchTimeoutMs (${limit.branchTimeoutMs})`,
          });
        }
        if (step.kind === 'model' && step.budgetMs > limit.stepTimeoutMs) {
          issues.push({
            file: pbFile,
            message: `Model step "${step.id}" budgetMs (${step.budgetMs}) exceeds ${step.agent} stepTimeoutMs (${limit.stepTimeoutMs})`,
          });
        }
      }
    }

    // Autonomous playbooks must fit inside HANDLING_DEADLINE_MS (5 min)
    if (isAutonomousHandlingClass(pb.handlingClass)) {
      const criticalMs = computePlaybookCriticalPathMs(pb);
      if (criticalMs > HANDLING_DEADLINE_MS) {
        issues.push({
          file: pbFile,
          message: `Autonomous playbook "${pb.id}" critical-path budget (${criticalMs} ms) exceeds HANDLING_DEADLINE_MS (${HANDLING_DEADLINE_MS} ms)`,
        });
      }
    }
  }

  // 8. Check agent role instruction files match AGENT_IDS registry (+ I6 generic guard)
  for (const agentId of AGENT_IDS) {
    const docPath = path.join(agentsDir, `${agentId}.md`);
    if (!fs.existsSync(docPath)) {
      issues.push({
        file: docPath,
        message: `Missing agent role instructions file for registered agent "${agentId}"`,
      });
    } else {
      summary.agentDocs += 1;
      const docContent = fs.readFileSync(docPath, 'utf8');
      checkNoTenantHardcodes(docPath, docContent, issues);
    }
  }

  // 9. Parse kb/*.yaml
  const kbFiles = listYamlFiles(kbDir);
  if (kbFiles.length === 0) {
    issues.push({ file: kbDir, message: 'No KB YAML files found' });
  }
  const kbEntries = new Map<string, { file: string; entry: KbEntry }>();
  for (const kbFile of kbFiles) {
    const kbRawText = fs.existsSync(kbFile) ? fs.readFileSync(kbFile, 'utf8') : '';
    for (const secretRule of FORBIDDEN_KB_SECRET_PATTERNS) {
      const secretMatch = kbRawText.match(secretRule.regex);
      if (secretMatch) {
        issues.push({
          file: kbFile,
          message: `Security guard: ${secretRule.label} found in versioned KB file ("${secretMatch[0]}") — keep codes/passwords server-only`,
        });
      }
    }
    const raw = readYamlFile(kbFile, issues);
    if (raw === null) continue;
    const parsed = KbCatalogFile.safeParse(raw);
    if (!parsed.success) {
      for (const msg of formatZodIssues(parsed.error)) {
        issues.push({ file: kbFile, message: msg });
      }
      continue;
    }
    for (const entry of parsed.data.entries) {
      if (kbEntries.has(entry.id)) {
        issues.push({ file: kbFile, message: `Duplicate KB entry id "${entry.id}"` });
      }
      kbEntries.set(entry.id, { file: kbFile, entry });
      summary.kbEntries += 1;
    }
  }

  for (const { file, entry } of kbEntries.values()) {
    for (const conflictId of entry.conflictsWith) {
      if (!kbEntries.has(conflictId)) {
        issues.push({
          file,
          message: `KB entry "${entry.id}" references unknown conflictsWith id "${conflictId}"`,
        });
      }
    }
    for (const supersededId of entry.supersedes ?? []) {
      if (!kbEntries.has(supersededId)) {
        issues.push({
          file,
          message: `KB entry "${entry.id}" references unknown supersedes id "${supersededId}"`,
        });
      }
    }
  }

  // 10. Parse evals/scenarios/*.yaml
  const scenarioFiles = listYamlFiles(scenariosDir);
  const scenarios: Array<{ file: string; data: EvalScenario }> = [];
  for (const scFile of scenarioFiles) {
    const raw = readYamlFile(scFile, issues);
    if (raw === null) continue;
    const parsed = EvalScenario.safeParse(raw);
    if (!parsed.success) {
      for (const msg of formatZodIssues(parsed.error)) {
        issues.push({ file: scFile, message: msg });
      }
      continue;
    }
    scenarios.push({ file: scFile, data: parsed.data });
    summary.evalScenarios += 1;
  }
  for (const dup of collectDuplicateIds(scenarios.map((s) => s.data.id))) {
    issues.push({ file: scenariosDir, message: `Duplicate EvalScenario id "${dup}"` });
  }

  // 11. Cross-file referential integrity checks
  const casesById = new Map(caseCatalog?.cases.map((c) => [c.id, c]) ?? []);
  const validCaseTypes = new Set(casesById.keys());
  const validPlaybookIds = new Set(playbooks.keys());
  const validQuestionIds = new Set<string>();
  const validSubcategoriesByCategory = new Map<string, Set<string>>();

  if (guestCatalog) {
    for (const cat of guestCatalog.categories) {
      const subSet = new Set<string>();
      validSubcategoriesByCategory.set(cat.id, subSet);
      for (const sub of cat.subcategories) {
        subSet.add(sub.id);
        for (const q of sub.questions) {
          validQuestionIds.add(q.id);
        }
        if (sub.caseType !== null && caseCatalog && !validCaseTypes.has(sub.caseType)) {
          issues.push({
            file: guestCatalogPath,
            message: `Subcategory "${cat.id}.${sub.id}" references unknown caseType "${sub.caseType}"`,
          });
        }
      }
    }
  }

  if (caseCatalog) {
    for (const entry of caseCatalog.cases) {
      if (entry.playbookId !== null && !validPlaybookIds.has(entry.playbookId)) {
        issues.push({
          file: casesPath,
          message: `Case "${entry.id}" references unknown playbookId "${entry.playbookId}"`,
        });
      }

      // v2: Every autonomous in-scope case MUST have its own non-generic playbook
      if (entry.inScope && entry.resolutionMode === 'autonomous') {
        if (entry.playbookId === null || entry.playbookId === GENERIC_HANDOFF_PLAYBOOK_ID) {
          issues.push({
            file: casesPath,
            message: `Autonomous case "${entry.id}" must have a dedicated non-generic playbook (got "${entry.playbookId ?? 'null'}")`,
          });
        } else {
          const pb = playbooks.get(entry.playbookId)?.data;
          if (pb && !pb.caseTypes.includes(entry.id)) {
            issues.push({
              file: casesPath,
              message: `Autonomous case "${entry.id}" points to playbook "${pb.id}" which does not list "${entry.id}" in caseTypes`,
            });
          }
          if (pb && !isAutonomousHandlingClass(pb.handlingClass)) {
            issues.push({
              file: casesPath,
              message: `Autonomous case "${entry.id}" points to playbook "${pb.id}" with non-autonomous handlingClass "${pb.handlingClass ?? 'undefined'}"`,
            });
          }
        }
      }

      if (guestCatalog) {
        const knownSubs = validSubcategoriesByCategory.get(entry.category);
        for (const sub of entry.subcategories) {
          if (!knownSubs?.has(sub)) {
            issues.push({
              file: casesPath,
              message: `Case "${entry.id}" references subcategory "${entry.category}.${sub}" not present in guest_catalog.yaml`,
            });
          }
        }
      }
    }
  }

  if (firstReplyTemplates && caseCatalog) {
    for (const tpl of firstReplyTemplates.templates) {
      if (tpl.caseType !== null && !validCaseTypes.has(tpl.caseType)) {
        issues.push({
          file: templatesPath,
          message: `Template "${tpl.id}" references unknown caseType "${tpl.caseType}"`,
        });
      }
    }
  }

  for (const { file, data: pb } of playbooks.values()) {
    for (const ct of pb.caseTypes) {
      if (caseCatalog && !validCaseTypes.has(ct)) {
        issues.push({
          file,
          message: `Playbook "${pb.id}" references unknown caseType "${ct}"`,
        });
      }
    }
  }

  if (triageRules) {
    for (const rule of triageRules.rules) {
      if (rule.caseType !== null && caseCatalog && !validCaseTypes.has(rule.caseType)) {
        issues.push({
          file: triagePath,
          message: `Triage rule "${rule.id}" references unknown caseType "${rule.caseType}"`,
        });
      }
      if (guestCatalog && rule.when.answers) {
        for (const ans of rule.when.answers) {
          if (!validQuestionIds.has(ans.question)) {
            issues.push({
              file: triagePath,
              message: `Triage rule "${rule.id}" references unknown questionId "${ans.question}"`,
            });
          }
        }
      }
    }
  }

  if (routing && caseCatalog) {
    for (const rule of routing.rules) {
      for (const ct of rule.when.caseTypes ?? []) {
        if (!validCaseTypes.has(ct)) {
          issues.push({
            file: routingPath,
            message: `Routing rule "${rule.id}" references unknown caseType "${ct}"`,
          });
        }
      }
    }
  }

  if (policy && caseCatalog) {
    for (const rule of policy.rules) {
      for (const ct of rule.caseTypes) {
        if (!validCaseTypes.has(ct)) {
          issues.push({
            file: policyPath,
            message: `Compensation rule "${rule.id}" references unknown caseType "${ct}"`,
          });
        }
      }
    }
  }

  for (const { file, data: scenario } of scenarios) {
    if (scenario.expected.caseType !== null && caseCatalog && !validCaseTypes.has(scenario.expected.caseType)) {
      issues.push({
        file,
        message: `Scenario "${scenario.id}" references unknown expected.caseType "${scenario.expected.caseType}"`,
      });
    }
    if (scenario.expected.caseType !== null) {
      const caseEntry = casesById.get(scenario.expected.caseType);
      if (caseEntry?.handlingClass && scenario.expected.handlingClass && caseEntry.handlingClass !== scenario.expected.handlingClass) {
        issues.push({
          file,
          message: `Scenario "${scenario.id}" expected.handlingClass (${scenario.expected.handlingClass}) disagrees with cases.yaml (${caseEntry.handlingClass})`,
        });
      }
    }
    if (scenario.expected.firstReplyMaxMs !== undefined && scenario.expected.firstReplyMaxMs > FIRST_REPLY_DEADLINE_MS) {
      issues.push({
        file,
        message: `Scenario "${scenario.id}" firstReplyMaxMs (${scenario.expected.firstReplyMaxMs}) exceeds FIRST_REPLY_DEADLINE_MS (${FIRST_REPLY_DEADLINE_MS})`,
      });
    }
    if (scenario.expected.handledMaxMs !== undefined && scenario.expected.handledMaxMs > HANDLING_DEADLINE_MS) {
      issues.push({
        file,
        message: `Scenario "${scenario.id}" handledMaxMs (${scenario.expected.handledMaxMs}) exceeds HANDLING_DEADLINE_MS (${HANDLING_DEADLINE_MS})`,
      });
    }
    if (guestCatalog && scenario.intake) {
      const subs = validSubcategoriesByCategory.get(scenario.intake.category);
      if (scenario.intake.subcategory !== null && !subs?.has(scenario.intake.subcategory)) {
        issues.push({
          file,
          message: `Scenario "${scenario.id}" intake uses unknown subcategory "${scenario.intake.category}.${scenario.intake.subcategory}"`,
        });
      }
      for (const ans of scenario.intake.answers) {
        if (!validQuestionIds.has(ans.questionId)) {
          issues.push({
            file,
            message: `Scenario "${scenario.id}" intake uses unknown questionId "${ans.questionId}"`,
          });
        }
      }
    }
  }

  // 12. Guard against deprecated event name `triage.decided` in YAML files
  const yamlFilesToScan = [
    guestCatalogPath,
    casesPath,
    triagePath,
    routingPath,
    policyPath,
    templatesPath,
    ...playbookFiles,
    ...kbFiles,
    ...scenarioFiles,
  ];
  for (const filePath of yamlFilesToScan) {
    if (!fs.existsSync(filePath)) continue;
    const content = fs.readFileSync(filePath, 'utf8');
    if (content.includes('triage.decided')) {
      issues.push({
        file: filePath,
        message: 'Deprecated event name "triage.decided" found; use "case.triaged" instead',
      });
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    summary,
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  const report = validateKnowledge({ knowledgeDir: KNOWLEDGE_DIR, scenariosDir: SCENARIOS_DIR });
  if (!report.ok) {
    console.error(`Knowledge validation FAILED (${report.issues.length} issue(s)):\n`);
    for (const issue of report.issues) {
      const rel = path.relative(process.cwd(), issue.file);
      console.error(`  - [${rel}] ${issue.message}`);
    }
    process.exit(1);
  }

  const s = report.summary;
  console.log('Knowledge validation PASSED');
  console.log(
    `  guest_catalog: ${s.guestCategories} categories / ${s.guestSubcategories} subcategories`,
  );
  console.log(`  cases:         ${s.cases} case types`);
  console.log(`  triage:        ${s.triageRules} rules`);
  console.log(`  routing:       ${s.routingRules} rules (v2.1 defaultQueueRef + timezones)`);
  console.log(
    `  playbooks:     ${s.playbooks} files (${s.playbookStepsChecked} steps tool/budget/I6-checked)`,
  );
  console.log(`  templates:     ${s.firstReplyTemplates} first-reply templates (country emergency data)`);
  console.log(`  agents:        ${s.agentDocs} role instruction files (I6-checked)`);
  console.log(`  policy:        ${s.compensationRules} compensation rules (v2.1 % caps + declarative selectors)`);
  console.log(`  kb:            ${s.kbEntries} entries`);
  console.log(`  scenarios:     ${s.evalScenarios} eval scenarios`);
  void PLAYBOOKS_DIR;
  void KB_DIR;
}
