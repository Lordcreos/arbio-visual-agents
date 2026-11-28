import { AGENT_IDS, AGENTS, type AgentId } from '@arbio/contracts';
import { useI18n } from '../i18n';
import { cn } from '../lib/cn';

const AGENT_FILL_CLASS: Readonly<Record<AgentId, string>> = {
  concierge: 'bg-agent-concierge',
  operations: 'bg-agent-operations',
  compensation: 'bg-agent-compensation',
  verifier: 'bg-agent-verifier',
};

const AGENT_BOARD_CODE: Readonly<Record<AgentId, string>> = {
  concierge: 'CON',
  operations: 'OPS',
  compensation: 'CMP',
  verifier: 'VER',
};

export function AuditBoardPage() {
  const { t, tDynamic } = useI18n();

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-raised">
        <h1 className="font-board text-2xl font-bold tracking-wide text-text uppercase">
          {t('audit.board.title')}
        </h1>
        <p className="mt-2 text-base text-text-muted">{t('audit.board.placeholder')}</p>
      </section>

      <section aria-labelledby="audit-agents-heading">
        <h2
          id="audit-agents-heading"
          className="font-board text-base font-semibold tracking-wider text-text-muted uppercase"
        >
          {t('audit.board.agents_heading')}
        </h2>
        <ul className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {AGENT_IDS.map((agentId) => {
            const agent = AGENTS[agentId];
            return (
              <li
                key={agent.id}
                className="flex items-start gap-3 rounded-md border border-border bg-surface-raised p-3"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'grid h-11 w-11 shrink-0 place-items-center rounded-md font-board text-sm font-bold text-on-agent',
                    AGENT_FILL_CLASS[agent.id],
                  )}
                >
                  {AGENT_BOARD_CODE[agent.id]}
                </span>
                <div className="min-w-0">
                  <span className="block font-board text-lg font-semibold tracking-wide text-text uppercase">
                    {tDynamic(agent.nameKey)}
                  </span>
                  <p className="mt-0.5 text-sm text-text-muted">
                    {tDynamic(agent.roleKey)}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
