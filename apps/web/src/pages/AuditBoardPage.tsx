import { AGENT_IDS, AGENTS, type AgentId } from '@arbio/contracts';
import { useI18n } from '../i18n';
import { cn } from '../lib/cn';

const AGENT_DOT_CLASS: Readonly<Record<AgentId, string>> = {
  concierge: 'bg-agent-concierge',
  operations: 'bg-agent-operations',
  compensation: 'bg-agent-compensation',
  verifier: 'bg-agent-verifier',
};

export function AuditBoardPage() {
  const { t, tDynamic } = useI18n();

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-lg border border-border bg-surface p-6">
        <h1 className="text-xl font-semibold text-text">{t('audit.board.title')}</h1>
        <p className="mt-2 text-sm text-text-muted">{t('audit.board.placeholder')}</p>
      </section>

      <section aria-labelledby="audit-agents-heading">
        <h2
          id="audit-agents-heading"
          className="text-sm font-semibold tracking-wide text-text-muted uppercase"
        >
          {t('audit.board.agents_heading')}
        </h2>
        <ul className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {AGENT_IDS.map((agentId) => {
            const agent = AGENTS[agentId];
            return (
              <li
                key={agent.id}
                className="rounded-lg border border-border bg-surface p-4"
              >
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={cn('inline-block h-2.5 w-2.5 rounded-full', AGENT_DOT_CLASS[agent.id])}
                  />
                  <span className="text-sm font-semibold text-text">
                    {tDynamic(agent.nameKey)}
                  </span>
                </div>
                <p className="mt-1 text-xs text-text-muted">
                  {tDynamic(agent.roleKey)}
                </p>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
