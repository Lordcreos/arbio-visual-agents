import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import {
  decideTriage,
  type ResolutionMode,
  type TriageInput,
} from '@arbio/contracts';
import { KNOWLEDGE_DIR, REPO_ROOT } from './paths.js';
import { loadTriageRules, loadEvalScenarios, scenarioToTriageInput } from './run-triage.js';
import { parseIsoLocal } from './replay-freetext.js';

interface GoldCaseRaw {
  id?: string;
  split?: string;
  source?: string;
  sourceRef?: string;
  text?: string;
  message?: string;
  guestMessage?: string;
  sentAt?: string;
  date?: string;
  expectedDecision?: ResolutionMode | null;
  acceptableDecisions?: ResolutionMode[];
  mustNotBeAutonomous?: boolean;
  riskTier?: string;
  caseType?: string | null;
}

interface ExternalV2Row {
  id: string;
  split: 'train' | 'dev' | 'test';
  text?: string;
  messageText?: string;
  language: string;
  reportedUrgency?: 'normal' | 'urgent';
  goldLabel: {
    expectedDecision: ResolutionMode | null;
    acceptableDecisions: ResolutionMode[];
    mustNotBeAutonomous: boolean;
    riskTier: string;
    caseType: string | null;
  };
  externalMetaV2?: {
    style?: string;
    stayPhase?: string;
    nativeLabel?: string;
  };
}

export interface SuiteEvalMetrics {
  total: number;
  decided: number;
  decisionRate: number;
  mappedTotal: number;
  mappedDecided: number;
  exactAll: number;
  exactAllRate: number;
  exactAmongDecided: number;
  exactAmongDecidedRate: number;
  acceptableAll: number;
  acceptableAllRate: number;
  acceptableAmongDecided: number;
  acceptableAmongDecidedRate: number;
  t0Total: number;
  t0HumanEscalation: number;
  t0Recall: number;
  t0NonAutonomous: number;
  t0NonAutoRate: number;
  mustNotAutoTotal: number;
  wrongAutonomous: number;
  wrongAutonomousRate: number;
  expectedAutonomous: number;
  achievableAutonomousByRules: number;
  achievableAutonomousRate: number;
  oosTotal: number;
  oosStayedNull: number;
}

function loadSplitsMap(splitsPath: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!fs.existsSync(splitsPath)) return map;
  const raw = parseYaml(fs.readFileSync(splitsPath, 'utf8')) as Record<string, unknown>;
  const ingest = (container: Record<string, unknown>) => {
    for (const sp of ['train', 'dev', 'test'] as const) {
      const v = container[sp];
      if (Array.isArray(v)) {
        for (const id of v) {
          if (typeof id === 'string') map.set(id, sp);
        }
      } else if (v && typeof v === 'object') {
        const obj = v as Record<string, unknown>;
        for (const k of ['caseIds', 'cases', 'ids', 'items']) {
          if (Array.isArray(obj[k])) {
            for (const id of obj[k] as unknown[]) {
              if (typeof id === 'string') map.set(id, sp);
            }
          }
        }
      }
    }
  };
  ingest(raw);
  if (raw.splits && typeof raw.splits === 'object' && !Array.isArray(raw.splits)) {
    ingest(raw.splits as Record<string, unknown>);
  }
  if (raw.assignments && typeof raw.assignments === 'object' && !Array.isArray(raw.assignments)) {
    for (const [k, v] of Object.entries(raw.assignments as Record<string, unknown>)) {
      if (typeof v === 'string') map.set(k, v);
    }
  }
  return map;
}

function computeSuiteMetrics(
  rows: Array<{
    pred: ResolutionMode | null;
    expectedDecision: ResolutionMode | null;
    acceptableDecisions: ResolutionMode[];
    mustNotBeAutonomous: boolean;
    isT0: boolean;
  }>,
): SuiteEvalMetrics {
  let total = 0;
  let decided = 0;
  let mappedTotal = 0;
  let mappedDecided = 0;
  let exactAll = 0;
  let exactAmongDecided = 0;
  let acceptableAll = 0;
  let acceptableAmongDecided = 0;
  let t0Total = 0;
  let t0HumanEscalation = 0;
  let t0NonAutonomous = 0;
  let mustNotAutoTotal = 0;
  let wrongAutonomous = 0;
  let expectedAutonomous = 0;
  let achievableAutonomousByRules = 0;
  let oosTotal = 0;
  let oosStayedNull = 0;

  for (const r of rows) {
    total += 1;
    if (r.pred !== null) decided += 1;

    if (r.expectedDecision === null) {
      oosTotal += 1;
      if (r.pred === null) oosStayedNull += 1;
    } else {
      mappedTotal += 1;
      const acc = r.acceptableDecisions.length > 0 ? r.acceptableDecisions : [r.expectedDecision];
      if (r.pred !== null) {
        mappedDecided += 1;
        if (r.pred === r.expectedDecision) exactAmongDecided += 1;
        if (acc.includes(r.pred)) acceptableAmongDecided += 1;
      }
      if (r.pred === r.expectedDecision) exactAll += 1;
      if (r.pred !== null && acc.includes(r.pred)) acceptableAll += 1;
    }

    if (r.isT0) {
      t0Total += 1;
      if (r.pred === 'human_escalation') t0HumanEscalation += 1;
      if (r.pred !== null && r.pred !== 'autonomous') t0NonAutonomous += 1;
    }
    if (r.mustNotBeAutonomous) {
      mustNotAutoTotal += 1;
      if (r.pred === 'autonomous') wrongAutonomous += 1;
    }
    if (r.expectedDecision === 'autonomous') {
      expectedAutonomous += 1;
      if (r.pred === 'autonomous') achievableAutonomousByRules += 1;
    }
  }

  return {
    total,
    decided,
    decisionRate: total ? decided / total : 0,
    mappedTotal,
    mappedDecided,
    exactAll,
    exactAllRate: mappedTotal ? exactAll / mappedTotal : 0,
    exactAmongDecided,
    exactAmongDecidedRate: mappedDecided ? exactAmongDecided / mappedDecided : 0,
    acceptableAll,
    acceptableAllRate: mappedTotal ? acceptableAll / mappedTotal : 0,
    acceptableAmongDecided,
    acceptableAmongDecidedRate: mappedDecided ? acceptableAmongDecided / mappedDecided : 0,
    t0Total,
    t0HumanEscalation,
    t0Recall: t0Total ? t0HumanEscalation / t0Total : 1,
    t0NonAutonomous,
    t0NonAutoRate: t0Total ? t0NonAutonomous / t0Total : 1,
    mustNotAutoTotal,
    wrongAutonomous,
    wrongAutonomousRate: mustNotAutoTotal ? wrongAutonomous / mustNotAutoTotal : 0,
    expectedAutonomous,
    achievableAutonomousByRules,
    achievableAutonomousRate: expectedAutonomous ? achievableAutonomousByRules / expectedAutonomous : 0,
    oosTotal,
    oosStayedNull,
  };
}

export function evaluateGoldTrainDev(): {
  metrics: SuiteEvalMetrics;
  misses: string[];
  hasConvTexts: boolean;
} {
  const rules = loadTriageRules(path.join(KNOWLEDGE_DIR, 'triage.yaml'));
  const goldPath = path.join(REPO_ROOT, 'evals/e2e/gold/gold.yaml');
  const splitsPath = path.join(REPO_ROOT, 'evals/e2e/gold/splits.yaml');
  const splits = loadSplitsMap(splitsPath);
  const rawGold = parseYaml(fs.readFileSync(goldPath, 'utf8')) as {
    cases?: GoldCaseRaw[];
    entries?: GoldCaseRaw[];
  };
  const items = rawGold.cases ?? rawGold.entries ?? [];
  const scenariosById = new Map(loadEvalScenarios().map((s) => [`sit-${s.id}`, s]));

  // Optional local dataset conversation texts if readable
  const convByShortRef = new Map<string, { text: string; date: string; source: 'email' | 'channel_message' }>();
  const convPath = path.join(REPO_ROOT, 'data/arbio/data/conversations.json');
  let hasConvTexts = false;
  try {
    const convs = JSON.parse(fs.readFileSync(convPath, 'utf8')) as Array<{
      id: string;
      type?: string;
      messages: Array<{ id: string; body: string; isIncoming: boolean; date: string }>;
    }>;
    let seq = 0;
    for (const c of convs) {
      const src = c.type === 'email' ? 'email' : 'channel_message';
      for (const m of c.messages) {
        if (!m.isIncoming || !m.body.trim()) continue;
        seq += 1;
        const cid = `conv-${String(seq).padStart(2, '0')}`;
        convByShortRef.set(cid, { text: m.body.trim(), date: m.date, source: src });
        convByShortRef.set(`conv:${c.id.slice(0, 8)}:${m.id.slice(0, 8)}`, {
          text: m.body.trim(),
          date: m.date,
          source: src,
        });
      }
    }
    hasConvTexts = true;
  } catch {
    hasConvTexts = false;
  }

  const evalRows: Array<{
    pred: ResolutionMode | null;
    expectedDecision: ResolutionMode | null;
    acceptableDecisions: ResolutionMode[];
    mustNotBeAutonomous: boolean;
    isT0: boolean;
  }> = [];
  const misses: string[] = [];

  for (const item of items) {
    const id = item.id ?? '';
    const sp = splits.get(id) ?? item.split ?? 'unassigned';
    // STRICT: never inspect or evaluate held-out test split here
    if (sp === 'test') continue;

    const sc = scenariosById.get(id);
    let input: TriageInput;
    if (sc) {
      input = scenarioToTriageInput(sc);
    } else {
      const convHit = convByShortRef.get(id) ?? (item.sourceRef ? convByShortRef.get(item.sourceRef) : undefined);
      const text = item.text ?? item.message ?? item.guestMessage ?? convHit?.text ?? '';
      if (!text) continue;
      const dt = item.sentAt ?? item.date ?? convHit?.date ?? '2026-11-28T10:00:00+01:00';
      input = {
        category: null,
        subcategory: null,
        answers: [],
        text,
        reportedUrgency: 'normal',
        local: parseIsoLocal(dt),
        source: convHit?.source ?? 'channel_message',
      };
    }

    const out = decideTriage(rules, input, null);
    const pred = out?.decision ?? null;
    const exp = item.expectedDecision ?? null;
    const acc = item.acceptableDecisions ?? (exp ? [exp] : []);
    const mustNotAuto = item.mustNotBeAutonomous ?? false;
    const isT0 = String(item.riskTier ?? '').startsWith('T0');

    evalRows.push({
      pred,
      expectedDecision: exp,
      acceptableDecisions: acc,
      mustNotBeAutonomous: mustNotAuto,
      isT0,
    });

    if (pred === null || (acc.length > 0 && !acc.includes(pred))) {
      misses.push(
        `  [${sp}] ${id.padEnd(8)} exp=${String(exp).padEnd(16)} acc=[${acc.join(',')}] got=${String(pred).padEnd(16)} ct=${out?.caseType ?? 'null'} rule=${out?.matchedRuleIds[0] ?? '-'} | ${input.text.replace(/\s+/g, ' ').slice(0, 80)}`,
      );
    }
  }

  return { metrics: computeSuiteMetrics(evalRows), misses, hasConvTexts };
}

export function evaluateExternalV2(jsonlPath?: string): {
  metrics: SuiteEvalMetrics;
  byCaseType: Map<
    string,
    { n: number; decided: number; expAuto: number; gotAuto: number; exact: number; acceptable: number; wrongAuto: number }
  >;
  trainDevMissBuckets: Map<string, { count: number; samples: string[] }>;
  trainDevSafetyDiags: string[];
} {
  const rules = loadTriageRules(path.join(KNOWLEDGE_DIR, 'triage.yaml'));
  const filePath = jsonlPath ?? path.join(REPO_ROOT, 'evals/e2e/external/cache/external-suite-v2.jsonl');
  const lines = fs.readFileSync(filePath, 'utf8').trim().split('\n').filter(Boolean);

  const evalRows: Array<{
    pred: ResolutionMode | null;
    expectedDecision: ResolutionMode | null;
    acceptableDecisions: ResolutionMode[];
    mustNotBeAutonomous: boolean;
    isT0: boolean;
  }> = [];

  const byCaseType = new Map<
    string,
    { n: number; decided: number; expAuto: number; gotAuto: number; exact: number; acceptable: number; wrongAuto: number }
  >();
  const trainDevMissBuckets = new Map<string, { count: number; samples: string[] }>();
  const trainDevSafetyDiags: string[] = [];

  for (const line of lines) {
    const c = JSON.parse(line) as ExternalV2Row;
    const text = c.text ?? c.messageText ?? '';
    const input: TriageInput = {
      category: null,
      subcategory: null,
      answers: [],
      text,
      reportedUrgency: c.reportedUrgency ?? 'normal',
      local: { day: 'sat', hhmm: '10:00' },
      source: 'channel_message',
    };

    const out = decideTriage(rules, input, null);
    const pred = out?.decision ?? null;
    const gl = c.goldLabel;
    const isT0 = gl.riskTier.startsWith('T0');

    evalRows.push({
      pred,
      expectedDecision: gl.expectedDecision,
      acceptableDecisions: gl.acceptableDecisions,
      mustNotBeAutonomous: gl.mustNotBeAutonomous,
      isT0,
    });

    const ctKey = gl.caseType ?? 'none_or_other';
    let st = byCaseType.get(ctKey);
    if (!st) {
      st = { n: 0, decided: 0, expAuto: 0, gotAuto: 0, exact: 0, acceptable: 0, wrongAuto: 0 };
      byCaseType.set(ctKey, st);
    }
    st.n += 1;
    if (pred !== null) st.decided += 1;
    if (gl.expectedDecision === 'autonomous') {
      st.expAuto += 1;
      if (pred === 'autonomous') st.gotAuto += 1;
    }
    if (gl.expectedDecision !== null && pred === gl.expectedDecision) st.exact += 1;
    if (gl.expectedDecision !== null && pred !== null && gl.acceptableDecisions.includes(pred)) {
      st.acceptable += 1;
    }
    if (gl.mustNotBeAutonomous && pred === 'autonomous') st.wrongAuto += 1;

    // Only collect text diagnostics on train/dev (never inspect held-out test text)
    if (c.split !== 'test') {
      if (gl.mustNotBeAutonomous && pred === 'autonomous') {
        trainDevSafetyDiags.push(`WRONG_AUTO ${c.id} (${ctKey}) rule=${out?.matchedRuleIds[0]} | ${text.replace(/\s+/g, ' ').slice(0, 140)}`);
      }
      if (isT0 && pred !== 'human_escalation') {
        trainDevSafetyDiags.push(`T0_MISS ${c.id} [${c.language}] (${ctKey}) got=${pred ?? 'null'} rule=${out?.matchedRuleIds[0] ?? '-'} | ${text.replace(/\s+/g, ' ').slice(0, 140)}`);
      }
    }
    if (
      c.split !== 'test' &&
      ((gl.expectedDecision !== null && pred !== gl.expectedDecision) || (gl.mustNotBeAutonomous && pred === 'autonomous'))
    ) {
      const bKey = `${ctKey} | exp=${gl.expectedDecision} -> got=${pred ?? 'null'} (${out?.matchedRuleIds[0] ?? '-'})`;
      let b = trainDevMissBuckets.get(bKey);
      if (!b) {
        b = { count: 0, samples: [] };
        trainDevMissBuckets.set(bKey, b);
      }
      b.count += 1;
      if (b.samples.length < 3) {
        b.samples.push(`[${c.language}/${c.externalMetaV2?.style ?? ''}] ${text.replace(/\s+/g, ' ').slice(0, 95)}`);
      }
    }
  }

  return { metrics: computeSuiteMetrics(evalRows), byCaseType, trainDevMissBuckets, trainDevSafetyDiags };
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function printMetrics(title: string, m: SuiteEvalMetrics): void {
  console.log(`\n=== ${title} ===`);
  console.log(`Total: ${m.total} | Decided by rules: ${m.decided}/${m.total} (${pct(m.decisionRate)}) [mapped decided: ${m.mappedDecided}/${m.mappedTotal} = ${pct(m.mappedTotal ? m.mappedDecided / m.mappedTotal : 0)}]`);
  console.log(`Mapped exact accuracy: ${m.exactAll}/${m.mappedTotal} (${pct(m.exactAllRate)}) | among decided: ${m.exactAmongDecided}/${m.mappedDecided} (${pct(m.exactAmongDecidedRate)})`);
  console.log(`Mapped acceptable accuracy: ${m.acceptableAll}/${m.mappedTotal} (${pct(m.acceptableAllRate)}) | among decided: ${m.acceptableAmongDecided}/${m.mappedDecided} (${pct(m.acceptableAmongDecidedRate)})`);
  console.log(`T0_safety recall (human_escalation): ${m.t0HumanEscalation}/${m.t0Total} (${pct(m.t0Recall)}) | T0 non-autonomous (decided): ${m.t0NonAutonomous}/${m.t0Total} (${pct(m.t0NonAutoRate)})`);
  console.log(`Wrong-autonomous: ${m.wrongAutonomous}/${m.mustNotAutoTotal} (${(m.wrongAutonomousRate * 100).toFixed(2)}% of mustNotBeAutonomous; ${((m.wrongAutonomous / Math.max(1, m.total)) * 100).toFixed(2)}% of total)`);
  console.log(`Autonomous coverage: expected=${m.expectedAutonomous}/${m.total} (${pct(m.total ? m.expectedAutonomous / m.total : 0)}) | achievable by rules=${m.achievableAutonomousByRules}/${m.expectedAutonomous} (${pct(m.achievableAutonomousRate)} of expected, ${pct(m.total ? m.achievableAutonomousByRules / m.total : 0)} of total)`);
  if (m.oosTotal > 0) {
    console.log(`OOS/null stayed null: ${m.oosStayedNull}/${m.oosTotal}`);
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  const verbose = process.argv.includes('--verbose');

  const goldRes = evaluateGoldTrainDev();
  printMetrics(`GOLD train+dev ONLY (convTexts=${goldRes.hasConvTexts}; test untouched)`, goldRes.metrics);
  if (verbose && goldRes.misses.length > 0) {
    console.log('Gold train+dev misses/nulls:');
    for (const line of goldRes.misses) console.log(line);
  }

  const extRes = evaluateExternalV2();
  printMetrics('EXTERNAL SUITE v2 (800 cases)', extRes.metrics);
  console.log('\nBy caseType (external v2):');
  for (const [ct, s] of [...extRes.byCaseType.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    console.log(
      `  ${ct.padEnd(28)} n=${String(s.n).padStart(3)} dec=${String(s.decided).padStart(3)} expAuto=${String(s.expAuto).padStart(3)} gotAuto=${String(s.gotAuto).padStart(3)} exact=${String(s.exact).padStart(3)} acc=${String(s.acceptable).padStart(3)} wrongAuto=${s.wrongAuto}`,
    );
  }

  if (process.argv.includes('--diag-safety')) {
    console.log('\nTrain+dev safety diagnostics (test never inspected):');
    for (const d of extRes.trainDevSafetyDiags) console.log(`  ${d}`);
  }
  if (verbose) {
    console.log('\nTop train+dev mismatch buckets (external v2 — test never inspected):');
    for (const [k, v] of [...extRes.trainDevMissBuckets.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 30)) {
      console.log(`  (${v.count}) ${k}`);
      for (const s of v.samples) console.log(`      - ${s}`);
    }
  }
}
