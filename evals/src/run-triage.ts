import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import {
  CaseCatalog,
  EvalResult,
  EvalScenario,
  FIRST_REPLY_DEADLINE_MS,
  HANDLING_DEADLINE_MS,
  Playbook,
  ResolutionMode,
  TRIAGE_DECISION_BUDGET_MS,
  TriageRules,
  decideTriage,
  type HandlingClass,
  type TriageInput,
} from '@arbio/contracts';
import { KNOWLEDGE_DIR, PLAYBOOKS_DIR, SCENARIOS_DIR, SITUATIONS_DIR } from './paths.js';
import { computePlaybookCriticalPathMs } from './validate-knowledge.js';

const SituationV1Triage = z.object({
  meta: z.object({ situation: z.string() }),
  triage: z.object({
    decision: ResolutionMode,
    rule_id: z.string(),
  }),
});

export interface OfflineTriageRow {
  scenarioId: string;
  expectedDecision: ResolutionMode;
  actualDecision: ResolutionMode | null;
  expectedCaseType: string | null;
  actualCaseType: string | null;
  expectedHandlingClass: HandlingClass | null;
  actualHandlingClass: HandlingClass | null;
  handlingClassMatch: boolean;
  firstReplyBudgetMs: number;
  handledBudgetMs: number;
  playbookCriticalPathMs: number | null;
  matchedRuleId: string | null;
  confidence: number | null;
  latencyMs: number;
  decisionMatch: boolean;
  caseTypeMatch: boolean;
  v1SituationDecision: ResolutionMode | null;
  v1SituationMatch: boolean;
  evalResult: EvalResult;
}

export interface OfflineTriageReport {
  ok: boolean;
  matchedCount: number;
  totalCount: number;
  rows: OfflineTriageRow[];
}

export interface RunOfflineTriageOptions {
  triagePath?: string;
  casesPath?: string;
  playbooksDir?: string;
  scenariosDir?: string;
  situationsDir?: string;
}

const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

export function loadTriageRules(triagePath: string = path.join(KNOWLEDGE_DIR, 'triage.yaml')): TriageRules {
  const raw = fs.readFileSync(triagePath, 'utf8');
  return TriageRules.parse(parseYaml(raw));
}

export function loadCaseCatalog(casesPath: string = path.join(KNOWLEDGE_DIR, 'cases.yaml')): CaseCatalog {
  const raw = fs.readFileSync(casesPath, 'utf8');
  return CaseCatalog.parse(parseYaml(raw));
}

export function loadPlaybooksMap(playbooksDir: string = PLAYBOOKS_DIR): Map<string, Playbook> {
  const map = new Map<string, Playbook>();
  if (!fs.existsSync(playbooksDir)) return map;
  const files = fs
    .readdirSync(playbooksDir)
    .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
    .sort();
  for (const file of files) {
    const pb = Playbook.parse(parseYaml(fs.readFileSync(path.join(playbooksDir, file), 'utf8')));
    map.set(pb.id, pb);
  }
  return map;
}

export function loadEvalScenarios(scenariosDir: string = SCENARIOS_DIR): EvalScenario[] {
  const files = fs
    .readdirSync(scenariosDir)
    .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
    .sort();
  return files.map((file) => {
    const raw = fs.readFileSync(path.join(scenariosDir, file), 'utf8');
    return EvalScenario.parse(parseYaml(raw));
  });
}

function loadV1SituationDecisions(situationsDir: string): Map<string, ResolutionMode> {
  const map = new Map<string, ResolutionMode>();
  if (!fs.existsSync(situationsDir)) return map;
  const files = fs
    .readdirSync(situationsDir)
    .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
    .sort();
  for (const file of files) {
    const raw = fs.readFileSync(path.join(situationsDir, file), 'utf8');
    const parsed = SituationV1Triage.safeParse(parseYaml(raw));
    if (parsed.success) {
      map.set(parsed.data.meta.situation, parsed.data.triage.decision);
    }
  }
  return map;
}

/**
 * Builds deterministic TriageInput from a contract EvalScenario.
 * Snapshot baseline is Saturday 28.11.2026 10:00 Europe/Berlin unless the first timeline event specifies HH:MM.
 */
export function scenarioToTriageInput(scenario: EvalScenario): TriageInput {
  const firstAt = scenario.timeline[0]?.at ?? '10:00';
  const hhmm = HHMM_REGEX.test(firstAt) ? firstAt : '10:00';
  const textParts: string[] = [];
  if (scenario.intake?.freeText) textParts.push(scenario.intake.freeText);
  if (scenario.firstMessage) textParts.push(scenario.firstMessage);
  if (scenario.signal?.text) textParts.push(scenario.signal.text);

  return {
    category: scenario.intake?.category ?? null,
    subcategory: scenario.intake?.subcategory ?? null,
    answers: scenario.intake?.answers ?? [],
    text: textParts.join('\n'),
    reportedUrgency: 'normal',
    local: { day: 'sat', hhmm },
    source: scenario.intake ? 'guest_form' : (scenario.signal?.source ?? 'guest_message'),
  };
}

export function runOfflineTriage(options: RunOfflineTriageOptions = {}): OfflineTriageReport {
  const triageRules = loadTriageRules(options.triagePath);
  const caseCatalog = loadCaseCatalog(options.casesPath);
  const playbooks = loadPlaybooksMap(options.playbooksDir);
  const scenarios = loadEvalScenarios(options.scenariosDir);
  const v1Decisions = loadV1SituationDecisions(options.situationsDir ?? SITUATIONS_DIR);

  const casesById = new Map(caseCatalog.cases.map((c) => [c.id, c]));

  const rows: OfflineTriageRow[] = scenarios.map((scenario) => {
    const input = scenarioToTriageInput(scenario);
    const t0 = performance.now();
    const outcome = decideTriage(triageRules, input, null);
    const latencyMs = Math.max(0, Math.round(performance.now() - t0));

    const actualDecision = outcome?.decision ?? null;
    const actualCaseType = outcome?.caseType ?? null;
    const matchedRuleId = outcome?.matchedRuleIds[0] ?? null;
    const confidence = outcome?.confidence ?? null;

    const caseEntry = actualCaseType ? casesById.get(actualCaseType) ?? null : null;
    const playbook = caseEntry?.playbookId ? playbooks.get(caseEntry.playbookId) ?? null : null;
    const actualHandlingClass = caseEntry?.handlingClass ?? playbook?.handlingClass ?? null;
    const expectedHandlingClass = scenario.expected.handlingClass ?? null;
    const handlingClassMatch =
      expectedHandlingClass === null ? true : actualHandlingClass === expectedHandlingClass;

    const firstReplyBudgetMs = scenario.expected.firstReplyMaxMs ?? FIRST_REPLY_DEADLINE_MS;
    const handledBudgetMs = scenario.expected.handledMaxMs ?? HANDLING_DEADLINE_MS;
    const playbookCriticalPathMs = playbook ? computePlaybookCriticalPathMs(playbook) : null;

    const firstReplyWithinDeadline = latencyMs <= firstReplyBudgetMs && firstReplyBudgetMs <= FIRST_REPLY_DEADLINE_MS;
    const handledWithinDeadline =
      playbookCriticalPathMs !== null &&
      playbookCriticalPathMs <= handledBudgetMs &&
      handledBudgetMs <= HANDLING_DEADLINE_MS;

    const decisionMatch = actualDecision === scenario.expected.triage;
    const caseTypeMatch = actualCaseType === scenario.expected.caseType;
    const v1Decision = v1Decisions.get(scenario.situationRef) ?? null;
    const v1SituationMatch = v1Decision === null ? true : actualDecision === v1Decision;

    const notes: string[] = [];
    if (matchedRuleId) notes.push(`rule=${matchedRuleId} (conf=${confidence})`);
    else notes.push('inconclusive (model fallback)');
    if (actualHandlingClass) notes.push(`class=${actualHandlingClass}`);
    if (playbookCriticalPathMs !== null) notes.push(`pbCritical=${playbookCriticalPathMs}ms`);
    if (!decisionMatch) {
      notes.push(`expected decision=${scenario.expected.triage}, got=${actualDecision}`);
    }
    if (!caseTypeMatch) {
      notes.push(`expected caseType=${scenario.expected.caseType}, got=${actualCaseType}`);
    }
    if (!handlingClassMatch) {
      notes.push(`expected handlingClass=${expectedHandlingClass}, got=${actualHandlingClass}`);
    }
    if (!v1SituationMatch) {
      notes.push(`differs from situations/${scenario.situationRef}.yaml (${v1Decision})`);
    }

    const evalResult = EvalResult.parse({
      scenarioId: scenario.id,
      triageDecision: actualDecision,
      triageLatencyMs: latencyMs,
      triageWithinDeadline: latencyMs <= TRIAGE_DECISION_BUDGET_MS,
      decisionCorrect: decisionMatch && caseTypeMatch && v1SituationMatch && handlingClassMatch,
      notifiedCorrectly: true,
      honestStates: true,
      notes,
      firstReplyMs: latencyMs,
      firstReplyWithinDeadline,
      firstReplyByTemplate: false,
      handledMs: playbookCriticalPathMs,
      handledWithinDeadline,
      handlingClass: actualHandlingClass,
      handlingClassCorrect: handlingClassMatch,
    });

    return {
      scenarioId: scenario.id,
      expectedDecision: scenario.expected.triage,
      actualDecision,
      expectedCaseType: scenario.expected.caseType,
      actualCaseType,
      expectedHandlingClass,
      actualHandlingClass,
      handlingClassMatch,
      firstReplyBudgetMs,
      handledBudgetMs,
      playbookCriticalPathMs,
      matchedRuleId,
      confidence,
      latencyMs,
      decisionMatch,
      caseTypeMatch,
      v1SituationDecision: v1Decision,
      v1SituationMatch,
      evalResult,
    };
  });

  const matchedCount = rows.filter(
    (r) => r.decisionMatch && r.caseTypeMatch && r.v1SituationMatch && r.handlingClassMatch,
  ).length;
  return {
    ok: matchedCount === rows.length && rows.length > 0,
    matchedCount,
    totalCount: rows.length,
    rows,
  };
}

export function formatTriageMarkdownTable(rows: readonly OfflineTriageRow[]): string {
  const header = [
    '| Situation | Expected | Actual | Case Type | Class | PB Budget | Matched Rule | Status |',
    '|---|---|---|---|---|---:|---|---|',
  ];
  const body = rows.map((r) => {
    const ok = r.decisionMatch && r.caseTypeMatch && r.v1SituationMatch && r.handlingClassMatch;
    const status = ok ? 'PASS' : 'FAIL';
    const actual = r.actualDecision ?? 'null (model)';
    const caseType = r.actualCaseType ?? 'null';
    const hc = r.actualHandlingClass ?? '-';
    const pb = r.playbookCriticalPathMs !== null ? `${Math.round(r.playbookCriticalPathMs / 1000)}s` : '-';
    const rule = r.matchedRuleId ?? '-';
    return `| ${r.scenarioId} | ${r.expectedDecision} | ${actual} | ${caseType} | ${hc} | ${pb} | ${rule} | ${status} |`;
  });
  return [...header, ...body].join('\n');
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  const report = runOfflineTriage();
  console.log(formatTriageMarkdownTable(report.rows));
  console.log(`\nOffline triage: ${report.matchedCount}/${report.totalCount} matched.`);
  if (!report.ok) {
    process.exit(1);
  }
}
