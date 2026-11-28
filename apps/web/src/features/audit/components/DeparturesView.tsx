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

/** Departures: Finder/Numbers-grade tabular view ordered by SLA due time. */
export function DeparturesView({
  cases,
  presence,
  tracks,
  now,
  spotlightAgentId = null,
  onSeen,
}: BoardViewProps) {
  const { t, locale } = useI18n();
  const { name, code } = useAgentLabels();
  const rows = sortByDue(cases);
  const th =
    'px-4 py-3 text-left text-[12px] font-semibold tracking-[-0.005em] text-board-text-muted whitespace-nowrap';

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[56rem] border-collapse text-board-text">
        <caption className="sr-only">{t('audit.departures.caption')}</caption>
        <thead className="border-b border-board-border bg-board-raised/70">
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
        <tbody className="divide-y divide-board-border/75 bg-board-raised/40">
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
                  'align-top transition-[background-color,opacity] duration-150 ease-standard motion-reduce:transition-none',
                  change.changed ? 'bg-changed-tint-board' : 'hover:bg-board-raised',
                  isSpotlightRow && 'bg-board-high/70',
                  isDimmed && 'opacity-45',
                )}
              >
                <td className="px-4 py-3.5 font-code text-[15px] font-semibold whitespace-nowrap text-signal tabular-nums">
                  {card.column === 'resolved' || !due ? '—' : formatTime(due, locale)}
                  {isOverdue(card, now) && (
                    <span className="mt-1 block text-[11px] font-semibold text-changed-on-board">
                      {t('audit.board.overdue')}
                    </span>
                  )}
                </td>
                <td
                  className={cn(
                    'px-4 py-3.5 font-code text-[12.5px] font-semibold whitespace-nowrap tabular-nums',
                    change.changed ? 'text-changed-on-board' : 'text-board-text-muted',
                  )}
                >
                  {c.reference}
                </td>
                <td className="px-4 py-3.5">
                  <Link
                    to={caseHref(card)}
                    className="inline-flex min-h-11 flex-col justify-center gap-0.5 rounded-md text-[14.5px] leading-snug font-semibold tracking-[-0.015em] text-board-text underline-offset-4 hover:underline"
                  >
                    <span>{t(keys.category(c.category))}</span>
                    <span className="text-[12.5px] font-normal tracking-normal text-board-text-muted">
                      {card.unitName} · {card.guestName}
                    </span>
                  </Link>
                </td>
                <td className="px-4 py-3.5 text-[13px]">
                  <span className="block font-semibold tracking-[-0.01em] text-board-text">
                    {t(keys.column(card.column))}
                  </span>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px]',
                        change.repairChanged
                          ? 'border-changed-on-board bg-changed-on-board font-semibold text-on-signal'
                          : 'border-board-border/75 bg-board-high text-board-text-muted',
                      )}
                    >
                      <span className={cn('font-code font-semibold', !change.repairChanged && 'text-board-text')}>
                        {t('audit.board.track_repair_short')}:
                      </span>
                      {t(keys.op(c.operationalStatus))}
                    </span>
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px]',
                        change.commercialChanged
                          ? 'border-changed-on-board bg-changed-on-board font-semibold text-on-signal'
                          : 'border-board-border/75 bg-board-high text-board-text-muted',
                      )}
                    >
                      <span className={cn('font-code font-semibold', !change.commercialChanged && 'text-board-text')}>
                        {t('audit.board.track_commercial_short')}:
                      </span>
                      {t(keys.com(c.commercialStatus))}
                    </span>
                  </div>
                </td>
                <td className="max-w-[16rem] px-4 py-3.5">
                  <div className="flex flex-col gap-1.5">
                    <TriageInfo card={card} now={now} surface="board" />
                    <HandlingTimer card={card} now={now} surface="board" />
                  </div>
                </td>
                <td className="px-4 py-3.5">
                  <span className="sr-only">
                    {present.length > 0 ? formatList(present.map(name), locale) : ''}
                  </span>
                  <span aria-hidden="true" className="flex flex-wrap gap-1.5">
                    {present.map((agentId) => (
                      <span
                        key={agentId}
                        style={agentFillStyle(agentId)}
                        className="audit-cap-trim inline-flex h-[22px] items-center gap-1.5 rounded-full px-2 font-code text-[10.5px] leading-none font-semibold text-on-agent"
                      >
                        <span className="size-1.5 rounded-full bg-on-agent opacity-85" />
                        {code(agentId)}
                      </span>
                    ))}
                  </span>
                </td>
                <td className="px-4 py-3.5">
                  <span className="flex flex-col items-start gap-1.5">
                    {card.pendingReviewIds.length > 0 && (
                      <span className="audit-cap-trim rounded-full border border-signal/30 bg-board-high px-2.5 py-1 text-[11px] leading-none font-semibold text-signal">
                        {t('audit.board.awaiting_you')}
                      </span>
                    )}
                    {c.controlMode === 'human' && (
                      <span className="audit-cap-trim rounded-full bg-board-high px-2.5 py-1 text-[11px] leading-none font-semibold text-board-text">
                        {t('audit.board.human_control')}
                      </span>
                    )}
                    {change.changed && (
                      <button
                        type="button"
                        onClick={() => onSeen(card)}
                        aria-label={t('audit.board.seen_label', { ref: c.reference })}
                        className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-full bg-changed-on-board px-4 text-[13px] font-semibold text-on-signal transition-[opacity,transform] duration-150 ease-standard hover:opacity-90 active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100"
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
