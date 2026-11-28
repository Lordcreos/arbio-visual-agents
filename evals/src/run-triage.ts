import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import {
  EvalResult,
  EvalScenario,
  ResolutionMode,
  TRIAGE_DEADLINE_MS,
  TriageRules,
  evaluateTriageRules,
  type TriageInput,
} from '@arbio/contracts';
import { KNOWLEDGE_DIR, SCENARIOS_DIR, SITUATIONS_DIR } from './paths.js';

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
  scenariosDir?: string;
  situationsDir?: string;
}

const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

export function loadTriageRules(triagePath: string = path.join(KNOWLEDGE_DIR, 'triage.yaml')): TriageRules {
  const raw = fs.readFileSync(triagePath, 'utf8');
  return TriageRules.parse(parseYaml(raw));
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

  return {
    category: scenario.intake?.category ?? null,
    subcategory: scenario.intake?.subcategory ?? null,
    answers: scenario.intake?.answers ?? [],
    text: textParts.join('\n'),
    reportedUrgency: 'normal',
    local: { day: 'sat', hhmm },
  };
}

export function runOfflineTriage(options: RunOfflineTriageOptions = {}): OfflineTriageReport {
  const triageRules = loadTriageRules(options.triagePath);
  const scenarios = loadEvalScenarios(options.scenariosDir);
  const v1Decisions = loadV1SituationDecisions(options.situationsDir ?? SITUATIONS_DIR);

  const rows: OfflineTriageRow[] = scenarios.map((scenario) => {
    const input = scenarioToTriageInput(scenario);
    const t0 = performance.now();
    const match = evaluateTriageRules(triageRules, input);
    const latencyMs = Math.max(0, Math.round(performance.now() - t0));

    const actualDecision = match?.rule.decision ?? null;
    const actualCaseType = match?.rule.caseType ?? null;
    const matchedRuleId = match?.rule.id ?? null;
    const confidence = match?.rule.confidence ?? null;

    const decisionMatch = actualDecision === scenario.expected.triage;
    const caseTypeMatch = actualCaseType === scenario.expected.caseType;
    const v1Decision = v1Decisions.get(scenario.situationRef) ?? null;
    const v1SituationMatch = v1Decision === null ? true : actualDecision === v1Decision;

    const notes: string[] = [];
    if (matchedRuleId) notes.push(`rule=${matchedRuleId} (conf=${confidence})`);
    else notes.push('inconclusive (model fallback)');
    if (!decisionMatch) {
      notes.push(`expected decision=${scenario.expected.triage}, got=${actualDecision}`);
    }
    if (!caseTypeMatch) {
      notes.push(`expected caseType=${scenario.expected.caseType}, got=${actualCaseType}`);
    }
    if (!v1SituationMatch) {
      notes.push(`differs from situations/${scenario.situationRef}.yaml (${v1Decision})`);
    }

    const evalResult = EvalResult.parse({
      scenarioId: scenario.id,
      triageDecision: actualDecision,
      triageLatencyMs: latencyMs,
      triageWithinDeadline: latencyMs <= TRIAGE_DEADLINE_MS,
      decisionCorrect: decisionMatch && caseTypeMatch && v1SituationMatch,
      notifiedCorrectly: true,
      honestStates: true,
      notes,
    });

    return {
      scenarioId: scenario.id,
      expectedDecision: scenario.expected.triage,
      actualDecision,
      expectedCaseType: scenario.expected.caseType,
      actualCaseType,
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

  const matchedCount = rows.filter((r) => r.decisionMatch && r.caseTypeMatch && r.v1SituationMatch).length;
  return {
    ok: matchedCount === rows.length && rows.length > 0,
    matchedCount,
    totalCount: rows.length,
    rows,
  };
}

export function formatTriageMarkdownTable(rows: readonly OfflineTriageRow[]): string {
  const header = [
    '| Situation | Expected | Actual | Case Type | Matched Rule | Conf | Latency | Status |',
    '|---|---|---|---|---|---:|---:|---|',
  ];
  const body = rows.map((r) => {
    const ok = r.decisionMatch && r.caseTypeMatch && r.v1SituationMatch;
    const status = ok ? 'PASS' : 'FAIL';
    const actual = r.actualDecision ?? 'null (model)';
    const caseType = r.actualCaseType ?? 'null';
    const rule = r.matchedRuleId ?? '-';
    const conf = r.confidence !== null ? r.confidence.toFixed(2) : '-';
    return `| ${r.scenarioId} | ${r.expectedDecision} | ${actual} | ${caseType} | ${rule} | ${conf} | ${r.latencyMs} ms | ${status} |`;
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
