import { Link } from 'react-router';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatTime } from '../../../lib/format';
import { isOverdue, slaDueAt, sortByDue } from '../lib/board-model';
import { agentFillStyle, useAgentLabels } from '../lib/agents';
import { formatList, keys } from '../lib/labels';
import { changeInfo } from '../lib/seen-store';
import { caseHref } from './BoardCard';
import type { BoardViewProps } from './StagesView';
import { TriageInfo, HandlingTimer } from './TriageInfo';

/** Departures: one row per case, sorted by SLA due time (the dense default above ~8 per stage). */
export function DeparturesView({ cases, presence, tracks, now, onSeen }: BoardViewProps) {
  const { t, locale } = useI18n();
  const { name, code } = useAgentLabels();
  const rows = sortByDue(cases);
  const th = 'px-3 py-2 text-left font-board text-[15px] font-semibold tracking-[0.08em] text-board-text-muted uppercase';

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[56rem] border-collapse text-board-text">
        <caption className="sr-only">{t('audit.departures.caption')}</caption>
        <thead className="border-b border-board-border">
          <tr>
            <th scope="col" className={th}>{t('audit.departures.col_due')}</th>
            <th scope="col" className={th}>{t('audit.departures.col_ref')}</th>
            <th scope="col" className={th}>{t('audit.departures.col_case')}</th>
            <th scope="col" className={th}>{t('audit.departures.col_stage')}</th>
            <th scope="col" className={th}>{t('audit.departures.col_triage')}</th>
            <th scope="col" className={th}>{t('audit.departures.col_agents')}</th>
            <th scope="col" className={th}>{t('audit.departures.col_state')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((card) => {
            const c = card.case;
            const change = changeInfo(card, tracks);
            const due = slaDueAt(card);
            const present = presence.get(c.id) ?? [];
            return (
              <tr
                key={c.id}
                data-target-ref={`case:${c.reference}`}
                data-case-id={c.id}
                data-changed={change.changed || undefined}
                className={cn(
                  'border-b border-board-border align-top transition-colors duration-[180ms] motion-reduce:transition-none',
                  change.changed && 'bg-changed-tint-board',
                )}
              >
                <td className="px-3 py-2.5 font-code text-[18px] font-semibold whitespace-nowrap text-signal tabular-nums">
                  {card.column === 'resolved' || !due ? '—' : formatTime(due, locale)}
                  {isOverdue(card, now) && (
                    <span className="block text-[11px] text-board-text-muted uppercase">{t('audit.board.overdue')}</span>
                  )}
                </td>
                <td className="px-3 py-2.5 font-code text-[13px] whitespace-nowrap text-board-text-muted">{c.reference}</td>
                <td className="px-3 py-2.5">
                  <Link
                    to={caseHref(card)}
                    className="inline-flex min-h-11 flex-col justify-center rounded-xs font-board text-[17px] leading-tight font-semibold text-board-text underline-offset-4 hover:underline"
                  >
                    {t(keys.category(c.category))}
                    <span className="font-ui text-[13px] font-normal text-board-text-muted">
                      {card.unitName} · {card.guestName}
                    </span>
                  </Link>
                </td>
                <td className="px-3 py-2.5 text-[14px]">
                  <span className="block font-bold">{t(keys.column(card.column))}</span>
                  <span className={cn('block text-[12.5px]', change.repairChanged ? 'font-bold text-changed-on-board' : 'text-board-text-muted')}>
                    {t(keys.op(c.operationalStatus))}
                  </span>
                  <span className={cn('block text-[12.5px]', change.commercialChanged ? 'font-bold text-changed-on-board' : 'text-board-text-muted')}>
                    {t(keys.com(c.commercialStatus))}
                  </span>
                </td>
                <td className="max-w-[16rem] px-3 py-2.5">
                  <div className="flex flex-col gap-1.5">
                    <TriageInfo card={card} now={now} surface="board" />
                    <HandlingTimer card={card} now={now} surface="board" />
                  </div>
                </td>
                <td className="px-3 py-2.5">
                  <span className="sr-only">
                    {present.length > 0 ? formatList(present.map(name), locale) : ''}
                  </span>
                  <span aria-hidden="true" className="flex flex-wrap gap-1">
                    {present.map((agentId) => (
                      <span
                        key={agentId}
                        style={agentFillStyle(agentId)}
                        className="rounded-sm px-1.5 py-0.5 font-code text-[11px] font-semibold text-on-agent"
                      >
                        {code(agentId)}
                      </span>
                    ))}
                  </span>
                </td>
                <td className="px-3 py-2.5">
                  <span className="flex flex-col items-start gap-1.5">
                    {card.pendingReviewIds.length > 0 && (
                      <span className="font-code text-[11px] font-semibold text-signal uppercase">
                        {t('audit.board.awaiting_you')}
                      </span>
                    )}
                    {c.controlMode === 'human' && (
                      <span className="font-code text-[11px] font-semibold uppercase">{t('audit.board.human_control')}</span>
                    )}
                    {change.changed && (
                      <button
                        type="button"
                        onClick={() => onSeen(card)}
                        aria-label={t('audit.board.seen_label', { ref: c.reference })}
                        className="min-h-11 rounded-sm border border-changed-on-board px-3 text-[12px] font-bold uppercase hover:bg-changed-tint-board"
                      >
                        {t('audit.board.seen')}
                      </button>
                    )}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
