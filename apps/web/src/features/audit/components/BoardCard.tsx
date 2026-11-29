import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertCircle, ArrowRight, Check, CheckCircle2, Clock, Sparkles, User, UserCheck } from 'lucide-react';
import type { CaseCard, Priority, UiLocale } from '@arbio/contracts';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatTime, resolveIntlLocale } from '../../../lib/format';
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
import { formatList, keys } from '../lib/labels';
import { DURATION_FLAP_S, EASE_OUT, INSTANT, SPRING_SETTLE, SPRING_TRAVEL } from '../lib/motion';
import type { ChangeInfo } from '../lib/seen-store';
import { HandlingTimer, TriageInfo } from './TriageInfo';

export function caseHref(card: Pick<CaseCard, 'case'>): string {
  return `/audit/case/${encodeURIComponent(card.case.id)}`;
}

const PRIORITY_DOT_CLASS: Readonly<Record<Priority, string>> = {
  urgent: 'bg-blocked ring-1 ring-changed',
  high: 'bg-changed',
  medium: 'bg-accent',
  low: 'bg-board-text-muted/60',
};

const PRIORITY_TAG_CLASS: Readonly<Record<Priority, string>> = {
  urgent: 'border-changed/45 bg-changed-tint-board text-changed-on-board font-semibold',
  high: 'border-changed/35 bg-changed-tint-board/75 text-changed-on-board font-medium',
  medium: 'border-board-border/80 bg-board-high/80 text-board-text-muted font-medium',
  low: 'border-board-border/70 bg-board-high/55 text-board-text-muted font-normal',
};

function formatRelativeAge(isoDate: string, now: number, locale: UiLocale, justNowLabel: string): string | null {
  const ts = Date.parse(isoDate);
  if (!Number.isFinite(ts)) return null;
  const diffSec = Math.round((now - ts) / 1000);
  if (Math.abs(diffSec) < 45) return justNowLabel;

  const rtf = new Intl.RelativeTimeFormat(resolveIntlLocale(locale), { numeric: 'auto', style: 'narrow' });
  const absSec = Math.abs(diffSec);
  const sign = diffSec >= 0 ? -1 : 1;
  if (absSec < 3600) {
    return rtf.format(sign * Math.max(1, Math.round(absSec / 60)), 'minute');
  }
  if (absSec < 86_400) {
    return rtf.format(sign * Math.round(absSec / 3600), 'hour');
  }
  return rtf.format(sign * Math.round(absSec / 86_400), 'day');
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
  readonly present: readonly AgentKey[];
  /** Full AgentCard objects for agents currently acting on this card (for live status + mini-console). */
  readonly presentAgents?: readonly AgentCardLike[];
  readonly roster: readonly AgentKey[];
  readonly change: ChangeInfo;
  readonly now: number;
  /** True when the card arrived on the board after the initial snapshot (enter animation). */
  readonly entering?: boolean;
  /** True when the card moved from another column on a real persisted event (lift during FLIP). */
  readonly moved?: boolean;
  /** Transient indicator when a real persisted event just moved this card across columns. */
  readonly movedNotice?: { readonly agentId: AgentKey | null } | null;
  /** Optional agent hovered/focused in AgentStrip to spotlight matching target cards. */
  readonly spotlightAgentId?: AgentKey | null;
  readonly onSeen: (card: CaseCard) => void;
}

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
}: BoardCardProps) {
  const { t, locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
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

  // Grounded live agent mini-console: prefers active agent's currentAction, else triage reason.
  const activeWithAction = presentAgents.find((agent) => Boolean(agent.currentAction?.trim())) ?? null;
  const triageReason = !resolved ? card.triage?.reason?.trim() || null : null;
  const consoleAgentId: AgentKey | null = activeWithAction
    ? activeWithAction.agentId
    : triageReason
      ? 'triage'
      : null;
  const consoleText = activeWithAction ? activeWithAction.currentAction!.trim() : triageReason;
  const consoleIsWorking = activeWithAction?.status === 'working';

  const slaBadgeText =
    handlingRemainingMs !== null
      ? formatCountdownMmSs(handlingRemainingMs)
      : dueFormatted;

  const relativeUpdated = formatRelativeAge(c.updatedAt, now, locale, tx('card.just_now'));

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

  const hasActiveAgent = !resolved && primaryAgentId !== null;
  const highlightAgentId = primaryAgentId ?? movedNotice?.agentId ?? null;
  const cardBorderStyle =
    highlightAgentId !== null && !change.changed && (!resolved || movedNotice !== null)
      ? { ...agentBorderStyle(highlightAgentId), color: agentColorVar(highlightAgentId) }
      : undefined;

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
          'relative flex flex-col gap-2 overflow-hidden rounded-xl text-board-text',
          'transition-[background-color,border-color,box-shadow] duration-150 ease-standard motion-reduce:transition-none',
          resolved
            ? 'border border-board-border/80 bg-board-raised/75 px-3 py-2.5'
            : hasActiveAgent && !change.changed
              ? 'audit-card-agent-active border-[1.5px] bg-board-raised px-3 pt-3 pb-2.5'
              : 'audit-board-card border bg-board-raised px-3 pt-3 pb-2.5 hover:border-border-strong',
          change.changed
            ? 'border-[1.5px] border-changed-on-board'
            : !hasActiveAgent && !resolved && 'border-board-border',
          lifted && 'shadow-lift',
        )}
      >
        {/* Crisp 2px top accent bar: changed > active agent color > awaiting review */}
        {!resolved && (change.changed || hasActiveAgent || awaiting) && (
          <span
            aria-hidden="true"
            style={!change.changed && hasActiveAgent ? agentFillStyle(primaryAgentId) : undefined}
            className={cn(
              'pointer-events-none absolute top-0 right-0 left-0 h-[2px]',
              change.changed ? 'bg-changed-on-board' : !hasActiveAgent && 'bg-signal/70',
            )}
          />
        )}

        {change.changed && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-changed-tint-board"
          />
        )}

        {/* Row 1: Mono ref + priority badge + SLA countdown badge */}
        <div className="relative flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                'font-code text-[11.5px] leading-none font-bold tracking-[-0.01em] whitespace-nowrap',
                change.changed ? 'text-changed-on-board' : 'text-accent-text',
              )}
            >
              {c.reference}
            </span>
            {!resolved && (
              <span
                title={tx('card.priority_badge', { priority: t(keys.priority(c.priority)) })}
                className={cn(
                  'audit-cap-trim inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] leading-none whitespace-nowrap',
                  PRIORITY_TAG_CLASS[c.priority],
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn('size-1.5 shrink-0 rounded-full', PRIORITY_DOT_CLASS[c.priority])}
                />
                <span>{t(keys.priority(c.priority))}</span>
              </span>
            )}
          </div>

          {resolved ? (
            <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden="true" />
          ) : (
            slaBadgeText && (
              <span
                className={cn(
                  'audit-cap-trim inline-flex items-center gap-1 rounded-md px-1.5 py-1 font-code text-[10.5px] leading-none font-semibold tabular-nums',
                  overdue
                    ? 'bg-blocked text-on-blocked'
                    : change.changed || dueSoon
                      ? 'border border-changed/35 bg-changed-tint-board text-changed-on-board'
                      : 'border border-board-border/80 bg-board-high text-board-text-muted',
                )}
              >
                {overdue ? (
                  <AlertCircle className="size-2.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Clock className="size-2.5 shrink-0" aria-hidden="true" />
                )}
                {dueFormatted && <span className="sr-only">{t('audit.board.due', { time: '' })}</span>}
                <FlapTime value={slaBadgeText} />
                {overdue && (
                  <span className="text-[10px] font-semibold whitespace-nowrap">
                    {t('audit.board.overdue')}
                  </span>
                )}
              </span>
            )
          )}
        </div>

        {/* Transient 'Moved by <Agent>' micro-indicator when a real persisted event moves the card */}
        <AnimatePresence initial={false}>
          {movedNotice && (
            <motion.div
              key="moved-indicator"
              data-moved-by={movedNotice.agentId ?? 'system'}
              initial={reduceMotion ? { opacity: 1 } : { opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
              transition={reduceMotion ? INSTANT : SPRING_SETTLE}
              className="relative flex items-center gap-1.5 rounded-lg border border-board-border/80 bg-board-high/90 px-2 py-1 font-code text-[10.5px] leading-none font-semibold text-board-text"
            >
              {movedNotice.agentId ? (
                <span
                  aria-hidden="true"
                  style={agentFillStyle(movedNotice.agentId)}
                  className="size-2 shrink-0 rounded-full"
                />
              ) : (
                <ArrowRight className="size-3 shrink-0 text-accent-text" aria-hidden="true" />
              )}
              <span className="truncate">
                {movedNotice.agentId
                  ? tx('card.moved_by', { agent: name(movedNotice.agentId) })
                  : tx('card.moved_stage', { stage: t(keys.column(card.column)) })}
              </span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Active Live Agent Presence Pill strip inside card header (zero overlap with card text) */}
        {hasActiveAgent && (
          <div
            data-card-agent-presence
            className="relative flex flex-wrap items-center gap-1"
            aria-hidden="true"
          >
            {present.map((agentId) => {
              const liveAgent = presentAgents.find((a) => a.agentId === agentId);
              const isWorking = liveAgent?.status === 'working';
              const statusLabel = liveAgent ? t(keys.agentStatus(liveAgent.status)) : null;
              return (
                <span
                  key={agentId}
                  data-card-presence-pill={agentId}
                  style={agentFillStyle(agentId)}
                  className="audit-cap-trim inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 font-code text-[10px] leading-none font-semibold text-on-agent shadow-2xs"
                >
                  <svg
                    viewBox="0 0 12 12"
                    width="9"
                    height="9"
                    aria-hidden="true"
                    className="shrink-0 fill-current"
                  >
                    <path d="M2 1.5L10.5 6L2 10.5V1.5Z" />
                  </svg>
                  <span
                    className={cn(
                      'size-1.5 shrink-0 rounded-full bg-on-agent motion-reduce:animate-none',
                      isWorking ? 'audit-live-dot opacity-95' : 'opacity-55',
                    )}
                  />
                  <span className="shrink-0">{code(agentId)}</span>
                  {statusLabel && <span className="truncate font-normal opacity-90">· {statusLabel}</span>}
                </span>
              );
            })}
          </div>
        )}

        {/* Row 2: Clean semibold card title */}
        <h3 id={titleId} className="relative text-[14px] leading-[1.32] font-semibold tracking-[-0.015em]">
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
            {/* Row 3: Calm muted Guest · Unit subtitle */}
            <p
              className="relative -mt-1 flex items-center gap-1.5 truncate text-[12px] leading-[1.35] text-board-text-muted"
              title={`${card.guestName} · ${card.unitName}`}
            >
              <User className="size-3 shrink-0 opacity-70" aria-hidden="true" />
              <span className="truncate">
                {card.guestName} · {card.unitName}
              </span>
            </p>

            {/* Row 4: Inline Live Agent Mini-Console (real currentAction or triage summary) */}
            {consoleAgentId && consoleText && (
              <div
                data-agent-console={consoleAgentId}
                aria-label={tx('card.telemetry_label')}
                className="audit-mini-console relative flex items-start gap-1.5 rounded-lg border border-board-border/80 bg-surface-sunken px-2.5 py-1.5 font-code text-[11px] leading-[1.38]"
              >
                <span
                  className="shrink-0 font-bold select-none"
                  style={agentTextStyle(consoleAgentId)}
                >
                  {code(consoleAgentId)}&gt;
                </span>
                <span className="line-clamp-2 min-w-0 flex-1 break-words text-board-text">
                  {consoleText}
                  {consoleIsWorking && (
                    <span
                      aria-hidden="true"
                      style={agentFillStyle(consoleAgentId)}
                      className="audit-live-dot ml-1 inline-block h-2.5 w-1.5 rounded-[1px] align-middle motion-reduce:animate-none"
                    />
                  )}
                </span>
              </div>
            )}

            {/* Row 5: Honest dual-track micro-badges for Repair & Compensation */}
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

            {/* Row 6: Triage & SLA handling clocks */}
            <div className="relative flex flex-col gap-1.5 border-t border-board-border/55 pt-2">
              <TriageInfo card={card} now={now} surface="board" />
              <HandlingTimer card={card} now={now} surface="board" />
            </div>

            {c.waitingOn && (
              <p className="relative text-[11.5px] leading-snug text-board-text-muted">
                {t('audit.board.waiting_on', { who: c.waitingOn })}
              </p>
            )}

            {/* Row 7: Footer with compact circular agent avatar pills + relative time / Seen */}
            <div className="relative z-[2] mt-0.5 flex min-h-7 items-center justify-between gap-2 border-t border-board-border/70 pt-2">
              <span className="flex min-w-0 items-center gap-1.5" aria-hidden="true">
                {footerAgents.length > 0 && (
                  <span className="flex shrink-0 items-center -space-x-1">
                    {footerAgents.map((agentId) => (
                      <span
                        key={agentId}
                        title={name(agentId)}
                        style={agentFillStyle(agentId)}
                        className="audit-cap-trim inline-flex size-5 items-center justify-center rounded-full font-code text-[8px] leading-none font-bold text-on-agent ring-2 ring-board-raised"
                      >
                        {code(agentId).slice(0, 2)}
                      </span>
                    ))}
                  </span>
                )}
                {relativeUpdated && (
                  <time
                    dateTime={c.updatedAt}
                    className="truncate font-code text-[10.5px] text-board-text-muted tabular-nums"
                  >
                    {relativeUpdated}
                  </time>
                )}
              </span>

              <span className="flex flex-wrap items-center justify-end gap-1.5">
                {c.controlMode === 'human' && (
                  <span className="audit-cap-trim inline-flex items-center gap-1 rounded-full border border-board-border bg-board-high px-2 py-1 text-[10px] leading-none font-semibold text-board-text">
                    <UserCheck className="size-2.5 shrink-0" aria-hidden="true" />
                    <span>{t('audit.board.human_control')}</span>
                  </span>
                )}
                {awaiting && (
                  <span className="audit-cap-trim inline-flex items-center gap-1 rounded-full border border-changed/35 bg-changed-tint-board px-2 py-1 text-[10px] leading-none font-semibold text-changed-on-board">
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
                      'audit-cap-trim relative z-[2] inline-flex h-7 cursor-pointer items-center justify-center gap-1 rounded-full bg-changed-on-board px-2.5 text-[11px] leading-none font-semibold text-on-signal',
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
