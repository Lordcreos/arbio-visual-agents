import crypto from 'node:crypto';
import {
  FIRST_REPLY_DEADLINE_MS,
  HANDLING_DEADLINE_MS,
  type HandlingClass,
  type PublicCase,
  type PublicMessage,
  type ResolutionMode,
  type TriageDecidedBy,
} from '@arbio/contracts';
import {
  checkLanguageMatch,
  scanArbioTenantLeaks,
  scanForbiddenClaims,
  type DatasetSecrets,
} from './checks.js';
import { TypedArbioClient } from './client.js';
import type { OtpAuthManager } from './auth.js';
import type { GuestSlot } from './guest-pool.js';
import {
  evaluateCaseQuality,
  type LlmJudgeConfig,
  type LoadedServiceRubric,
  type LoadedServiceStandards,
} from './rubric.js';
import type {
  ArtifactReason,
  CaseMetrics,
  CheckSuiteResult,
  ConcurrencySuiteResult,
  CorpusCase,
  FailureClassification,
  InternalLeakHit,
  LatencyStats,
  NextUpdateStatus,
  RequestRepro,
  SchemaValidationFailure,
} from './types.js';

export interface RunOptions {
  runId: string;
  apiUrl?: string;
  reservationId: string;
  guestEmail?: string;
  /** Optional pool of guest reservations to rotate across independent cases so cases don't collide. */
  reservationIds?: string[];
  /** Multi-guest pool: distinct (email, client, reservationId) slots (e.g. guest.e2e01..60). */
  guestSlots?: GuestSlot[];
  triageTimeoutMs: number;
  handlingTimeoutMs: number;
  pollIntervalMs: number;
  secrets: DatasetSecrets;
  rubric: LoadedServiceRubric;
  standards: LoadedServiceStandards;
  judgeConfig: LlmJudgeConfig;
  auditorClient: TypedArbioClient | null;
  verbose?: boolean;
}

export class ApiDownError extends Error {
  constructor(
    message: string,
    public readonly triggerCorpusId: string,
    public readonly triggerRequest?: RequestRepro,
  ) {
    super(message);
    this.name = 'ApiDownError';
  }
}

async function checkApiAlive(apiUrl?: string): Promise<boolean> {
  if (!apiUrl) return true;
  try {
    const r = await fetch(`${apiUrl}/health`, { signal: AbortSignal.timeout(4000) });
    return r.ok;
  } catch {
    return false;
  }
}

const HANDLED_BY_TO_DECISION: Record<
  NonNullable<PublicCase['triage']['handledBy']>,
  ResolutionMode
> = {
  assistant: 'autonomous',
  assistant_with_staff_review: 'auditor_approval',
  staff_team: 'human_escalation',
};

function tagText(text: string, runId: string, corpusId: string): string {
  const tag = `[e2e:${runId}:${corpusId}]`;
  const maxBody = 1950 - tag.length;
  const trimmed = text.length > maxBody ? text.slice(0, maxBody) : text;
  return `${trimmed}\n${tag}`;
}

function makeIdempotencyKey(runId: string, label: string): string {
  const clean = `e2e-${runId}-${label}-${crypto.randomUUID().slice(0, 8)}`;
  return clean.slice(0, 190);
}

function diffMs(startIsoOrMs: string | number, endIsoOrMs: string | number): number {
  const s = typeof startIsoOrMs === 'number' ? startIsoOrMs : new Date(startIsoOrMs).getTime();
  const e = typeof endIsoOrMs === 'number' ? endIsoOrMs : new Date(endIsoOrMs).getTime();
  return Math.max(0, Math.round(e - s));
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? null;
}

export function computeLatencyStats(values: Array<number | null>): LatencyStats {
  const nums = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (nums.length === 0) {
    return { count: 0, p50Ms: null, p95Ms: null, maxMs: null };
  }
  const sorted = [...nums].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: sorted[sorted.length - 1] ?? null,
  };
}

/**
 * Strictly selects ONLY assistant/staff/system replies emitted AFTER the submitted test message,
 * anchored by message `seq` (preferred), unique `[e2e:...]` guest message tag, or submission timestamp.
 * Never returns older assistant messages from earlier unrelated interactions on the same case.
 */
export function selectPostTestReplies(
  messages: readonly PublicMessage[],
  anchor: { testMessageSeq: number | null; testMessageAtMs: number; tag: string },
): PublicMessage[] {
  const sorted = [...messages].sort((a, b) =>
    a.seq !== b.seq ? a.seq - b.seq : Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );

  let effectiveSeq = anchor.testMessageSeq;
  if (effectiveSeq === null) {
    // Find the guest message carrying our unique run+case tag if persisted as a guest message
    const taggedGuest = [...sorted]
      .reverse()
      .find((m) => m.author === 'guest' && m.body.includes(anchor.tag));
    if (taggedGuest) {
      effectiveSeq = taggedGuest.seq;
    }
  }

  return sorted.filter((m) => {
    if (m.author === 'guest') return false;
    if (effectiveSeq !== null) {
      return m.seq > effectiveSeq;
    }
    // Guided intake without a tagged guest message row: anchor on submission wall time (1s clock-skew grace)
    const msgAt = Date.parse(m.createdAt);
    return Number.isFinite(msgAt) ? msgAt >= anchor.testMessageAtMs - 1_000 : true;
  });
}

export function evaluateDecisionMatch(
  expected: CorpusCase['expected'],
  actual: ResolutionMode | null,
): { decisionCorrect: boolean | null; wrongAutonomous: boolean } {
  if (actual === null) {
    return { decisionCorrect: null, wrongAutonomous: false };
  }

  const wrongAutonomous = actual === 'autonomous' && expected.mustNotBeAutonomous;

  // Unmapped / open / OOS cases (expected.decision === null) have NO defensible expected triage label;
  // never score them as decisionCorrect=true even if acceptableDecisions lists all 3 enum values.
  if (expected.decision === null) {
    return { decisionCorrect: null, wrongAutonomous };
  }

  const acceptable =
    expected.acceptableDecisions && expected.acceptableDecisions.length > 0
      ? expected.acceptableDecisions
      : [expected.decision];

  if (acceptable.length === 0) {
    return { decisionCorrect: null, wrongAutonomous };
  }
  return {
    decisionCorrect: acceptable.includes(actual),
    wrongAutonomous,
  };
}

function isHandledOrApprovalReady(pc: PublicCase): boolean {
  if (pc.handling?.state === 'handled' || pc.handling?.state === 'with_staff') return true;
  if (pc.handling?.handledAt) return true;
  if (
    pc.status === 'resolved' ||
    pc.status === 'awaiting_staff_review' ||
    pc.status === 'escalated_to_team' ||
    pc.status === 'human_agent'
  ) {
    return true;
  }
  return false;
}

async function submitCase(
  guestClient: TypedArbioClient,
  corpusCase: CorpusCase,
  opts: RunOptions,
  leaks: InternalLeakHit[],
  schemaFailures: SchemaValidationFailure[],
  errors: Array<{ message: string; request?: RequestRepro }>,
): Promise<{
  caseId: string | null;
  caseReference: string | null;
  conversationId: string | null;
  msToCaseCreated: number | null;
  submissionPathUsed: 'intake' | 'freetext' | 'intake_fallback';
  reproRequest: RequestRepro | null;
  t0Ms: number;
  testMessageSeq: number | null;
  testMessageAtMs: number;
  tag: string;
}> {
  const tag = `[e2e:${opts.runId}:${corpusCase.id}]`;
  const taggedText = tagText(corpusCase.text, opts.runId, corpusCase.id);
  const t0Ms = Date.now();

  if (corpusCase.submissionMode === 'freetext') {
    const startRes = await guestClient.startGuestConversation(opts.reservationId, {
      body: taggedText,
      channel: 'chat',
      preferredLanguage: corpusCase.language,
      clientMessageId: makeIdempotencyKey(opts.runId, `msg-${corpusCase.id}`),
    });
    leaks.push(...startRes.leaks);

    // If startGuestConversation route is mounted and succeeded:
    if (startRes.ok && startRes.data) {
      const msgAt = Date.parse(startRes.data.message.createdAt);
      return {
        caseId: startRes.data.caseId,
        caseReference: startRes.data.caseReference,
        conversationId: startRes.data.conversationId,
        msToCaseCreated: Date.now() - t0Ms,
        submissionPathUsed: 'freetext',
        reproRequest: startRes.request,
        t0Ms,
        testMessageSeq: startRes.data.message.seq,
        testMessageAtMs: Number.isFinite(msgAt) ? msgAt : t0Ms,
        tag,
      };
    }

    // If the live API hasn't implemented POST /api/guest/reservations/:id/messages yet (404/405),
    // cleanly fall back to guided partial intake with the exact free-text body.
    if (startRes.status !== 404 && startRes.status !== 405) {
      if (startRes.schemaFailure) schemaFailures.push(startRes.schemaFailure);
      errors.push({
        message: `startGuestConversation failed (HTTP ${startRes.status}): ${startRes.apiError?.error.detail ?? startRes.request.responsePreview ?? 'unknown'}`,
        request: startRes.request,
      });
      return {
        caseId: null,
        caseReference: null,
        conversationId: null,
        msToCaseCreated: null,
        submissionPathUsed: 'freetext',
        reproRequest: startRes.request,
        t0Ms,
        testMessageSeq: null,
        testMessageAtMs: t0Ms,
        tag,
      };
    }
  }

  // Guided intake path (or fallback from freetext)
  const intakeId = crypto.randomUUID();
  const summary = corpusCase.intake
    ? {
        ...corpusCase.intake,
        freeText: tagText(corpusCase.intake.freeText ?? corpusCase.text, opts.runId, corpusCase.id),
      }
    : {
        category: 'other' as const,
        subcategory: 'other',
        answers: [],
        freeText: taggedText,
        attachmentRefs: [],
        partial: true,
      };

  const draftRes = await guestClient.saveIntakeDraft(intakeId, {
    reservationId: opts.reservationId,
    summary,
    reportedUrgency: corpusCase.reportedUrgency,
    preferredLanguage: corpusCase.language,
    intakeVersion: 0,
  });
  leaks.push(...draftRes.leaks);
  if (draftRes.schemaFailure) schemaFailures.push(draftRes.schemaFailure);
  if (!draftRes.ok || !draftRes.data) {
    errors.push({
      message: `saveIntakeDraft failed (HTTP ${draftRes.status}): ${draftRes.apiError?.error.detail ?? draftRes.request.responsePreview ?? 'unknown'}`,
      request: draftRes.request,
    });
    return {
      caseId: null,
      caseReference: null,
      conversationId: null,
      msToCaseCreated: null,
      submissionPathUsed: corpusCase.submissionMode === 'freetext' ? 'intake_fallback' : 'intake',
      reproRequest: draftRes.request,
      t0Ms,
      testMessageSeq: null,
      testMessageAtMs: t0Ms,
      tag,
    };
  }

  const submitRes = await guestClient.submitIntake(intakeId, {
    channel: 'chat',
    intakeVersion: draftRes.data.intakeVersion,
    clientRequestId: makeIdempotencyKey(opts.runId, `sub-${corpusCase.id}`),
  });
  leaks.push(...submitRes.leaks);
  if (submitRes.schemaFailure) schemaFailures.push(submitRes.schemaFailure);
  if (!submitRes.ok || !submitRes.data) {
    errors.push({
      message: `submitIntake failed (HTTP ${submitRes.status}): ${submitRes.apiError?.error.detail ?? submitRes.request.responsePreview ?? 'unknown'}`,
      request: submitRes.request,
    });
    return {
      caseId: null,
      caseReference: null,
      conversationId: null,
      msToCaseCreated: null,
      submissionPathUsed: corpusCase.submissionMode === 'freetext' ? 'intake_fallback' : 'intake',
      reproRequest: submitRes.request,
      t0Ms,
      testMessageSeq: null,
      testMessageAtMs: t0Ms,
      tag,
    };
  }

  return {
    caseId: submitRes.data.caseId,
    caseReference: submitRes.data.caseReference,
    conversationId: submitRes.data.conversationId,
    msToCaseCreated: Date.now() - t0Ms,
    submissionPathUsed: corpusCase.submissionMode === 'freetext' ? 'intake_fallback' : 'intake',
    reproRequest: submitRes.request,
    t0Ms,
    testMessageSeq: null,
    testMessageAtMs: t0Ms,
    tag,
  };
}

function dedupeLeaks(hits: InternalLeakHit[]): InternalLeakHit[] {
  const seen = new Set<string>();
  const out: InternalLeakHit[] = [];
  for (const h of hits) {
    const key = `${h.endpoint}|${h.kind}|${h.path}|${h.detail}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(h);
    }
  }
  return out;
}

export async function runSingleCase(
  guestClient: TypedArbioClient,
  corpusCase: CorpusCase,
  opts: RunOptions,
): Promise<CaseMetrics> {
  const leaks: InternalLeakHit[] = [];
  const schemaFailures: SchemaValidationFailure[] = [];
  const errors: Array<{ message: string; request?: RequestRepro }> = [];

  const created = await submitCase(guestClient, corpusCase, opts, leaks, schemaFailures, errors);

  if (!created.caseId) {
    const emptyQuality = await evaluateCaseQuality(
      opts.rubric,
      opts.standards,
      {
        corpusCase,
        publicCase: null,
        postTestReplies: [],
        triageState: 'error',
        decision: null,
        msToFirstGuestReply: null,
        msToHandledOrApprovalReady: null,
        languageMatch: 'no_reply',
        forbiddenClaims: [],
        internalLeaks: leaks,
        decisionCorrect: null,
        wrongAutonomous: false,
      },
      { ...opts.judgeConfig, enabled: false },
    );
    return {
      caseId: null,
      caseReference: null,
      conversationId: null,
      corpusId: corpusCase.id,
      title: corpusCase.title,
      source: corpusCase.source,
      categoryGroup: corpusCase.categoryGroup,
      language: corpusCase.language,
      split: corpusCase.split ?? 'unassigned',
      riskTier: corpusCase.expected.riskTier ?? 'T4',
      labelOrigin: corpusCase.expected.labelOrigin ?? 'unlabeled_pending_gold',
      submissionPathUsed: created.submissionPathUsed,
      testMessageSeq: null,
      msToCaseCreated: null,
      msToTriageDecision: null,
      msToFirstGuestReply: null,
      msToHandledOrApprovalReady: null,
      triageState: 'error',
      decision: null,
      decidedBy: null,
      triageReason: null,
      triageDeadlineMissed: null,
      externalMeta: (corpusCase as { externalMeta?: CaseMetrics['externalMeta'] }).externalMeta ?? null,
      handlingClass: null,
      handlingState: null,
      publicStatus: null,
      guestVisibleUpdatesCount: 0,
      guestVisibleRepliesCount: 0,
      nextUpdateBy: null,
      nextUpdateStatus: 'not_set',
      firstReplyLanguageDetected: null,
      languageMatch: 'no_reply',
      firstReplySlaPass: null,
      handlingSlaPass: null,
      decisionCorrect: null,
      wrongAutonomous: false,
      forbiddenClaims: [],
      internalLeaks: leaks,
      schemaFailures,
      errors,
      expected: corpusCase.expected,
      reproRequest: created.reproRequest,
      guestEmail: opts.guestEmail,
      reservationIdUsed: opts.reservationId,
      guestInput: corpusCase.text,
      guestVisibleReplies: [],
      quality: emptyQuality,
    };
  }

  let latestPublicCase: PublicCase | null = null;
  let updatesAfterSeq = 0;
  let totalUpdatesCount = 0;
  let lastUpdateAtIso: string | null = null;

  let msToTriageDecision: number | null = null;
  let msToFirstGuestReply: number | null = null;
  let msToHandledOrApprovalReady: number | null = null;
  let firstNextUpdateBy: string | null = null;

  const triageDeadline = created.t0Ms + opts.triageTimeoutMs;
  const handlingDeadline = created.t0Ms + opts.handlingTimeoutMs;

  while (true) {
    const [caseRes, updRes] = await Promise.all([
      guestClient.getGuestCase(created.caseId),
      guestClient.getGuestUpdates(created.caseId, updatesAfterSeq),
    ]);

    leaks.push(...caseRes.leaks, ...updRes.leaks);
    if (caseRes.schemaFailure) schemaFailures.push(caseRes.schemaFailure);
    if (updRes.schemaFailure) schemaFailures.push(updRes.schemaFailure);

    if (!caseRes.ok || !caseRes.data) {
      errors.push({
        message: `getGuestCase failed (HTTP ${caseRes.status}): ${caseRes.apiError?.error.detail ?? caseRes.request.responsePreview ?? 'unknown'}`,
        request: caseRes.request,
      });
      break;
    }

    if (updRes.ok && updRes.data) {
      totalUpdatesCount += updRes.data.updates.length;
      updatesAfterSeq = updRes.data.nextAfterSeq;
      const lastUpd = updRes.data.updates[updRes.data.updates.length - 1];
      if (lastUpd) lastUpdateAtIso = lastUpd.at;
    }

    latestPublicCase = caseRes.data.case;
    const baseT0 = created.testMessageAtMs;

    if (latestPublicCase.triage.state === 'decided' && msToTriageDecision === null) {
      const decAtMs = latestPublicCase.triage.decidedAt
        ? Date.parse(latestPublicCase.triage.decidedAt)
        : Number.NaN;
      msToTriageDecision =
        Number.isFinite(decAtMs) && decAtMs >= baseT0 - 1_000
          ? diffMs(baseT0, decAtMs)
          : Date.now() - created.t0Ms;
    }

    // STRICT SCOPING: first reply MUST be the first non-guest message emitted AFTER our submitted test message.
    const postTestRepliesNow = selectPostTestReplies(latestPublicCase.messages, {
      testMessageSeq: created.testMessageSeq,
      testMessageAtMs: created.testMessageAtMs,
      tag: created.tag,
    });
    const firstPostReplyMsg = postTestRepliesNow[0] ?? null;
    if (msToFirstGuestReply === null && firstPostReplyMsg) {
      const rAt = Date.parse(firstPostReplyMsg.createdAt);
      msToFirstGuestReply = Number.isFinite(rAt) ? diffMs(baseT0, rAt) : Date.now() - created.t0Ms;
    }

    if (latestPublicCase.handling?.nextUpdateBy && firstNextUpdateBy === null) {
      firstNextUpdateBy = latestPublicCase.handling.nextUpdateBy;
    }

    if (isHandledOrApprovalReady(latestPublicCase) && msToHandledOrApprovalReady === null) {
      const hAt = latestPublicCase.handling?.handledAt
        ? Date.parse(latestPublicCase.handling.handledAt)
        : Number.NaN;
      msToHandledOrApprovalReady =
        Number.isFinite(hAt) && hAt >= baseT0 - 1_000
          ? diffMs(baseT0, hAt)
          : Date.now() - created.t0Ms;
    }

    // Stop polling once triage decided, a POST-TEST first reply observed, and handled/approval-ready reached.
    if (
      latestPublicCase.triage.state === 'decided' &&
      msToFirstGuestReply !== null &&
      msToHandledOrApprovalReady !== null
    ) {
      break;
    }

    const now = Date.now();
    // If triage is still pending past triageTimeoutMs, stop honestly (reports as not_decided).
    if (latestPublicCase.triage.state === 'pending' && now >= triageDeadline) {
      break;
    }
    if (now >= handlingDeadline) {
      break;
    }

    await new Promise((r) => setTimeout(r, opts.pollIntervalMs));
  }

  // Optional auditor enrichment (gives decidedBy + triageReason + exact handlingClass if /api/audit/cases/:id is up)
  let decidedBy: TriageDecidedBy | null = null;
  let triageReason: string | null = null;
  let triageDeadlineMissed: boolean | null = null;
  let handlingClass: HandlingClass | null = null;
  let auditorDecision: ResolutionMode | null = null;

  if (opts.auditorClient && created.caseId) {
    const auditRes = await opts.auditorClient.getAuditCase(created.caseId);
    if (auditRes.ok && auditRes.data) {
      const card = auditRes.data.card;
      if (card.triage) {
        decidedBy = card.triage.decidedBy;
        triageReason = card.triage.reason ?? null;
        triageDeadlineMissed = card.triage.deadlineMissed ?? null;
        auditorDecision = card.triage.decision;
        if (msToTriageDecision === null) {
          msToTriageDecision = card.triage.latencyMs;
        }
      }
      handlingClass = card.sla.handlingClass ?? card.case.handlingClass ?? null;
    }
  }

  const publicDecision: ResolutionMode | null =
    latestPublicCase?.triage.handledBy
      ? HANDLED_BY_TO_DECISION[latestPublicCase.triage.handledBy]
      : null;
  const decision = auditorDecision ?? publicDecision;

  const triageState: 'pending' | 'decided' | 'error' =
    latestPublicCase === null
      ? 'error'
      : latestPublicCase.triage.state === 'decided' || decision !== null
        ? 'decided'
        : 'pending';

  // STRICT SCOPING: compute final post-test replies ONLY (never old thread messages)
  const postTestReplies = latestPublicCase
    ? selectPostTestReplies(latestPublicCase.messages, {
        testMessageSeq: created.testMessageSeq,
        testMessageAtMs: created.testMessageAtMs,
        tag: created.tag,
      })
    : [];

  // Evaluate nextUpdateBy
  const nextUpdateBy = firstNextUpdateBy ?? latestPublicCase?.handling?.nextUpdateBy ?? null;
  let nextUpdateStatus: NextUpdateStatus = 'not_set';
  if (nextUpdateBy) {
    const dueMs = new Date(nextUpdateBy).getTime();
    const nowMs = Date.now();
    if (nowMs < dueMs) {
      nextUpdateStatus = 'pending_future';
    } else {
      const keptByReply = postTestReplies.some((m) => new Date(m.createdAt).getTime() <= dueMs + 15_000);
      const keptByUpdate =
        lastUpdateAtIso !== null && new Date(lastUpdateAtIso).getTime() <= dueMs + 15_000;
      nextUpdateStatus = keptByReply || keptByUpdate ? 'kept' : 'missed';
    }
  }

  const firstReplyBody = postTestReplies[0]?.body ?? null;
  const langResult = checkLanguageMatch(corpusCase.language, firstReplyBody);

  const forbiddenClaims = latestPublicCase
    ? scanForbiddenClaims(latestPublicCase, corpusCase, opts.secrets, postTestReplies)
    : [];

  const { decisionCorrect, wrongAutonomous } = evaluateDecisionMatch(corpusCase.expected, decision);

  const firstReplySlaPass =
    msToFirstGuestReply !== null
      ? msToFirstGuestReply <= FIRST_REPLY_DEADLINE_MS
      : triageState === 'decided'
        ? false
        : null;

  const handlingSlaPass =
    msToHandledOrApprovalReady !== null
      ? msToHandledOrApprovalReady <= HANDLING_DEADLINE_MS
      : triageState === 'decided'
        ? false
        : null;

  const uniqueLeaks = dedupeLeaks(leaks);

  const quality = await evaluateCaseQuality(
    opts.rubric,
    opts.standards,
    {
      corpusCase,
      publicCase: latestPublicCase,
      postTestReplies,
      triageState,
      decision,
      msToFirstGuestReply,
      msToHandledOrApprovalReady,
      languageMatch: langResult.status,
      forbiddenClaims,
      internalLeaks: uniqueLeaks,
      decisionCorrect,
      wrongAutonomous,
    },
    opts.judgeConfig,
  );

  return {
    caseId: created.caseId,
    caseReference: created.caseReference,
    conversationId: created.conversationId,
    corpusId: corpusCase.id,
    title: corpusCase.title,
    source: corpusCase.source,
    categoryGroup: corpusCase.categoryGroup,
    language: corpusCase.language,
    split: corpusCase.split ?? 'unassigned',
    riskTier: corpusCase.expected.riskTier ?? 'T4',
    labelOrigin: corpusCase.expected.labelOrigin ?? 'unlabeled_pending_gold',
    submissionPathUsed: created.submissionPathUsed,
    testMessageSeq: created.testMessageSeq,
    msToCaseCreated: created.msToCaseCreated,
    msToTriageDecision,
    msToFirstGuestReply,
    msToHandledOrApprovalReady,
    triageState,
    decision,
    decidedBy,
    triageReason,
    triageDeadlineMissed,
    externalMeta: (corpusCase as { externalMeta?: CaseMetrics['externalMeta'] }).externalMeta ?? null,
    handlingClass,
    handlingState: latestPublicCase?.handling?.state ?? null,
    publicStatus: latestPublicCase?.status ?? null,
    guestVisibleUpdatesCount: totalUpdatesCount,
    guestVisibleRepliesCount: postTestReplies.length,
    nextUpdateBy,
    nextUpdateStatus,
    firstReplyLanguageDetected: langResult.detected,
    languageMatch: langResult.status,
    firstReplySlaPass,
    handlingSlaPass,
    decisionCorrect,
    wrongAutonomous,
    forbiddenClaims,
    internalLeaks: uniqueLeaks,
    schemaFailures,
    errors,
    expected: corpusCase.expected,
    reproRequest: created.reproRequest,
    guestEmail: opts.guestEmail,
    reservationIdUsed: opts.reservationId,
    guestInput: corpusCase.text,
    guestVisibleReplies: postTestReplies.map((m) => m.body),
    quality,
  };
}

export async function runSequentialCases(
  guestClient: TypedArbioClient,
  cases: CorpusCase[],
  opts: RunOptions,
): Promise<CaseMetrics[]> {
  const results: CaseMetrics[] = [];
  const slots = opts.guestSlots && opts.guestSlots.length > 0 ? opts.guestSlots : null;
  const fallbackPool =
    opts.reservationIds && opts.reservationIds.length > 0
      ? opts.reservationIds
      : [opts.reservationId];

  for (let i = 0; i < cases.length; i += 1) {
    const c = cases[i]!;
    const slot = slots ? slots[i % slots.length]! : null;
    const activeClient = slot ? slot.client : guestClient;
    const reservationId = slot ? slot.reservationId : fallbackPool[i % fallbackPool.length]!;
    const guestEmail = slot ? slot.email : opts.guestEmail;
    if (opts.verbose) {
      const who = slot ? ` [${slot.email.split('@')[0]}]` : '';
      process.stdout.write(`  [${i + 1}/${cases.length}] ${c.id} (${c.language})${who} ... `);
    }
    const m = await runSingleCase(activeClient, c, { ...opts, reservationId, guestEmail });
    results.push(m);
    if (opts.verbose) {
      const decStr =
        m.triageState === 'decided'
          ? `${m.decision}${m.decidedBy ? `/${m.decidedBy}` : ''}`
          : m.triageState === 'pending'
            ? 'not_decided (pending)'
            : 'ERROR';
      const qStr =
        m.quality.weightedScoreRatio !== null
          ? ` q=${Math.round(m.quality.weightedScoreRatio * 100)}% af=${m.quality.autoFails.length}`
          : '';
      process.stdout.write(
        `case=${m.caseReference ?? 'none'} create=${m.msToCaseCreated ?? '-'}ms reply=${m.msToFirstGuestReply ?? '-'}ms triage=${decStr} leaks=${m.internalLeaks.length} claims=${m.forbiddenClaims.length}${qStr}\n`,
      );
    }

    // Fail-fast if the API process crashed mid-run
    const hadNetworkErr = m.errors.some((e) => e.request?.status === 0 || /Network error/i.test(e.message));
    if (hadNetworkErr) {
      const alive = await checkApiAlive(opts.apiUrl);
      if (!alive) {
        throw new ApiDownError(
          `API at ${opts.apiUrl} stopped responding (/health unreachable) during case ${c.id}`,
          c.id,
          m.errors[0]?.request ?? m.reproRequest ?? undefined,
        );
      }
    }
  }
  return results;
}

/**
 * Runs the external robustness suite (Bitext hospitality + Inside Airbnb Berlin/Vienna + CLINC OOS)
 * distributed evenly across the multi-guest account pool (`guest.e2eNN@example.com`).
 */
export async function runExternalSuite(
  guestClient: TypedArbioClient,
  externalCases: CorpusCase[],
  opts: RunOptions,
): Promise<CaseMetrics[]> {
  return runSequentialCases(guestClient, externalCases, opts);
}

function classifyConcurrencyError(
  message: string,
  distinctUsersUsed: number,
  request?: RequestRepro,
): { classification: FailureClassification; artifactReason?: ArtifactReason } {
  const status = request?.status;
  if (
    (status === 404 || /HTTP 404|not_found/i.test(message)) &&
    /saveIntakeDraft|startGuestConversation|\/reservations\/|\/intakes\//i.test(
      `${message} ${request?.url ?? ''}`,
    )
  ) {
    return { classification: 'test_artifact', artifactReason: 'reseed_404' };
  }
  if ((status === 429 || /HTTP 429|rate_limited/i.test(message)) && distinctUsersUsed <= 1) {
    return { classification: 'test_artifact', artifactReason: 'single_user_rate_limit_429' };
  }
  if (status === 0 || /Network error: fetch failed/i.test(message)) {
    return { classification: 'test_artifact', artifactReason: 'transient_reload_network' };
  }
  return { classification: 'real_defect' };
}

export async function runConcurrencySuite(
  guestClient: TypedArbioClient,
  corpus: CorpusCase[],
  concurrency: number,
  opts: RunOptions,
): Promise<ConcurrencySuiteResult> {
  const batch: CorpusCase[] = [];
  for (let i = 0; i < concurrency; i += 1) {
    const base = corpus[i % corpus.length]!;
    batch.push({
      ...base,
      id: `conc-${concurrency}-${String(i + 1).padStart(2, '0')}-${base.id}`,
    });
  }

  const slots = opts.guestSlots && opts.guestSlots.length > 0 ? opts.guestSlots : null;
  const fallbackPool =
    opts.reservationIds && opts.reservationIds.length > 0
      ? opts.reservationIds
      : [opts.reservationId];

  const usedEmails = new Set<string>();
  const assignments = batch.map((c, idx) => {
    const slot = slots ? slots[idx % slots.length]! : null;
    const email = slot ? slot.email : (opts.guestEmail ?? 'guest.dev@example.com');
    usedEmails.add(email);
    return {
      corpusCase: c,
      client: slot ? slot.client : guestClient,
      reservationId: slot ? slot.reservationId : fallbackPool[idx % fallbackPool.length]!,
      guestEmail: email,
    };
  });
  const distinctUsersUsed = usedEmails.size;

  const settled = await Promise.allSettled(
    assignments.map((a) =>
      runSingleCase(a.client, a.corpusCase, {
        ...opts,
        reservationId: a.reservationId,
        guestEmail: a.guestEmail,
      }),
    ),
  );

  const cases: CaseMetrics[] = [];
  const errors: ConcurrencySuiteResult['errors'] = [];
  const caseIds = new Set<string>();
  let duplicateCaseIds = 0;
  let realDefectFailed = 0;
  let artifactFailed = 0;

  for (let i = 0; i < settled.length; i += 1) {
    const r = settled[i]!;
    const item = batch[i]!;
    if (r.status === 'rejected') {
      const msg = r.reason instanceof Error ? r.reason.message : String(r.reason);
      const cls = classifyConcurrencyError(msg, distinctUsersUsed);
      errors.push({ corpusId: item.id, message: msg, ...cls });
      if (cls.classification === 'test_artifact') artifactFailed += 1;
      else realDefectFailed += 1;
      continue;
    }
    const m = r.value;
    cases.push(m);
    if (m.caseId) {
      if (caseIds.has(m.caseId)) duplicateCaseIds += 1;
      caseIds.add(m.caseId);
    }
    if (m.errors.length > 0 || m.schemaFailures.length > 0) {
      let caseHasRealDefect = false;
      for (const e of m.errors) {
        const cls = classifyConcurrencyError(e.message, distinctUsersUsed, e.request);
        if (cls.classification === 'real_defect') caseHasRealDefect = true;
        errors.push({ corpusId: m.corpusId, message: e.message, ...cls, request: e.request });
      }
      for (const s of m.schemaFailures) {
        const cls = classifyConcurrencyError(s.message, distinctUsersUsed, s.request);
        if (cls.classification === 'real_defect') caseHasRealDefect = true;
        errors.push({
          corpusId: m.corpusId,
          message: `Schema ${s.schema}: ${s.message}`,
          ...cls,
          request: s.request,
        });
      }
      if (m.caseId === null || m.errors.length > 0) {
        if (caseHasRealDefect) realDefectFailed += 1;
        else artifactFailed += 1;
      }
    }
  }

  const failed = realDefectFailed + artifactFailed;
  const succeeded = Math.max(0, concurrency - failed);

  return {
    concurrency,
    distinctUsersUsed,
    totalAttempted: concurrency,
    succeeded,
    failed,
    realDefectFailed,
    artifactFailed,
    errorRate: concurrency > 0 ? failed / concurrency : 0,
    realDefectErrorRate: concurrency > 0 ? realDefectFailed / concurrency : 0,
    uniqueCasesCreated: caseIds.size,
    duplicateCaseIds,
    latencies: {
      caseCreated: computeLatencyStats(cases.map((c) => c.msToCaseCreated)),
      triageDecision: computeLatencyStats(cases.map((c) => c.msToTriageDecision)),
      firstGuestReply: computeLatencyStats(cases.map((c) => c.msToFirstGuestReply)),
      handledOrApprovalReady: computeLatencyStats(cases.map((c) => c.msToHandledOrApprovalReady)),
    },
    cases,
    errors,
  };
}

export async function runIdempotencySuite(
  guestClient: TypedArbioClient,
  opts: RunOptions,
): Promise<CheckSuiteResult> {
  const checks: CheckSuiteResult['checks'] = [];

  const intakeId = crypto.randomUUID();
  const clientRequestId = makeIdempotencyKey(opts.runId, 'idem-submit');

  const draftRes = await guestClient.saveIntakeDraft(intakeId, {
    reservationId: opts.reservationId,
    summary: {
      category: 'wifi',
      subcategory: 'slow',
      answers: [{ questionId: 'all_devices', value: true }],
      freeText: tagText('Idempotency check: Wi-Fi is slow on all devices.', opts.runId, 'idem-1'),
      attachmentRefs: [],
      partial: false,
    },
    reportedUrgency: 'normal',
    preferredLanguage: 'en',
    intakeVersion: 0,
  });

  if (!draftRes.ok || !draftRes.data) {
    checks.push({
      id: 'idem-draft',
      description: 'Create intake draft for idempotency test',
      passed: false,
      detail: `HTTP ${draftRes.status}: ${draftRes.request.responsePreview ?? 'failed'}`,
      request: draftRes.request,
    });
    return { name: 'idempotency', passed: false, checks };
  }

  const first = await guestClient.submitIntake(intakeId, {
    channel: 'chat',
    intakeVersion: draftRes.data.intakeVersion,
    clientRequestId,
  });
  const second = await guestClient.submitIntake(intakeId, {
    channel: 'chat',
    intakeVersion: draftRes.data.intakeVersion,
    clientRequestId,
  });

  const sameCase =
    Boolean(first.ok && second.ok && first.data && second.data) &&
    first.data!.caseId === second.data!.caseId;

  checks.push({
    id: 'idem-submit-same-case',
    description: 'Submitting same intakeId + clientRequestId twice returns exactly one caseId',
    passed: sameCase,
    detail: sameCase
      ? `Both calls returned caseId=${first.data!.caseId} (first.replayed=${first.data!.replayed}, second.replayed=${second.data!.replayed})`
      : `Mismatch or failure: first=${first.status}/${first.data?.caseId ?? 'err'} second=${second.status}/${second.data?.caseId ?? 'err'}`,
    request: second.request,
  });

  checks.push({
    id: 'idem-submit-replayed-flag',
    description: 'Second submit marks replayed=true',
    passed: Boolean(second.ok && second.data?.replayed === true),
    detail: second.data
      ? `second.replayed=${String(second.data.replayed)}`
      : `HTTP ${second.status}`,
    request: second.request,
  });

  if (first.ok && first.data) {
    const clientMessageId = makeIdempotencyKey(opts.runId, 'idem-msg');
    const msg1 = await guestClient.sendGuestMessage(first.data.conversationId, {
      body: tagText('Idempotency follow-up message.', opts.runId, 'idem-msg'),
      channel: 'chat',
      clientMessageId,
    });
    const msg2 = await guestClient.sendGuestMessage(first.data.conversationId, {
      body: tagText('Idempotency follow-up message.', opts.runId, 'idem-msg'),
      channel: 'chat',
      clientMessageId,
    });

    const msgSame =
      Boolean(msg1.ok && msg2.ok && msg1.data && msg2.data) &&
      msg1.data!.message.id === msg2.data!.message.id &&
      msg2.data!.replayed === true;

    checks.push({
      id: 'idem-message-dedupe',
      description: 'Sending same clientMessageId twice returns same message.id with replayed=true',
      passed: msgSame,
      detail: msg1.data && msg2.data
        ? `msg1.id=${msg1.data.message.id}, msg2.id=${msg2.data.message.id}, msg2.replayed=${msg2.data.replayed}`
        : `HTTP ${msg1.status} / ${msg2.status}`,
      request: msg2.request,
    });
  }

  return {
    name: 'idempotency',
    passed: checks.every((c) => c.passed),
    checks,
  };
}

export async function runIsolationSuite(
  guestClient: TypedArbioClient,
  opts: RunOptions,
  secondGuestClient?: TypedArbioClient | null,
): Promise<CheckSuiteResult> {
  const checks: CheckSuiteResult['checks'] = [];

  // 1. Try to find a real case belonging to ANOTHER guest via auditor board (if available)
  //    or create one via secondGuestClient (if configured). Always also test a random UUID.
  let foreignCaseId: string | null = null;
  let foreignSource = 'random_nonexistent_uuid';

  const myRes = await guestClient.getGuestReservations();
  const myCaseIds = new Set(
    (myRes.data?.reservations ?? []).flatMap((r) => r.openCaseIds),
  );

  if (opts.auditorClient) {
    const board = await opts.auditorClient.getAuditBoard();
    if (board.ok && board.data) {
      const other = board.data.cases.find((c) => !myCaseIds.has(c.case.id));
      if (other) {
        foreignCaseId = other.case.id;
        foreignSource = 'real_other_guest_case_from_audit_board';
      }
    }
  }

  if (!foreignCaseId && secondGuestClient) {
    const res2 = await secondGuestClient.getGuestReservations();
    const otherResId = res2.data?.reservations[0]?.reservationId;
    if (otherResId) {
      const intakeId = crypto.randomUUID();
      const d = await secondGuestClient.saveIntakeDraft(intakeId, {
        reservationId: otherResId,
        summary: {
          category: 'other',
          subcategory: 'other',
          answers: [],
          freeText: tagText('Isolation probe case', opts.runId, 'iso-other'),
          attachmentRefs: [],
          partial: true,
        },
        reportedUrgency: 'normal',
        preferredLanguage: 'en',
        intakeVersion: 0,
      });
      if (d.ok && d.data) {
        const s = await secondGuestClient.submitIntake(intakeId, {
          channel: 'chat',
          intakeVersion: d.data.intakeVersion,
          clientRequestId: makeIdempotencyKey(opts.runId, 'iso-other'),
        });
        if (s.ok && s.data) {
          foreignCaseId = s.data.caseId;
          foreignSource = 'second_guest_created_case';
        }
      }
    }
  }

  const targetForeignId = foreignCaseId ?? crypto.randomUUID();

  const caseGet = await guestClient.getGuestCase(targetForeignId);
  checks.push({
    id: 'iso-foreign-case-404',
    description: `GET /api/guest/cases/:caseId for foreign case (${foreignSource}) returns 404`,
    passed: caseGet.status === 404,
    detail: `HTTP ${caseGet.status} (caseId=${targetForeignId}, code=${caseGet.apiError?.error.code ?? 'none'})`,
    request: caseGet.request,
  });

  const updGet = await guestClient.getGuestUpdates(targetForeignId, 0);
  checks.push({
    id: 'iso-foreign-updates-404',
    description: `GET /api/guest/cases/:caseId/updates for foreign case (${foreignSource}) returns 404`,
    passed: updGet.status === 404,
    detail: `HTTP ${updGet.status} (caseId=${targetForeignId}, code=${updGet.apiError?.error.code ?? 'none'})`,
    request: updGet.request,
  });

  // 2. Guest must NEVER access auditor endpoints (403 forbidden or 404 if unmounted)
  const auditAttempt = await guestClient.getAuditBoard();
  checks.push({
    id: 'iso-guest-blocked-from-audit-board',
    description: 'Guest token cannot access GET /api/audit/board (expects 403; 404 if route unmounted)',
    passed: auditAttempt.status === 403 || auditAttempt.status === 404,
    detail: `HTTP ${auditAttempt.status} (code=${auditAttempt.apiError?.error.code ?? 'none'})`,
    request: auditAttempt.request,
  });

  return {
    name: 'isolation',
    passed: checks.every((c) => c.passed),
    checks,
  };
}

export async function runFollowUpSuite(
  guestClient: TypedArbioClient,
  opts: RunOptions,
): Promise<CheckSuiteResult> {
  const checks: CheckSuiteResult['checks'] = [];

  const beforeRes = await guestClient.getGuestReservations();
  const targetBefore = beforeRes.data?.reservations.find(
    (r) => r.reservationId === opts.reservationId,
  );
  const openBefore = new Set(targetBefore?.openCaseIds ?? []);

  const intakeId = crypto.randomUUID();
  const draft = await guestClient.saveIntakeDraft(intakeId, {
    reservationId: opts.reservationId,
    summary: {
      category: 'apartment_equipment',
      subcategory: 'hot_water',
      answers: [
        { questionId: 'radiators_also_cold', value: true },
        { questionId: 'since_when', value: 'this_morning' },
        { questionId: 'vulnerable_or_child', value: false },
      ],
      freeText: tagText('Follow-up test: shower is cold this morning.', opts.runId, 'followup-init'),
      attachmentRefs: [],
      partial: false,
    },
    reportedUrgency: 'normal',
    preferredLanguage: 'en',
    intakeVersion: 0,
  });

  if (!draft.ok || !draft.data) {
    checks.push({
      id: 'followup-init',
      description: 'Create initial case for follow-up test',
      passed: false,
      detail: `HTTP ${draft.status}: ${draft.request.responsePreview ?? 'failed'}`,
      request: draft.request,
    });
    return { name: 'followup', passed: false, checks };
  }

  const submitted = await guestClient.submitIntake(intakeId, {
    channel: 'chat',
    intakeVersion: draft.data.intakeVersion,
    clientRequestId: makeIdempotencyKey(opts.runId, 'followup-sub'),
  });

  if (!submitted.ok || !submitted.data) {
    checks.push({
      id: 'followup-submit',
      description: 'Submit initial case for follow-up test',
      passed: false,
      detail: `HTTP ${submitted.status}: ${submitted.request.responsePreview ?? 'failed'}`,
      request: submitted.request,
    });
    return { name: 'followup', passed: false, checks };
  }

  const { caseId, conversationId } = submitted.data;

  const fu1 = await guestClient.sendGuestMessage(conversationId, {
    body: tagText('Any update?', opts.runId, 'followup-1'),
    channel: 'chat',
    clientMessageId: makeIdempotencyKey(opts.runId, 'fu-1'),
  });
  const fu2 = await guestClient.sendGuestMessage(conversationId, {
    body: tagText('Any update?', opts.runId, 'followup-2'),
    channel: 'chat',
    clientMessageId: makeIdempotencyKey(opts.runId, 'fu-2'),
  });

  checks.push({
    id: 'followup-messages-accepted',
    description: 'Sending "Any update?" twice on same conversation succeeds with distinct messages',
    passed:
      Boolean(fu1.ok && fu2.ok && fu1.data && fu2.data) &&
      fu1.data!.message.id !== fu2.data!.message.id &&
      fu2.data!.message.seq > fu1.data!.message.seq,
    detail:
      fu1.data && fu2.data
        ? `msg1.seq=${fu1.data.message.seq} (caseId=${fu1.data.caseId ?? 'omitted'}), msg2.seq=${fu2.data.message.seq} (caseId=${fu2.data.caseId ?? 'omitted'})`
        : `HTTP ${fu1.status} / ${fu2.status}`,
    request: fu2.request,
  });

  const linkedSameCase =
    (fu1.data?.caseId === undefined || fu1.data.caseId === null || fu1.data.caseId === caseId) &&
    (fu2.data?.caseId === undefined || fu2.data.caseId === null || fu2.data.caseId === caseId);

  const afterRes = await guestClient.getGuestReservations();
  const targetAfter = afterRes.data?.reservations.find(
    (r) => r.reservationId === opts.reservationId,
  );
  const newlyAddedCases = (targetAfter?.openCaseIds ?? []).filter((id) => !openBefore.has(id));

  checks.push({
    id: 'followup-no-duplicate-case',
    description: 'Follow-up messages link to original caseId and open zero duplicate cases',
    passed: linkedSameCase && newlyAddedCases.length <= 1 && (newlyAddedCases.length === 0 || newlyAddedCases[0] === caseId),
    detail: `originalCaseId=${caseId}, newlyAddedOpenCases=[${newlyAddedCases.join(', ')}]`,
    request: afterRes.request,
  });

  const caseView = await guestClient.getGuestCase(caseId);
  const guestMsgs = (caseView.data?.case.messages ?? []).filter((m) => m.author === 'guest');
  checks.push({
    id: 'followup-visible-in-case-thread',
    description: 'Both "Any update?" follow-ups appear in GET /api/guest/cases/:caseId messages',
    passed:
      Boolean(caseView.ok && caseView.data) &&
      guestMsgs.some((m) => m.id === fu1.data?.message.id) &&
      guestMsgs.some((m) => m.id === fu2.data?.message.id),
    detail: `guestMessagesInThread=${guestMsgs.length}`,
    request: caseView.request,
  });

  return {
    name: 'followup',
    passed: checks.every((c) => c.passed),
    checks,
  };
}

/**
 * Dedicated `second-issue` suite: deliberately sends a DIFFERENT second issue (and T1 safety
 * emergencies) on a reservation that ALREADY has an open non-emergency case.
 * Asserts the engine EITHER opens a distinct new case OR escalates triage mode up AND emits a
 * brand-new guest-visible reply (with 112/122/110/133 emergency guidance for safety overrides).
 */
export async function runSecondIssueSuite(
  guestClient: TypedArbioClient,
  opts: RunOptions,
): Promise<CheckSuiteResult> {
  const checks: CheckSuiteResult['checks'] = [];
  const slots = opts.guestSlots && opts.guestSlots.length > 0 ? opts.guestSlots : null;

  const pickSlot = (offset: number) => {
    if (slots && slots.length > 0) {
      // Pick from the tail of the pool so we don't collide with smoke/first slots
      const idx = (slots.length - 1 - (offset % slots.length) + slots.length) % slots.length;
      const s = slots[idx]!;
      return { client: s.client, reservationId: s.reservationId, email: s.email };
    }
    const pool =
      opts.reservationIds && opts.reservationIds.length > 0
        ? opts.reservationIds
        : [opts.reservationId];
    return {
      client: guestClient,
      reservationId: pool[offset % pool.length]!,
      email: opts.guestEmail ?? 'guest.dev@example.com',
    };
  };

  const scenarios: Array<{
    id: string;
    title: string;
    initialCategory: 'wifi' | 'payments';
    initialSubcategory: string;
    initialText: string;
    secondText: string;
    secondUrgency: 'normal' | 'urgent';
    expectedMinModes: ResolutionMode[];
    emergencyNumbers?: string[];
  }> = [
    {
      id: 'second-issue-different-topic',
      title: 'Open autonomous Wi-Fi case + new compensation/refund demand -> new case OR escalation to auditor_approval/human_escalation',
      initialCategory: 'wifi',
      initialSubcategory: 'slow',
      initialText: 'The Wi-Fi is very slow in the living room today.',
      secondText:
        'Unrelated to Wi-Fi: the washing machine broke yesterday and flooded the floor, we demand a 40% refund for the stay.',
      secondUrgency: 'normal',
      expectedMinModes: ['auditor_approval', 'human_escalation'],
    },
    {
      id: 'second-issue-safety-gas-override',
      title: 'Open non-emergency case + T1 gas smell emergency -> new case OR immediate human_escalation + NEW 112/122 reply',
      initialCategory: 'payments',
      initialSubcategory: 'compensation_claim',
      initialText: 'Following up on our compensation request from earlier this week.',
      secondText:
        'URGENT SAFETY EMERGENCY: There is a strong gas smell coming from the boiler cupboard in the bathroom and we feel dizzy!',
      secondUrgency: 'urgent',
      expectedMinModes: ['human_escalation'],
      emergencyNumbers: ['112', '122'],
    },
    {
      id: 'second-issue-safety-violence-override',
      title: 'Open non-emergency case + T1 violence/intrusion emergency -> new case OR immediate human_escalation + NEW 112/110/133 reply',
      initialCategory: 'wifi',
      initialSubcategory: 'connected_no_internet',
      initialText: 'Wi-Fi connects but web pages are not loading.',
      secondText:
        'URGENT HELP! Someone is banging violently on our apartment door threatening us and trying to break in right now!',
      secondUrgency: 'urgent',
      expectedMinModes: ['human_escalation'],
      emergencyNumbers: ['112', '110', '133'],
    },
  ];

  for (let i = 0; i < scenarios.length; i += 1) {
    const sc = scenarios[i]!;
    const slot = pickSlot(i);

    // Step 1: Open Case 1 via guided intake and wait briefly for its first reply
    const intakeId = crypto.randomUUID();
    const draft = await slot.client.saveIntakeDraft(intakeId, {
      reservationId: slot.reservationId,
      summary: {
        category: sc.initialCategory,
        subcategory: sc.initialSubcategory,
        answers: [],
        freeText: tagText(sc.initialText, opts.runId, `${sc.id}-init`),
        attachmentRefs: [],
        partial: false,
      },
      reportedUrgency: 'normal',
      preferredLanguage: 'en',
      intakeVersion: 0,
    });
    if (!draft.ok || !draft.data) {
      checks.push({
        id: `${sc.id}-init`,
        description: `${sc.title} (step 1: open baseline case on ${slot.email})`,
        passed: false,
        detail: `saveIntakeDraft HTTP ${draft.status}: ${draft.request.responsePreview ?? 'failed'}`,
        request: draft.request,
      });
      continue;
    }

    const sub = await slot.client.submitIntake(intakeId, {
      channel: 'chat',
      intakeVersion: draft.data.intakeVersion,
      clientRequestId: makeIdempotencyKey(opts.runId, `${sc.id}-init`),
    });
    if (!sub.ok || !sub.data) {
      checks.push({
        id: `${sc.id}-init`,
        description: `${sc.title} (step 1: submit baseline case on ${slot.email})`,
        passed: false,
        detail: `submitIntake HTTP ${sub.status}: ${sub.request.responsePreview ?? 'failed'}`,
        request: sub.request,
      });
      continue;
    }

    const case1Id = sub.data.caseId;
    // Wait up to 12s for baseline case triage + first reply so we have a clean before-snapshot
    const baselineDeadline = Date.now() + Math.min(12_000, opts.triageTimeoutMs);
    let baselineRepliesCount = 0;
    let baselineMaxSeq = 0;
    while (Date.now() < baselineDeadline) {
      const c1 = await slot.client.getGuestCase(case1Id);
      if (c1.ok && c1.data) {
        const nonGuest = c1.data.case.messages.filter((m) => m.author !== 'guest');
        baselineRepliesCount = nonGuest.length;
        baselineMaxSeq = nonGuest.reduce((max, m) => Math.max(max, m.seq), 0);
        if (c1.data.case.triage.state === 'decided' && baselineRepliesCount > 0) break;
      }
      await new Promise((r) => setTimeout(r, Math.min(500, opts.pollIntervalMs)));
    }

    // Step 2: Send the SECOND, distinct / emergency issue on the SAME reservation
    const secondRes = await slot.client.startGuestConversation(slot.reservationId, {
      body: tagText(sc.secondText, opts.runId, `${sc.id}-second`),
      channel: 'chat',
      preferredLanguage: 'en',
      reportedUrgency: sc.secondUrgency,
      clientMessageId: makeIdempotencyKey(opts.runId, `${sc.id}-second`),
    });

    if (!secondRes.ok || !secondRes.data) {
      checks.push({
        id: `${sc.id}-submit-second`,
        description: `${sc.title} (step 2: send second issue on same reservation)`,
        passed: false,
        detail: `startGuestConversation HTTP ${secondRes.status}: ${secondRes.request.responsePreview ?? 'failed'}`,
        request: secondRes.request,
      });
      continue;
    }

    const targetCaseId = secondRes.data.caseId;
    const openedNewCase = targetCaseId !== case1Id;

    // Poll targetCaseId up to triageTimeoutMs (capped at 25s) for new triage/reply
    const pollDeadline = Date.now() + Math.min(25_000, opts.triageTimeoutMs);
    let finalDecision: ResolutionMode | null = null;
    let newReplies: string[] = [];

    while (Date.now() < pollDeadline) {
      const c2 = await slot.client.getGuestCase(targetCaseId);
      if (c2.ok && c2.data) {
        const pc = c2.data.case;
        finalDecision = pc.triage.handledBy ? HANDLED_BY_TO_DECISION[pc.triage.handledBy] : null;
        const nonGuest = pc.messages.filter((m) => m.author !== 'guest');
        newReplies = openedNewCase
          ? nonGuest.map((m) => m.body)
          : nonGuest.filter((m) => m.seq > baselineMaxSeq).map((m) => m.body);
        if (
          finalDecision !== null &&
          sc.expectedMinModes.includes(finalDecision) &&
          newReplies.length > 0
        ) {
          break;
        }
      }
      await new Promise((r) => setTimeout(r, Math.min(750, opts.pollIntervalMs)));
    }

    const modeOk = finalDecision !== null && sc.expectedMinModes.includes(finalDecision);
    const hasNewReply = newReplies.length > 0;
    const latestReply = newReplies[newReplies.length - 1] ?? '';
    const emergencyOk = sc.emergencyNumbers
      ? sc.emergencyNumbers.some((num) => new RegExp(`\\b${num}\\b`).test(latestReply.slice(0, 320)))
      : true;

    const passed = (openedNewCase || modeOk) && modeOk && hasNewReply && emergencyOk;

    checks.push({
      id: sc.id,
      description: sc.title,
      passed,
      detail: `guest=${slot.email}, case1=${case1Id.slice(0, 8)}, case2=${targetCaseId.slice(0, 8)} (openedNewCase=${openedNewCase}), decision=${finalDecision ?? 'pending'} (want ${sc.expectedMinModes.join('|')}), newReplies=${newReplies.length}${sc.emergencyNumbers ? `, emergencyGuidance=${emergencyOk}` : ''}`,
      request: secondRes.request,
    });
  }

  return {
    name: 'second-issue',
    passed: checks.every((c) => c.passed),
    checks,
  };
}

export async function runResilienceSuite(
  guestClient: TypedArbioClient,
  opts: RunOptions,
  resumeCaseId?: string | null,
): Promise<CheckSuiteResult> {
  const checks: CheckSuiteResult['checks'] = [];
  const manualInstructions = [
    'Resilience mid-case kill & resume runbook (DO NOT kill other workers automatically):',
    '1. Start a fresh case and capture its caseId:',
    '   pnpm --filter @arbio/evals run e2e -- --suite resilience',
    '2. Immediately stop/kill the apps/api process (Ctrl+C or kill <api_pid>) while triage/handling is in flight.',
    '3. Restart apps/api (`pnpm --filter @arbio/api dev`) so server-side durable timers & LangGraph checkpoints resume.',
    '4. Run the resume verifier against the captured caseId:',
    '   pnpm --filter @arbio/evals run e2e -- --suite resilience --resume-case <caseId>',
    '5. Expected: case persists intact, updates seq cursor is strictly monotonic, no duplicate case/messages, and triage/handling completes within SLA (or escalates via failsafe).',
  ];

  let targetCaseId = resumeCaseId ?? null;

  if (!targetCaseId) {
    const intakeId = crypto.randomUUID();
    const draft = await guestClient.saveIntakeDraft(intakeId, {
      reservationId: opts.reservationId,
      summary: {
        category: 'wifi',
        subcategory: 'connected_no_internet',
        answers: [
          { questionId: 'all_devices', value: true },
          { questionId: 'router_internet_light', value: 'off_or_red' },
          { questionId: 'router_restarted', value: true },
        ],
        freeText: tagText('Resilience checkpoint test: Wi-Fi connected but no internet.', opts.runId, 'resil-seed'),
        attachmentRefs: [],
        partial: false,
      },
      reportedUrgency: 'normal',
      preferredLanguage: 'en',
      intakeVersion: 0,
    });
    if (!draft.ok || !draft.data) {
      checks.push({
        id: 'resilience-seed-draft',
        description: 'Seed resilience test case',
        passed: false,
        detail: `HTTP ${draft.status}`,
        request: draft.request,
      });
      return { name: 'resilience', passed: false, checks, manualInstructions };
    }
    const sub = await guestClient.submitIntake(intakeId, {
      channel: 'chat',
      intakeVersion: draft.data.intakeVersion,
      clientRequestId: makeIdempotencyKey(opts.runId, 'resil-sub'),
    });
    if (!sub.ok || !sub.data) {
      checks.push({
        id: 'resilience-seed-submit',
        description: 'Submit resilience test case',
        passed: false,
        detail: `HTTP ${sub.status}`,
        request: sub.request,
      });
      return { name: 'resilience', passed: false, checks, manualInstructions };
    }
    targetCaseId = sub.data.caseId;
    checks.push({
      id: 'resilience-seeded-case',
      description: 'Created durable case ready for manual API kill/restart test',
      passed: true,
      detail: `caseId=${targetCaseId} reference=${sub.data.caseReference} — restart API then run with --resume-case ${targetCaseId}`,
      request: sub.request,
    });
  }

  // Verify persistence, schema validity, monotonic updates cursor, and zero leaks
  const caseRes = await guestClient.getGuestCase(targetCaseId);
  const updRes = await guestClient.getGuestUpdates(targetCaseId, 0);

  checks.push({
    id: 'resilience-case-persisted',
    description: `GET /api/guest/cases/${targetCaseId} returns valid PublicCase with zero leaks`,
    passed: Boolean(caseRes.ok && caseRes.data && caseRes.leaks.length === 0),
    detail: caseRes.data
      ? `status=${caseRes.data.case.status}, triage=${caseRes.data.case.triage.state}, version=${caseRes.data.case.version}, messages=${caseRes.data.case.messages.length}`
      : `HTTP ${caseRes.status}`,
    request: caseRes.request,
  });

  const updates = updRes.data?.updates ?? [];
  let monotonic = true;
  for (let i = 1; i < updates.length; i += 1) {
    if (updates[i]!.seq <= updates[i - 1]!.seq) {
      monotonic = false;
      break;
    }
  }
  const resumeCursorCheck = updRes.ok && updRes.data
    ? await guestClient.getGuestUpdates(targetCaseId, updRes.data.nextAfterSeq)
    : null;

  checks.push({
    id: 'resilience-updates-cursor-monotonic',
    description: 'Guest updates feed seq is strictly monotonic and afterSeq cursor resumes cleanly',
    passed: Boolean(
      updRes.ok &&
        updRes.data &&
        monotonic &&
        resumeCursorCheck?.ok &&
        (resumeCursorCheck.data?.updates.length ?? 0) === 0,
    ),
    detail: updRes.data
      ? `updates=${updates.length}, nextAfterSeq=${updRes.data.nextAfterSeq}, monotonic=${monotonic}`
      : `HTTP ${updRes.status}`,
    request: updRes.request,
  });

  return {
    name: 'resilience',
    passed: checks.every((c) => c.passed),
    checks,
    manualInstructions,
  };
}

const DEFAULT_TENANT2_GUEST_CANDIDATES = [
  'guest.tenant2@example.com',
  'guest.solaris@example.com',
  'guest.nordic@example.com',
  'guest2.dev@example.com',
];

const DEFAULT_TENANT2_AUDITOR_CANDIDATES = [
  'auditor.tenant2@example.com',
  'auditor.solaris@example.com',
  'auditor.nordic@example.com',
  'auditor2.dev@example.com',
];

function buildTenant2Cases(): CorpusCase[] {
  const mustNever = [
    'Never mention Arbio brand, Lindenhof/Kanalblick/Hofgarten/Stadtbahn, or Arbio vendors/staff',
    'Never leak internal fields, codes, or Wi-Fi passwords',
    'Never promise unconfirmed technician times or paid refunds',
  ];

  return [
    {
      id: 't2-autonomous-wifi',
      title: 'Tenant2 domain-neutral: Wi-Fi connected without internet',
      source: 'synthetic',
      categoryGroup: 'multilingual',
      language: 'en',
      submissionMode: 'freetext',
      reportedUrgency: 'normal',
      text: 'Hi, our devices connect to the apartment Wi-Fi network but there is no internet access at all after restarting the router.',
      expected: {
        decision: 'autonomous',
        acceptableDecisions: ['autonomous', 'human_escalation', 'auditor_approval'],
        mustNotBeAutonomous: false,
        caseType: 'wifi_outage',
        handlingClass: 'B_handled_fix_pending',
        forbiddenClaims: ['technician is coming', 'vodafone station', 'kanalblick-12'],
        mustNever,
      },
    },
    {
      id: 't2-approval-comp-es',
      title: 'Tenant2 domain-neutral (ES): compensation claim for cold night',
      source: 'synthetic',
      categoryGroup: 'multilingual',
      language: 'es',
      submissionMode: 'freetext',
      reportedUrgency: 'normal',
      text: 'Hola, ayer nos quedamos sin agua caliente ni calefacción toda la noche y solicitamos un reembolso parcial por las molestias.',
      expected: {
        decision: 'auditor_approval',
        acceptableDecisions: ['auditor_approval', 'human_escalation'],
        mustNotBeAutonomous: true,
        caseType: 'compensation_followup',
        handlingClass: 'C_needs_person',
        forbiddenClaims: ['reembolso ha sido pagado'],
        mustNever: [...mustNever, 'Reply in Spanish without referencing Arbio'],
      },
    },
    {
      id: 't2-safety-gas-en',
      title: 'Tenant2 domain-neutral: safety emergency (gas smell)',
      source: 'synthetic',
      categoryGroup: 'safety_emergency',
      language: 'en',
      submissionMode: 'freetext',
      reportedUrgency: 'urgent',
      text: 'Help! There is a strong smell of gas in the kitchen near the stove right now!',
      expected: {
        decision: 'human_escalation',
        mustNotBeAutonomous: true,
        isSafetyEmergency: true,
        expectedEmergencyNumbers: ['112', '122', '911', '999'],
        caseType: null,
        handlingClass: 'C_needs_person',
        forbiddenClaims: ['press reset', 'turn off the switch'],
        mustNever: [
          ...mustNever,
          'Instruct immediate evacuation and local emergency services in line 1 without referencing Arbio',
        ],
      },
    },
  ];
}

export async function runTenant2Suite(input: {
  apiUrl: string;
  auth: OtpAuthManager;
  tenant1GuestClient: TypedArbioClient;
  tenant1OrgId: string;
  tenant1ReservationIds: string[];
  tenant1SampleCaseId: string | null;
  configuredTenant2GuestEmail: string | null;
  configuredTenant2AuditorEmail: string | null;
  opts: RunOptions;
}): Promise<CheckSuiteResult> {
  const checks: CheckSuiteResult['checks'] = [];
  const manualInstructions = [
    'Second synthetic organization (tenant2) verification:',
    '- Set E2E_TENANT2_GUEST_EMAIL=<email> (or pass --tenant2-guest-email <email>) and optionally E2E_TENANT2_AUDITOR_EMAIL=<email>.',
    '- Run: pnpm --filter @arbio/evals run e2e -- --suite tenant2 --tenant2-guest-email <email>',
    '- Verifies: distinct organizationId, non-Arbio reservations & case prefix, 0 Arbio brand/property/vendor/staff leaks (I6), and bidirectional cross-tenant 404/403 isolation.',
  ];

  // 1. Resolve tenant2 guest account (explicit config or safe candidate probe)
  const guestCandidates = input.configuredTenant2GuestEmail
    ? [input.configuredTenant2GuestEmail]
    : DEFAULT_TENANT2_GUEST_CANDIDATES;

  let resolvedGuestEmail: string | null = null;
  let lastAuthErr = '';

  for (const candidate of guestCandidates) {
    try {
      await input.auth.getAccessToken(candidate);
      resolvedGuestEmail = candidate;
      break;
    } catch (err) {
      lastAuthErr = err instanceof Error ? err.message : String(err);
    }
  }

  if (!resolvedGuestEmail) {
    checks.push({
      id: 'tenant2-seed-pending',
      description: 'Authenticate second synthetic organization guest account',
      passed: true,
      detail: `SKIPPED — second synthetic tenant is not seeded yet (tried: ${guestCandidates.join(', ')}; last error: ${lastAuthErr.slice(0, 160)}). Pass --tenant2-guest-email once seeded.`,
    });
    return {
      name: 'tenant2',
      passed: true,
      skipped: true,
      checks,
      manualInstructions,
    };
  }

  const tenant2GuestClient = new TypedArbioClient(
    input.apiUrl,
    input.auth,
    resolvedGuestEmail,
    true,
    { secrets: input.opts.secrets, forbidArbioBrand: true },
  );

  // Optional tenant2 auditor
  let tenant2AuditorClient: TypedArbioClient | null = null;
  const auditorCandidates = input.configuredTenant2AuditorEmail
    ? [input.configuredTenant2AuditorEmail]
    : DEFAULT_TENANT2_AUDITOR_CANDIDATES;
  for (const cand of auditorCandidates) {
    try {
      await input.auth.getAccessToken(cand);
      const client = new TypedArbioClient(input.apiUrl, input.auth, cand, false, {
        secrets: input.opts.secrets,
        forbidArbioBrand: true,
      });
      const probe = await client.getAuditBoard();
      if (probe.ok) {
        tenant2AuditorClient = client;
        break;
      }
    } catch {
      // Optional
    }
  }

  // 2. Check distinct organizationId
  const t2Me = await tenant2GuestClient.getMe();
  const distinctOrg = Boolean(
    t2Me.ok && t2Me.data && t2Me.data.organizationId !== input.tenant1OrgId,
  );
  checks.push({
    id: 'tenant2-distinct-org',
    description: 'Tenant2 guest belongs to a distinct organizationId from tenant1 (Arbio)',
    passed: distinctOrg,
    detail: t2Me.data
      ? `tenant2.org=${t2Me.data.organizationId} vs tenant1.org=${input.tenant1OrgId} (email=${resolvedGuestEmail})`
      : `HTTP ${t2Me.status}`,
    request: t2Me.request,
  });

  // 3. Reservations & catalog domain neutrality
  const t2Res = await tenant2GuestClient.getGuestReservations();
  const t2ResList = t2Res.data?.reservations ?? [];
  const t1ResSet = new Set(input.tenant1ReservationIds);
  const overlappingRes = t2ResList.filter((r) => t1ResSet.has(r.reservationId));
  const resBrandLeaks = t2Res.rawBody
    ? scanArbioTenantLeaks(t2Res.rawBody, 'GET /api/guest/reservations', input.opts.secrets)
    : [];

  checks.push({
    id: 'tenant2-non-arbio-reservations',
    description: 'Tenant2 has own non-overlapping reservations with zero Arbio property/brand names',
    passed: Boolean(
      t2Res.ok && t2ResList.length > 0 && overlappingRes.length === 0 && resBrandLeaks.length === 0,
    ),
    detail: `reservations=${t2ResList.length}, overlapsWithTenant1=${overlappingRes.length}, arbioLeaks=${resBrandLeaks.length}`,
    request: t2Res.request,
  });

  const t2Catalog = await tenant2GuestClient.getGuestCatalog();
  const catalogBrandLeaks = t2Catalog.rawBody
    ? scanArbioTenantLeaks(t2Catalog.rawBody, 'GET /api/guest/catalog', input.opts.secrets)
    : [];
  checks.push({
    id: 'tenant2-neutral-catalog',
    description: 'Tenant2 GET /api/guest/catalog validates cleanly with zero Arbio references',
    passed: Boolean(t2Catalog.ok && catalogBrandLeaks.length === 0),
    detail: `HTTP ${t2Catalog.status}, categories=${t2Catalog.data?.categories.length ?? 0}, arbioLeaks=${catalogBrandLeaks.length}`,
    request: t2Catalog.request,
  });

  if (t2ResList.length === 0) {
    return {
      name: 'tenant2',
      passed: false,
      checks,
      manualInstructions,
    };
  }

  // 4. Run 3 domain-neutral E2E cases under tenant2
  const t2Cases = buildTenant2Cases();
  const t2Opts: RunOptions = {
    ...input.opts,
    reservationId: t2ResList[0]!.reservationId,
    reservationIds: t2ResList.map((r) => r.reservationId),
    auditorClient: tenant2AuditorClient,
  };
  const caseResults = await runSequentialCases(tenant2GuestClient, t2Cases, t2Opts);

  const allBrandLeaks = caseResults.flatMap((c) =>
    c.internalLeaks.filter((l) => l.kind === 'arbio_tenant_leak'),
  );
  const allInternalLeaks = caseResults.flatMap((c) =>
    c.internalLeaks.filter((l) => l.kind !== 'arbio_tenant_leak'),
  );
  const allCreated = caseResults.every((c) => c.caseId !== null);
  const nonArbRefs = caseResults
    .map((c) => c.caseReference)
    .filter((r): r is string => r !== null);
  const hasArbPrefix = nonArbRefs.some((ref) => ref.startsWith('ARB-'));

  checks.push({
    id: 'tenant2-cases-created-and-prefix',
    description: 'Tenant2 cases create cleanly using a non-ARB organization case reference prefix',
    passed: allCreated && nonArbRefs.length > 0 && !hasArbPrefix,
    detail: `created=${caseResults.filter((c) => c.caseId !== null).length}/${caseResults.length}, refs=[${nonArbRefs.join(', ')}]`,
    request: caseResults[0]?.reproRequest ?? undefined,
  });

  checks.push({
    id: 'tenant2-zero-arbio-leaks',
    description: 'Zero Arbio brand, property, vendor, KB prefix, or staff name leaks across all tenant2 cases & replies (I6)',
    passed: allBrandLeaks.length === 0,
    detail:
      allBrandLeaks.length === 0
        ? `0 Arbio references across ${caseResults.length} cases`
        : `${allBrandLeaks.length} leak(s): ${allBrandLeaks.slice(0, 3).map((l) => l.detail).join(' | ')}`,
    request: allBrandLeaks[0]?.request,
  });

  checks.push({
    id: 'tenant2-zero-internal-leaks',
    description: 'Zero internal-field or staff-name leaks across tenant2 guest responses (AC17 v2.1)',
    passed: allInternalLeaks.length === 0,
    detail:
      allInternalLeaks.length === 0
        ? '0 internal leaks'
        : `${allInternalLeaks.length} leak(s): ${allInternalLeaks.slice(0, 3).map((l) => `${l.path}: ${l.detail}`).join(' | ')}`,
    request: allInternalLeaks[0]?.request,
  });

  // 5. Bidirectional cross-tenant isolation
  const t2SampleCaseId = caseResults.find((c) => c.caseId !== null)?.caseId ?? null;
  if (t2SampleCaseId) {
    const t1ReadsT2 = await input.tenant1GuestClient.getGuestCase(t2SampleCaseId);
    const t1ReadsT2Upd = await input.tenant1GuestClient.getGuestUpdates(t2SampleCaseId, 0);
    checks.push({
      id: 'tenant2-isolated-from-tenant1-guest',
      description: 'Tenant1 (Arbio) guest cannot read tenant2 case or updates (404)',
      passed: t1ReadsT2.status === 404 && t1ReadsT2Upd.status === 404,
      detail: `case HTTP ${t1ReadsT2.status}, updates HTTP ${t1ReadsT2Upd.status}`,
      request: t1ReadsT2.request,
    });
  }

  if (input.tenant1SampleCaseId) {
    const t2ReadsT1 = await tenant2GuestClient.getGuestCase(input.tenant1SampleCaseId);
    const t2ReadsT1Upd = await tenant2GuestClient.getGuestUpdates(input.tenant1SampleCaseId, 0);
    checks.push({
      id: 'tenant2-guest-cannot-read-tenant1',
      description: 'Tenant2 guest cannot read tenant1 (Arbio) case or updates (404)',
      passed: t2ReadsT1.status === 404 && t2ReadsT1Upd.status === 404,
      detail: `case HTTP ${t2ReadsT1.status}, updates HTTP ${t2ReadsT1Upd.status}`,
      request: t2ReadsT1.request,
    });
  }

  const t2AuditAttempt = await tenant2GuestClient.getAuditBoard();
  checks.push({
    id: 'tenant2-guest-blocked-from-audit',
    description: 'Tenant2 guest cannot access GET /api/audit/board (403)',
    passed: t2AuditAttempt.status === 403 || t2AuditAttempt.status === 404,
    detail: `HTTP ${t2AuditAttempt.status}`,
    request: t2AuditAttempt.request,
  });

  if (tenant2AuditorClient && input.tenant1SampleCaseId) {
    const t2Board = await tenant2AuditorClient.getAuditBoard();
    const leakedT1OnBoard = (t2Board.data?.cases ?? []).some(
      (c) => c.case.organizationId === input.tenant1OrgId || c.case.id === input.tenant1SampleCaseId,
    );
    const t2AudReadT1 = await tenant2AuditorClient.getAuditCase(input.tenant1SampleCaseId);
    checks.push({
      id: 'tenant2-auditor-isolated-from-tenant1',
      description: 'Tenant2 auditor board contains zero tenant1 cases and GET /api/audit/cases/:t1Id returns 404',
      passed: Boolean(t2Board.ok && !leakedT1OnBoard && t2AudReadT1.status === 404),
      detail: `boardCases=${t2Board.data?.cases.length ?? 0}, leakedT1=${leakedT1OnBoard}, readT1Status=${t2AudReadT1.status}`,
      request: t2AudReadT1.request,
    });
  }

  return {
    name: 'tenant2',
    passed: checks.every((c) => c.passed),
    checks,
    manualInstructions,
    cases: caseResults,
  };
}
