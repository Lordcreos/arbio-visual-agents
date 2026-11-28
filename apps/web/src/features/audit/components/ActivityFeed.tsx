import { useRef, type CSSProperties } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import type { ActionEvent } from '@arbio/contracts';
import { useI18n, type TranslationKey } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatTime } from '../../../lib/format';
import { agentFillStyle, agentTextStyle, useAgentLabels } from '../lib/agents';
import { keys } from '../lib/labels';
import { DURATION_FLASH_S, EASE_STANDARD, ENTER, INSTANT } from '../lib/motion';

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

/**
 * Operational audit trail from `action_events` (newest first). New rows print in with 2-keyframe
 * transform + opacity and a GPU-composited one-shot `changed-tint` opacity wash (zero
 * background-color paint animations; instant under prefers-reduced-motion).
 */
export function ActivityFeed({ events, caseRefs }: ActivityFeedProps) {
  const { t, locale } = useI18n();
  const { code } = useAgentLabels();
  const reduceMotion = useReducedMotion();
  const actorLabel = useActorLabel();
  const seenIds = useRef<Set<string> | null>(null);
  const rows = [...events].sort((a, b) => b.seq - a.seq).slice(0, MAX_ROWS);

  // The first batch (snapshot back-fill) does not animate; only rows that arrive later print in.
  const isFirstPaint = seenIds.current === null;
  const known = seenIds.current ?? new Set<string>();
  const fresh = new Set(isFirstPaint ? [] : rows.filter((r) => !known.has(r.id)).map((r) => r.id));
  seenIds.current = new Set([...known, ...rows.map((r) => r.id)]);

  return (
    <section
      aria-labelledby="audit-feed-heading"
      className="flex min-h-0 flex-col gap-3 rounded-lg border border-border bg-surface-raised p-4 shadow-raised"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
        <h2
          id="audit-feed-heading"
          className="flex items-center gap-2 font-board text-[16px] font-bold tracking-[0.08em] text-text uppercase"
        >
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-text-muted" />
          {t('audit.feed.heading')}
        </h2>
        <span className="rounded-xs bg-surface-sunken px-2 py-0.5 font-code text-[11.5px] font-semibold text-text-muted tabular-nums">
          {rows.length}
        </span>
      </div>

      {rows.length === 0 ? (
        <p className="py-1 text-sm text-text-muted">{t('audit.feed.empty')}</p>
      ) : (
        <ol
          className="audit-feed-mask flex max-h-[34rem] flex-col gap-1.5 overflow-y-auto pr-0.5 pb-10"
          aria-live="polite"
          aria-relevant="additions"
        >
          {rows.map((event) => {
            const actor = actorLabel(event.actor);
            const ref = event.caseId ? caseRefs.get(event.caseId) : undefined;
            const isFresh = fresh.has(event.id);
            const agentId = event.actor.type === 'agent' ? event.actor.agentId : null;
            return (
              <motion.li
                key={event.id}
                data-event-id={event.id}
                data-fresh={isFresh || undefined}
                initial={reduceMotion || !isFresh ? false : { opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={reduceMotion ? INSTANT : ENTER}
                className="relative grid grid-cols-[44px_1fr] gap-x-2.5 rounded-sm border border-border/60 bg-surface-sunken/45 px-2.5 py-2 text-sm"
              >
                {isFresh && !reduceMotion && (
                  <motion.span
                    aria-hidden="true"
                    initial={{ opacity: 1 }}
                    animate={{ opacity: 0 }}
                    transition={{ duration: DURATION_FLASH_S, ease: EASE_STANDARD }}
                    className="pointer-events-none absolute inset-0 rounded-sm bg-changed-tint"
                  />
                )}
                <time
                  dateTime={event.createdAt}
                  className="relative pt-0.5 font-code text-[11.5px] font-semibold text-text-muted tabular-nums"
                >
                  {formatTime(event.createdAt, locale)}
                </time>
                <div className="relative flex min-w-0 flex-col gap-0.5">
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
                    <span className={cn('text-[13px] font-bold', actor.className)} style={actor.style}>
                      {actor.label}
                    </span>
                    {event.tool && (
                      <span className="truncate rounded-xs bg-surface-raised px-1.5 py-0.5 font-code text-[11px] text-text-muted">
                        {event.tool}
                      </span>
                    )}
                  </p>
                  <p className="text-[13.5px] leading-[1.35] text-text">
                    {ref && (
                      <span className="mr-1.5 font-code text-[11.5px] font-semibold text-text-muted">{ref}</span>
                    )}
                    {t(keys.event(event.type))}
                    {event.status !== 'ok' && (
                      <span className="ml-1.5 text-[12px] font-bold text-text-muted">
                        · {t(keys.eventStatus(event.status))}
                      </span>
                    )}
                  </p>
                </div>
              </motion.li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
