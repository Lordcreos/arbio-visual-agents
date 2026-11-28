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
 * Operational audit trail from `action_events` (newest first), styled as a quiet macOS
 * Notification Center grouped chronological timeline with subtle colored agent dots, crisp mono
 * tool tags, and a soft bottom mask fade.
 */
export function ActivityFeed({ events, caseRefs }: ActivityFeedProps) {
  const { t, locale } = useI18n();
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
      className="flex min-h-0 flex-col gap-3 rounded-2xl border border-border bg-surface-raised p-4 shadow-raised"
    >
      <div className="flex items-center justify-between gap-2 pb-1">
        <h2
          id="audit-feed-heading"
          className="flex min-w-0 items-center gap-2 text-[15px] leading-snug font-semibold tracking-[-0.015em] text-text"
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-2 shrink-0 rounded-full',
              rows.length > 0 ? 'bg-success audit-live-dot' : 'bg-text-subtle',
            )}
          />
          <span className="truncate">{t('audit.feed.heading')}</span>
        </h2>
        <span className="audit-cap-trim inline-flex min-w-[24px] shrink-0 items-center justify-center rounded-full bg-surface-sunken px-2 py-1 font-code text-[11.5px] leading-none font-semibold text-text-muted tabular-nums">
          {rows.length}
        </span>
      </div>

      {rows.length === 0 ? (
        <p className="rounded-xl bg-surface-sunken/60 px-3.5 py-3 text-[13px] leading-relaxed text-text-muted">
          {t('audit.feed.empty')}
        </p>
      ) : (
        <ol
          className="audit-feed-mask flex max-h-[34rem] flex-col divide-y divide-border/60 overflow-y-auto pr-0.5 pb-10"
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
                className="relative grid grid-cols-[44px_1fr] gap-x-2.5 py-2.5 text-sm first:pt-1"
              >
                {isFresh && !reduceMotion && (
                  <motion.span
                    aria-hidden="true"
                    initial={{ opacity: 1 }}
                    animate={{ opacity: 0 }}
                    transition={{ duration: DURATION_FLASH_S, ease: EASE_STANDARD }}
                    className="pointer-events-none absolute -inset-x-1.5 inset-y-0.5 rounded-xl bg-changed-tint"
                  />
                )}
                <time
                  dateTime={event.createdAt}
                  className="relative pt-[2px] font-code text-[11px] font-medium text-text-subtle tabular-nums"
                >
                  {formatTime(event.createdAt, locale)}
                </time>
                <div className="relative flex min-w-0 flex-col gap-0.5">
                  <p className="flex flex-wrap items-center gap-1.5">
                    {agentId ? (
                      <span
                        aria-hidden="true"
                        style={agentFillStyle(agentId)}
                        className="size-2 shrink-0 rounded-full"
                      />
                    ) : (
                      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-border-strong" />
                    )}
                    <span
                      className={cn('text-[12.5px] leading-snug font-semibold tracking-[-0.01em]', actor.className)}
                      style={actor.style}
                    >
                      {actor.label}
                    </span>
                    {event.tool && (
                      <span className="max-w-full truncate rounded-md bg-surface-sunken px-1.5 py-0.5 font-code text-[10.5px] leading-tight text-text-muted">
                        {event.tool}
                      </span>
                    )}
                  </p>
                  <p className="text-[13px] leading-[1.38] text-text">
                    {ref && (
                      <span className="mr-1.5 font-code text-[11.5px] font-semibold text-text-muted">
                        {ref}
                      </span>
                    )}
                    {t(keys.event(event.type))}
                    {event.status !== 'ok' && (
                      <span className="ml-1.5 text-[12px] font-medium text-text-muted">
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
