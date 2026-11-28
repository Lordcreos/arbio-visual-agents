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

/** Repair and Compensation as two explicitly separated tracks; steps only from persisted events. */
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
      className="flex flex-col gap-4 rounded-lg border border-border bg-surface-raised p-5 shadow-raised"
    >
      <h2
        id="tracks-heading"
        className="border-b border-border pb-2.5 font-board text-[17px] font-bold tracking-[0.08em] text-text-muted uppercase"
      >
        {t('audit.tracks.heading')}
      </h2>

      <div className="rounded-md border border-border/80 bg-surface-sunken/45 p-3.5">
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

      <div className="rounded-md border border-border/80 bg-surface-sunken/75 p-3.5">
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
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-5 shadow-raised"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
        <h2
          id="tasks-heading"
          className="font-board text-[17px] font-bold tracking-[0.08em] text-text-muted uppercase"
        >
          {t('audit.case.tasks_heading')}
        </h2>
        <span className="rounded-xs bg-surface-sunken px-2 py-0.5 font-code text-[11.5px] font-semibold text-text-muted tabular-nums">
          {card.openTasks.length}
        </span>
      </div>
      {card.openTasks.length === 0 ? (
        <p className="text-sm text-text-muted">{t('audit.case.tasks_empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {card.openTasks.map((task) => (
            <li
              key={task.id}
              data-target-ref={`task:${task.id}`}
              className="flex flex-col gap-1.5 rounded-sm border border-border/70 bg-surface-sunken/50 px-3 py-2.5 text-sm"
            >
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-text">{task.title}</span>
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
              <span className="text-[13px] text-text-muted">
                {task.assignedAgent ? (
                  <span className="font-bold" style={agentTextStyle(task.assignedAgent)}>
                    {name(task.assignedAgent)}
                  </span>
                ) : (
                  task.assignedQueue
                )}
                {task.waitingReason && <> · {t('audit.case.waiting_reason', { reason: task.waitingReason })}</>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Timestamped Case Chronology audit log with alternating tonal rows and agent attribution. */
export function Timeline({ events }: { readonly events: readonly ActionEvent[] }) {
  const { t, locale } = useI18n();
  const { code } = useAgentLabels();
  const actorLabel = useActorLabel();
  const rows = [...events].sort((a, b) => a.seq - b.seq);
  return (
    <section
      aria-labelledby="timeline-heading"
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-5 shadow-raised"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
        <h2
          id="timeline-heading"
          className="font-board text-[17px] font-bold tracking-[0.08em] text-text-muted uppercase"
        >
          {t('audit.timeline.heading')}
        </h2>
        <span className="rounded-xs bg-surface-sunken px-2 py-0.5 font-code text-[11.5px] font-semibold text-text-muted tabular-nums">
          {rows.length}
        </span>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-text-muted">{t('audit.timeline.empty')}</p>
      ) : (
        <ol className="flex flex-col gap-1">
          {rows.map((event) => {
            const actor = actorLabel(event.actor);
            const agentId = event.actor.type === 'agent' ? event.actor.agentId : null;
            return (
              <li
                key={event.id}
                className="grid grid-cols-[3rem_1fr] items-baseline gap-x-2.5 rounded-sm px-2.5 py-2 text-sm odd:bg-surface-sunken/55"
              >
                <time
                  dateTime={event.createdAt}
                  className="font-code text-[12px] font-semibold text-text-muted tabular-nums"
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
                        className="inline-flex h-[18px] items-center rounded-xs px-1 font-code text-[10px] leading-none font-semibold text-on-agent"
                      >
                        {code(agentId)}
                      </span>
                    )}
                    <span className={cn('font-bold', actor.className)} style={actor.style}>
                      {actor.label}
                    </span>
                    {event.tool && (
                      <span className="rounded-xs bg-surface-raised px-1.5 py-0.5 font-code text-[11px] text-text-muted">
                        {event.tool}
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-[13.5px] text-text">
                    {t(keys.event(event.type))}
                    {event.status !== 'ok' && (
                      <span className="ml-1.5 font-bold text-text-muted">
                        · {t(keys.eventStatus(event.status))}
                      </span>
                    )}
                    {event.caseVersion !== null && (
                      <span className="ml-1.5 font-code text-[11.5px] text-text-muted">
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

/** Full transcript including internal notes (typed `Message[]` from `AuditCaseResponse`). */
export function Transcript({ messages }: { readonly messages: readonly Message[] }) {
  const { t, locale } = useI18n();
  const { name } = useAgentLabels();
  const parsed = [...messages].sort((a, b) => a.seq - b.seq);

  return (
    <section
      aria-labelledby="transcript-heading"
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-5 shadow-raised"
    >
      <h2
        id="transcript-heading"
        className="border-b border-border pb-2.5 font-board text-[17px] font-bold tracking-[0.08em] text-text-muted uppercase"
      >
        {t('audit.transcript.heading')}
      </h2>
      {parsed.length === 0 ? (
        <p className="text-sm text-text-muted">{t('audit.transcript.empty')}</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {parsed.map((m) => {
            const guest = m.authorType === 'guest';
            const author =
              m.authorType === 'agent' && m.agentId
                ? name(m.agentId)
                : m.authorType === 'guest'
                  ? t('audit.transcript.author_guest')
                  : m.authorType === 'auditor'
                    ? t('audit.transcript.author_auditor')
                    : t('audit.transcript.author_system');
            return (
              <li
                key={m.id}
                className={cn(
                  'flex max-w-[90%] flex-col gap-1 md:max-w-[78%]',
                  guest ? 'items-end self-end' : 'self-start',
                )}
              >
                <p className="flex flex-wrap items-center gap-2 text-[12.5px] text-text-muted">
                  <span
                    className={cn('font-bold', !m.agentId && 'text-text')}
                    style={m.agentId ? agentTextStyle(m.agentId) : undefined}
                  >
                    {author}
                  </span>
                  <time dateTime={m.createdAt} className="font-code tabular-nums">
                    {formatTime(m.createdAt, locale)}
                  </time>
                  {m.visibility === 'internal' && <Chip>{t('audit.transcript.internal')}</Chip>}
                  {m.deliveryStatus !== 'sent' && (
                    <span className="font-bold">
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
                    'rounded-lg px-4 py-3 text-base whitespace-pre-wrap',
                    guest
                      ? 'rounded-br-xs bg-text text-surface-raised'
                      : m.visibility === 'internal'
                        ? 'rounded-bl-xs border border-dashed border-border-strong bg-surface text-text'
                        : 'rounded-bl-xs bg-surface-sunken text-text',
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
