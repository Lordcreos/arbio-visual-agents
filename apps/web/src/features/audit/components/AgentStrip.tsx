import { useEffect, useRef, type CSSProperties } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import type { AgentStatus, CaseCard } from '@arbio/contracts';
import { Chip, type ChipTone } from '../../../components/ui/Chip';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import {
  agentBorderStyle,
  agentFillStyle,
  agentRoster,
  agentStripColumns,
  useAgentLabels,
  type AgentKey,
} from '../lib/agents';
import type { AgentCardLike } from '../lib/board-model';
import { keys } from '../lib/labels';
import { INSTANT, SPRING_SETTLE } from '../lib/motion';
import { ACTING_AGENT_STATUSES } from '../lib/presence-anchor';

const STATUS_TONE: Readonly<Record<AgentStatus, ChipTone>> = {
  idle: 'neutral',
  working: 'success',
  waiting: 'waiting',
  awaiting_review: 'changed',
  human_control: 'neutral',
  blocked: 'blocked',
  error: 'blocked',
  done: 'neutral',
};

export function AgentAvatar({
  agentId,
  size = 'lg',
}: {
  readonly agentId: AgentKey;
  readonly size?: 'lg' | 'sm';
}) {
  const { code } = useAgentLabels();
  return (
    <span
      aria-hidden="true"
      data-agent-avatar={agentId}
      style={agentFillStyle(agentId)}
      className={cn(
        'grid shrink-0 place-items-center rounded-sm font-code font-semibold tracking-[0.04em] text-on-agent',
        size === 'lg' ? 'size-10 text-[13px]' : 'size-7 text-[10.5px]',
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
 * Agent strip generated from the roster (API response, else the contract registry): architectural
 * cards with agent-coded badge, live status chip, current public action + mono case ref. Hovering
 * or focusing an acting agent spotlights its live cursor and target card on the board.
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
    <section
      aria-labelledby="audit-agents-heading"
      className="rounded-lg border border-border bg-surface-sunken/70 p-2.5"
    >
      <h2 id="audit-agents-heading" className="sr-only">
        {t('audit.board.agents_heading')}
      </h2>
      <ul
        style={{ '--agent-cols': agentStripColumns(roster.length) } as CSSProperties}
        data-agent-count={roster.length}
        className={cn(
          'flex snap-x snap-mandatory gap-2.5 overflow-x-auto pb-0.5 [scrollbar-width:thin]',
          'min-[720px]:grid min-[720px]:grid-cols-2 min-[720px]:overflow-visible min-[720px]:pb-0',
          'min-[1100px]:grid-cols-[repeat(var(--agent-cols),minmax(0,1fr))]',
        )}
      >
        {roster.map((agentId) => {
          const card = agents?.find((a) => a.agentId === agentId) ?? null;
          const ref = refFor(card?.currentCaseId ?? null);
          const prevStatus = prevStatusRef.current.get(agentId);
          const statusChanged =
            prevStatus !== undefined && prevStatus !== null && card !== null && prevStatus !== card.status;
          const isActing = Boolean(card && ACTING_AGENT_STATUSES.has(card.status) && (card.currentCaseId || card.targetRef));
          const isWorking = card?.status === 'working';
          const isSpotlight = spotlightAgentId === agentId;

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
              onMouseEnter={activateSpotlight}
              onMouseLeave={clearSpotlight}
              onFocus={activateSpotlight}
              onBlur={clearSpotlight}
              style={isSpotlight ? agentBorderStyle(agentId) : undefined}
              className={cn(
                'relative flex w-[80vw] max-w-[22rem] shrink-0 snap-start flex-col gap-2 overflow-hidden rounded-md border bg-surface-raised px-3.5 py-3',
                'transition-colors duration-[180ms] motion-reduce:transition-none min-[720px]:w-auto min-[720px]:max-w-none',
                isSpotlight ? 'bg-surface-raised' : 'border-border',
                isActing && 'cursor-pointer hover:border-border-strong',
              )}
            >
              {/* Crisp top identity edge bar (solid agent color, zero glow) */}
              <span
                aria-hidden="true"
                style={agentFillStyle(agentId)}
                className={cn(
                  'pointer-events-none absolute top-0 right-0 left-0 transition-opacity duration-[180ms] motion-reduce:transition-none',
                  isSpotlight ? 'h-[3px] opacity-100' : isActing ? 'h-[2px] opacity-90' : 'h-[2px] opacity-40',
                )}
              />

              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <AgentAvatar agentId={agentId} size="sm" />
                  <h3 className="min-w-0 font-board text-[18px] leading-none font-semibold tracking-[0.06em] break-words text-text uppercase">
                    {name(agentId)}
                  </h3>
                </div>
                <motion.span
                  key={`${agentId}:${card?.status ?? 'unknown'}`}
                  initial={reduceMotion || !statusChanged ? false : { scale: 0.92, opacity: 0.6 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={reduceMotion ? INSTANT : SPRING_SETTLE}
                  className="inline-flex shrink-0"
                >
                  <Chip
                    tone={card ? STATUS_TONE[card.status] : 'neutral'}
                    className="gap-1.5 px-2 py-0.5 text-[11px] tracking-[0.04em] uppercase"
                  >
                    {isWorking && (
                      <span
                        aria-hidden="true"
                        className="audit-live-dot size-1.5 rounded-full bg-success"
                      />
                    )}
                    {card ? t(keys.agentStatus(card.status)) : t('audit.agents.unknown')}
                  </Chip>
                </motion.span>
              </div>

              <div className="flex items-baseline justify-between gap-2">
                <p className="line-clamp-2 min-w-0 flex-1 text-[13.5px] leading-[1.35] text-text-muted">
                  {card?.currentAction ?? t('audit.agents.no_action')}
                </p>
                {ref && (
                  <span className="shrink-0 rounded-xs border border-border bg-surface-sunken px-1.5 py-0.5 font-code text-[11px] font-semibold text-text tabular-nums">
                    {ref}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
