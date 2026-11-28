import { useRef, useState } from 'react';
import type { ApprovalRequest, ReviewDecisionKind } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { useI18n } from '../../../i18n';
import { ApiClientError } from '../../../lib/api-client';
import type { AuditCaseData } from './use-audit-case';

export type NoticeTone = 'success' | 'info' | 'conflict' | 'error';

export interface Notice {
  readonly tone: NoticeTone;
  readonly text: string;
  readonly detail?: string;
}

export type PendingAction = 'decision' | 'takeover' | 'release' | 'message' | 'escalate' | null;

function newKey(): string {
  return crypto.randomUUID();
}

/**
 * Auditor writes for one case (WP-P5). Every write carries an idempotency key that is reused if
 * the same intent is retried (double click, network retry), plus an in-flight guard, so a second
 * click can never produce a second effect (AC24/AC25). `conflict` reloads the case and says so.
 */
export function useCaseActions(data: AuditCaseData | null, reload: () => void) {
  const { apiClient } = useAuth();
  const { t, tDynamic } = useI18n();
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
    action: Exclude<PendingAction, null>,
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
        setNotice({
          tone: 'conflict',
          text: t('audit.decision.conflict'),
          detail:
            err.currentVersion !== null
              ? t('audit.decision.conflict_version', { version: err.currentVersion })
              : undefined,
        });
        reload();
      } else {
        const message = err instanceof ApiClientError ? tDynamic(err.messageKey) : t('errors.unknown');
        setNotice({ tone: 'error', text: t(errorKey, { message }) });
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
      (result) => ({
        tone: result.decision === 'approve' ? 'success' : 'info',
        text: t(
          result.decision === 'approve'
            ? 'audit.decision.done_approve'
            : result.decision === 'request_changes'
              ? 'audit.decision.done_request_changes'
              : result.decision === 'reject'
                ? 'audit.decision.done_reject'
                : 'audit.decision.done_escalate',
          { version: result.proposalVersion },
        ),
      }),
      'audit.decision.error',
    );

  const conversationId = data?.card.case.conversationId ?? '';

  const takeover = () =>
    run(
      'takeover',
      `takeover:${conversationId}`,
      (idempotencyKey) => apiClient.takeoverConversation(conversationId, { idempotencyKey }),
      () => ({ tone: 'info', text: t('audit.control.taken') }),
      'audit.control.error',
    );

  const release = (handbackSummary: string) =>
    run(
      'release',
      `release:${conversationId}`,
      (idempotencyKey) => apiClient.releaseConversation(conversationId, { handbackSummary, idempotencyKey }),
      () => ({ tone: 'info', text: t('audit.control.released') }),
      'audit.control.error',
    );

  const sendMessage = (body: string) =>
    run(
      'message',
      `message:${conversationId}:${body}`,
      (clientMessageId) =>
        apiClient.sendAuditorMessage(conversationId, { body, channel: 'chat', clientMessageId }),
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
      (task) => ({ tone: 'info', text: t('audit.escalate.done', { queue: task.queue }) }),
      'audit.escalate.error',
    );
  };

  return { pending, notice, decide, takeover, release, sendMessage, escalate };
}
