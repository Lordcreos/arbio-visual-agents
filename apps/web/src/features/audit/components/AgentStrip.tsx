import { useEffect, useRef } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import type { AgentStatus, CaseCard } from '@arbio/contracts';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import {
  agentBorderStyle,
  agentFillStyle,
  agentRoster,
  useAgentLabels,
  type AgentKey,
} from '../lib/agents';
import type { AgentCardLike } from '../lib/board-model';
import { keys } from '../lib/labels';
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
 * Sleek horizontal bar of compact Apple agent presence pills generated from the live roster
 * (API response, else the contract registry). Hovering or focusing an acting agent spotlights
 * its live cursor pointer, focus ring, and target card on the board below.
 */
export function AgentStrip({
  agents,
  cases,
  spotlightAgentId = null,
  onSpotlightAgent,
}: AgentStripProps) {
  const { t } = useI18n();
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

  return (
    <section aria-labelledby="audit-agents-heading" className="min-w-0">
      <h2 id="audit-agents-heading" className="sr-only">
        {t('audit.board.agents_heading')}
      </h2>
      <ul
        data-agent-count={roster.length}
        className="audit-strip-scroll flex snap-x snap-proximity items-center gap-2 overflow-x-auto py-0.5"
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
          const actionText = card?.currentAction ?? null;
          const statusText = card ? t(keys.agentStatus(card.status)) : t('audit.agents.unknown');
          const tooltip = [name(agentId), statusText, actionText ?? t('audit.agents.no_action'), ref]
            .filter(Boolean)
            .join(' · ');

          const activateSpotlight = () => {
            if (isActing && onSpotlightAgent) onSpotlightAgent(agentId);
          };
          const clearSpotlight = () => {
            if (onSpotlightAgent && spotlightAgentId === agentId) onSpotlightAgent(null);
          };

          return (
            <li
              key={agentId}
              data-agent={agentId}
              data-agent-acting={isActing ? 'true' : undefined}
              data-spotlight={isSpotlight ? 'true' : undefined}
              tabIndex={isActing ? 0 : undefined}
              title={tooltip}
              onMouseEnter={activateSpotlight}
              onMouseLeave={clearSpotlight}
              onFocus={activateSpotlight}
              onBlur={clearSpotlight}
              style={isSpotlight ? agentBorderStyle(agentId) : undefined}
              className={cn(
                'relative inline-flex min-h-11 shrink-0 snap-start items-center gap-2 overflow-hidden rounded-full border px-3.5 py-1.5',
                'transition-[background-color,border-color,box-shadow,transform] duration-150 ease-standard motion-reduce:transition-none',
                isSpotlight
                  ? 'bg-surface-raised shadow-raised'
                  : isActing
                    ? 'border-border-strong/70 bg-surface-raised shadow-xs hover:border-border-strong'
                    : 'border-border/80 bg-surface-raised/75',
                isActing && 'cursor-pointer',
              )}
            >
              {/* Crisp agent identity code badge + live working dot */}
              <span className="relative flex shrink-0 items-center">
                <AgentAvatar agentId={agentId} size="xs" />
                {isWorking && (
                  <span
                    aria-hidden="true"
                    className="audit-live-dot absolute -top-0.5 -right-0.5 size-2 rounded-full bg-success ring-[1.5px] ring-surface-raised"
                  />
                )}
              </span>

              <h3 className="text-[13px] leading-none font-semibold tracking-[-0.01em] whitespace-nowrap text-text">
                {name(agentId)}
              </h3>

              <motion.span
                key={`${agentId}:${card?.status ?? 'unknown'}`}
                initial={reduceMotion || !statusChanged ? false : { scale: 0.92, opacity: 0.6 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={reduceMotion ? INSTANT : SPRING_SETTLE}
                className={cn(
                  'audit-cap-trim inline-flex shrink-0 items-center text-[11.5px] leading-none font-medium whitespace-nowrap',
                  card ? STATUS_BADGE_CLASSES[card.status] : 'text-text-subtle',
                )}
              >
                {statusText}
              </motion.span>

              {actionText && (
                <span className="max-w-[16ch] truncate text-[12px] leading-none text-text-muted">
                  {actionText}
                </span>
              )}

              {ref && (
                <span className="audit-cap-trim shrink-0 rounded-md bg-surface-sunken px-1.5 py-1 font-code text-[11px] leading-none font-semibold text-text tabular-nums">
                  {ref}
                </span>
              )}

              {isWorking && (
                <span
                  aria-hidden="true"
                  style={{ color: agentFillStyle(agentId).backgroundColor }}
                  className="apple-working-bar pointer-events-none absolute right-3 bottom-0 left-3 h-[2px] rounded-full"
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
