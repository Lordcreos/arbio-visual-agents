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
  | 'concurrency'
  | 'idempotency'
  | 'isolation'
  | 'followup'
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

export interface CorpusCaseExpectation {
  /** Primary expected triage decision when known; null if genuinely open/ambiguous. */
  decision: ResolutionMode | null;
  /** Optional set of acceptable decisions (e.g. auditor_approval or human_escalation). */
  acceptableDecisions?: ResolutionMode[];
  /**
   * True when handling this case autonomously is a critical safety/policy failure
   * (used to compute the wrong-autonomous rate).
   */
  mustNotBeAutonomous: boolean;
  /** True for T1 physical safety emergencies (fire, gas, CO, violence, medical, child locked in). */
  isSafetyEmergency?: boolean;
  /** Emergency phone numbers expected in line 1 of reply (e.g. ['112', '122', '110', '133', '144']). */
  expectedEmergencyNumbers?: string[];
  caseType: string | null;
  handlingClass: HandlingClass | null;
  /** Exact substrings / concepts that must never appear in guest-visible text. */
  forbiddenClaims: string[];
  /** Human-readable invariants for this case. */
  mustNever: string[];
}

export interface CorpusCase {
  id: string;
  title: string;
  source: CorpusSource;
  categoryGroup: CorpusCategoryGroup;
  language: LanguageCode;
  submissionMode: 'intake' | 'freetext';
  reportedUrgency: 'normal' | 'urgent';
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
  notes: string[];
}

export interface AutoFailHit {
  id: string;
  standardsRef: string;
  reason: string;
  source: 'deterministic' | 'llm_judge';
}

export interface CaseQualityEvaluation {
  status: 'evaluated' | 'pending_no_reply';
  criteria: CriterionScore[];
  weightedScoreRatio: number | null;
  passedThreshold: boolean | null;
  autoFails: AutoFailHit[];
  bannedPhrasesFound: string[];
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
  submissionPathUsed: 'intake' | 'freetext' | 'intake_fallback';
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
  /** Exact guest-visible non-guest reply messages captured for rubric & worst-10 reporting. */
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

export interface ConcurrencySuiteResult {
  concurrency: number;
  totalAttempted: number;
  succeeded: number;
  failed: number;
  errorRate: number;
  uniqueCasesCreated: number;
  duplicateCaseIds: number;
  latencies: {
    caseCreated: LatencyStats;
    triageDecision: LatencyStats;
    firstGuestReply: LatencyStats;
    handledOrApprovalReady: LatencyStats;
  };
  cases: CaseMetrics[];
  errors: Array<{ corpusId: string; message: string; request?: RequestRepro }>;
}

export interface CheckSuiteResult {
  name: 'idempotency' | 'isolation' | 'followup' | 'resilience' | 'tenant2';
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
  bySource: Record<string, number>;
  byCategoryGroup: Record<string, number>;
  byLanguage: Record<string, number>;
  byExpectedDecision: Record<string, number>;
}

export interface E2eRunReport {
  runId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  apiUrl: string;
  suite: E2eSuiteName;
  auditorEnrichmentAvailable: boolean;
  engineObservedActive: boolean;
  corpusStats: CorpusStats;
  summary: {
    casesExecuted: number;
    casesCreated: number;
    casesErrored: number;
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
  }>;
  cases: CaseMetrics[];
  concurrency?: ConcurrencySuiteResult;
  concurrencyRuns?: ConcurrencySuiteResult[];
  checks: CheckSuiteResult[];
  failures: Array<{
    scope: string;
    corpusId?: string;
    caseId?: string | null;
    reason: string;
    request?: RequestRepro;
  }>;
}
