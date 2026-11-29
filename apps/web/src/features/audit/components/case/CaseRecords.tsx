import { useState } from 'react';
import {
  AlertOctagon,
  Bot,
  CheckCircle2,
  CircleDot,
  Clock,
  Gift,
  GitBranch,
  ListChecks,
  Lock,
  MessageSquare,
  Send,
  Terminal,
  User,
  UserCheck,
  Wrench,
} from 'lucide-react';
import type { ActionEvent, CaseCard, EventType, Message, TaskStatus } from '@arbio/contracts';
import { Badge } from '../../../../components/ui/badge';
import { Card } from '../../../../components/ui/card';
import { StatusTrack, type TrackStep } from '../../../../components/ui/StatusTrack';
import { useI18n } from '../../../../i18n';
import { cn } from '../../../../lib/cn';
import { formatDateTime, formatTime } from '../../../../lib/format';
import { agentFillStyle, agentTextStyle, useAgentLabels } from '../../lib/agents';
import { useAuditExtrasI18n } from '../../lib/audit-extras-i18n';
import { keys } from '../../lib/labels';
import { useActorLabel } from '../ActivityFeed';

const REPAIR_EVENTS: ReadonlySet<EventType> = new Set<EventType>([
  'case.created',
  'case.triaged',
  'case.retriaged',
  'case.first_reply_sent',
  'case.handled',
  'case.status_changed',
  'case.reopened',
  'case.resolved',
  'service.requested',
  'service.accepted',
  'service.failed',
  'service.completed',
  'stay_change.proposed',
  'stay_change.applied',
  'evidence.recorded',
  'verification.passed',
  'verification.failed',
  'human.escalated',
]);

const COMMERCIAL_EVENTS: ReadonlySet<EventType> = new Set<EventType>([
  'compensation.proposed',
  'compensation.approved',
  'compensation.issued',
  'compensation.delivered',
  'compensation.blocked',
  'approval.requested',
  'review.approved',
  'review.changes_requested',
  'review.rejected',
  'review.conflict',
  'refund.requested',
  'refund.accepted',
  'refund.failed',
]);

function useSteps(events: readonly ActionEvent[], types: ReadonlySet<EventType>): TrackStep[] {
  const { t, locale } = useI18n();
  const matching = events.filter((e) => types.has(e.type)).sort((a, b) => a.seq - b.seq);
  const collapsed: Array<{ event: ActionEvent; count: number }> = [];
  for (const event of matching) {
    const prev = collapsed[collapsed.length - 1];
    if (prev && prev.event.type === event.type) {
      prev.event = event;
      prev.count += 1;
    } else {
      collapsed.push({ event, count: 1 });
    }
  }
  return collapsed.map(({ event, count }, index) => ({
    id: event.id,
    state: index === collapsed.length - 1 ? 'current' : 'done',
    time: formatTime(event.createdAt, locale),
    text: count > 1 ? `${t(keys.event(event.type))} ×${count}` : t(keys.event(event.type)),
  }));
}

function TaskStatusIcon({ status }: { readonly status: TaskStatus }) {
  if (status === 'blocked' || status === 'failed') {
    return <AlertOctagon className="size-3 shrink-0" aria-hidden="true" />;
  }
  if (status === 'waiting') {
    return <Clock className="size-3 shrink-0" aria-hidden="true" />;
  }
  if (status === 'done') {
    return <CheckCircle2 className="size-3 shrink-0" aria-hidden="true" />;
  }
  return <CircleDot className="size-3 shrink-0" aria-hidden="true" />;
}

/** Dual-track Repair & Compensation cards with vertical steppers and honest footer rules. */
export function TwoTracks({ card, events }: { readonly card: CaseCard; readonly events: readonly ActionEvent[] }) {
  const { t } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const repair = useSteps(events, REPAIR_EVENTS);
  const commercial = useSteps(events, COMMERCIAL_EVENTS);
  const stateLabels = {
    done: t('audit.tracks.step_done'),
    current: t('audit.tracks.step_current'),
    future: t('audit.tracks.step_future'),
  };
  const c = card.case;
  const empty = t('audit.tracks.no_steps');

  return (
    <Card className="p-5">
      <section aria-labelledby="tracks-heading" className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <GitBranch className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
            <h2
              id="tracks-heading"
              className="truncate text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-text"
            >
              {t('audit.tracks.heading')}
            </h2>
          </div>
          <span className="shrink-0 font-code text-[11px] font-medium text-text-muted">
            {tx('case.tracks_dual_state')}
          </span>
        </div>

        <div className="rounded-xl border border-border/75 bg-surface-sunken/50 p-4">
          <StatusTrack
            title={
              <span className="inline-flex items-center gap-2 text-[12px] font-semibold tracking-[0.03em] text-text-muted uppercase">
                <Wrench className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
                <span>{tx('case.track_repair_numbered')}</span>
              </span>
            }
            chip={
              <Badge
                variant={
                  c.operationalStatus === 'resolved'
                    ? 'success'
                    : c.operationalStatus === 'waiting_human' || c.operationalStatus === 'awaiting_review'
                      ? 'changed'
                      : c.operationalStatus.startsWith('waiting')
                        ? 'waiting'
                        : 'accent'
                }
                className="font-code text-[11px]"
              >
                {t(keys.op(c.operationalStatus))}
              </Badge>
            }
            steps={repair}
            note={repair.length === 0 ? empty : t('audit.tracks.repair_rule')}
            stateLabels={stateLabels}
          />
        </div>

        <div className="rounded-xl border border-border/75 bg-surface-sunken/50 p-4">
          <StatusTrack
            title={
              <span className="inline-flex items-center gap-2 text-[12px] font-semibold tracking-[0.03em] text-text-muted uppercase">
                <Gift className="size-3.5 shrink-0 text-changed-text" aria-hidden="true" />
                <span>{tx('case.track_compensation_numbered')}</span>
              </span>
            }
            chip={
              <Badge
                variant={
                  c.commercialStatus === 'executed'
                    ? 'success'
                    : c.commercialStatus === 'pending_approval' || c.commercialStatus === 'proposed'
                      ? 'changed'
                      : 'default'
                }
                className="font-code text-[11px]"
              >
                {t(keys.com(c.commercialStatus))}
              </Badge>
            }
            steps={commercial}
            note={commercial.length === 0 ? empty : t('audit.tracks.compensation_rule')}
            stateLabels={stateLabels}
          />
        </div>
      </section>
    </Card>
  );
}

/** Open tasks card with status badges, agent color indicators, and waiting reasons. */
export function TaskList({ card }: { readonly card: CaseCard }) {
  const { t } = useI18n();
  const { name, code } = useAgentLabels();

  return (
    <Card className="p-5">
      <section aria-labelledby="tasks-heading" className="flex flex-col gap-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <ListChecks className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
            <h2
              id="tasks-heading"
              className="truncate text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-text"
            >
              {t('audit.case.tasks_heading')}
            </h2>
          </div>
          <Badge variant="secondary" className="font-code text-[11px] font-semibold tabular-nums">
            {card.openTasks.length}
          </Badge>
        </div>

        {card.openTasks.length === 0 ? (
          <p className="rounded-xl border border-border/70 bg-surface-sunken/40 px-3.5 py-3 text-sm text-text-muted">
            {t('audit.case.tasks_empty')}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {card.openTasks.map((task) => (
              <li
                key={task.id}
                data-target-ref={`task:${task.id}`}
                className="flex flex-col gap-1.5 rounded-xl border border-border/75 bg-surface-sunken/50 px-3.5 py-3 text-sm"
              >
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 font-semibold text-text">{task.title}</span>
                  <Badge
                    variant={
                      task.status === 'blocked' || task.status === 'failed'
                        ? 'blocked'
                        : task.status === 'waiting'
                          ? 'changed'
                          : task.status === 'done'
                            ? 'success'
                            : 'default'
                    }
                  >
                    <TaskStatusIcon status={task.status} />
                    <span>{t(keys.taskStatus(task.status))}</span>
                  </Badge>
                </span>
                <span className="flex flex-wrap items-center gap-1.5 font-code text-[11.5px] text-text-muted">
                  {task.assignedAgent ? (
                    <>
                      <span
                        aria-hidden="true"
                        style={agentFillStyle(task.assignedAgent)}
                        className="size-2 shrink-0 rounded-full"
                      />
                      <span className="font-semibold" style={agentTextStyle(task.assignedAgent)}>
                        {code(task.assignedAgent)} · {name(task.assignedAgent)}
                      </span>
                    </>
                  ) : (
                    <span className="font-medium text-text">{task.assignedQueue}</span>
                  )}
                  {task.waitingReason && (
                    <span className="min-w-0 break-words font-sans text-[12px]">
                      · {t('audit.case.waiting_reason', { reason: task.waitingReason })}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Card>
  );
}

const NOISY_RUN_EVENT_TYPES: ReadonlySet<EventType> = new Set<EventType>([
  'run.started',
  'run.completed',
]);

/** Chronological audit log with tabular mono timestamps, agent dots, version badges, and mono tool pills. */
export function Timeline({ events }: { readonly events: readonly ActionEvent[] }) {
  const { t, locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const actorLabel = useActorLabel();
  const [showRuns, setShowRuns] = useState(false);
  const allRows = [...events].sort((a, b) => a.seq - b.seq);
  const hiddenRunCount = allRows.filter((e) => NOISY_RUN_EVENT_TYPES.has(e.type)).length;
  const rows = showRuns ? allRows : allRows.filter((e) => !NOISY_RUN_EVENT_TYPES.has(e.type));
  const versions = allRows
    .map((event) => event.caseVersion)
    .filter((v): v is number => v !== null);
  const versionRangeLabel =
    versions.length > 0
      ? tx('case.version_range', { min: Math.min(...versions), max: Math.max(...versions) })
      : String(allRows.length);

  return (
    <Card className="p-5">
      <section aria-labelledby="timeline-heading" className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Terminal className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
            <h2
              id="timeline-heading"
              className="truncate text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-text"
            >
              {t('audit.timeline.heading')}
            </h2>
          </div>
          <div className="flex items-center gap-1.5">
            {hiddenRunCount > 0 && (
              <button
                type="button"
                aria-pressed={showRuns}
                data-timeline-runs-toggle
                onClick={() => setShowRuns((prev) => !prev)}
                className="inline-flex h-7 cursor-pointer items-center rounded-lg border border-border/80 bg-surface-sunken/60 px-2 font-code text-[10.5px] font-medium text-text-muted transition-colors hover:border-border-strong hover:text-text"
              >
                {showRuns
                  ? tx('timeline.hide_runs')
                  : tx('timeline.show_runs', { count: hiddenRunCount })}
              </button>
            )}
            <Badge variant="default" className="font-code text-[11px] font-semibold tabular-nums">
              {versionRangeLabel}
            </Badge>
          </div>
        </div>

        {allRows.length === 0 ? (
          <p className="rounded-xl border border-border/70 bg-surface-sunken/40 px-3.5 py-3 text-sm text-text-muted">
            {t('audit.timeline.empty')}
          </p>
        ) : rows.length === 0 ? (
          <p className="rounded-xl border border-border/70 bg-surface-sunken/40 px-3.5 py-3 text-sm text-text-muted">
            {tx('timeline.only_runs_hidden', { count: hiddenRunCount })}
          </p>
        ) : (
          <ol className="audit-lane-scroll flex max-h-[28rem] flex-col gap-2 overflow-y-auto pr-1">
            {rows.map((event) => {
              const actor = actorLabel(event.actor);
              const agentId = event.actor.type === 'agent' ? event.actor.agentId : null;
              const isEscalationTool =
                event.tool === 'escalate_to_human' || event.type === 'human.escalated';

              return (
                <li
                  key={event.id}
                  className="grid grid-cols-[3rem_1fr] items-start gap-x-2.5 rounded-xl border border-border/70 bg-surface-sunken/45 px-3 py-2.5 text-sm"
                >
                  <time
                    dateTime={event.createdAt}
                    className="pt-0.5 font-code text-[11.5px] font-medium text-text-subtle tabular-nums"
                    title={formatDateTime(event.createdAt, locale)}
                  >
                    {formatTime(event.createdAt, locale)}
                  </time>
                  <div className="flex min-w-0 flex-col gap-1">
                    <p className="flex flex-wrap items-center gap-1.5">
                      {agentId ? (
                        <span
                          aria-hidden="true"
                          style={agentFillStyle(agentId)}
                          className="size-2 shrink-0 rounded-full"
                        />
                      ) : event.actor.type === 'user' && event.actor.role !== 'guest' ? (
                        <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-human" />
                      ) : (
                        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-border-strong" />
                      )}
                      <span
                        className={cn('text-[12.5px] font-semibold tracking-[-0.01em]', actor.className)}
                        style={actor.style}
                      >
                        {actor.label}
                      </span>
                      {event.caseVersion !== null && (
                        <span className="font-code text-[11px] text-text-subtle tabular-nums">
                          {t('audit.case.version', { version: event.caseVersion })}
                        </span>
                      )}
                    </p>

                    {event.tool && (
                      <span
                        className={cn(
                          'w-fit max-w-full truncate rounded-md border px-2 py-0.5 font-code text-[11px] font-medium',
                          isEscalationTool
                            ? 'border-changed/35 bg-changed-tint text-changed-text'
                            : 'border-border/80 bg-surface-raised text-accent-text',
                        )}
                      >
                        {event.tool}
                      </span>
                    )}

                    <p className="text-[12.5px] leading-snug text-text-muted">
                      {t(keys.event(event.type))}
                      {event.status !== 'ok' && (
                        <span className="ml-1.5 font-medium text-changed-text">
                          · {t(keys.eventStatus(event.status))}
                        </span>
                      )}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </Card>
  );
}

/**
 * Unmistakable 4-way multi-party conversation thread (Stitch 6.):
 * 1) Guest bubble (left, sunken/raised contrast with crisp border)
 * 2) Concierge AI bubble (right, Royal Cobalt bg-accent text-on-accent + mono agent badge)
 * 3) Internal Note (full-width dashed amber border + subtle amber tint + Lock icon + INTERNAL NOTE header)
 * 4) Human Auditor reply (right, inverse high-contrast bg-human text-on-human)
 */
export function Transcript({
  messages,
  lockedComposer = false,
}: {
  readonly messages: readonly Message[];
  readonly lockedComposer?: boolean;
}) {
  const { t, locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const { name, code } = useAgentLabels();
  const parsed = [...messages].sort((a, b) => a.seq - b.seq);
  const internalCount = parsed.filter((m) => m.visibility === 'internal').length;
  const visibleCount = parsed.length - internalCount;
  const countLabel =
    internalCount > 0
      ? tx('case.transcript_counts', { messages: visibleCount, notes: internalCount })
      : tx('case.transcript_messages_only', { messages: parsed.length });

  return (
    <Card className="p-5 sm:p-6">
      <section aria-labelledby="transcript-heading" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <MessageSquare className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
            <h2
              id="transcript-heading"
              className="truncate text-[16px] leading-snug font-semibold tracking-[-0.018em] text-text"
            >
              {t('audit.transcript.heading')}
            </h2>
          </div>
          <span className="font-code text-[11.5px] font-medium text-text-muted tabular-nums">
            {countLabel}
          </span>
        </div>

        {parsed.length === 0 ? (
          <p className="rounded-xl border border-border/70 bg-surface-sunken/40 px-4 py-3 text-sm text-text-muted">
            {t('audit.transcript.empty')}
          </p>
        ) : (
          <ol className="flex flex-col gap-3.5 rounded-xl border border-border/75 bg-surface-sunken/45 p-4">
            {parsed.map((m) => {
              const isInternal = m.visibility === 'internal';
              const isGuest = m.authorType === 'guest';
              const isAuditor = m.authorType === 'auditor';
              const isAgent = m.authorType === 'agent';
              const isOutgoingReply = !isInternal && (isAgent || isAuditor);
              const author =
                isAgent && m.agentId
                  ? name(m.agentId)
                  : isGuest
                    ? t('audit.transcript.author_guest')
                    : isAuditor
                      ? t('audit.transcript.author_auditor')
                      : t('audit.transcript.author_system');

              if (isInternal) {
                return (
                  <li
                    key={m.id}
                    data-message-kind="internal"
                    className="my-0.5 flex w-full min-w-0 flex-col gap-1.5 self-stretch rounded-xl border border-dashed border-changed/55 bg-changed-tint/65 px-4 py-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.04em] text-changed-text uppercase">
                        <Lock className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          {tx('case.internal_note_header')} · {author}
                        </span>
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Badge variant="changed" className="py-0 text-[10px]">
                          {t('audit.transcript.internal')}
                        </Badge>
                        <time
                          dateTime={m.createdAt}
                          className="font-code text-[11px] text-text-muted tabular-nums"
                        >
                          {formatTime(m.createdAt, locale)}
                        </time>
                      </div>
                    </div>
                    <p className="text-[13.5px] leading-[1.5] break-words whitespace-pre-wrap text-text">
                      {m.body}
                    </p>
                  </li>
                );
              }

              return (
                <li
                  key={m.id}
                  data-message-kind={isAuditor ? 'auditor' : isAgent ? 'agent' : 'guest'}
                  className={cn(
                    'flex min-w-0 flex-col gap-1.5',
                    isOutgoingReply
                      ? 'max-w-[90%] items-end self-end md:max-w-[82%]'
                      : 'max-w-[90%] items-start self-start md:max-w-[82%]',
                  )}
                >
                  <p className="flex flex-wrap items-center gap-1.5 px-1 text-xs text-text-muted">
                    {isOutgoingReply && (
                      <time
                        dateTime={m.createdAt}
                        className="font-code text-[11px] text-text-subtle tabular-nums"
                      >
                        {formatTime(m.createdAt, locale)}
                      </time>
                    )}

                    {isAgent && m.agentId ? (
                      <span className="inline-flex items-center gap-1 rounded bg-accent/15 px-1.5 py-0.5 font-code text-[10.5px] leading-none font-semibold text-accent-text">
                        <Bot className="size-3 shrink-0" aria-hidden="true" />
                        <span>{code(m.agentId)}</span>
                      </span>
                    ) : isAgent ? (
                      <Bot className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
                    ) : isAuditor ? (
                      <UserCheck className="size-3.5 shrink-0 text-text" aria-hidden="true" />
                    ) : isGuest ? (
                      <User className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
                    ) : null}

                    <span
                      className={cn('font-semibold', isAuditor ? 'text-text' : !m.agentId && 'text-text')}
                      style={m.agentId ? agentTextStyle(m.agentId) : undefined}
                    >
                      {author}
                    </span>

                    {!isOutgoingReply && (
                      <time
                        dateTime={m.createdAt}
                        className="font-code text-[11px] text-text-subtle tabular-nums"
                      >
                        {formatTime(m.createdAt, locale)}
                      </time>
                    )}

                    {m.deliveryStatus !== 'sent' && (
                      <Badge variant="changed" className="py-0 text-[10.5px]">
                        {t(
                          m.deliveryStatus === 'pending'
                            ? 'audit.transcript.delivery_pending'
                            : m.deliveryStatus === 'failed'
                              ? 'audit.transcript.delivery_failed'
                              : 'audit.transcript.delivery_unknown',
                        )}
                      </Badge>
                    )}
                  </p>

                  <p
                    className={cn(
                      'px-4 py-2.5 text-[14px] leading-[1.5] break-words whitespace-pre-wrap',
                      isAuditor
                        ? 'rounded-2xl rounded-br-sm bg-human text-on-human shadow-raised'
                        : isAgent
                          ? 'rounded-2xl rounded-br-sm bg-accent text-on-accent shadow-2xs'
                          : 'rounded-2xl rounded-bl-sm border border-border-strong/70 bg-surface-raised text-text shadow-2xs',
                    )}
                  >
                    {m.body}
                  </p>
                </li>
              );
            })}
          </ol>
        )}

        {lockedComposer && (
          <div
            aria-disabled="true"
            data-composer-locked="true"
            className="flex items-center justify-between gap-3 rounded-xl border border-border/75 bg-surface-sunken/55 px-3.5 py-2.5 opacity-65 select-none"
          >
            <span className="inline-flex min-w-0 items-center gap-2 text-[13px] text-text-muted">
              <Lock className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
              <span className="truncate">{tx('case.composer_locked_hint')}</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border/80 bg-surface-raised px-3 py-1.5 text-[12px] font-semibold text-text-muted">
              <Send className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{t('audit.composer.send')}</span>
            </span>
          </div>
        )}
      </section>
    </Card>
  );
}
