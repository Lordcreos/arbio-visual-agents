import { useRef, type CSSProperties } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Activity } from 'lucide-react';
import type { ActionEvent } from '@arbio/contracts';
import { Badge } from '../../../components/ui/badge';
import { useI18n, type TranslationKey } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatTime, resolveIntlLocale } from '../../../lib/format';
import { agentFillStyle, agentTextStyle, useAgentLabels } from '../lib/agents';
import { useAuditExtrasI18n } from '../lib/audit-extras-i18n';
import { keys } from '../lib/labels';
import { DURATION_FLASH_S, EASE_STANDARD, ENTER, INSTANT } from '../lib/motion';

export const ACTIVITY_FEED_MAX_ROWS = 30;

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
 * Operational audit trail from `action_events` (newest first): Linear/macOS live chronological
 * stream with Lucide header badge, pulsing live indicator, colored agent dots, crisp mono tool
 * pills, and a clean entrance wash on fresh events.
 */
export function ActivityFeed({ events, caseRefs }: ActivityFeedProps) {
  const { t, locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const reduceMotion = useReducedMotion();
  const actorLabel = useActorLabel();
  const seenIds = useRef<Set<string> | null>(null);
  const rows = [...events].sort((a, b) => b.seq - a.seq).slice(0, ACTIVITY_FEED_MAX_ROWS);
  const fmt = (n: number) => new Intl.NumberFormat(resolveIntlLocale(locale)).format(n);
  const badgeText =
    events.length > rows.length
      ? tx('activity.count_partial', { shown: fmt(rows.length), total: fmt(events.length) })
      : fmt(rows.length);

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
      <div className="flex items-center justify-between gap-2 pb-0.5">
        <h2
          id="audit-feed-heading"
          className="flex min-w-0 items-center gap-2 text-[14.5px] leading-snug font-semibold tracking-[-0.015em] text-text"
        >
          <span
            aria-hidden="true"
            className="flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-sunken text-text-muted"
          >
            <Activity className="size-3.5" />
          </span>
          <span className="truncate">{t('audit.feed.heading')}</span>
          <span
            aria-hidden="true"
            className={cn(
              'size-2 shrink-0 rounded-full',
              rows.length > 0 ? 'audit-live-dot bg-success' : 'bg-border-strong',
            )}
          />
        </h2>
        <Badge
          variant="default"
          className="audit-cap-trim min-w-[24px] justify-center font-code text-[11.5px] font-semibold tabular-nums"
        >
          {badgeText}
        </Badge>
      </div>

      {rows.length === 0 ? (
        <p className="rounded-xl border border-border/70 bg-surface-sunken/55 px-3.5 py-3 text-[13px] leading-relaxed text-text-muted">
          {t('audit.feed.empty')}
        </p>
      ) : (
        <ol
          className="audit-feed-mask flex max-h-[34rem] flex-col divide-y divide-border/65 overflow-y-auto pr-0.5 pb-10"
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
                <div className="relative flex min-w-0 flex-col gap-1">
                  <p className="flex flex-wrap items-center gap-1.5">
                    {agentId ? (
                      <span
                        aria-hidden="true"
                        style={agentFillStyle(agentId)}
                        className="size-2 shrink-0 rounded-full ring-1 ring-surface-raised"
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
                      <span className="max-w-full truncate rounded-md border border-border/75 bg-surface-sunken px-1.5 py-0.5 font-code text-[10px] leading-tight text-text-muted">
                        {event.tool}
                      </span>
                    )}
                  </p>
                  <p className="text-[12.5px] leading-[1.4] text-text">
                    {ref && (
                      <span className="mr-1.5 rounded bg-surface-sunken px-1 py-0.5 font-code text-[11px] font-semibold text-text-muted">
                        {ref}
                      </span>
                    )}
                    {t(keys.event(event.type))}
                    {event.status !== 'ok' && (
                      <span className="ml-1.5 text-[11.5px] font-medium text-changed-text">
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
