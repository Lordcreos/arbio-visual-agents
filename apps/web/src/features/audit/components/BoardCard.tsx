import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { motion, useReducedMotion } from 'motion/react';
import { AlertCircle, Check, CheckCircle2, Clock, Sparkles, UserCheck } from 'lucide-react';
import type { CaseCard, EscalationQueue } from '@arbio/contracts';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatTime } from '../../../lib/format';
import { assignedAgents, isOverdue, slaDueAt } from '../lib/board-model';
import { agentFillStyle, useAgentLabels, type AgentKey } from '../lib/agents';
import { formatList, keys, resolveWaitingOnLabel } from '../lib/labels';
import { DURATION_FLAP_S, EASE_OUT, INSTANT, SPRING_SETTLE, SPRING_TRAVEL } from '../lib/motion';
import type { ChangeInfo } from '../lib/seen-store';
import { HandlingTimer, TriageInfo } from './TriageInfo';

export function caseHref(card: Pick<CaseCard, 'case'>): string {
  return `/audit/case/${encodeURIComponent(card.case.id)}`;
}

/**
 * Crisp rolling time cell for SLA due updates (≤300ms, 2 keyframes,
 * skipped on initial paint and instant under prefers-reduced-motion).
 */
function FlapTime({ value }: { readonly value: string }) {
  const reduceMotion = useReducedMotion();
  const initialRef = useRef(value);
  const changedSinceMount = initialRef.current !== value;

  return (
    <motion.span
      key={value}
      initial={reduceMotion || !changedSinceMount ? false : { opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduceMotion ? INSTANT : { duration: DURATION_FLAP_S, ease: EASE_OUT }}
      className="inline-block"
    >
      {value}
    </motion.span>
  );
}

export interface BoardCardProps {
  readonly card: CaseCard;
  readonly queues?: readonly EscalationQueue[];
  readonly present: readonly AgentKey[];
  readonly roster: readonly AgentKey[];
  readonly change: ChangeInfo;
  readonly now: number;
  /** True when the card arrived on the board after the initial snapshot (enter animation). */
  readonly entering?: boolean;
  /** True when the card moved from another column on a real persisted event (lift during FLIP). */
  readonly moved?: boolean;
  /** Optional agent hovered/focused in AgentStrip to spotlight matching target cards. */
  readonly spotlightAgentId?: AgentKey | null;
  readonly onSeen: (card: CaseCard) => void;
}

export function BoardCard({
  card,
  queues = [],
  present,
  roster,
  change,
  now,
  entering = false,
  moved = false,
  spotlightAgentId = null,
  onSeen,
}: BoardCardProps) {
  const { t, locale } = useI18n();
  const { name, code } = useAgentLabels();
  const reduceMotion = useReducedMotion();
  const linkRef = useRef<HTMLAnchorElement>(null);
  const [lifted, setLifted] = useState(false);

  const c = card.case;
  const titleId = `case-title-${c.id}`;
  const title = t(keys.category(c.category));
  const presenceText =
    present.length > 0
      ? t('audit.board.presence', { agents: formatList(present.map(name), locale) })
      : null;
  const dots = assignedAgents(card, roster);
  const activeAgents = present.length > 0 ? present : dots;
  const due = slaDueAt(card);
  const dueFormatted = due ? formatTime(due, locale) : null;
  const overdue = isOverdue(card, now);
  const resolved = card.column === 'resolved';
  const awaiting = card.pendingReviewIds.length > 0;
  const isSpotlighted = spotlightAgentId !== null && present.includes(spotlightAgentId);
  const isDimmedBySpotlight = spotlightAgentId !== null && !isSpotlighted && !dots.includes(spotlightAgentId);

  // Lift ONLY while a real persisted event moves the card between stages.
  useEffect(() => {
    if (!moved || reduceMotion) {
      setLifted(false);
      return;
    }
    setLifted(true);
    const timer = setTimeout(() => setLifted(false), 750);
    return () => clearTimeout(timer);
  }, [moved, card.column, reduceMotion]);

  const handleSeen = () => {
    onSeen(card);
    // The Seen button unmounts; keep keyboard focus anchored on the card link.
    requestAnimationFrame(() => linkRef.current?.focus());
  };

  return (
    <motion.li
      layout={reduceMotion ? false : 'position'}
      layoutId={reduceMotion ? undefined : c.id}
      initial={reduceMotion || !entering ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: isDimmedBySpotlight ? 0.44 : 1, y: 0 }}
      transition={{
        layout: reduceMotion ? INSTANT : SPRING_TRAVEL,
        opacity: reduceMotion ? INSTANT : SPRING_SETTLE,
        y: reduceMotion ? INSTANT : SPRING_SETTLE,
      }}
      onLayoutAnimationComplete={() => {
        if (lifted) setLifted(false);
      }}
      data-target-ref={`case:${c.reference}`}
      data-case-id={c.id}
      data-changed={change.changed || undefined}
      data-lifted={lifted || undefined}
      data-spotlight={isSpotlighted ? 'true' : undefined}
      className={cn(
        'relative list-none will-change-transform',
        lifted && 'audit-z-lift',
      )}
    >
      <article
        aria-labelledby={titleId}
        className={cn(
          'relative flex flex-col gap-2 overflow-hidden rounded-xl border text-board-text',
          'transition-[background-color,border-color,box-shadow] duration-150 ease-standard motion-reduce:transition-none',
          resolved
            ? 'bg-board-raised/75 px-2.5 py-2.5'
            : 'audit-board-card bg-board-raised px-3 pt-3 pb-2.5 hover:border-border-strong',
          change.changed ? 'border-changed-on-board' : 'border-board-border',
          lifted && 'shadow-lift',
        )}
      >
        {/* Crisp 2px top accent bar for changed or awaiting-review states */}
        {!resolved && (change.changed || awaiting) && (
          <span
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute top-0 right-0 left-0 h-[2px]',
              change.changed ? 'bg-changed-on-board' : 'bg-signal/70',
            )}
          />
        )}

        {change.changed && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-changed-tint-board"
          />
        )}

        {/* Row 1: Mono ref + crisp SLA due pill (or verified icon in Resolved lane) */}
        <div className="relative flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1">
          <span
            className={cn(
              'font-code text-[11px] leading-none font-semibold tracking-[-0.01em] whitespace-nowrap',
              change.changed ? 'text-changed-on-board' : 'text-board-text-muted',
            )}
          >
            {c.reference}
          </span>
          {resolved ? (
            <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden="true" />
          ) : (
            dueFormatted && (
              <span
                className={cn(
                  'audit-cap-trim inline-flex items-center gap-1 rounded-full px-2 py-1 font-code text-[10.5px] leading-none font-semibold tabular-nums',
                  change.changed || overdue
                    ? 'bg-changed-tint-board text-changed-on-board'
                    : 'bg-board-high text-signal',
                )}
              >
                {overdue ? (
                  <AlertCircle className="size-2.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Clock className="size-2.5 shrink-0" aria-hidden="true" />
                )}
                <span className="sr-only">{t('audit.board.due', { time: '' })}</span>
                <FlapTime value={dueFormatted} />
                {overdue && (
                  <span className="text-[10px] font-semibold whitespace-nowrap">
                    {t('audit.board.overdue')}
                  </span>
                )}
              </span>
            )
          )}
        </div>

        {/* Row 2: Clean semibold card title */}
        <h3 id={titleId} className="relative text-[14px] leading-[1.3] font-semibold tracking-[-0.015em]">
          <Link
            ref={linkRef}
            to={caseHref(card)}
            className={cn(
              'block rounded-xs after:absolute after:inset-0 after:content-[""] focus-visible:outline-none',
              'focus-visible:after:rounded-xl focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-focus',
              resolved ? 'truncate text-[13px] font-medium text-board-text-muted' : 'text-board-text',
            )}
          >
            {title}
            {presenceText && <span className="sr-only">. {presenceText}</span>}
            {change.changed && <span className="sr-only">. {t('audit.board.changed')}</span>}
          </Link>
        </h3>

        {!resolved && (
          <>
            {/* Row 3: Calm muted Unit · Guest subtitle */}
            <p
              className="relative -mt-1 truncate text-[12px] leading-[1.35] text-board-text-muted"
              title={`${card.unitName} · ${card.guestName}`}
            >
              {card.unitName} · {card.guestName}
            </p>

            {/* Row 4: Two crisp hairline pill badges for Repair & Compensation */}
            <div className="relative flex flex-wrap gap-1">
              <TrackChip
                label={t('audit.board.track_repair_short')}
                value={t(keys.op(c.operationalStatus))}
                changed={change.repairChanged}
              />
              <TrackChip
                label={t('audit.board.track_commercial_short')}
                value={t(keys.com(c.commercialStatus))}
                changed={change.commercialChanged}
              />
            </div>

            {/* Row 5: Triage & SLA handling clocks */}
            <div className="relative flex flex-col gap-1.5 border-t border-board-border/55 pt-2">
              <TriageInfo card={card} now={now} surface="board" />
              <HandlingTimer card={card} now={now} surface="board" />
            </div>

            {c.waitingOn && (
              <p className="relative text-[11.5px] leading-snug text-board-text-muted">
                {t('audit.board.waiting_on', {
                  who: resolveWaitingOnLabel(c.waitingOn, c.operationalStatus, queues, t),
                })}
              </p>
            )}

            {/* Row 6: Crisp footer with agent presence dots + awaiting/human/Seen pills */}
            <div className="relative z-[1] mt-0.5 flex min-h-7 items-center justify-between gap-2 border-t border-board-border/70 pt-2">
              <span className="flex min-w-0 items-center gap-1.5" aria-hidden="true">
                {activeAgents.length > 0 && (
                  <span className="flex shrink-0 items-center gap-1">
                    {activeAgents.map((agentId) => (
                      <span
                        key={agentId}
                        style={agentFillStyle(agentId)}
                        className="size-2 rounded-full ring-1 ring-board-raised"
                      />
                    ))}
                  </span>
                )}
                {activeAgents.length > 0 && (
                  <span className="truncate font-code text-[10.5px] font-medium text-board-text-muted">
                    {activeAgents.map(code).join(' · ')}
                  </span>
                )}
              </span>

              <span className="flex flex-wrap items-center justify-end gap-1.5">
                {c.controlMode === 'human' && (
                  <span className="audit-cap-trim inline-flex items-center gap-1 rounded-full border border-board-border bg-board-high px-2 py-1 text-[10.5px] leading-none font-semibold text-board-text">
                    <UserCheck className="size-2.5 shrink-0" aria-hidden="true" />
                    <span>{t('audit.board.human_control')}</span>
                  </span>
                )}
                {awaiting && (
                  <span className="audit-cap-trim inline-flex items-center gap-1 rounded-full border border-signal/35 bg-board-high px-2 py-1 text-[10.5px] leading-none font-semibold text-signal">
                    <Sparkles className="size-2.5 shrink-0" aria-hidden="true" />
                    <span>{t('audit.board.awaiting_you')}</span>
                  </span>
                )}
                {change.changed && (
                  <motion.button
                    type="button"
                    initial={reduceMotion ? false : { scale: 0.92, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={reduceMotion ? INSTANT : SPRING_SETTLE}
                    onClick={handleSeen}
                    aria-label={t('audit.board.seen_label', { ref: c.reference })}
                    className={cn(
                      'audit-cap-trim relative inline-flex h-7 cursor-pointer items-center justify-center gap-1 rounded-full bg-changed-on-board px-2.5 text-[11px] leading-none font-semibold text-on-signal',
                      'transition-[opacity,transform] duration-150 ease-standard hover:opacity-90 active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
                      'before:absolute before:-inset-2 before:content-[""]',
                    )}
                  >
                    <Check className="size-3 shrink-0" aria-hidden="true" />
                    <span>{t('audit.board.seen')}</span>
                  </motion.button>
                )}
              </span>
            </div>
          </>
        )}
      </article>
    </motion.li>
  );
}

function TrackChip({
  label,
  value,
  changed,
}: {
  readonly label: string;
  readonly value: string;
  readonly changed: boolean;
}) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 truncate rounded-md border px-1.5 py-0.5 text-[11px] leading-[1.35]',
        'transition-colors duration-150 ease-standard motion-reduce:transition-none',
        changed
          ? 'border-changed-on-board bg-changed-on-board font-semibold text-on-signal'
          : 'border-board-border/80 bg-board-high/75 text-board-text-muted',
      )}
    >
      <span className={cn('font-code text-[10.5px] font-semibold', !changed && 'text-board-text')}>
        {label}:
      </span>
      <span className="truncate">{value}</span>
    </span>
  );
}
