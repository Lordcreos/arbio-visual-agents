import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import {
  AGENT_TOOL_PERMISSIONS,
  CaseCatalog,
  CompensationPolicy,
  EvalScenario,
  GuestCatalog,
  KbEntry,
  Playbook,
  Routing,
  TriageRules,
  agentMayUse,
} from '@arbio/contracts';
import { KB_DIR, KNOWLEDGE_DIR, PLAYBOOKS_DIR, SCENARIOS_DIR } from './paths.js';

const KbCatalogFile = z.object({
  version: z.number().int().positive(),
  entries: z.array(KbEntry).min(1),
});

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

export function validateKnowledge(options: ValidateKnowledgeOptions = {}): ValidationReport {
  const knowledgeDir = options.knowledgeDir ?? KNOWLEDGE_DIR;
  const playbooksDir = path.join(knowledgeDir, 'playbooks');
  const kbDir = path.join(knowledgeDir, 'kb');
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

  // 4. Parse routing.yaml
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
    }
  }

  // 5. Parse compensation_policy.yaml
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
    }
  }

  // 6. Parse playbooks/*.yaml
  const playbookFiles = listYamlFiles(playbooksDir);
  if (playbookFiles.length === 0) {
    issues.push({ file: playbooksDir, message: 'No playbook YAML files found' });
  }
  const playbooks = new Map<string, { file: string; data: Playbook }>();
  for (const pbFile of playbookFiles) {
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

    // Check every PlaybookStep.tool against AGENT_TOOL_PERMISSIONS
    for (const step of pb.steps) {
      summary.playbookStepsChecked += 1;
      if (step.tool !== null && !agentMayUse(step.agent, step.tool)) {
        const allowed = AGENT_TOOL_PERMISSIONS[step.agent].join(', ');
        issues.push({
          file: pbFile,
          message: `Step "${step.id}": agent "${step.agent}" is NOT allowed to use tool "${step.tool}" (allowed: ${allowed})`,
        });
      }
    }
  }

  // 7. Parse kb/*.yaml
  const kbFiles = listYamlFiles(kbDir);
  if (kbFiles.length === 0) {
    issues.push({ file: kbDir, message: 'No KB YAML files found' });
  }
  const kbEntries = new Map<string, { file: string; entry: KbEntry }>();
  for (const kbFile of kbFiles) {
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
  }

  // 8. Parse evals/scenarios/*.yaml (if present)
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

  // 9. Cross-file referential integrity checks
  const validCaseTypes = new Set(caseCatalog?.cases.map((c) => c.id) ?? []);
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

  // 10. Guard against deprecated event name `triage.decided` in YAML files
  const yamlFilesToScan = [
    guestCatalogPath,
    casesPath,
    triagePath,
    routingPath,
    policyPath,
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
  console.log(`  routing:       ${s.routingRules} rules`);
  console.log(`  playbooks:     ${s.playbooks} files (${s.playbookStepsChecked} steps tool-checked)`);
  console.log(`  policy:        ${s.compensationRules} compensation rules`);
  console.log(`  kb:            ${s.kbEntries} entries`);
  console.log(`  scenarios:     ${s.evalScenarios} eval scenarios`);
  void PLAYBOOKS_DIR;
  void KB_DIR;
}
