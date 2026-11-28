import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { motion, useReducedMotion } from 'motion/react';
import type { CaseCard } from '@arbio/contracts';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatTime } from '../../../lib/format';
import { assignedAgents, isOverdue, slaDueAt } from '../lib/board-model';
import { agentFillStyle, useAgentLabels, type AgentKey } from '../lib/agents';
import { formatList, keys } from '../lib/labels';
import { DURATION_FLAP_S, EASE_OUT, INSTANT, SPRING_SETTLE, SPRING_TRAVEL } from '../lib/motion';
import type { ChangeInfo } from '../lib/seen-store';
import { HandlingTimer, TriageInfo } from './TriageInfo';

export function caseHref(card: Pick<CaseCard, 'case'>): string {
  return `/audit/case/${encodeURIComponent(card.case.id)}`;
}

/**
 * Split-flap time cell (DESIGN.md › Motion: only for time/due cells, ≤300ms, 2 keyframes,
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
  readonly present: readonly AgentKey[];
  readonly roster: readonly AgentKey[];
  readonly change: ChangeInfo;
  readonly now: number;
  /** True when the card arrived on the board after the initial snapshot (enter animation). */
  readonly entering?: boolean;
  /** True when the card moved from another column on a real persisted event (lift during FLIP). */
  readonly moved?: boolean;
  readonly onSeen: (card: CaseCard) => void;
}

export function BoardCard({
  card,
  present,
  roster,
  change,
  now,
  entering = false,
  moved = false,
  onSeen,
}: BoardCardProps) {
  const { t, locale } = useI18n();
  const { name } = useAgentLabels();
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
  const due = slaDueAt(card);
  const dueFormatted = due ? formatTime(due, locale) : null;
  const overdue = isOverdue(card, now);
  const resolved = card.column === 'resolved';
  const awaiting = card.pendingReviewIds.length > 0;

  // The Lift Means Motion Rule (DESIGN.md): lift ONLY while a real event moves the card.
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
    // The Seen button unmounts; keep focus on the card itself (DESIGN.md › Board card).
    requestAnimationFrame(() => linkRef.current?.focus());
  };

  return (
    <motion.li
      layout={reduceMotion ? false : 'position'}
      layoutId={reduceMotion ? undefined : c.id}
      initial={reduceMotion || !entering ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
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
      className={cn(
        'relative list-none will-change-transform',
        lifted && 'z-[var(--z-card-lift)]',
      )}
    >
      <article
        aria-labelledby={titleId}
        className={cn(
          'relative flex flex-col gap-1.5 overflow-hidden rounded-md border bg-board-raised px-2.5 pt-2.5 pb-2 text-board-text',
          'transition-colors duration-[180ms] motion-reduce:transition-none',
          change.changed ? 'border-changed-on-board' : 'border-board-border',
          lifted && 'shadow-lift',
        )}
      >
        {change.changed && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-changed-tint-board"
          />
        )}
        <div className="relative flex flex-wrap items-baseline justify-between gap-x-2">
          <span className="font-code text-[11px] font-medium whitespace-nowrap text-board-text-muted">{c.reference}</span>
          {!resolved && dueFormatted && (
            <span
              className={cn(
                'font-code text-[13px] font-semibold tabular-nums',
                change.changed ? 'text-changed-on-board' : 'text-signal',
              )}
            >
              <span className="sr-only">{t('audit.board.due', { time: '' })}</span>
              <FlapTime value={dueFormatted} />
              {overdue && <span className="ml-1 text-[11px] whitespace-nowrap uppercase">{t('audit.board.overdue')}</span>}
            </span>
          )}
        </div>

        <h3 id={titleId} className="relative font-board text-[17px] leading-[1.1] font-semibold">
          <Link
            ref={linkRef}
            to={caseHref(card)}
            className={cn(
              'block rounded-xs after:absolute after:inset-0 after:content-[""] focus-visible:outline-none',
              'focus-visible:after:rounded-md focus-visible:after:outline-3 focus-visible:after:outline-offset-2 focus-visible:after:outline-focus',
              resolved ? 'text-board-text-muted' : 'text-board-text',
            )}
          >
            {title}
            {presenceText && <span className="sr-only">. {presenceText}</span>}
            {change.changed && <span className="sr-only">. {t('audit.board.changed')}</span>}
          </Link>
        </h3>

        {!resolved && (
          <>
            <p className="relative truncate text-[13px] text-board-text-muted" title={`${card.unitName} · ${card.guestName}`}>
              {card.unitName} · {card.guestName}
            </p>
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
            <div className="relative flex flex-col gap-1.5">
              <TriageInfo card={card} now={now} surface="board" />
              <HandlingTimer card={card} now={now} surface="board" />
            </div>
            {c.waitingOn && (
              <p className="relative text-[12.5px] text-board-text-muted">{t('audit.board.waiting_on', { who: c.waitingOn })}</p>
            )}
            <div className="relative z-[1] mt-0.5 flex min-h-7 items-center justify-between gap-2">
              <span className="flex gap-1" aria-hidden="true">
                {dots.map((agentId) => (
                  <span key={agentId} style={agentFillStyle(agentId)} className="size-2.5 rounded-[2px]" />
                ))}
              </span>
              <span className="flex flex-wrap items-center justify-end gap-2">
                {c.controlMode === 'human' && (
                  <span className="font-code text-[11px] font-semibold text-board-text uppercase">
                    {t('audit.board.human_control')}
                  </span>
                )}
                {awaiting && (
                  <span className="font-code text-[11px] font-semibold text-signal uppercase">
                    {t('audit.board.awaiting_you')}
                  </span>
                )}
                {change.changed && (
                  <motion.button
                    type="button"
                    initial={reduceMotion ? false : { scale: 0.9, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={reduceMotion ? INSTANT : SPRING_SETTLE}
                    onClick={handleSeen}
                    aria-label={t('audit.board.seen_label', { ref: c.reference })}
                    className={cn(
                      'relative h-7 rounded-sm border border-changed-on-board px-2.5 text-[12px] font-bold text-board-text uppercase',
                      'before:absolute before:-inset-2 before:content-[""] hover:bg-changed-tint-board',
                    )}
                  >
                    {t('audit.board.seen')}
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

function TrackChip({ label, value, changed }: { readonly label: string; readonly value: string; readonly changed: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 truncate rounded-xs px-1.5 py-0.5 text-[12px]',
        'transition-colors duration-[180ms] motion-reduce:transition-none',
        changed ? 'bg-changed-on-board font-bold text-on-signal' : 'bg-board-high text-board-text',
      )}
    >
      <span className="font-code font-semibold">{label}:</span>
      <span className="truncate">{value}</span>
    </span>
  );
}
