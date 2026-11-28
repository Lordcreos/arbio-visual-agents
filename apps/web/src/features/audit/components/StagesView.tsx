import { useRef } from 'react';
import { LayoutGroup } from 'motion/react';
import { KANBAN_COLUMNS, type CaseCard, type KanbanColumn } from '@arbio/contracts';
import type { AgentKey } from '../lib/agents';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { resolveIntlLocale } from '../../../lib/format';
import { groupByColumn } from '../lib/board-model';
import { keys } from '../lib/labels';
import { changeInfo, type SeenState } from '../lib/seen-store';
import { BoardCard } from './BoardCard';

export interface BoardViewProps {
  readonly cases: readonly CaseCard[];
  readonly presence: ReadonlyMap<string, AgentKey[]>;
  /** Agent order for dots and tabs (API roster, else contract registry). */
  readonly roster: readonly AgentKey[];
  readonly seen: SeenState;
  readonly now: number;
  readonly onSeen: (card: CaseCard) => void;
}

/**
 * Six fixed stages (KANBAN_COLUMNS), read-only. Cards are placed by the persisted column and
 * travel between lanes with a shared layoutId (FLIP). Under 768px each lane is 84vw with snap and
 * a tab per stage.
 */
export function StagesView({ cases, presence, roster, seen, now, onSeen }: BoardViewProps) {
  const { t, locale } = useI18n();
  const groups = groupByColumn(cases);
  const laneRefs = useRef<Partial<Record<KanbanColumn, HTMLElement | null>>>({});
  const count = (n: number) =>
    new Intl.NumberFormat(resolveIntlLocale(locale), { minimumIntegerDigits: 2 }).format(n);

  return (
    <div className="flex flex-col gap-3">
      <nav aria-label={t('audit.board.stage_tabs_label')} className="md:hidden">
        <ul className="flex gap-1.5 overflow-x-auto pb-1">
          {KANBAN_COLUMNS.map((column) => (
            <li key={column}>
              <button
                type="button"
                onClick={() =>
                  laneRefs.current[column]?.scrollIntoView({ inline: 'start', block: 'nearest' })
                }
                className="inline-flex min-h-11 items-center gap-1.5 rounded-md bg-board-high px-3 font-board text-[15px] font-semibold tracking-[0.08em] whitespace-nowrap text-board-text uppercase"
              >
                {t(keys.column(column))}
                <span className="font-code text-[12px] text-signal">{count(groups[column].length)}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <LayoutGroup>
        <div
          className={cn(
            'grid snap-x snap-mandatory auto-cols-[84vw] grid-flow-col overflow-x-auto',
            'md:snap-none md:grid-flow-row md:auto-cols-auto md:grid-cols-[repeat(5,minmax(168px,1fr))_minmax(128px,.6fr)]',
          )}
        >
          {KANBAN_COLUMNS.map((column, index) => {
            const headingId = `stage-${column}`;
            const lane = groups[column];
            return (
              <section
                key={column}
                ref={(node) => {
                  laneRefs.current[column] = node;
                }}
                aria-labelledby={headingId}
                data-column={column}
                className={cn(
                  'flex min-w-0 snap-start flex-col',
                  index > 0 && 'border-l border-board-border',
                )}
              >
                <h3
                  id={headingId}
                  className="sticky top-0 z-[2] flex items-baseline justify-between gap-2 bg-board px-3 py-2 font-board text-[15px] font-semibold tracking-[0.08em] text-board-text-muted uppercase"
                >
                  <span className="truncate">{t(keys.column(column))}</span>
                  <span
                    className="font-code text-[12px] text-signal"
                    aria-label={t('audit.board.stage_count', { count: lane.length })}
                  >
                    {count(lane.length)}
                  </span>
                </h3>
                <ol className="flex min-h-24 flex-col gap-7 px-2.5 pt-7 pb-4">
                  {lane.map((card) => (
                    <BoardCard
                      key={card.case.id}
                      card={card}
                      present={presence.get(card.case.id) ?? []}
                      roster={roster}
                      change={changeInfo(seen, card)}
                      now={now}
                      onSeen={onSeen}
                    />
                  ))}
                  {lane.length === 0 && (
                    <li className="-mt-4 text-[13px] text-board-text-muted">{t('audit.board.stage_empty')}</li>
                  )}
                </ol>
              </section>
            );
          })}
        </div>
      </LayoutGroup>
    </div>
  );
}
