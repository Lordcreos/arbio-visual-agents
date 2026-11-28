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
  return matching.map((event, index) => ({
    id: event.id,
    state: index === matching.length - 1 ? 'current' : 'done',
    time: formatTime(event.createdAt, locale),
    text: t(keys.event(event.type)),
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
        <div className="flex items-center gap-2">
          <GitBranch className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
          <h2
            id="tracks-heading"
            className="text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-text"
          >
            {t('audit.tracks.heading')}
          </h2>
        </div>

        <div className="rounded-xl border border-border/75 bg-surface-sunken/45 p-4">
          <StatusTrack
            title={
              <span className="inline-flex items-center gap-2">
                <Wrench className="size-4 shrink-0 text-accent-text" aria-hidden="true" />
                <span>{t('audit.tracks.repair')}</span>
              </span>
            }
            chip={
              <Badge
                variant={
                  c.operationalStatus === 'resolved'
                    ? 'success'
                    : c.operationalStatus.startsWith('waiting')
                      ? 'waiting'
                      : 'default'
                }
              >
                {t(keys.op(c.operationalStatus))}
              </Badge>
            }
            steps={repair}
            note={repair.length === 0 ? empty : t('audit.tracks.repair_rule')}
            stateLabels={stateLabels}
          />
        </div>

        <div className="rounded-xl border border-border/75 bg-surface-sunken/45 p-4">
          <StatusTrack
            title={
              <span className="inline-flex items-center gap-2">
                <Gift className="size-4 shrink-0 text-changed-text" aria-hidden="true" />
                <span>{t('audit.tracks.compensation')}</span>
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
  const { name } = useAgentLabels();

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
          <Badge variant="default" className="font-code text-[11px] font-semibold tabular-nums">
            {card.openTasks.length}
          </Badge>
        </div>

        {card.openTasks.length === 0 ? (
          <p className="rounded-xl border border-border/70 bg-surface-sunken/40 px-3.5 py-3 text-sm text-text-muted">
            {t('audit.case.tasks_empty')}
          </p>
        ) : (
          <ul className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border/75 bg-surface-sunken/45">
            {card.openTasks.map((task) => (
              <li
                key={task.id}
                data-target-ref={`task:${task.id}`}
                className="flex flex-col gap-1.5 px-3.5 py-3 text-sm"
              >
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 font-semibold text-text">{task.title}</span>
                  <Badge
                    variant={
                      task.status === 'blocked' || task.status === 'failed'
                        ? 'blocked'
                        : task.status === 'waiting'
                          ? 'waiting'
                          : task.status === 'done'
                            ? 'success'
                            : 'default'
                    }
                  >
                    <TaskStatusIcon status={task.status} />
                    <span>{t(keys.taskStatus(task.status))}</span>
                  </Badge>
                </span>
                <span className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-text-muted">
                  {task.assignedAgent ? (
                    <>
                      <span
                        aria-hidden="true"
                        style={agentFillStyle(task.assignedAgent)}
                        className="size-2 shrink-0 rounded-full"
                      />
                      <span className="font-semibold" style={agentTextStyle(task.assignedAgent)}>
                        {name(task.assignedAgent)}
                      </span>
                    </>
                  ) : (
                    <span className="font-medium text-text">{task.assignedQueue}</span>
                  )}
                  {task.waitingReason && (
                    <span className="min-w-0 break-words">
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

/** Chronological audit log with tabular mono timestamps, agent dots, and mono tool pills. */
export function Timeline({ events }: { readonly events: readonly ActionEvent[] }) {
  const { t, locale } = useI18n();
  const actorLabel = useActorLabel();
  const rows = [...events].sort((a, b) => a.seq - b.seq);

  return (
    <Card className="p-5">
      <section aria-labelledby="timeline-heading" className="flex flex-col gap-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Terminal className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
            <h2
              id="timeline-heading"
              className="truncate text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-text"
            >
              {t('audit.timeline.heading')}
            </h2>
          </div>
          <Badge variant="default" className="font-code text-[11px] font-semibold tabular-nums">
            {rows.length}
          </Badge>
        </div>

        {rows.length === 0 ? (
          <p className="rounded-xl border border-border/70 bg-surface-sunken/40 px-3.5 py-3 text-sm text-text-muted">
            {t('audit.timeline.empty')}
          </p>
        ) : (
          <ol className="divide-y divide-border/65 overflow-hidden rounded-xl border border-border/75 bg-surface-sunken/40">
            {rows.map((event) => {
              const actor = actorLabel(event.actor);
              const agentId = event.actor.type === 'agent' ? event.actor.agentId : null;
              return (
                <li
                  key={event.id}
                  className="grid grid-cols-[3.25rem_1fr] items-baseline gap-x-3 px-3.5 py-2.5 text-sm"
                >
                  <time
                    dateTime={event.createdAt}
                    className="font-code text-[11.5px] font-medium text-text-subtle tabular-nums"
                    title={formatDateTime(event.createdAt, locale)}
                  >
                    {formatTime(event.createdAt, locale)}
                  </time>
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-1.5">
                      {agentId ? (
                        <span
                          aria-hidden="true"
                          style={agentFillStyle(agentId)}
                          className="size-2 shrink-0 rounded-full"
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 rounded-full bg-border-strong"
                        />
                      )}
                      <span
                        className={cn('text-[12.5px] font-semibold tracking-[-0.01em]', actor.className)}
                        style={actor.style}
                      >
                        {actor.label}
                      </span>
                      {event.tool && (
                        <span className="max-w-full truncate rounded-md border border-border/75 bg-surface-raised px-1.5 py-0.5 font-code text-[10.5px] text-text-muted">
                          {event.tool}
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5 text-[13px] leading-snug text-text">
                      {t(keys.event(event.type))}
                      {event.status !== 'ok' && (
                        <span className="ml-1.5 font-medium text-changed-text">
                          · {t(keys.eventStatus(event.status))}
                        </span>
                      )}
                      {event.caseVersion !== null && (
                        <span className="ml-1.5 font-code text-[11px] text-text-subtle tabular-nums">
                          {t('audit.case.version', { version: event.caseVersion })}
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

/** Intercom Fin-grade multi-party conversation thread: guest, AI Concierge, Staff, and internal notes. */
export function Transcript({ messages }: { readonly messages: readonly Message[] }) {
  const { t, locale } = useI18n();
  const { name } = useAgentLabels();
  const parsed = [...messages].sort((a, b) => a.seq - b.seq);

  return (
    <Card className="p-5 sm:p-6">
      <section aria-labelledby="transcript-heading" className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <MessageSquare className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
            <h2
              id="transcript-heading"
              className="truncate text-[16px] leading-snug font-semibold tracking-[-0.018em] text-text"
            >
              {t('audit.transcript.heading')}
            </h2>
          </div>
          <Badge variant="default" className="font-code text-[11px] font-semibold tabular-nums">
            {parsed.length}
          </Badge>
        </div>

        {parsed.length === 0 ? (
          <p className="rounded-xl border border-border/70 bg-surface-sunken/40 px-4 py-3 text-sm text-text-muted">
            {t('audit.transcript.empty')}
          </p>
        ) : (
          <ol className="flex flex-col gap-3.5">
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

              return (
                <li
                  key={m.id}
                  className={cn(
                    'flex min-w-0 flex-col gap-1.5',
                    isInternal
                      ? 'w-full self-stretch'
                      : isOutgoingReply
                        ? 'max-w-[90%] items-end self-end md:max-w-[78%]'
                        : 'max-w-[90%] items-start self-start md:max-w-[78%]',
                  )}
                >
                  <p className="flex flex-wrap items-center gap-1.5 px-1 text-xs text-text-muted">
                    {isInternal ? (
                      <Lock className="size-3 shrink-0 text-text-subtle" aria-hidden="true" />
                    ) : isAgent ? (
                      <Bot className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
                    ) : isAuditor ? (
                      <UserCheck className="size-3.5 shrink-0 text-text" aria-hidden="true" />
                    ) : isGuest ? (
                      <User className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
                    ) : null}

                    {m.agentId && (
                      <span
                        aria-hidden="true"
                        style={agentFillStyle(m.agentId)}
                        className="size-2 shrink-0 rounded-full"
                      />
                    )}
                    <span
                      className={cn('font-semibold', !m.agentId && 'text-text')}
                      style={m.agentId ? agentTextStyle(m.agentId) : undefined}
                    >
                      {author}
                    </span>
                    <time
                      dateTime={m.createdAt}
                      className="font-code text-[11px] text-text-subtle tabular-nums"
                    >
                      {formatTime(m.createdAt, locale)}
                    </time>
                    {isInternal && (
                      <Badge variant="outline" className="py-0 text-[10.5px]">
                        <Lock className="size-2.5 shrink-0" aria-hidden="true" />
                        <span>{t('audit.transcript.internal')}</span>
                      </Badge>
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
                      'px-4 py-2.5 text-[14.5px] leading-[1.48] break-words whitespace-pre-wrap',
                      isInternal
                        ? 'rounded-xl border border-dashed border-border-strong/85 bg-surface-sunken/40 text-text'
                        : isAuditor
                          ? 'rounded-2xl rounded-br-sm bg-human text-on-human shadow-2xs'
                          : isAgent
                            ? 'rounded-2xl rounded-br-sm bg-accent text-on-accent shadow-2xs'
                            : 'rounded-2xl rounded-bl-sm border border-border/80 bg-surface-sunken/75 text-text',
                    )}
                  >
                    {m.body}
                  </p>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </Card>
  );
}
