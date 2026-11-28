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
export function DeparturesView({ cases, presence, tracks, now, spotlightAgentId = null, onSeen }: BoardViewProps) {
  const { t, locale } = useI18n();
  const { name, code } = useAgentLabels();
  const rows = sortByDue(cases);
  const th =
    'px-3 py-2.5 text-left font-board text-[14px] font-semibold tracking-[0.09em] text-board-text-muted uppercase';

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[56rem] border-collapse text-board-text">
        <caption className="sr-only">{t('audit.departures.caption')}</caption>
        <thead className="border-b border-board-border bg-board-raised/60">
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
            const isSpotlightRow = spotlightAgentId !== null && present.includes(spotlightAgentId);
            const isDimmed = spotlightAgentId !== null && !isSpotlightRow;

            return (
              <tr
                key={c.id}
                data-target-ref={`case:${c.reference}`}
                data-case-id={c.id}
                data-changed={change.changed || undefined}
                data-spotlight={isSpotlightRow ? 'true' : undefined}
                className={cn(
                  'border-b border-board-border/80 align-top transition-colors duration-[180ms] motion-reduce:transition-none',
                  change.changed ? 'bg-changed-tint-board' : 'hover:bg-board-raised/55',
                  isSpotlightRow && 'bg-board-high/60',
                  isDimmed && 'opacity-50',
                )}
              >
                <td className="px-3 py-3 font-code text-[18px] font-semibold whitespace-nowrap text-signal tabular-nums">
                  {card.column === 'resolved' || !due ? '—' : formatTime(due, locale)}
                  {isOverdue(card, now) && (
                    <span className="mt-0.5 block text-[10.5px] tracking-[0.05em] text-board-text-muted uppercase">
                      {t('audit.board.overdue')}
                    </span>
                  )}
                </td>
                <td
                  className={cn(
                    'px-3 py-3 font-code text-[13px] font-semibold whitespace-nowrap',
                    change.changed ? 'text-changed-on-board' : 'text-signal',
                  )}
                >
                  {c.reference}
                </td>
                <td className="px-3 py-3">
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
                <td className="px-3 py-3 text-[13.5px]">
                  <span className="block font-board text-[15px] font-semibold tracking-[0.04em] text-board-text uppercase">
                    {t(keys.column(card.column))}
                  </span>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-[11.5px]',
                        change.repairChanged
                          ? 'bg-changed-on-board font-bold text-on-signal'
                          : 'bg-board-high text-board-text-muted',
                      )}
                    >
                      <span className="font-code font-semibold">{t('audit.board.track_repair_short')}:</span>
                      {t(keys.op(c.operationalStatus))}
                    </span>
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-[11.5px]',
                        change.commercialChanged
                          ? 'bg-changed-on-board font-bold text-on-signal'
                          : 'bg-board-high text-board-text-muted',
                      )}
                    >
                      <span className="font-code font-semibold">{t('audit.board.track_commercial_short')}:</span>
                      {t(keys.com(c.commercialStatus))}
                    </span>
                  </div>
                </td>
                <td className="max-w-[16rem] px-3 py-3">
                  <div className="flex flex-col gap-1.5">
                    <TriageInfo card={card} now={now} surface="board" />
                    <HandlingTimer card={card} now={now} surface="board" />
                  </div>
                </td>
                <td className="px-3 py-3">
                  <span className="sr-only">
                    {present.length > 0 ? formatList(present.map(name), locale) : ''}
                  </span>
                  <span aria-hidden="true" className="flex flex-wrap gap-1">
                    {present.map((agentId) => (
                      <span
                        key={agentId}
                        style={agentFillStyle(agentId)}
                        className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 font-code text-[11px] font-semibold text-on-agent"
                      >
                        <span className="size-1.5 rounded-full bg-on-agent opacity-80" />
                        {code(agentId)}
                      </span>
                    ))}
                  </span>
                </td>
                <td className="px-3 py-3">
                  <span className="flex flex-col items-start gap-1.5">
                    {card.pendingReviewIds.length > 0 && (
                      <span className="rounded-xs border border-signal/40 bg-board-high px-1.5 py-0.5 font-code text-[11px] font-semibold text-signal uppercase">
                        {t('audit.board.awaiting_you')}
                      </span>
                    )}
                    {c.controlMode === 'human' && (
                      <span className="rounded-xs bg-board-high px-1.5 py-0.5 font-code text-[11px] font-semibold uppercase">
                        {t('audit.board.human_control')}
                      </span>
                    )}
                    {change.changed && (
                      <button
                        type="button"
                        onClick={() => onSeen(card)}
                        aria-label={t('audit.board.seen_label', { ref: c.reference })}
                        className="min-h-11 rounded-sm bg-changed-on-board px-3 font-board text-[14px] font-bold tracking-[0.06em] text-on-signal uppercase transition-opacity duration-[180ms] hover:opacity-90 motion-reduce:transition-none"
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
