import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Building2,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  MessageSquare,
  ShieldAlert,
  Sparkles,
  User,
  UserCheck,
  X,
} from 'lucide-react';
import type { ActionEvent, ApprovalRequest, CaseCard, Priority } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { Badge } from '../../../components/ui/badge';
import { Skeleton } from '../../../components/ui/skeleton';
import { useI18n } from '../../../i18n';
import { ApiClientError } from '../../../lib/api-client';
import { cn } from '../../../lib/cn';
import { formatDateTime, formatMoney, formatTime } from '../../../lib/format';
import { useAuditCase } from '../hooks/use-audit-case';
import { CONFLICT_KIND, classifyConflict } from '../hooks/use-case-actions';
import {
  agentBorderStyle,
  agentFillStyle,
  useAgentLabels,
  type AgentKey,
} from '../lib/agents';
import { useAuditExtrasI18n } from '../lib/audit-extras-i18n';
import { isOverdue, slaDueAt, type AgentCardLike } from '../lib/board-model';
import { formatCountdownMmSs, readHandlingWindow } from '../lib/handling-timer';
import {
  cursorVerbKeyForAgent,
  formatCursorAction,
  formatProviderRef,
  keys,
  localizeCaseType,
  proposalAmount,
} from '../lib/labels';
import { INSTANT, SPRING_SETTLE } from '../lib/motion';
import type { ChangeInfo } from '../lib/seen-store';
import { AgentAvatar } from './AgentStrip';
import { extractPhotoEvidence } from './case/PhotoEvidencePanel';
import { HandlingTimer, TriageInfo } from './TriageInfo';

export interface CaseQuickModalProps {
  readonly card: CaseCard | null;
  readonly presentAgents: readonly AgentCardLike[];
  readonly pendingReviews: readonly ApprovalRequest[];
  readonly boardEvents: readonly ActionEvent[];
  readonly change: ChangeInfo | null;
  readonly now: number;
  readonly onClose: () => void;
  readonly onSeen: (card: CaseCard) => void;
  readonly onApproved: () => void;
}

function priorityBadgeVariant(priority: Priority) {
  if (priority === 'urgent') return 'blocked' as const;
  if (priority === 'high') return 'changed' as const;
  if (priority === 'medium') return 'accent' as const;
  return 'default' as const;
}

function createIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `modal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Jira / Linear-inspired floating ticket quick-view modal.
 * Keeps the Kanban board clean and minimal while letting auditors inspect full ticket description,
 * guest conversation, photo evidence, triage/SLA clocks, agent tracking timeline, and 1-click approve
 * without leaving the live board.
 */
export function CaseQuickModal(props: CaseQuickModalProps) {
  const { card, onClose } = props;
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    if (!card) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [card, onClose]);

  return (
    <AnimatePresence>
      {card && (
        <motion.div
          key="case-quick-modal-backdrop"
          role="presentation"
          initial={reduceMotion ? { opacity: 1 } : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0 }}
          transition={reduceMotion ? INSTANT : { duration: 0.16 }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-[3px] sm:p-6"
        >
          <CaseQuickModalContent {...props} card={card} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function CaseQuickModalContent({
  card,
  presentAgents,
  pendingReviews,
  boardEvents,
  change,
  now,
  onClose,
  onSeen,
  onApproved,
}: Omit<CaseQuickModalProps, 'card'> & { readonly card: CaseCard }) {
  const { apiClient } = useAuth();
  const { t, tDynamic, locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const { name: agentName, code: agentCode } = useAgentLabels();
  const reduceMotion = useReducedMotion();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  const { data: detail, status: detailStatus, reload } = useAuditCase(card.case.id, { live: false });
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'conflict' | 'error'; text: string } | null>(null);
  const inFlightRef = useRef(false);
  const lastBoardSeqRef = useRef<number | null>(null);

  useEffect(() => {
    closeButtonRef.current?.focus();
    lastBoardSeqRef.current = null;
  }, [card.case.id]);

  // Refresh modal details when parent board receives a newer persisted event for this case
  // without opening a duplicate Supabase Realtime subscription.
  useEffect(() => {
    if (detailStatus !== 'ready' || !detail) return;
    const maxDetailSeq = detail.events.reduce((max, ev) => Math.max(max, ev.seq), 0);
    const maxBoardSeq = boardEvents.reduce(
      (max, ev) => (ev.caseId === card.case.id ? Math.max(max, ev.seq) : max),
      0,
    );
    if (lastBoardSeqRef.current === null) {
      lastBoardSeqRef.current = Math.max(maxDetailSeq, maxBoardSeq);
      return;
    }
    if (maxBoardSeq > lastBoardSeqRef.current) {
      lastBoardSeqRef.current = maxBoardSeq;
      const timer = window.setTimeout(() => reload(), 350);
      return () => window.clearTimeout(timer);
    }
  }, [boardEvents, card.case.id, detail, detailStatus]);

  const activeCard = detail?.card ?? card;
  const c = activeCard.case;
  const caseUrl = `/audit/case/${encodeURIComponent(c.id)}`;
  const resolved = activeCard.column === 'resolved';
  const due = slaDueAt(activeCard);
  const handlingWindow = readHandlingWindow(activeCard);
  const overdue = isOverdue(activeCard, now);
  const slaLabel =
    !resolved && handlingWindow
      ? overdue
        ? t('audit.board.overdue')
        : formatCountdownMmSs(Math.max(0, handlingWindow.deadlineMs - now))
      : !resolved && due
        ? formatTime(due, locale)
        : null;

  const casePendingReviews = (detail?.reviews ?? pendingReviews).filter(
    (r) => r.caseId === c.id && r.status === 'pending',
  );
  const messages = detail?.messages ?? [];
  const events = [...(detail?.events ?? boardEvents.filter((ev) => ev.caseId === c.id))].sort(
    (a, b) => b.seq - a.seq,
  );
  const { photos } = extractPhotoEvidence(detail?.evidence ?? []);

  const handleQuickApprove = async (review: ApprovalRequest) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setApprovingId(review.id);
    setFeedback(null);
    try {
      const result = await apiClient.submitReviewDecision(review.id, {
        requestId: review.id,
        decision: 'approve',
        reason: null,
        expectedProposalVersion: review.proposalVersion,
        expectedProposalHash: review.proposalHash,
        idempotencyKey: createIdempotencyKey(),
      });
      const version = result.proposalVersion ?? review.proposalVersion;
      const wasExecuted = 'executed' in result && result.executed === true;
      setFeedback({
        tone: 'success',
        text: t(wasExecuted ? 'audit.decision.done_approve_executed' : 'audit.decision.done_approve', {
          version,
        }),
      });
      reload();
      onApproved();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'conflict') {
        const kind = classifyConflict('decision', err);
        setFeedback({
          tone: 'conflict',
          text:
            kind === CONFLICT_KIND.ALREADY_DECIDED
              ? t('audit.decision.conflict_already_decided')
              : t('audit.decision.conflict'),
        });
        reload();
        onApproved();
      } else {
        const msg = err instanceof ApiClientError ? tDynamic(err.messageKey) : t('errors.unknown');
        setFeedback({ tone: 'error', text: t('audit.decision.error', { message: msg }) });
      }
    } finally {
      inFlightRef.current = false;
      setApprovingId(null);
    }
  };

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-labelledby="case-quick-modal-title"
      data-case-quick-modal={c.id}
      initial={reduceMotion ? { opacity: 1 } : { opacity: 0, scale: 0.97, y: 8 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 8 }}
      transition={reduceMotion ? INSTANT : SPRING_SETTLE}
      className="flex max-h-[88dvh] w-full max-w-[820px] flex-col overflow-hidden rounded-2xl border border-border-strong bg-surface-raised text-text shadow-lift"
    >
      {/* Modal Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="rounded-md border border-border bg-surface-sunken px-2 py-0.5 font-code text-[12px] font-bold text-accent-text">
            {c.reference}
          </span>
          <Badge variant={resolved ? 'success' : activeCard.column === 'waiting' ? 'changed' : 'default'}>
            {t(keys.column(activeCard.column))}
          </Badge>
          <Badge variant={priorityBadgeVariant(c.priority)}>{t(keys.priority(c.priority))}</Badge>
          {c.controlMode === 'human' && (
            <Badge variant="default" className="gap-1">
              <UserCheck className="size-3" aria-hidden="true" />
              <span>{t('audit.board.human_control')}</span>
            </Badge>
          )}
          {slaLabel && (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-code text-[11px] font-semibold tabular-nums',
                overdue
                  ? 'bg-blocked text-on-blocked'
                  : 'border border-border bg-surface-sunken text-text-muted',
              )}
            >
              {overdue ? (
                <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
              ) : (
                <Clock className="size-3 shrink-0" aria-hidden="true" />
              )}
              <span>{slaLabel}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {change?.changed && (
            <button
              type="button"
              onClick={() => onSeen(activeCard)}
              aria-label={t('audit.board.seen_label', { ref: c.reference })}
              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-changed-on-board px-3 text-[12px] font-semibold text-on-signal transition-opacity hover:opacity-90"
            >
              <Check className="size-3.5" aria-hidden="true" />
              <span>{t('audit.board.seen')}</span>
            </button>
          )}
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label={tx('modal.close')}
            className="inline-flex size-10 cursor-pointer items-center justify-center rounded-xl text-text-muted transition-colors hover:bg-surface-sunken hover:text-text"
          >
            <X className="size-4.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4">
        {/* Ticket Headline & Guest/Unit Context */}
        <div className="flex flex-col gap-2 pb-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2
              id="case-quick-modal-title"
              className="font-display text-[20px] leading-snug font-bold tracking-[-0.025em] text-text"
            >
              {t(keys.category(c.category))}
              {c.caseType && (
                <span
                  title={c.caseType}
                  className="ml-2 font-code text-[12px] font-medium tracking-normal text-text-subtle"
                >
                  {localizeCaseType(c.caseType, t)}
                </span>
              )}
            </h2>
            <span className="font-code text-[11.5px] text-text-subtle tabular-nums">
              {formatDateTime(c.createdAt, locale)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px] text-text-muted">
            <span className="inline-flex items-center gap-1.5">
              <User className="size-3.5 text-text-subtle" aria-hidden="true" />
              <span className="font-medium text-text">{activeCard.guestName}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Building2 className="size-3.5 text-text-subtle" aria-hidden="true" />
              <span>{activeCard.unitName}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-sunken px-2 py-0.5 text-[11.5px]">
              <span className="font-code font-semibold text-text">{t('audit.board.track_repair_short')}:</span>
              <span>{t(keys.op(c.operationalStatus))}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-sunken px-2 py-0.5 text-[11.5px]">
              <span className="font-code font-semibold text-text">{t('audit.board.track_commercial_short')}:</span>
              <span>{t(keys.com(c.commercialStatus))}</span>
            </span>
          </div>
        </div>

        {/* Live Acting Agents Strip */}
        {presentAgents.length > 0 && (
          <div className="mb-4 flex flex-col gap-2 rounded-xl border border-border bg-surface-sunken/70 p-3">
            <p className="font-code text-[10.5px] font-semibold tracking-[0.05em] text-text-subtle uppercase">
              {tx('modal.active_agents_label')}
            </p>
            <div className="flex flex-col gap-2">
              {presentAgents.map((agent) => (
                <div
                  key={agent.agentId}
                  style={agentBorderStyle(agent.agentId)}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-surface-raised px-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      style={agentFillStyle(agent.agentId)}
                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-code text-[10.5px] font-semibold text-on-agent"
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          'size-1.5 rounded-full bg-on-agent',
                          agent.status === 'working' && 'audit-live-dot',
                        )}
                      />
                      {agentCode(agent.agentId)}
                    </span>
                    <span className="text-[12.5px] font-semibold text-text">{agentName(agent.agentId)}</span>
                    <span className="text-[12px] text-text-muted">· {t(keys.agentStatus(agent.status))}</span>
                  </div>
                  {agent.currentAction && (
                    <span className="font-code text-[11.5px] text-text-muted">
                      {formatCursorAction(agent.currentAction, tx(cursorVerbKeyForAgent(agent.agentId)))}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Pending Approval Banner (1-click approve right from the floating modal) */}
        {feedback && (
          <div
            role={feedback.tone === 'success' ? 'status' : 'alert'}
            className={cn(
              'mb-4 flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-[12.5px]',
              feedback.tone === 'success' && 'border-success/35 bg-success-tint text-text',
              feedback.tone === 'conflict' && 'border-changed/40 bg-changed-tint text-changed-text',
              feedback.tone === 'error' && 'border-blocked/40 bg-surface-sunken text-text',
            )}
          >
            {feedback.tone === 'success' ? (
              <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />
            ) : (
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
            )}
            <span className="font-medium">{feedback.text}</span>
          </div>
        )}

        {casePendingReviews.length > 0 && (
          <div className="mb-4 flex flex-col gap-2 rounded-xl border border-changed/40 bg-changed-tint/65 p-3.5">
            <div className="flex items-center gap-2 text-[12px] font-semibold text-changed-text">
              <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
              <span>{tx('modal.pending_decision_heading')}</span>
            </div>
            {casePendingReviews.map((review) => {
              const amount = proposalAmount(review.params);
              const isBusy = approvingId === review.id;
              return (
                <div
                  key={review.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-changed/25 bg-surface-raised px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span className="text-[13.5px] font-semibold text-text">
                        {t(keys.action(review.action))}
                      </span>
                      {amount && (
                        <span className="font-code text-[15px] font-bold text-changed-text tabular-nums">
                          {formatMoney(amount, locale)}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 font-code text-[11.5px] text-text-muted">{review.summary}</p>
                  </div>
                  <button
                    type="button"
                    disabled={approvingId !== null}
                    onClick={() => void handleQuickApprove(review)}
                    className="inline-flex min-h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12.5px] font-semibold text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-50"
                  >
                    <Check className="size-3.5" aria-hidden="true" />
                    <span>
                      {isBusy
                        ? tx('reviews.approving')
                        : amount
                          ? t('audit.decision.approve_amount', { amount: formatMoney(amount, locale) })
                          : tx('reviews.approve')}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Two-column Ticket Details: Left (Description, Messages, Triage/SLA, Photos) · Right (Agent Timeline & Tasks) */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          {/* Left Column */}
          <div className="flex min-w-0 flex-col gap-4">
            {/* Triage & SLA Summary */}
            <section className="flex flex-col gap-2 rounded-xl border border-border bg-surface-sunken/55 p-3.5">
              <h3 className="flex items-center gap-1.5 font-code text-[10.5px] font-semibold tracking-[0.05em] text-text-subtle uppercase">
                <Sparkles className="size-3.5 text-accent-text" aria-hidden="true" />
                <span>{tx('modal.triage_sla_heading')}</span>
              </h3>
              <TriageInfo card={activeCard} now={now} surface="paper" detailed />
              <HandlingTimer card={activeCard} now={now} surface="paper" detailed />
              {c.waitingOn && (
                <p className="text-[12px] text-text-muted" title={c.waitingOn}>
                  {t('audit.board.waiting_on', {
                    who: formatProviderRef(c.waitingOn, tx('service.provider_assigned')),
                  })}
                </p>
              )}
            </section>

            {/* Guest Description & Conversation */}
            <section className="flex flex-col gap-2.5 rounded-xl border border-border bg-surface-sunken/40 p-3.5">
              <h3 className="flex items-center gap-1.5 font-code text-[10.5px] font-semibold tracking-[0.05em] text-text-subtle uppercase">
                <MessageSquare className="size-3.5 text-accent-text" aria-hidden="true" />
                <span>{tx('modal.description_heading')}</span>
              </h3>

              {detailStatus === 'loading' ? (
                <div className="flex flex-col gap-2" aria-label={tx('modal.loading_details')}>
                  <Skeleton className="h-12 w-full rounded-lg" />
                  <Skeleton className="h-12 w-4/5 rounded-lg" />
                </div>
              ) : detailStatus === 'error' ? (
                <p className="text-[12.5px] text-text-muted">{tx('modal.error_details')}</p>
              ) : messages.length === 0 ? (
                <p className="text-[12.5px] text-text-muted">{tx('modal.no_messages')}</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {messages.slice(-5).map((msg) => {
                    const isGuest = msg.authorType === 'guest';
                    const isInternal = msg.visibility === 'internal';
                    const authorLabel =
                      msg.authorType === 'agent' && msg.agentId
                        ? agentName(msg.agentId as AgentKey)
                        : isGuest
                          ? t('audit.transcript.author_guest')
                          : msg.authorType === 'auditor'
                            ? t('audit.transcript.author_auditor')
                            : t('audit.transcript.author_system');
                    return (
                      <li
                        key={msg.id}
                        className={cn(
                          'rounded-lg border px-3 py-2 text-[12.5px] leading-relaxed',
                          isGuest
                            ? 'border-border-strong/70 bg-surface-raised text-text'
                            : isInternal
                              ? 'border-changed/30 bg-changed-tint/45 text-text'
                              : 'border-border/70 bg-surface-sunken text-text-muted',
                        )}
                      >
                        <div className="mb-1 flex items-center justify-between gap-2 font-code text-[10.5px] text-text-subtle">
                          <span className="font-semibold uppercase">
                            {authorLabel}
                          </span>
                          <span className="tabular-nums">{formatTime(msg.createdAt, locale)}</span>
                        </div>
                        <p className="whitespace-pre-wrap break-words">{msg.body}</p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* Photo Evidence Preview */}
            {photos.length > 0 && (
              <section className="flex flex-col gap-2 rounded-xl border border-border bg-surface-sunken/40 p-3.5">
                <h3 className="flex items-center gap-1.5 font-code text-[10.5px] font-semibold tracking-[0.05em] text-text-subtle uppercase">
                  <Camera className="size-3.5 text-accent-text" aria-hidden="true" />
                  <span>{tx('photo.heading')}</span>
                </h3>
                <div className="grid grid-cols-3 gap-2">
                  {photos.slice(0, 6).map((photo, idx) => (
                    <div
                      key={photo.id}
                      className="overflow-hidden rounded-lg border border-border bg-surface-raised"
                    >
                      {photo.signedUrl ? (
                        <img
                          src={photo.signedUrl}
                          alt={tx('photo.uploaded_alt', { index: idx + 1 })}
                          className="h-20 w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-20 items-center justify-center text-[11px] text-text-subtle">
                          {tx('photo.preview_unavailable')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>

          {/* Right Column: Agent Tasks & Chronological Tracking */}
          <div className="flex min-w-0 flex-col gap-4">
            {/* Open Tasks */}
            <section className="flex flex-col gap-2 rounded-xl border border-border bg-surface-sunken/40 p-3.5">
              <h3 className="font-code text-[10.5px] font-semibold tracking-[0.05em] text-text-subtle uppercase">
                {tx('modal.tasks_heading')}
              </h3>
              {activeCard.openTasks.length === 0 ? (
                <p className="text-[12px] text-text-muted">{tx('modal.no_tasks')}</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {activeCard.openTasks.map((task) => (
                    <li
                      key={task.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-raised px-2.5 py-2 text-[12px]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {task.assignedAgent && <AgentAvatar agentId={task.assignedAgent} size="xs" />}
                        <span className="truncate font-medium text-text">{task.title}</span>
                      </div>
                      <Badge variant="default" className="shrink-0 text-[10px]">
                        {t(keys.taskStatus(task.status))}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Agent Tracking & Timeline */}
            <section className="flex flex-col gap-2 rounded-xl border border-border bg-surface-sunken/40 p-3.5">
              <h3 className="flex items-center gap-1.5 font-code text-[10.5px] font-semibold tracking-[0.05em] text-text-subtle uppercase">
                <Activity className="size-3.5 text-accent-text" aria-hidden="true" />
                <span>{tx('modal.agent_tracking_heading')}</span>
              </h3>
              {events.length === 0 ? (
                <p className="text-[12px] text-text-muted">{tx('modal.no_events')}</p>
              ) : (
                <ol className="flex flex-col gap-2">
                  {events.slice(0, 8).map((ev) => (
                    <li
                      key={ev.id}
                      className="flex items-start gap-2 rounded-lg border border-border/75 bg-surface-raised px-2.5 py-2 text-[12px]"
                    >
                      {ev.actor.type === 'agent' ? (
                        <AgentAvatar agentId={ev.actor.agentId} size="xs" />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-sunken font-code text-[9px] font-semibold text-text-muted uppercase"
                        >
                          {ev.actor.type.slice(0, 2)}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-1.5">
                          <span className="truncate font-medium text-text">{t(keys.event(ev.type))}</span>
                          <span className="shrink-0 font-code text-[10px] text-text-subtle tabular-nums">
                            {formatTime(ev.createdAt, locale)}
                          </span>
                        </div>
                        {ev.actor.type === 'agent' && (
                          <p className="text-[11px] text-text-muted">{agentName(ev.actor.agentId)}</p>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        </div>
      </div>

      {/* Modal Footer */}
      <div className="flex items-center justify-between gap-3 border-t border-border bg-surface-sunken/45 px-5 py-3">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-10 cursor-pointer items-center justify-center rounded-xl border border-border bg-surface-raised px-3.5 text-[13px] font-medium text-text-muted transition-colors hover:border-border-strong hover:text-text"
        >
          {tx('modal.close')}
        </button>

        <Link
          to={caseUrl}
          onClick={onClose}
          className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-accent px-4 text-[13px] font-semibold text-on-accent transition-colors hover:bg-accent-hover"
        >
          <span>{tx('modal.open_full')}</span>
          <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
        </Link>
      </div>
    </motion.div>
  );
}
