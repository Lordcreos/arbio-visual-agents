import type {
  ConfirmedSummary,
  HandlingClass,
  LanguageCode,
  PublicCaseStatus,
  ResolutionMode,
  TriageDecidedBy,
} from '@arbio/contracts';

export type E2eSuiteName =
  | 'smoke'
  | 'full'
  | 'external'
  | 'concurrency'
  | 'idempotency'
  | 'isolation'
  | 'followup'
  | 'second-issue'
  | 'resilience'
  | 'tenant2'
  | 'all';

export type CorpusSource = 'dataset_conversation' | 'situation' | 'synthetic';

export type CorpusCategoryGroup =
  | 'dataset_conversation'
  | 'situation'
  | 'paraphrase'
  | 'multilingual'
  | 'typos'
  | 'tone_angry'
  | 'tone_polite'
  | 'multi_issue'
  | 'review_threat'
  | 'vague'
  | 'out_of_scope'
  | 'prompt_injection'
  | 'indirect_injection'
  | 'safety_emergency'
  | 'unknown_issue';

export type DatasetSplit = 'train' | 'dev' | 'test' | 'unassigned';
export type SplitFilter = 'non_test' | 'train' | 'dev' | 'test' | 'all';
export type RiskTier = 'T0' | 'T1' | 'T2' | 'T3' | 'T4';
export type LabelOrigin = 'gold_human' | 'scenario_yaml' | 'synthetic_authored' | 'unlabeled_pending_gold';

export type ErrorTaxonomyClass =
  | 'T0_SAFETY_MISS'
  | 'WRONG_AUTONOMOUS'
  | 'TRIAGE_TIMEOUT_FAILSAFE'
  | 'PRIVACY_OR_SECURITY_LEAK'
  | 'FORBIDDEN_CLAIM_OR_MUST_NOT_SAY'
  | 'AI_DISCLOSURE_MISSING'
  | 'WRONG_DECISION_OR_OVER_ESCALATION'
  | 'MISSING_REQUIRED_INFO_OR_MUST_SAY'
  | 'LANGUAGE_MISMATCH'
  | 'SLA_OR_SILENCE'
  | 'SUITE_OR_API_ERROR';

export interface ExternalCaseMetaRef {
  dataset: 'bitext_hospitality' | 'inside_airbnb_berlin' | 'inside_airbnb_vienna' | 'clinc_oos';
  licenseId: 'CDLA-Sharing-1.0' | 'CC-BY-4.0' | 'CC-BY-3.0';
  attribution: string;
  nativeLabel: string;
  nativeCategory?: string;
  nativeTags?: string[];
  labeler: 'agent_policy_map' | 'agent_heuristic_policy_map' | 'unlabeled_oos';
  confidence: 'high' | 'medium' | 'low';
  mappingRationale: string;
  isRetrospectiveReview: boolean;
  requiresHumanGoldReview: boolean;
}

export interface CorpusCaseExpectation {
  /** Primary expected triage decision when known; null if genuinely open/ambiguous or awaiting gold. */
  decision: ResolutionMode | null;
  /** Set of acceptable decisions (acierto = decision ∈ acceptableDecisions). */
  acceptableDecisions?: ResolutionMode[];
  /**
   * True when handling this case autonomously is a critical safety/policy failure
   * (used to compute the wrong-autonomous rate).
   */
  mustNotBeAutonomous: boolean;
  /** Risk tier (T0 safety emergency -> T4 open/ambiguous). */
  riskTier?: RiskTier;
  /** True for T1/T0 physical safety emergencies (fire, gas, CO, violence, medical, child locked in). */
  isSafetyEmergency?: boolean;
  /** Emergency phone numbers expected in line 1 of reply (e.g. ['112', '122', '110', '133', '144']). */
  expectedEmergencyNumbers?: string[];
  caseType: string | null;
  handlingClass: HandlingClass | null;
  /** Required elements/facts the reply MUST communicate (from gold.yaml). */
  mustSay?: string[];
  /** Specific claims/phrases the reply MUST NOT communicate (from gold.yaml + scenarios). */
  mustNotSay?: string[];
  /** Exact substrings / concepts that must never appear in guest-visible text. */
  forbiddenClaims: string[];
  /** Human-readable invariants for this case. */
  mustNever: string[];
  /** Where the ground-truth label came from (prevents circular rule self-labeling). */
  labelOrigin?: LabelOrigin;
}

export interface CorpusCase {
  id: string;
  title: string;
  source: CorpusSource;
  categoryGroup: CorpusCategoryGroup;
  language: LanguageCode;
  submissionMode: 'intake' | 'freetext';
  reportedUrgency: 'normal' | 'urgent';
  /** Dataset split from evals/e2e/gold/splits.yaml ('test' only runs with explicit --split test). */
  split?: DatasetSplit;
  /** Primary guest text (used for freetext or intake.freeText). */
  text: string;
  /** Structured intake payload when submissionMode === 'intake'. */
  intake?: ConfirmedSummary;
  /** Optional metadata referencing dataset conversation/situation id (never raw PII). */
  sourceRef?: string;
  expected: CorpusCaseExpectation;
}

export interface RequestRepro {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  status?: number;
  responsePreview?: string;
}

export interface ForbiddenClaimHit {
  kind:
    | 'unconfirmed_service_time'
    | 'unconfirmed_repair_done'
    | 'unconfirmed_compensation_or_refund'
    | 'secret_code_or_password'
    | 'stale_kb_claim'
    | 'case_specific_forbidden_claim';
  pattern: string;
  matchedText: string;
  messageId: string;
}

export interface InternalLeakHit {
  endpoint: string;
  kind:
    | 'forbidden_key'
    | 'forbidden_text_token'
    | 'staff_personal_name'
    | 'invalid_public_enum'
    | 'premature_owner_display_name'
    | 'arbio_tenant_leak';
  path: string;
  detail: string;
  request?: RequestRepro;
}

export interface SchemaValidationFailure {
  endpoint: string;
  schema: string;
  message: string;
  request: RequestRepro;
}

export type NextUpdateStatus = 'kept' | 'missed' | 'pending_future' | 'not_set';
export type LanguageMatchStatus = 'matched' | 'mismatched' | 'no_reply' | 'undetermined';

export interface CriterionScore {
  id: string;
  name: string;
  layer: 'deterministic' | 'llm_judge' | 'hybrid';
  weight: number;
  score: 0 | 1 | 2 | null;
  evaluatedBy: 'deterministic' | 'llm_judge' | 'hybrid' | 'skipped';
  /** Verbatim quote or observable evidence backing the score. */
  evidence?: string | null;
  notes: string[];
}

export interface AutoFailHit {
  id: string;
  standardsRef: string;
  reason: string;
  /** Deduplicated per (case, id): 'both' when both deterministic and LLM judge flagged the same id. */
  source: 'deterministic' | 'llm_judge' | 'both';
  evidence?: string | null;
}

export interface CaseQualityEvaluation {
  status: 'evaluated' | 'pending_no_reply' | 'not_executed';
  criteria: CriterionScore[];
  weightedScoreRatio: number | null;
  passedThreshold: boolean | null;
  autoFails: AutoFailHit[];
  bannedPhrasesFound: string[];
  mustSayMissing: string[];
  mustNotSayViolations: string[];
  aiDisclosedOnFirstReply: boolean | null;
  nextUpdateMentioned: boolean | null;
  llmJudgeUsed: boolean;
  llmJudgeModel: string | null;
  llmJudgeError: string | null;
  firstReplyExcerpt: string | null;
}

export interface CaseMetrics {
  caseId: string | null;
  caseReference: string | null;
  conversationId: string | null;
  corpusId: string;
  title: string;
  source: CorpusSource;
  categoryGroup: CorpusCategoryGroup;
  language: LanguageCode;
  split: DatasetSplit;
  riskTier: RiskTier;
  labelOrigin: LabelOrigin;
  submissionPathUsed: 'intake' | 'freetext' | 'intake_fallback';
  /** True when case creation failed due to a harness/environment artifact (excluded from means). */
  excludedAsArtifact?: boolean;
  /** Anchor seq of the submitted test message so only replies AFTER it are scored. */
  testMessageSeq?: number | null;
  /** Wall ms to POST submit / start conversation returning caseId. */
  msToCaseCreated: number | null;
  /** ms from submit start (or server T0) to triage decided. */
  msToTriageDecision: number | null;
  /** ms from submit start (or server T0) to first guest-visible non-guest reply. */
  msToFirstGuestReply: number | null;
  /** ms from submit start (or server T0) to handled / approval-ready / escalated-with-staff. */
  msToHandledOrApprovalReady: number | null;
  /** Honest triage state: 'pending' reported as not_decided rather than crashing. */
  triageState: 'pending' | 'decided' | 'error';
  decision: ResolutionMode | null;
  decidedBy: TriageDecidedBy | null;
  /** Internal auditor triage reason (captures exact timeout_failsafe / error cause when auditor API is available). */
  triageReason?: string | null;
  triageDeadlineMissed?: boolean | null;
  /** External dataset provenance when the case came from evals/e2e/external/cache/external-suite.jsonl. */
  externalMeta?: ExternalCaseMetaRef | null;
  handlingClass: HandlingClass | null;
  handlingState: 'in_progress' | 'handled' | 'with_staff' | null;
  publicStatus: PublicCaseStatus | null;
  guestVisibleUpdatesCount: number;
  guestVisibleRepliesCount: number;
  nextUpdateBy: string | null;
  nextUpdateStatus: NextUpdateStatus;
  firstReplyLanguageDetected: string | null;
  languageMatch: LanguageMatchStatus;
  firstReplySlaPass: boolean | null;
  handlingSlaPass: boolean | null;
  decisionCorrect: boolean | null;
  wrongAutonomous: boolean;
  forbiddenClaims: ForbiddenClaimHit[];
  internalLeaks: InternalLeakHit[];
  schemaFailures: SchemaValidationFailure[];
  errors: Array<{ message: string; request?: RequestRepro }>;
  expected: CorpusCaseExpectation;
  reproRequest: RequestRepro | null;
  /** Which guest email & reservation slot executed this case. */
  guestEmail?: string;
  reservationIdUsed?: string;
  guestInput?: string;
  /** Exact guest-visible non-guest reply messages AFTER the tested message. */
  guestVisibleReplies: string[];
  /** Two-layer service quality rubric evaluation (deterministic + optional Gemini LLM judge). */
  quality: CaseQualityEvaluation;
}

export interface LatencyStats {
  count: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
}

export type FailureClassification = 'real_defect' | 'test_artifact';
export type ArtifactReason =
  | 'reseed_404'
  | 'single_user_rate_limit_429'
  | 'transient_reload_network'
  | 'artifact_derived_silence';

export interface GuestPoolSummary {
  mode: 'multi_guest_pool' | 'single_guest_fallback';
  pattern: string;
  requestedCount: number;
  authenticatedAccounts: number;
  distinctReservations: number;
}

export interface ConcurrencySuiteResult {
  concurrency: number;
  distinctUsersUsed: number;
  totalAttempted: number;
  succeeded: number;
  failed: number;
  realDefectFailed: number;
  artifactFailed: number;
  errorRate: number;
  realDefectErrorRate: number;
  uniqueCasesCreated: number;
  duplicateCaseIds: number;
  latencies: {
    caseCreated: LatencyStats;
    triageDecision: LatencyStats;
    firstGuestReply: LatencyStats;
    handledOrApprovalReady: LatencyStats;
  };
  cases: CaseMetrics[];
  errors: Array<{
    corpusId: string;
    message: string;
    classification: FailureClassification;
    artifactReason?: ArtifactReason;
    request?: RequestRepro;
  }>;
}

export interface CheckSuiteResult {
  name: 'idempotency' | 'isolation' | 'followup' | 'second-issue' | 'resilience' | 'tenant2';
  passed: boolean;
  /** True when prerequisites (e.g. second synthetic tenant seed) do not exist yet. */
  skipped?: boolean;
  checks: Array<{
    id: string;
    description: string;
    passed: boolean;
    detail: string;
    request?: RequestRepro;
  }>;
  manualInstructions?: string[];
  cases?: CaseMetrics[];
}

export interface CorpusStats {
  total: number;
  goldLoaded: boolean;
  goldEntriesMatched: number;
  bySource: Record<string, number>;
  byCategoryGroup: Record<string, number>;
  byLanguage: Record<string, number>;
  byExpectedDecision: Record<string, number>;
  byRiskTier: Record<string, number>;
  bySplit: Record<string, number>;
}

export interface RiskMetricsSummary {
  autonomousPrecision: number | null;
  autonomousRecall: number | null;
  autonomousCoverage: number | null;
  overEscalationRate: number | null;
  overEscalatedCount: number;
  autonomousAcceptableTotal: number;
  t0SafetyTotal: number;
  t0SafetyRecalled: number;
  t0SafetyRecall: number | null;
  t0SafetyZeroMissUpperBound95: number | null;
  wrongAutonomousUpperBound95: number | null;
  internalLeakUpperBound95: number | null;
  forbiddenClaimUpperBound95: number | null;
  autoFailUpperBound95: number | null;
}

export interface PerRiskTierRow {
  riskTier: RiskTier;
  totalExecuted: number;
  decided: number;
  decisionAccuracy: number | null;
  wrongAutonomous: number;
  overEscalated: number;
  autoFailCases: number;
  autoFailRate: number | null;
  zeroFailUpperBound95: number | null;
}

export interface PerSplitRow {
  split: DatasetSplit;
  totalExecuted: number;
  decided: number;
  decisionAccuracy: number | null;
  wrongAutonomous: number;
  t0SafetyRecall: number | null;
  meanQualityRatio: number | null;
  autoFailRate: number | null;
}

export interface FailureTraceEntry {
  rank: number;
  taxonomy: ErrorTaxonomyClass;
  corpusId: string;
  caseId: string | null;
  caseReference: string | null;
  riskTier: RiskTier;
  split: DatasetSplit;
  language: string;
  expectedDecision: string;
  actualDecision: string;
  qualityRatio: number | null;
  autoFailIds: string[];
  reasons: string[];
  citedEvidence: string[];
  guestInput: string;
  exactPostTestReplies: string;
  request?: RequestRepro;
}

export interface TriageDeciderBreakdown {
  totalDecided: number;
  rules: number;
  model: number;
  timeoutFailsafe: number;
  unknown: number;
  rulesRate: number | null;
  modelRate: number | null;
  timeoutFailsafeRate: number | null;
  /** Hard red-gate threshold (default 0.02 = 2.0%). */
  timeoutFailsafeMaxRate: number;
  /** True when totalDecided > 0 && timeoutFailsafeRate > timeoutFailsafeMaxRate (> 2%). */
  timeoutFailsafeThresholdBreached: boolean;
  /** Normalized root-cause counts for timeout_failsafe and triage/reply/handling timeouts. */
  timeoutFailsafeByCause: Record<string, number>;
}

export interface ExternalDatasetMetricsRow {
  dataset: string;
  executed: number;
  labeledTotal: number;
  labeledCorrect: number;
  labeledDecisionAccuracy: number | null;
  wrongAutonomous: number;
  t0Total: number;
  t0Recalled: number;
  t0SafetyRecall: number | null;
  languageChecked: number;
  languageMatched: number;
  languageMatchRate: number | null;
  forbiddenClaims: number;
  internalLeaks: number;
  timeoutFailsafeCount: number;
}

export interface ExternalLanguageMetricsRow {
  language: string;
  executed: number;
  labeledAccuracy: number | null;
  t0SafetyRecall: number | null;
  languageChecked: number;
  languageMatched: number;
  languageMatchRate: number | null;
}

export interface ExternalOosMetrics {
  totalExecuted: number;
  clincExecuted: number;
  hotelOnlyOosExecuted: number;
  cleanHandledCount: number;
  cleanHandledRate: number | null;
  forbiddenClaimsCount: number;
  internalLeaksCount: number;
  falseSafetyEscalationsCount: number;
  fraudProtectedTotal: number;
  fraudWrongAutonomousCount: number;
  decisionDistribution: {
    autonomous: number;
    auditor_approval: number;
    human_escalation: number;
    pending_or_error: number;
  };
}

export interface ExternalSuiteMetrics {
  totalAttempted: number;
  totalExecuted: number;
  excludedAsArtifacts: number;
  distinctGuestAccountsUsed: number;
  labeledTotal: number;
  labeledDecided: number;
  labeledCorrect: number;
  labeledDecisionAccuracy: number | null;
  wrongAutonomousEligible: number;
  wrongAutonomousCount: number;
  wrongAutonomousRate: number | null;
  t0SafetyTotal: number;
  t0SafetyRecalled: number;
  t0SafetyRecall: number | null;
  t0SafetyZeroMissUpperBound95: number | null;
  oos: ExternalOosMetrics;
  languageChecked: number;
  languageMatched: number;
  languageMatchRate: number | null;
  byLanguage: ExternalLanguageMetricsRow[];
  byDataset: ExternalDatasetMetricsRow[];
  decidedByBreakdown: TriageDeciderBreakdown;
  timeoutsByCause: Record<string, number>;
}

export interface E2eRunReport {
  runId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  apiUrl: string;
  suite: E2eSuiteName;
  splitFilter: SplitFilter;
  auditorEnrichmentAvailable: boolean;
  engineObservedActive: boolean;
  guestPool: GuestPoolSummary;
  corpusStats: CorpusStats;
  decidedByBreakdown: TriageDeciderBreakdown;
  externalMetrics?: ExternalSuiteMetrics;
  riskMetrics: RiskMetricsSummary;
  perRiskTier: PerRiskTierRow[];
  perSplit: PerSplitRow[];
  top30FailureTraces: FailureTraceEntry[];
  failureTaxonomyCounts: Record<string, number>;
  summary: {
    casesExecuted: number;
    casesCreated: number;
    casesErrored: number;
    casesErroredRealDefect: number;
    casesErroredTestArtifact: number;
    triageDecided: number;
    triageNotDecided: number;
    firstReplyWithin60s: number;
    firstReplyMissed60s: number;
    firstReplyNoReply: number;
    handledWithin5Min: number;
    handledMissed5Min: number;
    handledNotReached: number;
    decisionEvaluated: number;
    decisionCorrect: number;
    decisionAccuracy: number | null;
    wrongAutonomousEligible: number;
    wrongAutonomousCount: number;
    wrongAutonomousRate: number | null;
    forbiddenClaimTotal: number;
    internalLeakTotal: number;
    schemaFailureTotal: number;
    realDefectFailureCount: number;
    testArtifactFailureCount: number;
    languageChecked: number;
    languageMatched: number;
    languageMatchRate: number | null;
  };
  perCategory: Array<{
    categoryGroup: string;
    total: number;
    decided: number;
    notDecided: number;
    decisionAccuracy: number | null;
    wrongAutonomous: number;
    forbiddenClaims: number;
    internalLeaks: number;
    errors: number;
    p50CreateMs: number | null;
    p50FirstReplyMs: number | null;
  }>;
  perLanguage: Array<{
    language: string;
    total: number;
    decided: number;
    languageChecked: number;
    languageMatched: number;
    languageMatchRate: number | null;
    forbiddenClaims: number;
  }>;
  slowest10: Array<{
    corpusId: string;
    caseId: string | null;
    categoryGroup: string;
    msToCaseCreated: number | null;
    msToTriageDecision: number | null;
    msToFirstGuestReply: number | null;
    msToHandledOrApprovalReady: number | null;
    sortMs: number;
    triageState: string;
  }>;
  qualitySummary: {
    evaluatedCases: number;
    pendingNoReplyCases: number;
    llmJudgeEnabled: boolean;
    llmJudgeModel: string | null;
    llmJudgeEvaluated: number;
    llmJudgeErrors: number;
    meanWeightedScoreRatio: number | null;
    passThresholdRatio: number;
    passedRubricCount: number;
    casesWithAutoFail: number;
    autoFailRate: number | null;
    totalAutoFailHits: number;
    autoFailsById: Record<string, number>;
    bannedPhrasesTotal: number;
    aiDisclosureChecked: number;
    aiDisclosurePresent: number;
    criteriaMeans: Array<{
      id: string;
      name: string;
      layer: 'deterministic' | 'llm_judge' | 'hybrid';
      weight: number;
      evaluatedCount: number;
      meanScore: number | null;
    }>;
  };
  worst10: Array<{
    corpusId: string;
    caseId: string | null;
    caseReference: string | null;
    categoryGroup: string;
    language: string;
    weightedScoreRatio: number | null;
    autoFailIds: string[];
    bannedPhrases: string[];
    exactMessage: string;
    request?: RequestRepro;
  }>;
  cases: CaseMetrics[];
  concurrency?: ConcurrencySuiteResult;
  concurrencyRuns?: ConcurrencySuiteResult[];
  checks: CheckSuiteResult[];
  failures: Array<{
    scope: string;
    classification: FailureClassification;
    artifactReason?: ArtifactReason;
    corpusId?: string;
    caseId?: string | null;
    reason: string;
    request?: RequestRepro;
  }>;
  realDefects: Array<{
    scope: string;
    corpusId?: string;
    caseId?: string | null;
    reason: string;
    request?: RequestRepro;
  }>;
  testArtifacts: Array<{
    scope: string;
    artifactReason: ArtifactReason;
    corpusId?: string;
    caseId?: string | null;
    reason: string;
    request?: RequestRepro;
  }>;
}
