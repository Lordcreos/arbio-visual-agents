import type { ActionEvent, CaseCard, EventType, Message } from '@arbio/contracts';
import { Chip } from '../../../../components/ui/Chip';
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

/** Repair and Compensation as two explicitly separated Apple order-tracker cards; steps only from persisted events. */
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
    <section
      aria-labelledby="tracks-heading"
      className="flex flex-col gap-4 rounded-2xl border border-border/90 bg-surface-raised p-5 shadow-raised"
    >
      <h2
        id="tracks-heading"
        className="text-[16px] leading-snug font-semibold tracking-[-0.015em] text-text"
      >
        {t('audit.tracks.heading')}
      </h2>

      <div className="rounded-xl border border-border/75 bg-surface-sunken/55 p-4">
        <StatusTrack
          title={t('audit.tracks.repair')}
          chip={
            <Chip
              tone={
                c.operationalStatus === 'resolved'
                  ? 'success'
                  : c.operationalStatus.startsWith('waiting')
                    ? 'waiting'
                    : 'neutral'
              }
            >
              {t(keys.op(c.operationalStatus))}
            </Chip>
          }
          steps={repair}
          note={repair.length === 0 ? empty : t('audit.tracks.repair_rule')}
          stateLabels={stateLabels}
        />
      </div>

      <div className="rounded-xl border border-border/75 bg-surface-sunken/55 p-4">
        <StatusTrack
          title={t('audit.tracks.compensation')}
          chip={
            <Chip
              tone={
                c.commercialStatus === 'executed'
                  ? 'success'
                  : c.commercialStatus === 'pending_approval' || c.commercialStatus === 'proposed'
                    ? 'changed'
                    : 'neutral'
              }
            >
              {t(keys.com(c.commercialStatus))}
            </Chip>
          }
          steps={commercial}
          note={commercial.length === 0 ? empty : t('audit.tracks.compensation_rule')}
          stateLabels={stateLabels}
        />
      </div>
    </section>
  );
}

export function TaskList({ card }: { readonly card: CaseCard }) {
  const { t } = useI18n();
  const { name } = useAgentLabels();
  return (
    <section
      aria-labelledby="tasks-heading"
      className="flex flex-col gap-3.5 rounded-2xl border border-border/90 bg-surface-raised p-5 shadow-raised"
    >
      <div className="flex items-center justify-between gap-2">
        <h2
          id="tasks-heading"
          className="text-[16px] leading-snug font-semibold tracking-[-0.015em] text-text"
        >
          {t('audit.case.tasks_heading')}
        </h2>
        <span className="rounded-full bg-surface-sunken px-2.5 py-0.5 font-code text-xs font-medium text-text-muted tabular-nums">
          {card.openTasks.length}
        </span>
      </div>
      {card.openTasks.length === 0 ? (
        <p className="text-sm text-text-muted">{t('audit.case.tasks_empty')}</p>
      ) : (
        <ul className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border/75 bg-surface-sunken/55">
          {card.openTasks.map((task) => (
            <li
              key={task.id}
              data-target-ref={`task:${task.id}`}
              className="flex flex-col gap-1.5 px-3.5 py-3 text-sm"
            >
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 font-semibold text-text">{task.title}</span>
                <Chip
                  tone={
                    task.status === 'blocked' || task.status === 'failed'
                      ? 'blocked'
                      : task.status === 'waiting'
                        ? 'waiting'
                        : 'neutral'
                  }
                >
                  {t(keys.taskStatus(task.status))}
                </Chip>
              </span>
              <span className="flex flex-wrap items-center gap-1.5 text-[13px] text-text-muted">
                {task.assignedAgent ? (
                  <>
                    <span
                      aria-hidden="true"
                      style={agentFillStyle(task.assignedAgent)}
                      className="size-2 shrink-0 rounded-full"
                    />
                    <span className="font-medium" style={agentTextStyle(task.assignedAgent)}>
                      {name(task.assignedAgent)}
                    </span>
                  </>
                ) : (
                  <span>{task.assignedQueue}</span>
                )}
                {task.waitingReason && (
                  <span>· {t('audit.case.waiting_reason', { reason: task.waitingReason })}</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Quiet, scannable Apple inset audit chronology with agent dots, mono timestamps, and crisp tool badges. */
export function Timeline({ events }: { readonly events: readonly ActionEvent[] }) {
  const { t, locale } = useI18n();
  const actorLabel = useActorLabel();
  const rows = [...events].sort((a, b) => a.seq - b.seq);
  return (
    <section
      aria-labelledby="timeline-heading"
      className="flex flex-col gap-3.5 rounded-2xl border border-border/90 bg-surface-raised p-5 shadow-raised"
    >
      <div className="flex items-center justify-between gap-2">
        <h2
          id="timeline-heading"
          className="text-[16px] leading-snug font-semibold tracking-[-0.015em] text-text"
        >
          {t('audit.timeline.heading')}
        </h2>
        <span className="rounded-full bg-surface-sunken px-2.5 py-0.5 font-code text-xs font-medium text-text-muted tabular-nums">
          {rows.length}
        </span>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-text-muted">{t('audit.timeline.empty')}</p>
      ) : (
        <ol className="divide-y divide-border/65 overflow-hidden rounded-xl border border-border/75 bg-surface-sunken/45">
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
                  className="font-code text-xs font-medium text-text-muted tabular-nums"
                  title={formatDateTime(event.createdAt, locale)}
                >
                  {formatTime(event.createdAt, locale)}
                </time>
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-1.5">
                    {agentId && (
                      <span
                        aria-hidden="true"
                        style={agentFillStyle(agentId)}
                        className="size-2 shrink-0 rounded-full"
                      />
                    )}
                    <span className={cn('text-[13px] font-semibold', actor.className)} style={actor.style}>
                      {actor.label}
                    </span>
                    {event.tool && (
                      <span className="max-w-full truncate rounded-full border border-border/75 bg-surface-raised px-2 py-0.5 font-code text-[11px] text-text-muted">
                        {event.tool}
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-[13.5px] leading-snug text-text">
                    {t(keys.event(event.type))}
                    {event.status !== 'ok' && (
                      <span className="ml-1.5 font-medium text-text-muted">
                        · {t(keys.eventStatus(event.status))}
                      </span>
                    )}
                    {event.caseVersion !== null && (
                      <span className="ml-1.5 font-code text-[11.5px] text-text-muted tabular-nums">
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
  );
}

/** Full conversation transcript with clean iMessage-style bubbles separating Guest, Concierge/Staff, and internal notes. */
export function Transcript({ messages }: { readonly messages: readonly Message[] }) {
  const { t, locale } = useI18n();
  const { name } = useAgentLabels();
  const parsed = [...messages].sort((a, b) => a.seq - b.seq);

  return (
    <section
      aria-labelledby="transcript-heading"
      className="flex flex-col gap-4 rounded-2xl border border-border/90 bg-surface-raised p-5 shadow-raised"
    >
      <div className="flex items-center justify-between gap-2">
        <h2
          id="transcript-heading"
          className="text-[16px] leading-snug font-semibold tracking-[-0.015em] text-text"
        >
          {t('audit.transcript.heading')}
        </h2>
        <span className="rounded-full bg-surface-sunken px-2.5 py-0.5 font-code text-xs font-medium text-text-muted tabular-nums">
          {parsed.length}
        </span>
      </div>
      {parsed.length === 0 ? (
        <p className="text-sm text-text-muted">{t('audit.transcript.empty')}</p>
      ) : (
        <ol className="flex flex-col gap-3.5">
          {parsed.map((m) => {
            const isInternal = m.visibility === 'internal';
            const isGuest = m.authorType === 'guest';
            const isOutgoingReply = !isInternal && (m.authorType === 'agent' || m.authorType === 'auditor');
            const author =
              m.authorType === 'agent' && m.agentId
                ? name(m.agentId)
                : isGuest
                  ? t('audit.transcript.author_guest')
                  : m.authorType === 'auditor'
                    ? t('audit.transcript.author_auditor')
                    : t('audit.transcript.author_system');
            return (
              <li
                key={m.id}
                className={cn(
                  'flex min-w-0 flex-col gap-1',
                  isInternal
                    ? 'w-full self-stretch'
                    : isOutgoingReply
                      ? 'max-w-[90%] items-end self-end md:max-w-[78%]'
                      : 'max-w-[90%] items-start self-start md:max-w-[78%]',
                )}
              >
                <p className="flex flex-wrap items-center gap-1.5 px-1 text-xs text-text-muted">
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
                  <time dateTime={m.createdAt} className="font-code text-[11.5px] tabular-nums">
                    {formatTime(m.createdAt, locale)}
                  </time>
                  {isInternal && <Chip>{t('audit.transcript.internal')}</Chip>}
                  {m.deliveryStatus !== 'sent' && (
                    <span className="font-medium text-changed-text">
                      {t(
                        m.deliveryStatus === 'pending'
                          ? 'audit.transcript.delivery_pending'
                          : m.deliveryStatus === 'failed'
                            ? 'audit.transcript.delivery_failed'
                            : 'audit.transcript.delivery_unknown',
                      )}
                    </span>
                  )}
                </p>
                <p
                  className={cn(
                    'px-4 py-2.5 text-[15px] leading-[1.45] break-words whitespace-pre-wrap',
                    isInternal
                      ? 'rounded-xl border border-dashed border-border-strong/75 bg-surface text-text'
                      : isOutgoingReply
                        ? 'rounded-[18px] rounded-br-[6px] bg-accent text-on-accent'
                        : 'rounded-[18px] rounded-bl-[6px] bg-surface-sunken text-text',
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
  );
}
