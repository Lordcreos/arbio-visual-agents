import { useEffect, useRef } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import type { AgentStatus, CaseCard } from '@arbio/contracts';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../../../components/ui/tooltip';
import { isTranslationKey, useI18n, type TranslationKey } from '../../../i18n';
import { cn } from '../../../lib/cn';
import {
  agentBorderStyle,
  agentFillStyle,
  agentRoster,
  useAgentLabels,
  type AgentKey,
} from '../lib/agents';
import type { AgentCardLike } from '../lib/board-model';
import { useAuditExtrasI18n } from '../lib/audit-extras-i18n';
import { cursorVerbKeyForAgent, formatCursorAction, keys } from '../lib/labels';
import { INSTANT, SPRING_SETTLE } from '../lib/motion';
import { ACTING_AGENT_STATUSES } from '../lib/presence-anchor';

const STATUS_BADGE_CLASSES: Readonly<Record<AgentStatus, string>> = {
  idle: 'text-text-subtle',
  working: 'rounded-full bg-success-tint px-2 py-0.5 text-success',
  waiting: 'rounded-full bg-waiting-tint px-2 py-0.5 text-waiting',
  awaiting_review: 'rounded-full bg-changed-tint px-2 py-0.5 text-changed-text',
  human_control: 'rounded-full bg-surface-sunken px-2 py-0.5 text-text-muted',
  blocked: 'rounded-full bg-blocked px-2 py-0.5 text-on-blocked',
  error: 'rounded-full bg-blocked px-2 py-0.5 text-on-blocked',
  done: 'text-text-subtle',
};

export function AgentAvatar({
  agentId,
  size = 'lg',
}: {
  readonly agentId: AgentKey;
  readonly size?: 'lg' | 'sm' | 'xs';
}) {
  const { code } = useAgentLabels();
  return (
    <span
      aria-hidden="true"
      data-agent-avatar={agentId}
      style={agentFillStyle(agentId)}
      className={cn(
        'audit-cap-trim grid shrink-0 place-items-center font-code font-semibold tracking-[0.03em] text-on-agent',
        size === 'lg'
          ? 'size-10 rounded-lg text-[12.5px]'
          : size === 'xs'
            ? 'h-5 min-w-8 rounded-full px-1.5 text-[10px] leading-none'
            : 'size-7 rounded-md text-[10.5px]',
      )}
    >
      {code(agentId)}
    </span>
  );
}

export interface AgentStripProps {
  /** null while the board snapshot is loading or failed: identities (registry) render, status does not. */
  readonly agents: readonly AgentCardLike[] | null;
  readonly cases: readonly CaseCard[];
  /** Currently spotlighted agent id (shared with StagesView / PresenceOverlay). */
  readonly spotlightAgentId?: AgentKey | null;
  readonly onSpotlightAgent?: (agentId: AgentKey | null) => void;
}

/**
 * AI Fleet Orchestration Dock: sleek horizontal bar of agent presence pills generated from the
 * live roster (API response, else the contract registry). Hovering or focusing an acting agent
 * spotlights its live cursor pointer, focus ring, and target card on the board below while a
 * Radix Tooltip surfaces full role & action context.
 */
export function AgentStrip({
  agents,
  cases,
  spotlightAgentId = null,
  onSpotlightAgent,
}: AgentStripProps) {
  const { t } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const { name } = useAgentLabels();
  const reduceMotion = useReducedMotion();
  const roster = agentRoster(agents);
  const prevStatusRef = useRef<Map<AgentKey, AgentStatus | null>>(new Map());
  const refFor = (caseId: string | null) =>
    caseId ? (cases.find((c) => c.case.id === caseId)?.case.reference ?? null) : null;

  useEffect(() => {
    const next = new Map<AgentKey, AgentStatus | null>();
    for (const agentId of roster) {
      next.set(agentId, agents?.find((a) => a.agentId === agentId)?.status ?? null);
    }
    prevStatusRef.current = next;
  }, [agents, roster]);

  const gridColsClass =
    roster.length <= 4
      ? 'grid-cols-2 sm:grid-cols-4'
      : roster.length === 5
        ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5'
        : roster.length === 6
          ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6'
          : roster.length === 7
            ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7'
            : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4';

  return (
    <TooltipProvider delayDuration={220}>
      <section
        aria-labelledby="audit-agents-heading"
        className="min-w-0 rounded-2xl border border-border bg-surface-raised p-2.5 shadow-raised"
      >
        <h2 id="audit-agents-heading" className="sr-only">
          {t('audit.board.agents_heading')}
        </h2>
        <ul
          data-agent-count={roster.length}
          className={cn('grid gap-2', gridColsClass)}
        >
          {roster.map((agentId) => {
            const card = agents?.find((a) => a.agentId === agentId) ?? null;
            const ref = refFor(card?.currentCaseId ?? null);
            const prevStatus = prevStatusRef.current.get(agentId);
            const statusChanged =
              prevStatus !== undefined && prevStatus !== null && card !== null && prevStatus !== card.status;
            const isActing = Boolean(
              card && ACTING_AGENT_STATUSES.has(card.status) && (card.currentCaseId || card.targetRef),
            );
            const isWorking = card?.status === 'working';
            const isSpotlight = spotlightAgentId === agentId;
            const actionText = card?.currentAction
              ? formatCursorAction(card.currentAction, tx(cursorVerbKeyForAgent(agentId)))
              : null;
            const statusText = card ? t(keys.agentStatus(card.status)) : t('audit.agents.unknown');
            const roleKey = `agents.${agentId}.role`;
            const roleText = isTranslationKey(roleKey) ? t(roleKey as TranslationKey) : null;

            const activateSpotlight = () => {
              if (isActing && onSpotlightAgent) onSpotlightAgent(agentId);
            };
            const clearSpotlight = () => {
              if (onSpotlightAgent && spotlightAgentId === agentId) onSpotlightAgent(null);
            };

            return (
              <Tooltip key={agentId}>
                <TooltipTrigger asChild>
                  <li
                    data-agent={agentId}
                    data-agent-acting={isActing ? 'true' : undefined}
                    data-spotlight={isSpotlight ? 'true' : undefined}
                    tabIndex={isActing ? 0 : undefined}
                    onMouseEnter={activateSpotlight}
                    onMouseLeave={clearSpotlight}
                    onFocus={activateSpotlight}
                    onBlur={clearSpotlight}
                    style={isSpotlight ? agentBorderStyle(agentId) : undefined}
                    className={cn(
                      'relative flex min-h-11 min-w-0 flex-col justify-between gap-1.5 overflow-hidden rounded-xl border px-2.5 py-2',
                      'transition-[background-color,border-color,box-shadow,transform] duration-150 ease-standard motion-reduce:transition-none',
                      isSpotlight
                        ? 'bg-surface-raised shadow-raised'
                        : isActing
                          ? 'border-border-strong/75 bg-surface-raised shadow-2xs hover:border-border-strong hover:bg-surface'
                          : 'border-border/75 bg-surface-sunken/55 hover:border-border-strong/60 hover:bg-surface-sunken/90',
                      isActing && 'cursor-pointer',
                    )}
                  >
                    {/* Row 1: Crisp 3-letter agent identity badge + live working dot + name */}
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="relative flex shrink-0 items-center">
                        <AgentAvatar agentId={agentId} size="xs" />
                        {isWorking && (
                          <span
                            aria-hidden="true"
                            className="audit-live-dot absolute -top-0.5 -right-0.5 size-2 rounded-full bg-success ring-[1.5px] ring-surface-raised motion-reduce:animate-none"
                          />
                        )}
                      </span>

                      <h3
                        title={name(agentId)}
                        className="min-w-0 flex-1 truncate text-[12.5px] leading-tight font-semibold tracking-[-0.01em] text-text"
                      >
                        {name(agentId)}
                      </h3>
                    </div>

                    {/* Row 2: Live status badge + active case reference */}
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
                      <motion.span
                        key={`${agentId}:${card?.status ?? 'unknown'}`}
                        initial={reduceMotion || !statusChanged ? false : { scale: 0.92, opacity: 0.6 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={reduceMotion ? INSTANT : SPRING_SETTLE}
                        className={cn(
                          'audit-cap-trim inline-flex max-w-full items-center truncate text-[11px] leading-none font-medium',
                          card ? STATUS_BADGE_CLASSES[card.status] : 'text-text-subtle',
                        )}
                      >
                        {statusText}
                      </motion.span>

                      {ref && (
                        <span className="audit-cap-trim shrink-0 rounded-md border border-border/70 bg-surface-sunken px-1.5 py-0.5 font-code text-[10px] leading-none font-semibold text-accent-text tabular-nums">
                          {ref}
                        </span>
                      )}
                    </div>

                    {actionText && (
                      <span
                        title={actionText}
                        className="truncate text-[11px] leading-snug text-text-muted"
                      >
                        {actionText}
                      </span>
                    )}

                    {isWorking && (
                      <span
                        aria-hidden="true"
                        style={{ color: agentFillStyle(agentId).backgroundColor }}
                        className="apple-working-bar pointer-events-none absolute right-2 bottom-0 left-2 h-[2px] rounded-full"
                      />
                    )}
                  </li>
                </TooltipTrigger>

                <TooltipContent side="bottom" align="start" className="flex flex-col gap-1 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{name(agentId)}</span>
                    <span className="font-code text-[10.5px] opacity-80">{statusText}</span>
                  </div>
                  {roleText && <p className="text-[11px] leading-snug opacity-80">{roleText}</p>}
                  <p className="border-t border-on-human/15 pt-1 text-[11.5px] leading-snug">
                    {actionText ?? t('audit.agents.no_action')}
                    {ref ? ` · ${ref}` : ''}
                  </p>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </ul>
      </section>
    </TooltipProvider>
  );
}
