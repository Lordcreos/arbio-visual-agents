import { Message, type ActionEvent, type CaseCard, type EventType } from '@arbio/contracts';
import { Chip } from '../../../../components/ui/Chip';
import { StatusTrack, type TrackStep } from '../../../../components/ui/StatusTrack';
import { useI18n } from '../../../../i18n';
import { cn } from '../../../../lib/cn';
import { formatDateTime, formatTime } from '../../../../lib/format';
import { agentTextStyle, useAgentLabels } from '../../lib/agents';
import { keys } from '../../lib/labels';
import { useActorLabel } from '../ActivityFeed';

const REPAIR_EVENTS: ReadonlySet<EventType> = new Set<EventType>([
  'case.created',
  'case.triaged',
  'case.status_changed',
  'case.reopened',
  'case.resolved',
  'service.requested',
  'service.accepted',
  'service.failed',
  'service.completed',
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

/** Repair and Compensation as two separate tracks; steps only from persisted events. */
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
  const empty = <p className="text-sm text-text-muted">{t('audit.tracks.no_steps')}</p>;

  return (
    <section aria-labelledby="tracks-heading" className="flex flex-col gap-4 rounded-lg border border-border bg-surface-raised p-5">
      <h2 id="tracks-heading" className="font-board text-[17px] font-bold tracking-[0.08em] text-text-muted uppercase">
        {t('audit.tracks.heading')}
      </h2>
      <StatusTrack
        title={t('audit.tracks.repair')}
        chip={
          <Chip tone={c.operationalStatus === 'resolved' ? 'success' : c.operationalStatus.startsWith('waiting') ? 'waiting' : 'neutral'}>
            {t(keys.op(c.operationalStatus))}
          </Chip>
        }
        steps={repair}
        note={repair.length === 0 ? empty : t('audit.tracks.repair_rule')}
        stateLabels={stateLabels}
      />
      <StatusTrack
        title={t('audit.tracks.compensation')}
        chip={<Chip tone={c.commercialStatus === 'executed' ? 'success' : 'neutral'}>{t(keys.com(c.commercialStatus))}</Chip>}
        steps={commercial}
        note={commercial.length === 0 ? empty : t('audit.tracks.compensation_rule')}
        stateLabels={stateLabels}
      />
    </section>
  );
}

export function TaskList({ card }: { readonly card: CaseCard }) {
  const { t } = useI18n();
  const { name } = useAgentLabels();
  return (
    <section aria-labelledby="tasks-heading" className="flex flex-col gap-2 rounded-lg border border-border bg-surface-raised p-5">
      <h2 id="tasks-heading" className="font-board text-[17px] font-bold tracking-[0.08em] text-text-muted uppercase">
        {t('audit.case.tasks_heading')}
      </h2>
      {card.openTasks.length === 0 ? (
        <p className="text-sm text-text-muted">{t('audit.case.tasks_empty')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {card.openTasks.map((task) => (
            <li key={task.id} data-target-ref={`task:${task.id}`} className="flex flex-col gap-1 py-2 text-sm">
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold">{task.title}</span>
                <Chip tone={task.status === 'blocked' || task.status === 'failed' ? 'blocked' : task.status === 'waiting' ? 'waiting' : 'neutral'}>
                  {t(keys.taskStatus(task.status))}
                </Chip>
              </span>
              <span className="text-text-muted">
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

export function Timeline({ events }: { readonly events: readonly ActionEvent[] }) {
  const { t, locale } = useI18n();
  const actorLabel = useActorLabel();
  const rows = [...events].sort((a, b) => a.seq - b.seq);
  return (
    <section aria-labelledby="timeline-heading" className="flex flex-col gap-2 rounded-lg border border-border bg-surface-raised p-5">
      <h2 id="timeline-heading" className="font-board text-[17px] font-bold tracking-[0.08em] text-text-muted uppercase">
        {t('audit.timeline.heading')}
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-text-muted">{t('audit.timeline.empty')}</p>
      ) : (
        <ol className="flex flex-col">
          {rows.map((event) => {
            const actor = actorLabel(event.actor);
            return (
              <li key={event.id} className="grid grid-cols-[3rem_1fr] gap-x-2 border-b border-border py-2 text-sm last:border-b-0">
                <time dateTime={event.createdAt} className="font-code text-[12px] text-text-muted tabular-nums" title={formatDateTime(event.createdAt, locale)}>
                  {formatTime(event.createdAt, locale)}
                </time>
                <div className="min-w-0">
                  <p>
                    <span className={cn('font-bold', actor.className)}>{actor.label}</span>
                    {event.tool && <span className="ml-2 font-code text-[12px] text-text-muted">{event.tool}</span>}
                  </p>
                  <p>
                    {t(keys.event(event.type))}
                    {event.status !== 'ok' && (
                      <span className="ml-1.5 font-bold text-text-muted">· {t(keys.eventStatus(event.status))}</span>
                    )}
                    {event.caseVersion !== null && (
                      <span className="ml-1.5 font-code text-[12px] text-text-muted">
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

/** Full transcript including internal notes. Rows that fail the Message schema are skipped. */
export function Transcript({ messages }: { readonly messages: readonly Record<string, unknown>[] }) {
  const { t, locale } = useI18n();
  const { name } = useAgentLabels();
  const parsed = messages
    .map((m) => Message.safeParse(m))
    .flatMap((r) => (r.success ? [r.data] : []))
    .sort((a, b) => a.seq - b.seq);

  return (
    <section aria-labelledby="transcript-heading" className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-5">
      <h2 id="transcript-heading" className="font-board text-[17px] font-bold tracking-[0.08em] text-text-muted uppercase">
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
              <li key={m.id} className={cn('flex max-w-[90%] flex-col gap-1 md:max-w-[78%]', guest ? 'self-end items-end' : 'self-start')}>
                <p className="flex flex-wrap items-center gap-2 text-[12.5px] text-text-muted">
                  <span
                    className={cn('font-bold', !m.agentId && 'text-text')}
                    style={m.agentId ? agentTextStyle(m.agentId) : undefined}
                  >
                    {author}
                  </span>
                  <time dateTime={m.createdAt} className="font-code tabular-nums">{formatTime(m.createdAt, locale)}</time>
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
