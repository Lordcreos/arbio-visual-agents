import { useRef } from 'react';
import type { ActionEvent } from '@arbio/contracts';
import { useI18n, type TranslationKey } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatTime } from '../../../lib/format';
import type { CSSProperties } from 'react';
import { agentTextStyle, useAgentLabels } from '../lib/agents';
import { keys } from '../lib/labels';

const MAX_ROWS = 30;

export function useActorLabel() {
  const { t } = useI18n();
  const { name } = useAgentLabels();
  return (actor: ActionEvent['actor']): { label: string; className: string; style?: CSSProperties } => {
    switch (actor.type) {
      case 'agent':
        return { label: name(actor.agentId), className: '', style: agentTextStyle(actor.agentId) };
      case 'user': {
        const key: TranslationKey =
          actor.role === 'guest'
            ? 'audit.feed.actor_guest'
            : actor.role === 'admin'
              ? 'audit.feed.actor_admin'
              : 'audit.feed.actor_auditor';
        return { label: t(key), className: 'text-text' };
      }
      case 'provider':
        return {
          label: t(actor.simulated ? 'audit.feed.actor_provider_simulated' : 'audit.feed.actor_provider', {
            provider: actor.provider,
          }),
          className: 'text-text',
        };
      case 'system':
        return { label: t('audit.feed.actor_system'), className: 'text-text-muted' };
    }
  };
}

export interface ActivityFeedProps {
  readonly events: readonly ActionEvent[];
  readonly caseRefs: ReadonlyMap<string, string>;
}

/** Activity log from `action_events` (newest first). New rows get a one-shot changed wash. */
export function ActivityFeed({ events, caseRefs }: ActivityFeedProps) {
  const { t, locale } = useI18n();
  const actorLabel = useActorLabel();
  const seenIds = useRef<Set<string> | null>(null);
  const rows = [...events].sort((a, b) => b.seq - a.seq).slice(0, MAX_ROWS);

  // The first batch (snapshot back-fill) does not wash; only rows that arrive later do.
  const isFirstPaint = seenIds.current === null;
  const known = seenIds.current ?? new Set<string>();
  const fresh = new Set(isFirstPaint ? [] : rows.filter((r) => !known.has(r.id)).map((r) => r.id));
  seenIds.current = new Set([...known, ...rows.map((r) => r.id)]);

  return (
    <section aria-labelledby="audit-feed-heading" className="flex min-h-0 flex-col gap-2">
      <h2
        id="audit-feed-heading"
        className="font-board text-[15px] font-semibold tracking-[0.08em] text-text-muted uppercase"
      >
        {t('audit.feed.heading')}
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-text-muted">{t('audit.feed.empty')}</p>
      ) : (
        <ol className="audit-feed-mask flex max-h-[34rem] flex-col overflow-y-auto pb-10" aria-live="polite" aria-relevant="additions">
          {rows.map((event) => {
            const actor = actorLabel(event.actor);
            const ref = event.caseId ? caseRefs.get(event.caseId) : undefined;
            return (
              <li
                key={event.id}
                data-event-id={event.id}
                className={cn(
                  'grid grid-cols-[44px_1fr] gap-x-2 border-b border-border px-1 py-2 text-sm',
                  fresh.has(event.id) && 'audit-feed-enter',
                )}
              >
                <time dateTime={event.createdAt} className="font-code text-[12px] text-text-muted tabular-nums">
                  {formatTime(event.createdAt, locale)}
                </time>
                <div className="min-w-0">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <span className={cn('font-bold', actor.className)} style={actor.style}>
                      {actor.label}
                    </span>
                    {event.tool && <span className="font-code text-[12px] text-text-muted">{event.tool}</span>}
                  </p>
                  <p className="text-text">
                    {ref && <span className="mr-1.5 font-code text-[12px] font-semibold">{ref}</span>}
                    {t(keys.event(event.type))}
                    {event.status !== 'ok' && (
                      <span className="ml-1.5 text-[12.5px] font-bold text-text-muted">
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
  );
}
