import { Link } from 'react-router';
import { AlertCircle, Check, CheckCircle2, Clock, Sparkles, UserCheck } from 'lucide-react';
import type { KanbanColumn } from '@arbio/contracts';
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

const STAGE_DOT: Readonly<Record<KanbanColumn, string>> = {
  new: 'bg-board-text-muted',
  reviewing: 'bg-signal',
  in_progress: 'bg-accent',
  waiting: 'bg-changed',
  verifying: 'bg-success',
  resolved: 'bg-success/65',
};

/** Departures: Attio-grade tabular view ordered by SLA due time. */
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
    'px-2.5 py-2.5 text-left font-code text-[11px] font-semibold tracking-[0.04em] text-board-text-muted uppercase whitespace-nowrap';

  return (
    <div className="audit-board-scroll min-w-0 overflow-x-auto">
      <table className="w-full min-w-[45rem] border-collapse text-board-text">
        <caption className="sr-only">{t('audit.departures.caption')}</caption>
        <thead className="border-b border-board-border bg-board-raised/90">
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
        <tbody className="divide-y divide-board-border/75 bg-board-raised/50">
          {rows.map((card) => {
            const c = card.case;
            const change = changeInfo(card, tracks);
            const due = slaDueAt(card);
            const overdue = isOverdue(card, now);
            const resolved = card.column === 'resolved';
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
                  'group align-top transition-[background-color,opacity] duration-150 ease-standard motion-reduce:transition-none',
                  change.changed
                    ? 'bg-changed-tint-board'
                    : 'even:bg-board-high/25 hover:bg-board-raised',
                  isSpotlightRow && 'bg-board-high/75',
                  isDimmed && 'opacity-45',
                )}
              >
                <td className="px-2.5 py-3 font-code text-[13.5px] font-semibold whitespace-nowrap tabular-nums">
                  {resolved || !due ? (
                    <span className="inline-flex items-center gap-1.5 text-board-text-muted">
                      {resolved && <CheckCircle2 className="size-3.5 text-success" aria-hidden="true" />}
                      <span>—</span>
                    </span>
                  ) : (
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5',
                        overdue ? 'text-changed-on-board' : 'text-signal',
                      )}
                    >
                      {overdue ? (
                        <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <Clock className="size-3.5 shrink-0" aria-hidden="true" />
                      )}
                      <span>{formatTime(due, locale)}</span>
                    </span>
                  )}
                  {overdue && (
                    <span className="mt-1 block text-[11px] font-semibold text-changed-on-board">
                      {t('audit.board.overdue')}
                    </span>
                  )}
                </td>
                <td
                  className={cn(
                    'px-2.5 py-3 font-code text-[12.5px] font-semibold whitespace-nowrap tabular-nums',
                    change.changed ? 'text-changed-on-board' : 'text-accent-text',
                  )}
                >
                  {c.reference}
                </td>
                <td className="px-2.5 py-3">
                  <Link
                    to={caseHref(card)}
                    className="inline-flex min-h-11 flex-col justify-center gap-0.5 rounded-md text-[14px] leading-snug font-semibold tracking-[-0.015em] text-board-text underline-offset-4 group-hover:text-accent-text hover:underline"
                  >
                    <span>{t(keys.category(c.category))}</span>
                    <span className="text-[12.5px] font-normal tracking-normal text-board-text-muted">
                      {card.unitName} · {card.guestName}
                    </span>
                  </Link>
                </td>
                <td className="px-2.5 py-3 text-[13px]">
                  <span className="inline-flex items-center gap-1.5 font-semibold tracking-[-0.01em] text-board-text">
                    <span
                      aria-hidden="true"
                      className={cn('size-2 shrink-0 rounded-full', STAGE_DOT[card.column])}
                    />
                    <span>{t(keys.column(card.column))}</span>
                  </span>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px]',
                        change.repairChanged
                          ? 'border-changed-on-board bg-changed-on-board font-semibold text-on-signal'
                          : 'border-board-border/80 bg-board-high/80 text-board-text-muted',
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
                          : 'border-board-border/80 bg-board-high/80 text-board-text-muted',
                      )}
                    >
                      <span className={cn('font-code font-semibold', !change.commercialChanged && 'text-board-text')}>
                        {t('audit.board.track_commercial_short')}:
                      </span>
                      {t(keys.com(c.commercialStatus))}
                    </span>
                  </div>
                </td>
                <td className="max-w-[16rem] px-2.5 py-3">
                  <div className="flex flex-col gap-1.5">
                    <TriageInfo card={card} now={now} surface="board" />
                    <HandlingTimer card={card} now={now} surface="board" />
                  </div>
                </td>
                <td className="px-2.5 py-3">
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
                <td className="px-2.5 py-3">
                  <span className="flex flex-col items-start gap-1.5">
                    {card.pendingReviewIds.length > 0 && (
                      <span className="audit-cap-trim inline-flex items-center gap-1 rounded-full border border-signal/35 bg-board-high px-2.5 py-1 text-[11px] leading-none font-semibold text-signal">
                        <Sparkles className="size-3 shrink-0" aria-hidden="true" />
                        <span>{t('audit.board.awaiting_you')}</span>
                      </span>
                    )}
                    {c.controlMode === 'human' && (
                      <span className="audit-cap-trim inline-flex items-center gap-1 rounded-full border border-board-border bg-board-high px-2.5 py-1 text-[11px] leading-none font-semibold text-board-text">
                        <UserCheck className="size-3 shrink-0" aria-hidden="true" />
                        <span>{t('audit.board.human_control')}</span>
                      </span>
                    )}
                    {change.changed && (
                      <button
                        type="button"
                        onClick={() => onSeen(card)}
                        aria-label={t('audit.board.seen_label', { ref: c.reference })}
                        className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-changed-on-board px-4 text-[13px] font-semibold text-on-signal transition-[opacity,transform] duration-150 ease-standard hover:opacity-90 active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100"
                      >
                        <Check className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>{t('audit.board.seen')}</span>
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
