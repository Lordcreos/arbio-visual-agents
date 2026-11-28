import { useEffect, useRef, type CSSProperties } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import type { AgentStatus, CaseCard } from '@arbio/contracts';
import { Chip, type ChipTone } from '../../../components/ui/Chip';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import {
  agentFillStyle,
  agentRoster,
  agentStripColumns,
  useAgentLabels,
  type AgentKey,
} from '../lib/agents';
import type { AgentCardLike } from '../lib/board-model';
import { keys } from '../lib/labels';
import { INSTANT, SPRING_SETTLE } from '../lib/motion';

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

export function AgentAvatar({ agentId, size = 'lg' }: { readonly agentId: AgentKey; readonly size?: 'lg' | 'sm' }) {
  const { code } = useAgentLabels();
  return (
    <span
      aria-hidden="true"
      data-agent-avatar={agentId}
      style={agentFillStyle(agentId)}
      className={cn(
        'grid shrink-0 place-items-center rounded-md font-board font-bold text-on-agent',
        size === 'lg' ? 'size-11 text-[15px]' : 'size-7 text-[11px]',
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
}

/**
 * Agent strip generated from the roster (API response, else the contract registry): identity,
 * state chip, current public action + case ref. Supports 4–8 agents: one row up to 4, two
 * balanced rows for 5–8 at ≥1100px; 2 columns ≥720px; horizontal snap carousel below.
 */
export function AgentStrip({ agents, cases }: AgentStripProps) {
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
    <section aria-labelledby="audit-agents-heading">
      <h2 id="audit-agents-heading" className="sr-only">
        {t('audit.board.agents_heading')}
      </h2>
      <ul
        style={{ '--agent-cols': agentStripColumns(roster.length) } as CSSProperties}
        data-agent-count={roster.length}
        className={cn(
          'flex snap-x snap-mandatory gap-3 overflow-x-auto pb-1 [scrollbar-width:thin]',
          'min-[720px]:grid min-[720px]:grid-cols-2 min-[720px]:overflow-visible',
          'min-[1100px]:grid-cols-[repeat(var(--agent-cols),minmax(0,1fr))]',
        )}
      >
        {roster.map((agentId) => {
          const card = agents?.find((a) => a.agentId === agentId) ?? null;
          const ref = refFor(card?.currentCaseId ?? null);
          const prevStatus = prevStatusRef.current.get(agentId);
          const statusChanged =
            prevStatus !== undefined && prevStatus !== null && card !== null && prevStatus !== card.status;
          return (
            <li
              key={agentId}
              data-agent={agentId}
              className="flex w-[80vw] max-w-[22rem] shrink-0 snap-start items-start gap-3 rounded-md border border-border bg-surface-raised px-3 py-2.5 min-[720px]:w-auto min-[720px]:max-w-none"
            >
              <AgentAvatar agentId={agentId} />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <h3 className="min-w-0 font-board text-[19px] leading-none font-semibold tracking-[0.06em] break-words text-text uppercase">
                    {name(agentId)}
                  </h3>
                  <motion.span
                    key={`${agentId}:${card?.status ?? 'unknown'}`}
                    initial={reduceMotion || !statusChanged ? false : { scale: 0.92, opacity: 0.6 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={reduceMotion ? INSTANT : SPRING_SETTLE}
                    className="inline-flex"
                  >
                    <Chip tone={card ? STATUS_TONE[card.status] : 'neutral'} className="uppercase">
                      {card ? t(keys.agentStatus(card.status)) : t('audit.agents.unknown')}
                    </Chip>
                  </motion.span>
                </div>
                <p className="line-clamp-2 text-sm text-text-muted">
                  {card?.currentAction ?? t('audit.agents.no_action')}
                  {ref && <span className="ml-1.5 font-code text-[12px] font-semibold text-text">{ref}</span>}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
