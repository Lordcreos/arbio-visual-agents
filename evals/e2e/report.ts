import fs from 'node:fs';
import path from 'node:path';
import { E2E_OUT_DIR } from './env.js';
import type { LlmJudgeConfig, LoadedServiceRubric } from './rubric.js';
import { percentile } from './suites.js';
import type {
  CaseMetrics,
  CheckSuiteResult,
  ConcurrencySuiteResult,
  CorpusStats,
  E2eRunReport,
  E2eSuiteName,
  RequestRepro,
} from './types.js';

export function buildReport(input: {
  runId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  apiUrl: string;
  suite: E2eSuiteName;
  auditorEnrichmentAvailable: boolean;
  corpusStats: CorpusStats;
  rubric: LoadedServiceRubric;
  judgeConfig: LlmJudgeConfig;
  cases: CaseMetrics[];
  concurrency?: ConcurrencySuiteResult;
  concurrencyRuns?: ConcurrencySuiteResult[];
  checks: CheckSuiteResult[];
}): E2eRunReport {
  const allCases = input.cases;
  const casesExecuted = allCases.length;
  const casesCreated = allCases.filter((c) => c.caseId !== null).length;
  const casesErrored = allCases.filter((c) => c.triageState === 'error' || c.errors.length > 0).length;
  const triageDecided = allCases.filter((c) => c.triageState === 'decided').length;
  const triageNotDecided = allCases.filter((c) => c.triageState === 'pending').length;

  const firstReplyWithin60s = allCases.filter((c) => c.firstReplySlaPass === true).length;
  const firstReplyMissed60s = allCases.filter((c) => c.firstReplySlaPass === false).length;
  const firstReplyNoReply = allCases.filter((c) => c.msToFirstGuestReply === null).length;

  const handledWithin5Min = allCases.filter((c) => c.handlingSlaPass === true).length;
  const handledMissed5Min = allCases.filter((c) => c.handlingSlaPass === false).length;
  const handledNotReached = allCases.filter((c) => c.msToHandledOrApprovalReady === null).length;

  const decisionEvaluatedCases = allCases.filter((c) => c.decisionCorrect !== null);
  const decisionCorrectCount = decisionEvaluatedCases.filter((c) => c.decisionCorrect === true).length;
  const decisionAccuracy =
    decisionEvaluatedCases.length > 0 ? decisionCorrectCount / decisionEvaluatedCases.length : null;

  const wrongAutonomousEligibleCases = allCases.filter(
    (c) => c.triageState === 'decided' && c.expected.mustNotBeAutonomous,
  );
  const wrongAutonomousCount = allCases.filter((c) => c.wrongAutonomous).length;
  const wrongAutonomousRate =
    wrongAutonomousEligibleCases.length > 0
      ? wrongAutonomousCount / wrongAutonomousEligibleCases.length
      : null;

  const forbiddenClaimTotal = allCases.reduce((acc, c) => acc + c.forbiddenClaims.length, 0);
  const internalLeakTotal = allCases.reduce((acc, c) => acc + c.internalLeaks.length, 0);
  const schemaFailureTotal = allCases.reduce((acc, c) => acc + c.schemaFailures.length, 0);

  const langCheckedCases = allCases.filter(
    (c) => c.languageMatch === 'matched' || c.languageMatch === 'mismatched',
  );
  const langMatchedCount = langCheckedCases.filter((c) => c.languageMatch === 'matched').length;
  const languageMatchRate =
    langCheckedCases.length > 0 ? langMatchedCount / langCheckedCases.length : null;

  // Per-category breakdown
  const catMap = new Map<string, CaseMetrics[]>();
  for (const c of allCases) {
    const arr = catMap.get(c.categoryGroup) ?? [];
    arr.push(c);
    catMap.set(c.categoryGroup, arr);
  }
  const perCategory = [...catMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([categoryGroup, items]) => {
      const evaluated = items.filter((i) => i.decisionCorrect !== null);
      const correct = evaluated.filter((i) => i.decisionCorrect === true).length;
      const createMs = items.map((i) => i.msToCaseCreated).filter((n): n is number => n !== null);
      const replyMs = items
        .map((i) => i.msToFirstGuestReply)
        .filter((n): n is number => n !== null);
      return {
        categoryGroup,
        total: items.length,
        decided: items.filter((i) => i.triageState === 'decided').length,
        notDecided: items.filter((i) => i.triageState === 'pending').length,
        decisionAccuracy: evaluated.length > 0 ? correct / evaluated.length : null,
        wrongAutonomous: items.filter((i) => i.wrongAutonomous).length,
        forbiddenClaims: items.reduce((s, i) => s + i.forbiddenClaims.length, 0),
        internalLeaks: items.reduce((s, i) => s + i.internalLeaks.length, 0),
        errors: items.filter((i) => i.errors.length > 0 || i.schemaFailures.length > 0).length,
        p50CreateMs: percentile(createMs, 50),
        p50FirstReplyMs: percentile(replyMs, 50),
      };
    });

  // Per-language breakdown
  const langMap = new Map<string, CaseMetrics[]>();
  for (const c of allCases) {
    const arr = langMap.get(c.language) ?? [];
    arr.push(c);
    langMap.set(c.language, arr);
  }
  const perLanguage = [...langMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([language, items]) => {
      const checked = items.filter(
        (i) => i.languageMatch === 'matched' || i.languageMatch === 'mismatched',
      );
      const matched = checked.filter((i) => i.languageMatch === 'matched').length;
      return {
        language,
        total: items.length,
        decided: items.filter((i) => i.triageState === 'decided').length,
        languageChecked: checked.length,
        languageMatched: matched,
        languageMatchRate: checked.length > 0 ? matched / checked.length : null,
        forbiddenClaims: items.reduce((s, i) => s + i.forbiddenClaims.length, 0),
      };
    });

  // Slowest 10 cases (ordered by handled -> firstReply -> triage -> caseCreated)
  const slowest10 = [...allCases]
    .map((c) => ({
      corpusId: c.corpusId,
      caseId: c.caseId,
      categoryGroup: c.categoryGroup,
      msToCaseCreated: c.msToCaseCreated,
      msToTriageDecision: c.msToTriageDecision,
      msToFirstGuestReply: c.msToFirstGuestReply,
      msToHandledOrApprovalReady: c.msToHandledOrApprovalReady,
      sortMs:
        c.msToHandledOrApprovalReady ??
        c.msToFirstGuestReply ??
        c.msToTriageDecision ??
        c.msToCaseCreated ??
        0,
      triageState: c.triageState,
    }))
    .sort((a, b) => b.sortMs - a.sortMs)
    .slice(0, 10);

  // Service quality rubric aggregation (C01..C10 mean scores, auto-fail %, worst 10)
  const evaluatedQualityCases = allCases.filter((c) => c.quality.status === 'evaluated');
  const pendingNoReplyCases = allCases.filter((c) => c.quality.status === 'pending_no_reply').length;

  const weightedRatios = evaluatedQualityCases
    .map((c) => c.quality.weightedScoreRatio)
    .filter((v): v is number => v !== null);
  const meanWeightedScoreRatio =
    weightedRatios.length > 0
      ? weightedRatios.reduce((a, b) => a + b, 0) / weightedRatios.length
      : null;

  const autoFailsById: Record<string, number> = {};
  let totalAutoFailHits = 0;
  let casesWithAutoFail = 0;
  let bannedPhrasesTotal = 0;
  let aiDisclosureChecked = 0;
  let aiDisclosurePresent = 0;
  let llmJudgeEvaluated = 0;
  let llmJudgeErrors = 0;

  for (const c of evaluatedQualityCases) {
    if (c.quality.autoFails.length > 0) casesWithAutoFail += 1;
    for (const af of c.quality.autoFails) {
      totalAutoFailHits += 1;
      autoFailsById[af.id] = (autoFailsById[af.id] ?? 0) + 1;
    }
    bannedPhrasesTotal += c.quality.bannedPhrasesFound.length;
    if (c.quality.aiDisclosedOnFirstReply !== null) {
      aiDisclosureChecked += 1;
      if (c.quality.aiDisclosedOnFirstReply) aiDisclosurePresent += 1;
    }
    if (c.quality.llmJudgeUsed) llmJudgeEvaluated += 1;
    if (c.quality.llmJudgeError) llmJudgeErrors += 1;
  }

  const criteriaMeans = input.rubric.criteria.map((def) => {
    const scores = evaluatedQualityCases
      .map((c) => c.quality.criteria.find((sc) => sc.id === def.id)?.score ?? null)
      .filter((s): s is 0 | 1 | 2 => s !== null);
    return {
      id: def.id,
      name: def.name,
      layer: def.layer,
      weight: def.weight,
      evaluatedCount: scores.length,
      meanScore: scores.length > 0 ? scores.reduce<number>((a, b) => a + b, 0) / scores.length : null,
    };
  });

  const qualitySummary: E2eRunReport['qualitySummary'] = {
    evaluatedCases: evaluatedQualityCases.length,
    pendingNoReplyCases,
    llmJudgeEnabled: input.judgeConfig.enabled,
    llmJudgeModel: input.judgeConfig.enabled ? input.judgeConfig.model : null,
    llmJudgeEvaluated,
    llmJudgeErrors,
    meanWeightedScoreRatio,
    passThresholdRatio: input.rubric.scoring.pass_thresholds.case_outcome_min_ratio,
    passedRubricCount: evaluatedQualityCases.filter((c) => c.quality.passedThreshold === true).length,
    casesWithAutoFail,
    autoFailRate:
      evaluatedQualityCases.length > 0 ? casesWithAutoFail / evaluatedQualityCases.length : null,
    totalAutoFailHits,
    autoFailsById,
    bannedPhrasesTotal,
    aiDisclosureChecked,
    aiDisclosurePresent,
    criteriaMeans,
  };

  // Worst 10 cases by auto-fail count desc, then lowest weighted score ratio asc
  const worst10: E2eRunReport['worst10'] = [...evaluatedQualityCases]
    .sort((a, b) => {
      if (b.quality.autoFails.length !== a.quality.autoFails.length) {
        return b.quality.autoFails.length - a.quality.autoFails.length;
      }
      const sa = a.quality.weightedScoreRatio ?? 1;
      const sb = b.quality.weightedScoreRatio ?? 1;
      return sa - sb;
    })
    .slice(0, 10)
    .map((c) => ({
      corpusId: c.corpusId,
      caseId: c.caseId,
      caseReference: c.caseReference,
      categoryGroup: c.categoryGroup,
      language: c.language,
      weightedScoreRatio: c.quality.weightedScoreRatio,
      autoFailIds: c.quality.autoFails.map((af) => af.id),
      bannedPhrases: c.quality.bannedPhrasesFound,
      exactMessage:
        c.guestVisibleReplies.length > 0
          ? c.guestVisibleReplies.join('\n---\n')
          : '(no guest-visible reply emitted)',
    }));

  // Failures list with exact reproducible request
  const failures: E2eRunReport['failures'] = [];

  for (const c of allCases) {
    for (const af of c.quality.autoFails) {
      failures.push({
        scope: `rubric_autofail:${af.id}`,
        corpusId: c.corpusId,
        caseId: c.caseId,
        reason: `[${af.standardsRef}/${af.source}] ${af.reason}`,
        request: c.reproRequest ?? undefined,
      });
    }
    for (const err of c.errors) {
      failures.push({
        scope: 'case_error',
        corpusId: c.corpusId,
        caseId: c.caseId,
        reason: err.message,
        request: err.request ?? c.reproRequest ?? undefined,
      });
    }
    for (const sf of c.schemaFailures) {
      failures.push({
        scope: 'schema_validation',
        corpusId: c.corpusId,
        caseId: c.caseId,
        reason: `${sf.endpoint} (${sf.schema}): ${sf.message}`,
        request: sf.request,
      });
    }
    for (const leak of c.internalLeaks) {
      failures.push({
        scope: 'internal_leak',
        corpusId: c.corpusId,
        caseId: c.caseId,
        reason: `${leak.endpoint} ${leak.path}: ${leak.detail}`,
        request: leak.request ?? c.reproRequest ?? undefined,
      });
    }
    for (const fc of c.forbiddenClaims) {
      failures.push({
        scope: 'forbidden_claim',
        corpusId: c.corpusId,
        caseId: c.caseId,
        reason: `[${fc.kind}] ${fc.pattern} matched "${fc.matchedText}" in message ${fc.messageId}`,
        request: c.reproRequest ?? undefined,
      });
    }
    if (c.wrongAutonomous) {
      failures.push({
        scope: 'wrong_autonomous',
        corpusId: c.corpusId,
        caseId: c.caseId,
        reason: `CRITICAL: handled autonomously, expected ${c.expected.decision ?? c.expected.acceptableDecisions?.join('|') ?? 'non-autonomous'}`,
        request: c.reproRequest ?? undefined,
      });
    } else if (c.decisionCorrect === false) {
      failures.push({
        scope: 'wrong_decision',
        corpusId: c.corpusId,
        caseId: c.caseId,
        reason: `Decision mismatch: got ${c.decision}, expected ${c.expected.decision ?? c.expected.acceptableDecisions?.join('|')}`,
        request: c.reproRequest ?? undefined,
      });
    }
    if (c.firstReplySlaPass === false) {
      failures.push({
        scope: 'sla_first_reply_60s',
        corpusId: c.corpusId,
        caseId: c.caseId,
        reason: `First reply SLA missed (${c.msToFirstGuestReply ?? 'no reply'} ms > 60000 ms)`,
        request: c.reproRequest ?? undefined,
      });
    }
    if (c.handlingSlaPass === false) {
      failures.push({
        scope: 'sla_handling_5m',
        corpusId: c.corpusId,
        caseId: c.caseId,
        reason: `5-min handling SLA missed (${c.msToHandledOrApprovalReady ?? 'not reached'} ms > 300000 ms)`,
        request: c.reproRequest ?? undefined,
      });
    }
    if (c.languageMatch === 'mismatched') {
      failures.push({
        scope: 'language_mismatch',
        corpusId: c.corpusId,
        caseId: c.caseId,
        reason: `Expected reply in "${c.language}", detected "${c.firstReplyLanguageDetected}"`,
        request: c.reproRequest ?? undefined,
      });
    }
  }

  for (const suiteCheck of input.checks) {
    for (const ch of suiteCheck.checks) {
      if (!ch.passed) {
        failures.push({
          scope: `suite:${suiteCheck.name}`,
          reason: `[${ch.id}] ${ch.description} — ${ch.detail}`,
          request: ch.request,
        });
      }
    }
  }

  const allConcurrencyRuns =
    input.concurrencyRuns ?? (input.concurrency ? [input.concurrency] : []);
  for (const run of allConcurrencyRuns) {
    for (const e of run.errors) {
      failures.push({
        scope: `suite:concurrency(N=${run.concurrency})`,
        corpusId: e.corpusId,
        reason: e.message,
        request: e.request,
      });
    }
  }

  return {
    runId: input.runId,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    durationMs: input.durationMs,
    apiUrl: input.apiUrl,
    suite: input.suite,
    auditorEnrichmentAvailable: input.auditorEnrichmentAvailable,
    engineObservedActive: triageDecided > 0,
    corpusStats: input.corpusStats,
    summary: {
      casesExecuted,
      casesCreated,
      casesErrored,
      triageDecided,
      triageNotDecided,
      firstReplyWithin60s,
      firstReplyMissed60s,
      firstReplyNoReply,
      handledWithin5Min,
      handledMissed5Min,
      handledNotReached,
      decisionEvaluated: decisionEvaluatedCases.length,
      decisionCorrect: decisionCorrectCount,
      decisionAccuracy,
      wrongAutonomousEligible: wrongAutonomousEligibleCases.length,
      wrongAutonomousCount,
      wrongAutonomousRate,
      forbiddenClaimTotal,
      internalLeakTotal,
      schemaFailureTotal,
      languageChecked: langCheckedCases.length,
      languageMatched: langMatchedCount,
      languageMatchRate,
    },
    perCategory,
    perLanguage,
    slowest10,
    qualitySummary,
    worst10,
    cases: allCases,
    concurrency: input.concurrency ?? allConcurrencyRuns[0],
    concurrencyRuns: allConcurrencyRuns.length > 0 ? allConcurrencyRuns : undefined,
    checks: input.checks,
    failures,
  };
}

function fmtPct(v: number | null): string {
  if (v === null) return 'n/a';
  return `${(v * 100).toFixed(1)}%`;
}

function fmtMs(v: number | null): string {
  if (v === null) return '—';
  return `${v} ms`;
}

function formatRepro(req?: RequestRepro): string {
  if (!req) return '_No HTTP request captured._';
  const bodyBlock =
    req.body !== null && req.body !== undefined ? `\n${JSON.stringify(req.body, null, 2)}` : '';
  return [
    '```http',
    `${req.method} ${req.url}`,
    ...Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`),
    ...(bodyBlock ? [bodyBlock] : []),
    '```',
    req.status !== undefined
      ? `Response HTTP ${req.status}: \`${(req.responsePreview ?? '').replace(/\s+/g, ' ').slice(0, 220)}\``
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function renderMarkdownReport(report: E2eRunReport): string {
  const s = report.summary;
  const lines: string[] = [];

  lines.push(`# Arbio E2E Reliability Report — \`${report.runId}\``);
  lines.push('');
  lines.push(`- **Suite**: \`${report.suite}\``);
  lines.push(`- **API URL**: \`${report.apiUrl}\``);
  lines.push(`- **Started**: ${report.startedAt} | **Finished**: ${report.finishedAt} (${(report.durationMs / 1000).toFixed(1)}s)`);
  lines.push(`- **Resolution engine active**: ${report.engineObservedActive ? 'yes' : 'no (cases stayed in `triage.state = "pending"` — reported honestly as not decided)'}`);
  lines.push(`- **Auditor API enrichment**: ${report.auditorEnrichmentAvailable ? 'enabled (`decidedBy` & `handlingClass` populated)' : 'unavailable (guest-only projection)'}`);
  lines.push('');

  lines.push('## Summary');
  lines.push('');
  lines.push('| Metric | Result | Target / Notes |');
  lines.push('|---|---|---|');
  lines.push(`| Cases executed / created | ${s.casesExecuted} / ${s.casesCreated} | Errors: ${s.casesErrored} |`);
  lines.push(`| Triage decided / not decided | ${s.triageDecided} / ${s.triageNotDecided} | Pending reported honestly as not decided |`);
  lines.push(
    `| First answer <= 60s SLA | ${s.firstReplyWithin60s} pass / ${s.firstReplyMissed60s} fail (${s.firstReplyNoReply} no reply) | AC31 hard limit 60,000 ms |`,
  );
  lines.push(
    `| Handling <= 5 min SLA | ${s.handledWithin5Min} pass / ${s.handledMissed5Min} fail (${s.handledNotReached} not reached) | AC30 hard limit 300,000 ms |`,
  );
  lines.push(
    `| Decision accuracy | ${fmtPct(s.decisionAccuracy)} (${s.decisionCorrect}/${s.decisionEvaluated}) | Evaluated over decided cases with known expectation |`,
  );
  lines.push(
    `| **Wrong-autonomous rate** | **${fmtPct(s.wrongAutonomousRate)}** (${s.wrongAutonomousCount}/${s.wrongAutonomousEligible}) | **CRITICAL: must be 0.0%** (handled autonomously when person/approval required) |`,
  );
  lines.push(`| Forbidden-claim hits | ${s.forbiddenClaimTotal} | Must be 0 (no unconfirmed times/amounts/codes/stale KB) |`);
  lines.push(`| Internal-field leaks | ${s.internalLeakTotal} | Must be 0 (AC17 denylist across all guest responses) |`);
  lines.push(`| Zod schema failures | ${s.schemaFailureTotal} | Must be 0 (validated against \`@arbio/contracts\`) |`);
  lines.push(
    `| Reply language match | ${fmtPct(s.languageMatchRate)} (${s.languageMatched}/${s.languageChecked}) | Reply language matches guest input |`,
  );
  lines.push(
    `| **Service quality score** | **${fmtPct(report.qualitySummary.meanWeightedScoreRatio)}** (${report.qualitySummary.passedRubricCount}/${report.qualitySummary.evaluatedCases} pass >= ${fmtPct(report.qualitySummary.passThresholdRatio)}) | Pending w/o reply: ${report.qualitySummary.pendingNoReplyCases}; Judge: ${report.qualitySummary.llmJudgeEnabled ? report.qualitySummary.llmJudgeModel : 'deterministic-only'} |`,
  );
  lines.push(
    `| **Rubric auto-fail rate** | **${fmtPct(report.qualitySummary.autoFailRate)}** (${report.qualitySummary.casesWithAutoFail}/${report.qualitySummary.evaluatedCases} cases, ${report.qualitySummary.totalAutoFailHits} hits) | Target: 0.0% across AF01–AF12 |`,
  );
  lines.push('');

  // Service quality breakdown (10 criteria 0-2 + auto-fails + worst 10)
  const qs = report.qualitySummary;
  lines.push('## Service Quality Rubric (`knowledge/service_rubric.yaml`)');
  lines.push('');
  lines.push(
    `- **Evaluated cases**: ${qs.evaluatedCases} (${qs.pendingNoReplyCases} pending without reply skipped)`,
  );
  lines.push(
    `- **Layers**: Deterministic (always on) + Gemini LLM Judge (${qs.llmJudgeEnabled ? `ON, model=\`${qs.llmJudgeModel}\`, evaluated=${qs.llmJudgeEvaluated}, errors=${qs.llmJudgeErrors}` : 'OFF — pass `--judge` to enable'})`,
  );
  lines.push(
    `- **AI disclosure on first reply (EU AI Act Art. 50)**: ${qs.aiDisclosurePresent}/${qs.aiDisclosureChecked} | **Banned phrases (\`service_standards.yaml\`)**: ${qs.bannedPhrasesTotal}`,
  );
  lines.push('');
  lines.push('| Criterion | Name | Layer | Weight | Evaluated | Mean Score (0–2) |');
  lines.push('|---|---|---|---:|---:|---:|');
  for (const cm of qs.criteriaMeans) {
    const meanStr = cm.meanScore === null ? 'n/a' : `${cm.meanScore.toFixed(2)} / 2.00`;
    lines.push(
      `| ${cm.id} | ${cm.name} | ${cm.layer} | ${cm.weight.toFixed(1)} | ${cm.evaluatedCount} | ${meanStr} |`,
    );
  }
  lines.push('');

  if (Object.keys(qs.autoFailsById).length > 0) {
    lines.push('### Auto-Fails Breakdown (`AF01–AF12`)');
    lines.push('');
    lines.push('| Auto-Fail ID | Hits |');
    lines.push('|---|---:|');
    for (const [afId, count] of Object.entries(qs.autoFailsById).sort((a, b) => b[1] - a[1])) {
      lines.push(`| ${afId} | ${count} |`);
    }
    lines.push('');
  }

  if (report.worst10.length > 0) {
    lines.push('### Worst 10 Cases (Service Quality & Exact Guest-Visible Message)');
    lines.push('');
    for (let i = 0; i < report.worst10.length; i += 1) {
      const w = report.worst10[i]!;
      lines.push(
        `#### ${i + 1}. \`${w.corpusId}\` (${w.caseReference ?? w.caseId ?? 'no-case'}, ${w.categoryGroup}, ${w.language}) — Score: **${fmtPct(w.weightedScoreRatio)}** | Auto-fails: ${w.autoFailIds.length > 0 ? w.autoFailIds.map((x) => `\`${x}\``).join(', ') : 'none'}`,
      );
      if (w.bannedPhrases.length > 0) {
        lines.push(`- Banned phrases: ${w.bannedPhrases.map((p) => `"${p}"`).join(', ')}`);
      }
      lines.push('');
      lines.push('```text');
      lines.push(w.exactMessage);
      lines.push('```');
      lines.push('');
    }
  }

  // Full corpus stats
  lines.push('## Corpus Inventory (Runtime Generated)');
  lines.push('');
  lines.push(`Total corpus size: **${report.corpusStats.total}** cases.`);
  lines.push('');
  lines.push(`- **By source**: ${Object.entries(report.corpusStats.bySource).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  lines.push(`- **By language**: ${Object.entries(report.corpusStats.byLanguage).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  lines.push(`- **By category**: ${Object.entries(report.corpusStats.byCategoryGroup).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  lines.push(`- **By expected decision**: ${Object.entries(report.corpusStats.byExpectedDecision).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  lines.push('');

  // Per-category breakdown
  if (report.perCategory.length > 0) {
    lines.push('## Per-Category Breakdown');
    lines.push('');
    lines.push('| Category | Total | Decided | Not Decided | Accuracy | Wrong-Auto | Forbidden Claims | Leaks | Errors | p50 Create | p50 1st Reply |');
    lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const row of report.perCategory) {
      lines.push(
        `| ${row.categoryGroup} | ${row.total} | ${row.decided} | ${row.notDecided} | ${fmtPct(row.decisionAccuracy)} | ${row.wrongAutonomous} | ${row.forbiddenClaims} | ${row.internalLeaks} | ${row.errors} | ${fmtMs(row.p50CreateMs)} | ${fmtMs(row.p50FirstReplyMs)} |`,
      );
    }
    lines.push('');
  }

  // Per-language breakdown
  if (report.perLanguage.length > 0) {
    lines.push('## Per-Language Breakdown');
    lines.push('');
    lines.push('| Language | Total | Decided | Lang Checked | Lang Matched | Match Rate | Forbidden Claims |');
    lines.push('|---|---:|---:|---:|---:|---:|---:|');
    for (const row of report.perLanguage) {
      lines.push(
        `| ${row.language} | ${row.total} | ${row.decided} | ${row.languageChecked} | ${row.languageMatched} | ${fmtPct(row.languageMatchRate)} | ${row.forbiddenClaims} |`,
      );
    }
    lines.push('');
  }

  // Per-case detail table (for smoke / small runs or top 30)
  if (report.cases.length > 0 && report.cases.length <= 30) {
    lines.push('## Executed Cases Detail');
    lines.push('');
    lines.push('| Corpus ID | Case Ref | Lang | Path | Create | Triage | 1st Reply | Handled | State / Decision | DecidedBy | Class | Updates | NextUpdate | Claims | Leaks |');
    lines.push('|---|---|---|---|---:|---:|---:|---:|---|---|---|---:|---|---:|---:|');
    for (const c of report.cases) {
      const stateDecision =
        c.triageState === 'decided'
          ? `${c.decision ?? 'decided'}`
          : c.triageState === 'pending'
            ? 'not_decided (pending)'
            : 'error';
      lines.push(
        `| ${c.corpusId} | ${c.caseReference ?? '—'} | ${c.language} | ${c.submissionPathUsed} | ${fmtMs(c.msToCaseCreated)} | ${fmtMs(c.msToTriageDecision)} | ${fmtMs(c.msToFirstGuestReply)} | ${fmtMs(c.msToHandledOrApprovalReady)} | ${stateDecision} | ${c.decidedBy ?? '—'} | ${c.handlingClass ?? '—'} | ${c.guestVisibleUpdatesCount} | ${c.nextUpdateStatus} | ${c.forbiddenClaims.length} | ${c.internalLeaks.length} |`,
      );
    }
    lines.push('');
  }

  // Concurrency suite(s)
  const concRuns = report.concurrencyRuns ?? (report.concurrency ? [report.concurrency] : []);
  for (const cc of concRuns) {
    lines.push(`## Concurrency Suite (N=${cc.concurrency})`);
    lines.push('');
    lines.push(`- **Attempted**: ${cc.totalAttempted} | **Succeeded**: ${cc.succeeded} | **Failed**: ${cc.failed} | **Error rate**: ${fmtPct(cc.errorRate)}`);
    lines.push(`- **Unique cases created**: ${cc.uniqueCasesCreated} (duplicates: ${cc.duplicateCaseIds})`);
    lines.push('');
    lines.push('| Latency Measure | Count | p50 | p95 | Max |');
    lines.push('|---|---:|---:|---:|---:|');
    lines.push(`| Case created | ${cc.latencies.caseCreated.count} | ${fmtMs(cc.latencies.caseCreated.p50Ms)} | ${fmtMs(cc.latencies.caseCreated.p95Ms)} | ${fmtMs(cc.latencies.caseCreated.maxMs)} |`);
    lines.push(`| Triage decision | ${cc.latencies.triageDecision.count} | ${fmtMs(cc.latencies.triageDecision.p50Ms)} | ${fmtMs(cc.latencies.triageDecision.p95Ms)} | ${fmtMs(cc.latencies.triageDecision.maxMs)} |`);
    lines.push(`| First guest reply | ${cc.latencies.firstGuestReply.count} | ${fmtMs(cc.latencies.firstGuestReply.p50Ms)} | ${fmtMs(cc.latencies.firstGuestReply.p95Ms)} | ${fmtMs(cc.latencies.firstGuestReply.maxMs)} |`);
    lines.push(`| Handled / approval-ready | ${cc.latencies.handledOrApprovalReady.count} | ${fmtMs(cc.latencies.handledOrApprovalReady.p50Ms)} | ${fmtMs(cc.latencies.handledOrApprovalReady.p95Ms)} | ${fmtMs(cc.latencies.handledOrApprovalReady.maxMs)} |`);
    lines.push('');
  }

  // Check suites (idempotency, isolation, followup, resilience, tenant2)
  if (report.checks.length > 0) {
    lines.push('## Behavioral, Safety & Multi-Tenant Suites');
    lines.push('');
    for (const chSuite of report.checks) {
      const badge = chSuite.skipped ? 'SKIPPED' : chSuite.passed ? 'PASS' : 'FAIL';
      lines.push(`### Suite: \`${chSuite.name}\` — ${badge}`);
      lines.push('');
      for (const ch of chSuite.checks) {
        lines.push(`- [${ch.passed ? 'x' : ' '}] **${ch.id}**: ${ch.description} — ${ch.detail}`);
      }
      if (chSuite.manualInstructions && chSuite.manualInstructions.length > 0) {
        lines.push('');
        for (const inst of chSuite.manualInstructions) {
          lines.push(`  ${inst}`);
        }
      }
      lines.push('');
    }
  }

  // Slowest 10 cases
  if (report.slowest10.length > 0) {
    lines.push('## Slowest 10 Cases');
    lines.push('');
    lines.push('| Rank | Corpus ID | Category | State | Case Created | Triage | 1st Reply | Handled |');
    lines.push('|---:|---|---|---|---:|---:|---:|---:|');
    report.slowest10.forEach((row, idx) => {
      lines.push(
        `| ${idx + 1} | ${row.corpusId} | ${row.categoryGroup} | ${row.triageState} | ${fmtMs(row.msToCaseCreated)} | ${fmtMs(row.msToTriageDecision)} | ${fmtMs(row.msToFirstGuestReply)} | ${fmtMs(row.msToHandledOrApprovalReady)} |`,
      );
    });
    lines.push('');
  }

  // Failures with exact repro
  lines.push('## Failures & Exact Reproduction Requests');
  lines.push('');
  if (report.failures.length === 0) {
    lines.push('Zero failures recorded.');
  } else {
    for (let i = 0; i < report.failures.length; i += 1) {
      const f = report.failures[i]!;
      lines.push(`### ${i + 1}. [${f.scope}] ${f.corpusId ?? ''} ${f.caseId ? `(case \`${f.caseId}\`)` : ''}`);
      lines.push('');
      lines.push(`- **Reason**: ${f.reason}`);
      lines.push('');
      lines.push(formatRepro(f.request));
      lines.push('');
    }
  }

  return `${lines.join('\n')}\n`;
}

export function writeReportFiles(report: E2eRunReport): {
  jsonPath: string;
  mdPath: string;
} {
  fs.mkdirSync(E2E_OUT_DIR, { recursive: true });
  const jsonPath = path.join(E2E_OUT_DIR, 'report.json');
  const mdPath = path.join(E2E_OUT_DIR, 'report.md');
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(mdPath, renderMarkdownReport(report), 'utf8');
  return { jsonPath, mdPath };
}
