import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertCircle, ArrowRight, Check, CheckCircle2, Clock, Sparkles, UserCheck } from 'lucide-react';
import type { CaseCard, Priority } from '@arbio/contracts';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatTime } from '../../../lib/format';
import {
  agentBorderStyle,
  agentColorVar,
  agentFillStyle,
  agentTextStyle,
  useAgentLabels,
  type AgentKey,
} from '../lib/agents';
import { useAuditExtrasI18n } from '../lib/audit-extras-i18n';
import { assignedAgents, isOverdue, slaDueAt, type AgentCardLike } from '../lib/board-model';
import { formatCountdownMmSs, readHandlingWindow } from '../lib/handling-timer';
import {
  cursorVerbKeyForAgent,
  formatCursorAction,
  formatList,
  keys,
  localizeCaseType,
} from '../lib/labels';
import { DURATION_FLAP_S, EASE_OUT, INSTANT, SPRING_SETTLE, SPRING_TRAVEL } from '../lib/motion';
import type { ChangeInfo } from '../lib/seen-store';

export function caseHref(card: Pick<CaseCard, 'case'>): string {
  return `/audit/case/${encodeURIComponent(card.case.id)}`;
}

const PRIORITY_DOT_CLASS: Readonly<Record<Priority, string>> = {
  urgent: 'bg-blocked ring-1 ring-changed',
  high: 'bg-changed',
  medium: 'bg-accent',
  low: 'bg-board-text-muted/55',
};

function FlapTime({ value }: { readonly value: string }) {
  const reduceMotion = useReducedMotion();
  const initialRef = useRef(value);
  const changedSinceMount = initialRef.current !== value;

  return (
    <motion.span
      key={value}
      initial={reduceMotion || !changedSinceMount ? false : { opacity: 0, y: -3 }}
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
  /** Full AgentCard objects for agents currently acting on this card. */
  readonly presentAgents?: readonly AgentCardLike[];
  readonly roster: readonly AgentKey[];
  readonly change: ChangeInfo;
  readonly now: number;
  readonly entering?: boolean;
  readonly moved?: boolean;
  readonly movedNotice?: { readonly agentId: AgentKey | null } | null;
  readonly spotlightAgentId?: AgentKey | null;
  readonly onSeen: (card: CaseCard) => void;
  /** Clicking the card opens the floating Jira/Linear-style ticket quick-inspect modal. */
  readonly onInspect: (card: CaseCard) => void;
}

/**
 * Minimalist Jira / Linear-inspired Kanban ticket card (~92px height).
 * Shows only high-signal essentials on the board (Ref, Priority dot, SLA chip, Title, Guest/Unit,
 * Agent avatars & active 1-line live status); clicking opens the floating CaseQuickModal for full
 * ticket description, conversation, photo evidence, triage/SLA clocks, and agent timeline.
 */
export function BoardCard({
  card,
  present,
  presentAgents = [],
  roster,
  change,
  now,
  entering = false,
  moved = false,
  movedNotice = null,
  spotlightAgentId = null,
  onSeen,
  onInspect,
}: BoardCardProps) {
  const { t, locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const { name, code } = useAgentLabels();
  const reduceMotion = useReducedMotion();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [lifted, setLifted] = useState(false);

  const c = card.case;
  const titleId = `case-title-${c.id}`;
  const categoryTitle = t(keys.category(c.category));
  const displayTitle =
    c.category === 'other' && c.caseType?.trim()
      ? localizeCaseType(c.caseType, t)
      : categoryTitle;
  const presenceText =
    present.length > 0
      ? t('audit.board.presence', { agents: formatList(present.map(name), locale) })
      : null;
  const dots = assignedAgents(card, roster);
  const footerAgents = [...new Set([...present, ...dots])];
  const primaryAgentId = present[0] ?? null;
  const due = slaDueAt(card);
  const dueFormatted = due ? formatTime(due, locale) : null;
  const handlingWindow = readHandlingWindow(card);
  const handlingRemainingMs = handlingWindow ? Math.max(0, handlingWindow.deadlineMs - now) : null;
  const dueSoon =
    handlingRemainingMs !== null
      ? handlingRemainingMs <= 120_000
      : due !== null && due.getTime() - now <= 15 * 60_000;
  const overdue = isOverdue(card, now);
  const resolved = card.column === 'resolved';
  const awaiting = card.pendingReviewIds.length > 0;
  const isSpotlighted = spotlightAgentId !== null && present.includes(spotlightAgentId);
  const isDimmedBySpotlight = spotlightAgentId !== null && !isSpotlighted && !dots.includes(spotlightAgentId);

  const activeWithAction = presentAgents.find((agent) => Boolean(agent.currentAction?.trim())) ?? null;
  const activeIsWorking = activeWithAction?.status === 'working';

  const slaBadgeText =
    handlingRemainingMs !== null
      ? formatCountdownMmSs(handlingRemainingMs)
      : dueFormatted;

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
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const hasActiveAgent = !resolved && primaryAgentId !== null;
  const highlightAgentId = primaryAgentId ?? movedNotice?.agentId ?? null;
  const cardBorderStyle =
    highlightAgentId !== null && (!resolved || movedNotice !== null)
      ? { ...agentBorderStyle(highlightAgentId), color: agentColorVar(highlightAgentId) }
      : undefined;

  return (
    <motion.li
      layout={reduceMotion ? false : 'position'}
      layoutId={reduceMotion ? undefined : c.id}
      initial={reduceMotion || !entering ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: isDimmedBySpotlight ? 0.38 : 1, y: 0 }}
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
      data-has-active-agent={hasActiveAgent ? 'true' : undefined}
      className={cn(
        'relative list-none will-change-transform',
        lifted && 'audit-z-lift',
      )}
    >
      <article
        aria-labelledby={titleId}
        style={cardBorderStyle}
        className={cn(
          'group relative flex flex-col gap-1.5 overflow-hidden rounded-[10px] text-board-text',
          'transition-[background-color,border-color,box-shadow,transform] duration-150 ease-standard motion-reduce:transition-none',
          resolved
            ? 'border border-board-border/75 bg-board-raised/70 px-2.5 py-2'
            : hasActiveAgent
              ? 'audit-card-agent-active border-[1.5px] bg-board-raised px-2.5 py-2.5'
              : 'audit-board-card border border-board-border bg-board-raised px-2.5 py-2.5 hover:border-border-strong',
          lifted && 'shadow-lift',
        )}
      >
        {/* Crisp 2px top accent bar only for active agent or awaiting human approval */}
        {!resolved && (hasActiveAgent || awaiting) && (
          <span
            aria-hidden="true"
            style={hasActiveAgent ? agentFillStyle(primaryAgentId) : undefined}
            className={cn(
              'pointer-events-none absolute top-0 right-0 left-0 h-[2px]',
              !hasActiveAgent && 'bg-changed/80',
            )}
          />
        )}

        {/* Row 1: Ticket Ref + Priority dot (left) · Compact SLA / Check (right) */}
        <div className="relative flex items-center justify-between gap-1">
          <div className="flex min-w-0 items-center gap-1">
            {!resolved && (
              <span
                title={tx('card.priority_badge', { priority: t(keys.priority(c.priority)) })}
                aria-hidden="true"
                className={cn('size-2 shrink-0 rounded-full', PRIORITY_DOT_CLASS[c.priority])}
              />
            )}
            <span className="shrink-0 font-code text-[11px] leading-none font-semibold tracking-[-0.01em] whitespace-nowrap text-accent-text">
              {c.reference}
            </span>
            {change.changed && !resolved && (
              <span
                aria-hidden="true"
                title={t('audit.board.changed')}
                className="size-1.5 shrink-0 rounded-full bg-changed"
              />
            )}
          </div>

          {resolved ? (
            <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden="true" />
          ) : (
            slaBadgeText && (
              <span
                title={overdue ? t('audit.board.overdue') : undefined}
                className={cn(
                  'audit-cap-trim inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 font-code text-[9.5px] leading-none font-semibold tabular-nums',
                  overdue
                    ? 'bg-blocked text-on-blocked'
                    : dueSoon
                      ? 'border border-changed/35 bg-changed-tint-board text-changed-on-board'
                      : 'text-board-text-muted',
                )}
              >
                {overdue ? (
                  <AlertCircle className="size-2.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Clock className="size-2.5 shrink-0 opacity-75" aria-hidden="true" />
                )}
                <FlapTime value={slaBadgeText} />
              </span>
            )
          )}
        </div>

        {/* Row 2: Crisp 1-2 line Jira/Linear ticket title — click anywhere on card to open floating modal */}
        <h3 id={titleId} className="relative text-[12.5px] leading-[1.35] font-medium tracking-[-0.01em]">
          <button
            ref={triggerRef}
            type="button"
            onClick={() => onInspect(card)}
            className={cn(
              'block w-full cursor-pointer rounded-xs text-left after:absolute after:inset-0 after:content-[""] focus-visible:outline-none',
              'focus-visible:after:rounded-[10px] focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-focus',
              resolved ? 'truncate text-[12px] text-board-text-muted' : 'line-clamp-2 text-board-text',
            )}
          >
            {displayTitle}
            <span className="sr-only">
              {displayTitle !== categoryTitle ? ` (${categoryTitle})` : ''} — {c.reference},{' '}
              {t(keys.priority(c.priority))}
              {presenceText ? `. ${presenceText}` : ''}
              {change.changed ? `. ${t('audit.board.changed')}` : ''}
            </span>
          </button>
        </h3>

        {/* Transient 'Moved by <Agent>' micro-chip OR 1-line active agent telemetry (only when acting!) */}
        <AnimatePresence initial={false}>
          {movedNotice ? (
            <motion.div
              key="moved-indicator"
              data-moved-by={movedNotice.agentId ?? 'system'}
              initial={reduceMotion ? { opacity: 1 } : { opacity: 0, y: -3 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -3 }}
              transition={reduceMotion ? INSTANT : SPRING_SETTLE}
              className="relative flex items-center gap-1.5 rounded-md border border-board-border/80 bg-board-high/90 px-2 py-1 font-code text-[10px] leading-none font-semibold text-board-text"
            >
              {movedNotice.agentId ? (
                <span
                  aria-hidden="true"
                  style={agentFillStyle(movedNotice.agentId)}
                  className="size-1.5 shrink-0 rounded-full"
                />
              ) : (
                <ArrowRight className="size-2.5 shrink-0 text-accent-text" aria-hidden="true" />
              )}
              <span className="truncate">
                {movedNotice.agentId
                  ? tx('card.moved_by', { agent: name(movedNotice.agentId) })
                  : tx('card.moved_stage', { stage: t(keys.column(card.column)) })}
              </span>
            </motion.div>
          ) : (
            hasActiveAgent &&
            activeWithAction?.currentAction && (
              <div
                key="live-action"
                data-agent-console={activeWithAction.agentId}
                className="audit-mini-console relative flex items-center gap-1.5 rounded-md border border-board-border/75 px-2 py-1 font-code text-[10px] leading-none"
              >
                <span
                  aria-hidden="true"
                  style={agentFillStyle(activeWithAction.agentId)}
                  className={cn(
                    'size-1.5 shrink-0 rounded-full motion-reduce:animate-none',
                    activeIsWorking ? 'audit-live-dot' : 'opacity-75',
                  )}
                />
                <span
                  className="shrink-0 font-bold"
                  style={agentTextStyle(activeWithAction.agentId)}
                >
                  {code(activeWithAction.agentId)}
                </span>
                <span className="truncate text-board-text-muted">
                  {formatCursorAction(
                    activeWithAction.currentAction,
                    tx(cursorVerbKeyForAgent(activeWithAction.agentId)),
                  )}
                </span>
              </div>
            )
          )}
        </AnimatePresence>

        {/* Row 3: Minimalist Footer — Guest/Unit (left) · Status dots, Seen & Agent avatars (right) */}
        {!resolved && (
          <div className="relative z-[2] mt-0.5 flex items-center justify-between gap-1.5 pt-0.5">
            <span
              className="min-w-0 truncate text-[11px] leading-tight text-board-text-muted"
              title={`${card.guestName} · ${card.unitName}`}
            >
              {card.guestName}
            </span>

            <span className="flex shrink-0 items-center gap-1">
              {c.controlMode === 'human' && (
                <span
                  title={t('audit.board.human_control')}
                  className="inline-flex size-5 items-center justify-center rounded-full border border-board-border bg-board-high text-board-text"
                >
                  <UserCheck className="size-2.5" aria-hidden="true" />
                  <span className="sr-only">{t('audit.board.human_control')}</span>
                </span>
              )}
              {awaiting && (
                <span
                  title={t('audit.board.awaiting_you')}
                  className="inline-flex size-5 items-center justify-center rounded-full border border-changed/40 bg-changed-tint-board text-changed-on-board"
                >
                  <Sparkles className="size-2.5" aria-hidden="true" />
                  <span className="sr-only">{t('audit.board.awaiting_you')}</span>
                </span>
              )}
              {change.changed && (
                <motion.button
                  type="button"
                  initial={reduceMotion ? false : { scale: 0.92, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={reduceMotion ? INSTANT : SPRING_SETTLE}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleSeen();
                  }}
                  aria-label={t('audit.board.seen_label', { ref: c.reference })}
                  title={t('audit.board.seen')}
                  className={cn(
                    'relative z-[2] inline-flex size-5 cursor-pointer items-center justify-center rounded-full border border-board-border bg-board-high/80 text-board-text-muted',
                    'transition-[background-color,border-color,color,transform] duration-150 ease-standard hover:border-changed/50 hover:bg-changed-tint-board hover:text-changed-on-board active:scale-[0.94]',
                    'before:absolute before:-inset-1.5 before:content-[""]',
                  )}
                >
                  <Check className="size-2.5 shrink-0" aria-hidden="true" />
                  <span className="sr-only">{t('audit.board.seen')}</span>
                </motion.button>
              )}
              {footerAgents.length > 0 && (
                <span className="flex shrink-0 items-center -space-x-1" aria-hidden="true">
                  {footerAgents.slice(0, 3).map((agentId) => (
                    <span
                      key={agentId}
                      title={name(agentId)}
                      style={agentFillStyle(agentId)}
                      className="audit-cap-trim inline-flex size-[18px] items-center justify-center rounded-full font-code text-[7.5px] leading-none font-bold text-on-agent ring-[1.5px] ring-board-raised"
                    >
                      {code(agentId).slice(0, 2)}
                    </span>
                  ))}
                </span>
              )}
            </span>
          </div>
        )}
      </article>
    </motion.li>
  );
}
