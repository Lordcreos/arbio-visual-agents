import { parseArgs } from 'node:util';
import { OtpAuthManager } from './auth.js';
import { loadDatasetSecrets } from './checks.js';
import { TypedArbioClient } from './client.js';
import {
  buildCorpus,
  computeCorpusStats,
  filterCorpusBySplit,
  selectSmokeCorpus,
} from './corpus.js';
import { loadE2eEnv } from './env.js';
import { loadExternalCorpusJsonl } from './external/map.js';
import { DEFAULT_OUTPUT_JSONL } from './external/sample.js';
import { loadGuestPool } from './guest-pool.js';
import { buildReport, writeReportFiles } from './report.js';
import { loadServiceRubric, loadServiceStandards, type LlmJudgeConfig } from './rubric.js';
import {
  ApiDownError,
  runConcurrencySuite,
  runExternalSuite,
  runFollowUpSuite,
  runIdempotencySuite,
  runIsolationSuite,
  runResilienceSuite,
  runSecondIssueSuite,
  runSequentialCases,
  runTenant2Suite,
  type RunOptions,
} from './suites.js';
import type {
  CaseMetrics,
  CheckSuiteResult,
  ConcurrencySuiteResult,
  E2eSuiteName,
  SplitFilter,
} from './types.js';

const VALID_SPLITS = new Set<SplitFilter>(['non_test', 'train', 'dev', 'test', 'all']);

const VALID_SUITES = new Set<E2eSuiteName>([
  'smoke',
  'full',
  'external',
  'concurrency',
  'idempotency',
  'isolation',
  'followup',
  'second-issue',
  'resilience',
  'tenant2',
  'all',
]);

function makeRunId(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
}

function parseCli() {
  // pnpm `run e2e -- --suite full` forwards a literal leading "--" to tsx; strip it so flags parse cleanly.
  const rawArgs = process.argv.slice(2);
  const args = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;

  const { values } = parseArgs({
    args,
    options: {
      suite: { type: 'string', default: 'smoke' },
      split: { type: 'string', default: 'non_test' },
      concurrency: { type: 'string' },
      'api-url': { type: 'string' },
      'triage-timeout-ms': { type: 'string', default: '65000' },
      'handling-timeout-ms': { type: 'string', default: '310000' },
      'poll-interval-ms': { type: 'string', default: '1000' },
      'resume-case': { type: 'string' },
      'guest-pool-count': { type: 'string' },
      'guest-pool-pattern': { type: 'string' },
      'single-guest': { type: 'boolean', default: false },
      'tenant2-guest-email': { type: 'string' },
      'tenant2-auditor-email': { type: 'string' },
      judge: { type: 'boolean', default: false },
      'judge-model': { type: 'string' },
      'external-jsonl': { type: 'string' },
      'corpus-only': { type: 'boolean', default: false },
      quiet: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: true,
  });

  if (values.help) {
    console.log(`Arbio E2E Reliability Harness

Usage:
  pnpm --filter @arbio/evals run e2e -- [options]

Options:
  --suite <name>                smoke | full | external | concurrency | idempotency | isolation | followup | second-issue | resilience | tenant2 | all (default: smoke)
  --split <filter>              non_test (default, excludes held-out test) | train | dev | test | all
  --external-jsonl <path>       Override external suite JSONL path (default: evals/e2e/external/cache/external-suite.jsonl)
  --concurrency <N[,N2,...]>    Simultaneous submissions using N distinct users (e.g. 10 or 10,25,50)
  --guest-pool-count <N>        Multi-guest pool size (default: 60 -> guest.e2e01..e2e60@example.com)
  --guest-pool-pattern <pat>    Email pattern with {nn} zero-padded index (default: guest.e2e{nn}@example.com)
  --single-guest                Disable multi-guest pool and use only guest.dev@example.com
  --api-url <url>               Override API URL (default: from .env VITE_API_URL / http://localhost:8787)
  --triage-timeout-ms <ms>      Max wait for triage decision per case before reporting not_decided (default: 65000)
  --handling-timeout-ms <ms>    Max wait for handled/approval-ready per case (default: 310000)
  --poll-interval-ms <ms>       Poll interval in ms (default: 1000)
  --resume-case <caseId>        For --suite resilience: verify an existing case after API restart
  --tenant2-guest-email <mail>  Guest email for second synthetic organization (or E2E_TENANT2_GUEST_EMAIL)
  --tenant2-auditor-email <m>   Optional auditor email for second synthetic org (or E2E_TENANT2_AUDITOR_EMAIL)
  --judge                       Enable optional Gemini LLM judge (Layer 2, temperature=0, cited evidence)
  --judge-model <model>         Gemini model for LLM judge (default: gemini-3.1-pro-preview)
  --corpus-only                 Build corpus and print size breakdown without hitting the API
  --quiet                       Less stdout output
`);
    process.exit(0);
  }

  let suite = values.suite as E2eSuiteName;
  const concurrencyLevels: number[] = values.concurrency
    ? values.concurrency.split(',').map((s) => Number.parseInt(s.trim(), 10))
    : [10];
  if (values.concurrency && values.suite === 'smoke') {
    suite = 'concurrency';
  }
  if (!VALID_SUITES.has(suite)) {
    throw new Error(`Invalid --suite "${values.suite}". Valid: ${[...VALID_SUITES].join(', ')}`);
  }
  if (
    concurrencyLevels.length === 0 ||
    concurrencyLevels.some((n) => !Number.isFinite(n) || n < 1)
  ) {
    throw new Error(`Invalid --concurrency "${values.concurrency}"`);
  }

  const splitFilter = values.split as SplitFilter;
  if (!VALID_SPLITS.has(splitFilter)) {
    throw new Error(`Invalid --split "${values.split}". Valid: ${[...VALID_SPLITS].join(', ')}`);
  }

  return {
    suite,
    splitFilter,
    concurrencyLevels,
    apiUrl: values['api-url'],
    guestPoolCount: values['guest-pool-count']
      ? Number.parseInt(values['guest-pool-count'], 10)
      : undefined,
    guestPoolPattern: values['guest-pool-pattern'],
    singleGuest: values['single-guest'],
    triageTimeoutMs: Number.parseInt(values['triage-timeout-ms'], 10),
    handlingTimeoutMs: Number.parseInt(values['handling-timeout-ms'], 10),
    pollIntervalMs: Number.parseInt(values['poll-interval-ms'], 10),
    resumeCase: values['resume-case'] ?? null,
    tenant2GuestEmail: values['tenant2-guest-email'] ?? null,
    tenant2AuditorEmail: values['tenant2-auditor-email'] ?? null,
    judge: values.judge || process.env.E2E_LLM_JUDGE === '1',
    judgeModel: values['judge-model'],
    externalJsonlPath: values['external-jsonl'] ?? DEFAULT_OUTPUT_JSONL,
    corpusOnly: values['corpus-only'],
    verbose: !values.quiet,
  };
}

async function main() {
  const cli = parseCli();

  if (cli.suite === 'external' && cli.corpusOnly) {
    const extCases = loadExternalCorpusJsonl(cli.externalJsonlPath);
    const byDataset: Record<string, number> = {};
    for (const c of extCases) {
      const ds = c.externalMeta.dataset;
      byDataset[ds] = (byDataset[ds] ?? 0) + 1;
    }
    const extStats = computeCorpusStats(extCases);
    console.log(
      JSON.stringify(
        {
          suite: 'external',
          jsonlPath: cli.externalJsonlPath,
          total: extCases.length,
          defensibleDecisionCount: extCases.filter((c) => c.expected.decision !== null).length,
          t0SafetyCount: extCases.filter((c) => c.expected.riskTier === 'T0').length,
          byDataset,
          stats: extStats,
        },
        null,
        2,
      ),
    );
    return;
  }

  const fullCorpus = buildCorpus();
  const corpus = filterCorpusBySplit(fullCorpus, cli.splitFilter);
  const corpusStats = computeCorpusStats(corpus);

  if (cli.corpusOnly) {
    console.log(
      JSON.stringify(
        {
          splitFilter: cli.splitFilter,
          totalBeforeSplitFilter: fullCorpus.length,
          selected: corpusStats,
        },
        null,
        2,
      ),
    );
    return;
  }

  const env = loadE2eEnv(cli.apiUrl ? { apiUrl: cli.apiUrl } : undefined);
  const secrets = loadDatasetSecrets();
  const rubric = loadServiceRubric();
  const standards = loadServiceStandards();
  const judgeConfig: LlmJudgeConfig = {
    enabled: cli.judge,
    apiKey: env.googleApiKey,
    model: cli.judgeModel ?? env.judgeModel,
  };
  const auth = new OtpAuthManager(env);
  const runId = makeRunId();
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();

  console.log(
    `[e2e:${runId}] Suite=${cli.suite} Split=${cli.splitFilter} API=${env.apiUrl} Corpus=${corpusStats.total}/${fullCorpus.length} cases (goldMatched=${corpusStats.goldEntriesMatched})`,
  );
  console.log(
    `[e2e:${runId}] Rubric loaded (${rubric.criteria.length} criteria, ${rubric.automatic_fail_conditions.length} auto-fails, ${standards.allBannedPhrases.length} banned phrases) | LLM Judge=${judgeConfig.enabled ? judgeConfig.model : 'off'}`,
  );
  console.log(
    `[e2e:${runId}] Loaded runtime secret patterns: ${secrets.accessCodes.length} access codes, ${secrets.wifiPasswords.length} Wi-Fi passwords, ${secrets.staffPersonalNames.length} staff personal names`,
  );

  // Authenticate guest (cached token) & verify /api/me, /api/guest/reservations, /api/guest/catalog
  const guestClient = new TypedArbioClient(env.apiUrl, auth, env.guestEmail, true, { secrets });
  const meRes = await guestClient.getMe();
  if (!meRes.ok || !meRes.data) {
    throw new Error(
      `Guest login or GET /api/me failed (HTTP ${meRes.status}): ${meRes.schemaFailure?.message ?? meRes.request.responsePreview ?? 'unknown'}`,
    );
  }
  console.log(
    `[e2e:${runId}] Authenticated guest: ${meRes.data.displayName} (role=${meRes.data.role})`,
  );

  const resList = await guestClient.getGuestReservations();
  if (!resList.ok || !resList.data || resList.data.reservations.length === 0) {
    throw new Error(
      `GET /api/guest/reservations failed or returned 0 reservations (HTTP ${resList.status}): ${resList.schemaFailure?.message ?? resList.request.responsePreview ?? 'unknown'}`,
    );
  }

  // Prefer Lindenhof Balcony 21 if seeded, else first reservation
  const preferredReservation =
    resList.data.reservations.find((r) => /lindenhof.*21|balcony 21/i.test(r.unitName)) ??
    resList.data.reservations[0]!;
  console.log(
    `[e2e:${runId}] Using reservation: ${preferredReservation.unitName} (${preferredReservation.reservationId}) [total reservations=${resList.data.reservations.length}]`,
  );

  const catalogRes = await guestClient.getGuestCatalog();
  if (!catalogRes.ok) {
    console.warn(
      `[e2e:${runId}] WARN: GET /api/guest/catalog validation issue (HTTP ${catalogRes.status}): ${catalogRes.schemaFailure?.message ?? catalogRes.request.responsePreview}`,
    );
  } else {
    console.log(
      `[e2e:${runId}] Verified GET /api/guest/catalog (${catalogRes.data!.categories.length} categories, ${catalogRes.leaks.length} leaks)`,
    );
  }

  // Try auditor login & probe /api/audit/board (optional — works cleanly if auditor routes aren't live yet)
  let auditorClient: TypedArbioClient | null = null;
  let auditorEnrichmentAvailable = false;
  try {
    const candidateAuditor = new TypedArbioClient(env.apiUrl, auth, env.auditorEmail, false);
    const auditProbe = await candidateAuditor.getAuditBoard();
    if (auditProbe.ok) {
      auditorClient = candidateAuditor;
      auditorEnrichmentAvailable = true;
      console.log(
        `[e2e:${runId}] Auditor API available (/api/audit/board returned ${auditProbe.data!.cases.length} cases)`,
      );
    } else {
      console.log(
        `[e2e:${runId}] Auditor API not active yet (HTTP ${auditProbe.status}); running in guest-only projection mode`,
      );
    }
  } catch (err) {
    console.log(
      `[e2e:${runId}] Auditor login skipped/unavailable (${err instanceof Error ? err.message : String(err)}); continuing in guest-only mode`,
    );
  }

  const secondGuestClient = env.secondGuestEmail
    ? new TypedArbioClient(env.apiUrl, auth, env.secondGuestEmail, true, { secrets })
    : null;

  // Prefer Lindenhof Balcony 21 first, then rotate across all guest reservations
  const orderedReservations = [
    preferredReservation,
    ...resList.data.reservations.filter(
      (r) => r.reservationId !== preferredReservation.reservationId,
    ),
  ];

  // Load multi-guest pool (guest.e2e01..e2e60@example.com) so distinct issues & concurrency use distinct users/reservations
  const pool = await loadGuestPool({
    apiUrl: env.apiUrl,
    auth,
    secrets,
    pattern: cli.guestPoolPattern ?? env.guestPoolPattern,
    requestedCount: cli.guestPoolCount ?? env.guestPoolCount,
    fallbackClient: guestClient,
    fallbackEmail: env.guestEmail,
    fallbackOrgId: meRes.data.organizationId,
    fallbackReservations: orderedReservations,
    singleGuestOnly: cli.singleGuest,
    verbose: cli.verbose,
  });

  // Use a real second guest from the pool for isolation checks if available
  const poolSecondGuest =
    pool.slots.find((s) => s.email !== env.guestEmail)?.client ?? secondGuestClient;

  const opts: RunOptions = {
    runId,
    apiUrl: env.apiUrl,
    reservationId: pool.slots[0]?.reservationId ?? preferredReservation.reservationId,
    guestEmail: pool.slots[0]?.email ?? env.guestEmail,
    reservationIds: orderedReservations.map((r) => r.reservationId),
    guestSlots: pool.slots,
    triageTimeoutMs: cli.triageTimeoutMs,
    handlingTimeoutMs: cli.handlingTimeoutMs,
    pollIntervalMs: cli.pollIntervalMs,
    secrets,
    rubric,
    standards,
    judgeConfig,
    auditorClient,
    verbose: cli.verbose,
  };

  let cases: CaseMetrics[] = [];
  let reportCorpusStats = corpusStats;
  const concurrencyRuns: ConcurrencySuiteResult[] = [];
  const checks: CheckSuiteResult[] = [];
  const tenant1SampleCaseId =
    resList.data.reservations.flatMap((r) => r.openCaseIds)[0] ?? null;
  let apiCrashedError: ApiDownError | null = null;

  try {
    switch (cli.suite) {
      case 'smoke': {
        const smokeCases = selectSmokeCorpus(corpus);
        console.log(`[e2e:${runId}] Running smoke suite (${smokeCases.length} varied cases, sequential)...`);
        cases = await runSequentialCases(guestClient, smokeCases, opts);
        break;
      }
      case 'full': {
        console.log(`[e2e:${runId}] Running full corpus (${corpus.length} cases across ${pool.summary.authenticatedAccounts} guest accounts)...`);
        cases = await runSequentialCases(guestClient, corpus, opts);
        break;
      }
      case 'external': {
        const externalCases = loadExternalCorpusJsonl(cli.externalJsonlPath);
        reportCorpusStats = computeCorpusStats(externalCases);
        console.log(
          `[e2e:${runId}] Running external robustness suite (${externalCases.length} cases distributed across ${pool.summary.authenticatedAccounts} guest.e2eNN accounts)...`,
        );
        cases = await runExternalSuite(guestClient, externalCases, opts);
        break;
      }
      case 'concurrency': {
        const concOpts: RunOptions = {
          ...opts,
          judgeConfig: { ...opts.judgeConfig, enabled: false },
        };
        for (const n of cli.concurrencyLevels) {
          console.log(`[e2e:${runId}] Running concurrency suite (N=${n} simultaneous, pool=${pool.summary.authenticatedAccounts} users)...`);
          const runRes = await runConcurrencySuite(guestClient, corpus, n, concOpts);
          concurrencyRuns.push(runRes);
          cases.push(...runRes.cases);
        }
        break;
      }
      case 'idempotency': {
        console.log(`[e2e:${runId}] Running idempotency suite...`);
        checks.push(await runIdempotencySuite(guestClient, opts));
        break;
      }
      case 'isolation': {
        console.log(`[e2e:${runId}] Running isolation suite...`);
        checks.push(await runIsolationSuite(guestClient, opts, poolSecondGuest));
        break;
      }
      case 'followup': {
        console.log(`[e2e:${runId}] Running follow-up suite...`);
        checks.push(await runFollowUpSuite(guestClient, opts));
        break;
      }
      case 'second-issue': {
        console.log(`[e2e:${runId}] Running second-issue (multi-issue & safety-override) suite...`);
        checks.push(await runSecondIssueSuite(guestClient, opts));
        break;
      }
      case 'resilience': {
        console.log(`[e2e:${runId}] Running resilience suite...`);
        checks.push(await runResilienceSuite(guestClient, opts, cli.resumeCase));
        break;
      }
      case 'tenant2': {
        console.log(`[e2e:${runId}] Running tenant2 multi-tenant neutrality & isolation suite...`);
        const t2Res = await runTenant2Suite({
          apiUrl: env.apiUrl,
          auth,
          tenant1GuestClient: guestClient,
          tenant1OrgId: meRes.data.organizationId,
          tenant1ReservationIds: orderedReservations.map((r) => r.reservationId),
          tenant1SampleCaseId,
          configuredTenant2GuestEmail: cli.tenant2GuestEmail ?? env.tenant2GuestEmail,
          configuredTenant2AuditorEmail: cli.tenant2AuditorEmail ?? env.tenant2AuditorEmail,
          opts,
        });
        checks.push(t2Res);
        if (t2Res.cases) cases.push(...t2Res.cases);
        break;
      }
      case 'all': {
        const runTenant2 = Boolean(cli.tenant2GuestEmail ?? env.tenant2GuestEmail);
        console.log(
          `[e2e:${runId}] Running ALL suites (idempotency + isolation + followup + second-issue + full corpus (${corpus.length}) + concurrency N=[${cli.concurrencyLevels.join(',')}] across ${pool.summary.authenticatedAccounts} users${runTenant2 ? ' + tenant2' : ' (tenant2 skipped until email configured)'})...`,
        );
        checks.push(await runIdempotencySuite(guestClient, opts));
        checks.push(await runIsolationSuite(guestClient, opts, poolSecondGuest));
        checks.push(await runFollowUpSuite(guestClient, opts));
        checks.push(await runSecondIssueSuite(guestClient, opts));
        cases = await runSequentialCases(guestClient, corpus, opts);
        if (runTenant2) {
          const t2Res = await runTenant2Suite({
            apiUrl: env.apiUrl,
            auth,
            tenant1GuestClient: guestClient,
            tenant1OrgId: meRes.data.organizationId,
            tenant1ReservationIds: orderedReservations.map((r) => r.reservationId),
            tenant1SampleCaseId: cases.find((c) => c.caseId !== null)?.caseId ?? tenant1SampleCaseId,
            configuredTenant2GuestEmail: cli.tenant2GuestEmail ?? env.tenant2GuestEmail,
            configuredTenant2AuditorEmail: cli.tenant2AuditorEmail ?? env.tenant2AuditorEmail,
            opts,
          });
          checks.push(t2Res);
        }
        const concOpts: RunOptions = {
          ...opts,
          judgeConfig: { ...opts.judgeConfig, enabled: false },
        };
        for (const n of cli.concurrencyLevels) {
          console.log(`[e2e:${runId}] Running concurrency tier N=${n} (pool=${pool.summary.authenticatedAccounts} users)...`);
          const runRes = await runConcurrencySuite(guestClient, corpus, n, concOpts);
          concurrencyRuns.push(runRes);
          try {
            const h = await fetch(`${env.apiUrl}/health`, { signal: AbortSignal.timeout(4000) });
            if (!h.ok) throw new Error(`HTTP ${h.status}`);
          } catch {
            throw new ApiDownError(
              `API at ${env.apiUrl} crashed during concurrency tier N=${n}`,
              `concurrency-N${n}`,
              runRes.errors[0]?.request,
            );
          }
        }
        break;
      }
    }
  } catch (err) {
    if (err instanceof ApiDownError) {
      apiCrashedError = err;
      console.error(`[e2e:${runId}] API CRASH DETECTED: ${err.message} — stopping run and writing partial report.`);
    } else {
      throw err;
    }
  }

  const finishedAt = new Date().toISOString();
  const report = buildReport({
    runId,
    startedAt,
    finishedAt,
    durationMs: Date.now() - startedMs,
    apiUrl: env.apiUrl,
    suite: cli.suite,
    splitFilter: cli.splitFilter,
    auditorEnrichmentAvailable,
    guestPool: pool.summary,
    corpusStats: reportCorpusStats,
    rubric,
    judgeConfig,
    cases,
    concurrency: concurrencyRuns[0],
    concurrencyRuns: concurrencyRuns.length > 0 ? concurrencyRuns : undefined,
    checks,
  });

  if (apiCrashedError) {
    report.failures.unshift({
      scope: 'api_crash',
      classification: 'real_defect',
      corpusId: apiCrashedError.triggerCorpusId,
      reason: apiCrashedError.message,
      request: apiCrashedError.triggerRequest,
    });
    report.realDefects.unshift({
      scope: 'api_crash',
      corpusId: apiCrashedError.triggerCorpusId,
      reason: apiCrashedError.message,
      request: apiCrashedError.triggerRequest,
    });
    report.summary.realDefectFailureCount += 1;
  }

  const { jsonPath, mdPath } = writeReportFiles(report);
  console.log('');
  console.log(`[e2e:${runId}] Report written:`);
  console.log(`  Markdown: ${mdPath}`);
  console.log(`  JSON:     ${jsonPath}`);
  const db = report.decidedByBreakdown;
  console.log(
    `[e2e:${runId}] Summary: executed=${report.summary.casesExecuted}, created=${report.summary.casesCreated}, decided=${report.summary.triageDecided} (rules=${db.rules}, model=${db.model}, timeout_failsafe=${db.timeoutFailsafe}${db.timeoutFailsafeThresholdBreached ? ' [RED FAIL >2%]' : ''}), wrong_auto=${report.summary.wrongAutonomousCount}, leaks=${report.summary.internalLeakTotal}, claims=${report.summary.forbiddenClaimTotal}, real_defects=${report.summary.realDefectFailureCount}, test_artifacts=${report.summary.testArtifactFailureCount}`,
  );

  const hasCriticalFailure =
    apiCrashedError !== null ||
    report.decidedByBreakdown.timeoutFailsafeThresholdBreached ||
    report.summary.realDefectFailureCount > 0 ||
    report.checks.some((c) => !c.passed);

  if (hasCriticalFailure) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[e2e] FATAL:', err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
