import { useRef, useState } from 'react';
import type { ApprovalRequest, ReviewDecisionKind } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { useI18n, type I18nContextValue } from '../../../i18n';
import { ApiClientError } from '../../../lib/api-client';
import type { AuditCaseData } from './use-audit-case';

export type NoticeTone = 'success' | 'info' | 'conflict' | 'error';

export interface Notice {
  readonly tone: NoticeTone;
  readonly text: string;
  readonly detail?: string;
}

export type PendingAction =
  | 'decision'
  | 'takeover'
  | 'release'
  | 'message'
  | 'escalate'
  | 'service'
  | 'resolve'
  | null;

type ActionName = Exclude<PendingAction, null>;

export const CONFLICT_KIND = {
  ALREADY_DECIDED: 'already_decided',
  PROPOSAL_INCOMPLETE: 'proposal_incomplete',
  POLICY_OUTDATED: 'policy_outdated',
  VERSION_STALE: 'version_stale',
  CONTROL_ALREADY_YOURS: 'control_already_yours',
  CONTROL_OTHER_AUDITOR: 'control_other_auditor',
  CONTROL_NOT_HELD: 'control_not_held',
  CASE_STALE: 'case_stale',
  OTHER: 'other',
} as const;
export type ConflictKind = (typeof CONFLICT_KIND)[keyof typeof CONFLICT_KIND];

/**
 * Classifies HTTP 409 `conflict` responses honestly by action and server reason so an incomplete
 * proposal or already-held control never displays a misleading "version conflict" banner (F-01).
 */
export function classifyConflict(action: ActionName, err: ApiClientError): ConflictKind {
  const detail = err.detail ?? '';

  if (action === 'decision') {
    if (/already decided/i.test(detail)) return CONFLICT_KIND.ALREADY_DECIDED;
    if (/policy version.*outdated/i.test(detail)) return CONFLICT_KIND.POLICY_OUTDATED;
    if (
      /missing|does not belong|exceeds or disagrees|no longer exists|mismatch/i.test(detail) &&
      !/proposalHash|version/i.test(detail)
    ) {
      return CONFLICT_KIND.PROPOSAL_INCOMPLETE;
    }
    return CONFLICT_KIND.VERSION_STALE;
  }

  if (action === 'takeover' || action === 'release' || action === 'message') {
    if (/already under your human control/i.test(detail)) return CONFLICT_KIND.CONTROL_ALREADY_YOURS;
    if (/another auditor/i.test(detail)) return CONFLICT_KIND.CONTROL_OTHER_AUDITOR;
    if (/not currently under human control|must hold active human control/i.test(detail)) {
      return CONFLICT_KIND.CONTROL_NOT_HELD;
    }
    return CONFLICT_KIND.OTHER;
  }

  if (action === 'escalate' || action === 'resolve') {
    return CONFLICT_KIND.CASE_STALE;
  }

  return CONFLICT_KIND.OTHER;
}

function buildConflictNotice(
  action: ActionName,
  err: ApiClientError,
  i18n: Pick<I18nContextValue, 't' | 'tDynamic'>,
  errorKey: Parameters<I18nContextValue['t']>[0],
): Notice {
  const { t, tDynamic } = i18n;
  const kind = classifyConflict(action, err);

  switch (kind) {
    case CONFLICT_KIND.ALREADY_DECIDED:
      return {
        tone: 'conflict',
        text: t('audit.decision.conflict_already_decided'),
        detail: err.detail ?? undefined,
      };
    case CONFLICT_KIND.PROPOSAL_INCOMPLETE:
      // Incomplete proposal data is a validation blocker, not a concurrent change (One Change Colour Rule).
      return {
        tone: 'error',
        text: t('audit.decision.conflict_incomplete'),
        detail: err.detail ?? undefined,
      };
    case CONFLICT_KIND.POLICY_OUTDATED:
      return {
        tone: 'conflict',
        text: t('audit.decision.conflict_policy_outdated'),
        detail: err.detail ?? undefined,
      };
    case CONFLICT_KIND.VERSION_STALE:
      return {
        tone: 'conflict',
        text: t('audit.decision.conflict'),
        detail:
          err.currentVersion !== null
            ? t('audit.decision.conflict_version', { version: err.currentVersion })
            : (err.detail ?? undefined),
      };
    case CONFLICT_KIND.CONTROL_ALREADY_YOURS:
      return {
        tone: 'info',
        text: t('audit.control.conflict_already_yours'),
      };
    case CONFLICT_KIND.CONTROL_OTHER_AUDITOR:
      return {
        tone: 'conflict',
        text: t('audit.control.conflict_other_auditor'),
      };
    case CONFLICT_KIND.CONTROL_NOT_HELD:
      return {
        tone: 'conflict',
        text: t('audit.control.conflict_not_held'),
      };
    case CONFLICT_KIND.CASE_STALE:
      return {
        tone: 'conflict',
        text: t(action === 'resolve' ? 'audit.resolve.conflict' : 'audit.escalate.conflict'),
        detail:
          err.currentVersion !== null
            ? t('audit.decision.conflict_version', { version: err.currentVersion })
            : (err.detail ?? undefined),
      };
    case CONFLICT_KIND.OTHER:
      return {
        tone: 'error',
        text: t(errorKey, { message: tDynamic(err.messageKey) }),
        detail: err.detail ?? undefined,
      };
  }
}

function newKey(): string {
  return crypto.randomUUID();
}

/**
 * Auditor writes for one case (WP-P5). Every write carries an idempotency key that is reused if
 * the same intent is retried (double click, network retry), plus an in-flight guard, so a second
 * click can never produce a second effect (AC24/AC25). `conflict` reloads the case and explains
 * the real reason (stale version vs already decided vs incomplete proposal vs control state).
 */
export function useCaseActions(data: AuditCaseData | null, reload: () => void) {
  const { apiClient } = useAuth();
  const i18n = useI18n();
  const { t, tDynamic } = i18n;
  const [pending, setPending] = useState<PendingAction>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const inFlight = useRef(false);
  const intentKeys = useRef(new Map<string, string>());

  const keyFor = (intent: string) => {
    const existing = intentKeys.current.get(intent);
    if (existing) return existing;
    const key = newKey();
    intentKeys.current.set(intent, key);
    return key;
  };

  async function run<T>(
    action: ActionName,
    intent: string,
    call: (idempotencyKey: string) => Promise<T>,
    onSuccess: (result: T) => Notice,
    errorKey: Parameters<typeof t>[0],
  ): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    setPending(action);
    try {
      const result = await call(keyFor(intent));
      intentKeys.current.delete(intent);
      setNotice(onSuccess(result));
      reload();
      return true;
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'conflict') {
        intentKeys.current.delete(intent);
        setNotice(buildConflictNotice(action, err, i18n, errorKey));
        reload();
      } else {
        const message = err instanceof ApiClientError ? tDynamic(err.messageKey) : t('errors.unknown');
        const detail = err instanceof ApiClientError && err.code === 'invalid' && err.detail ? err.detail : undefined;
        setNotice({ tone: 'error', text: t(errorKey, { message }), detail });
      }
      return false;
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  const decide = (review: ApprovalRequest, decision: ReviewDecisionKind, reason: string | null) =>
    run(
      'decision',
      `decision:${review.id}:${review.proposalVersion}:${decision}`,
      (idempotencyKey) =>
        apiClient.submitReviewDecision(review.id, {
          requestId: review.id,
          decision,
          reason: decision === 'approve' ? null : reason,
          expectedProposalVersion: review.proposalVersion,
          expectedProposalHash: review.proposalHash,
          idempotencyKey,
        }),
      (result) => {
        const decidedKind = 'decision' in result ? result.decision : decision;
        const version = result.proposalVersion ?? review.proposalVersion;
        const wasExecuted = 'executed' in result && result.executed === true;
        return {
          tone: decidedKind === 'approve' ? 'success' : 'info',
          text: t(
            decidedKind === 'approve'
              ? wasExecuted
                ? 'audit.decision.done_approve_executed'
                : 'audit.decision.done_approve'
              : decidedKind === 'request_changes'
                ? 'audit.decision.done_request_changes'
                : decidedKind === 'reject'
                  ? 'audit.decision.done_reject'
                  : 'audit.decision.done_escalate',
            { version },
          ),
        };
      },
      'audit.decision.error',
    );

  const conversationId = data?.card.case.conversationId ?? '';
  const activeCaseId = data?.card.case.id;

  const takeover = () =>
    run(
      'takeover',
      `takeover:${conversationId}:${activeCaseId ?? ''}`,
      (idempotencyKey) =>
        apiClient.takeoverConversation(conversationId, {
          idempotencyKey,
          ...(activeCaseId ? { caseId: activeCaseId } : {}),
        }),
      () => ({ tone: 'info', text: t('audit.control.taken') }),
      'audit.control.error',
    );

  const release = (handbackSummary: string) =>
    run(
      'release',
      `release:${conversationId}:${activeCaseId ?? ''}`,
      (idempotencyKey) =>
        apiClient.releaseConversation(conversationId, {
          handbackSummary,
          idempotencyKey,
          ...(activeCaseId ? { caseId: activeCaseId } : {}),
        }),
      () => ({ tone: 'info', text: t('audit.control.released') }),
      'audit.control.error',
    );

  const sendMessage = (body: string) =>
    run(
      'message',
      `message:${conversationId}:${activeCaseId ?? ''}:${body}`,
      (clientMessageId) =>
        apiClient.sendAuditorMessage(conversationId, {
          body,
          channel: 'chat',
          clientMessageId,
          ...(activeCaseId ? { caseId: activeCaseId } : {}),
        }),
      () => ({ tone: 'info', text: t('audit.composer.sent') }),
      'audit.composer.error',
    );

  const escalate = (queue: string, reason: string) => {
    const caseId = data?.card.case.id ?? '';
    const expectedCaseVersion = data?.card.case.version ?? 0;
    return run(
      'escalate',
      `escalate:${caseId}:${expectedCaseVersion}`,
      (idempotencyKey) => apiClient.escalateCase(caseId, { queue, reason, expectedCaseVersion, idempotencyKey }),
      (task) => ({ tone: 'info', text: t('audit.escalate.done', { queue: 'queue' in task ? task.queue : queue }) }),
      'audit.escalate.error',
    );
  };

  const recordServiceOutcome = (
    serviceRequestId: string,
    outcome: 'accepted' | 'completed' | 'declined',
    note: string | null,
    scheduledFor?: string | null,
  ) => {
    const resolvedScheduledFor =
      scheduledFor !== undefined
        ? scheduledFor
        : outcome === 'accepted'
          ? new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString()
          : null;
    return run(
      'service',
      `service:${serviceRequestId}:${outcome}`,
      (idempotencyKey) =>
        apiClient.recordServiceAcceptance(serviceRequestId, {
          outcome,
          scheduledFor: resolvedScheduledFor,
          note,
          idempotencyKey,
        }),
      () => ({
        tone: 'success',
        text: t(
          outcome === 'completed'
            ? 'audit.service.done_completed'
            : outcome === 'accepted'
              ? 'audit.service.done_accepted'
              : 'audit.service.done_declined',
        ),
      }),
      'audit.service.error',
    );
  };

  const resolveCase = (resolutionSummary: string, notifyGuest: boolean) => {
    const caseId = data?.card.case.id ?? '';
    const expectedCaseVersion = data?.card.case.version ?? 0;
    return run(
      'resolve',
      `resolve:${caseId}:${expectedCaseVersion}`,
      (idempotencyKey) => {
        if (!apiClient.resolveAuditCase) {
          throw new ApiClientError({
            status: 501,
            code: 'internal',
            messageKey: 'errors.internal',
            detail: 'resolveAuditCase is not configured on ApiClient',
          });
        }
        return apiClient.resolveAuditCase(caseId, {
          expectedCaseVersion,
          resolutionSummary,
          notifyGuest,
          idempotencyKey,
        });
      },
      () => ({
        tone: 'success',
        text: t(notifyGuest ? 'audit.resolve.done_notified' : 'audit.resolve.done'),
      }),
      'audit.resolve.error',
    );
  };

  return {
    pending,
    notice,
    decide,
    takeover,
    release,
    sendMessage,
    escalate,
    recordServiceOutcome,
    resolveCase,
  };
}
