import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { GuestCatalog } from '@arbio/contracts';
import { CasePass, CodeStrip, PassField, PassHead, PassSegment, Perforation, Stamp } from '../../../components/ui/CasePass';
import { TRANSITION_ENTER, TRANSITION_EXIT, TRANSITION_INSTANT } from '../../../components/ui/motion';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { labelFor } from '../guest-labels';
import { formatStay, type GuestReservation } from '../StayBand';
import { ChevronIcon, TicketIcon } from './CategoryIcon';
import { findCategory, findSubcategory, type IntakeState } from './intake-model';
import { formatAnswer } from './IntakeSteps';

export interface DraftPassProps {
  readonly catalog: GuestCatalog | null;
  readonly state: IntakeState;
  readonly reservation: GuestReservation;
  readonly guestName: string | null;
}

/** The perforated travel-document pass while the guest answers; fields populate honestly ("—" when empty). */
export function DraftPass({ catalog, state, reservation, guestName }: DraftPassProps) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const category = findCategory(catalog, state.category);
  const sub = findSubcategory(catalog, state.category, state.subcategory);
  const answered = (sub?.questions ?? []).filter((question) => state.answers[question.id] !== undefined);
  const hasStatement = Boolean(category);
  const stayFormatted = formatStay(reservation, locale, t);

  return (
    <CasePass label={t('guest.pass.label')}>
      <PassHead title={t('guest.pass.title')} meta={stayFormatted} />

      <PassSegment className="space-y-3.5">
        <dl className="grid grid-cols-1 gap-4 min-[360px]:grid-cols-2">
          <PassField label={t('guest.pass.guest')} value={guestName} />
          <PassField label={t('guest.pass.stay')} value={stayFormatted} mono />
        </dl>
        <div className="border-t border-border pt-3">
          <dl>
            <PassField
              label={t('guest.pass.apartment')}
              value={reservation.city ? `${reservation.unitName} · ${reservation.city}` : reservation.unitName}
            />
          </dl>
        </div>
      </PassSegment>

      <Perforation />

      <PassSegment className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold tracking-[0.06em] text-text-muted uppercase">{t('guest.pass.issue')}</span>
          {hasStatement && <Stamp>{t('guest.pass.statement_stamp')}</Stamp>}
        </div>

        <div className="rounded-md border border-border bg-surface-sunken/70 p-3.5">
          <dl className="grid grid-cols-1 gap-y-3.5">
            <PassField label={t('guest.pass.issue')} value={category ? labelFor(i18n, category.labelKey) : null} />
            <PassField label={t('guest.pass.detail')} value={sub ? labelFor(i18n, sub.labelKey) : null} />
            {answered.map((question) => (
              <PassField
                key={question.id}
                label={labelFor(i18n, question.labelKey) ?? question.id}
                value={formatAnswer(i18n, question, state.answers[question.id])}
              />
            ))}
            {state.urgent && (
              <PassField label={t('guest.intake.summary.urgency')} value={t('guest.intake.summary.urgent')} />
            )}
          </dl>
        </div>

        <div className="space-y-2 pt-0.5">
          <div className="grid grid-cols-1 gap-1.5">
            <div className="flex items-center justify-between gap-2 rounded-sm border border-border bg-surface-raised px-2.5 py-2 text-xs">
              <span className="font-board text-sm font-bold tracking-[0.06em] text-text uppercase">
                {t('guest.track.repair')}
              </span>
              <span className="font-code text-[11px] text-text-subtle">—</span>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-sm border border-border bg-surface-raised px-2.5 py-2 text-xs">
              <span className="font-board text-sm font-bold tracking-[0.06em] text-text uppercase">
                {t('guest.track.compensation')}
              </span>
              <span className="font-code text-[11px] text-text-subtle">—</span>
            </div>
          </div>
          <p className="text-xs leading-snug text-text-muted">{t('guest.track.repair_note')}</p>
        </div>
      </PassSegment>

      <Perforation />

      <PassSegment className="bg-surface-sunken/40">
        <p className="text-xs font-bold tracking-[0.06em] text-text-muted uppercase">{t('guest.pass.reference')}</p>
        <p className="mt-1 font-code text-xs text-text-muted">{t('guest.pass.reference_pending')}</p>
        <CodeStrip value={reservation.reservationId} className="mt-3 h-6 opacity-30" />
      </PassSegment>
    </CasePass>
  );
}

export interface PassStubProps {
  readonly reservation: GuestReservation;
  readonly catalog?: GuestCatalog | null;
  readonly state?: IntakeState;
  readonly guestName?: string | null;
}

/**
 * Collapsed sticky night-blue pass stub shown on mobile/narrow viewports (<1100px) so the first
 * viewport stays focused on the question, expanding cleanly on tap to inspect the draft pass.
 */
export function PassStub({ reservation, catalog = null, state, guestName = null }: PassStubProps) {
  const { t, locale } = useI18n();
  const reduceMotion = useReducedMotion();
  const [expanded, setExpanded] = useState(false);
  const canExpand = Boolean(state);
  const stayFormatted = formatStay(reservation, locale, t);

  return (
    <div className="sticky top-2 z-20 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 rounded-lg border border-board-border bg-board px-3.5 py-2.5 text-board-text shadow-raised">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm bg-board-high text-signal"
          >
            <TicketIcon className="size-4" />
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="truncate font-board text-base leading-tight font-bold tracking-[0.05em] text-board-text uppercase">
              {t('guest.pass.stub', { unit: reservation.unitName })}
            </span>
            <span className="font-code text-xs font-semibold text-signal tabular-nums">{stayFormatted}</span>
          </div>
        </div>

        {canExpand && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls="mobile-draft-pass"
            aria-label={t(expanded ? 'guest.pass.details_hide' : 'guest.pass.details_show')}
            onClick={() => setExpanded((open) => !open)}
            className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md border border-board-border bg-board-raised px-2.5 py-1.5 font-code text-xs font-semibold text-signal transition-colors duration-[180ms] hover:bg-board-high motion-reduce:transition-none"
          >
            <span className="hidden min-[380px]:inline">{t('guest.pass.title')}</span>
            <ChevronIcon
              className={cn(
                'size-4 text-board-text-muted transition-transform duration-[180ms] motion-reduce:transition-none',
                expanded ? '-rotate-90' : 'rotate-90',
              )}
            />
          </button>
        )}
      </div>

      <AnimatePresence initial={false}>
        {expanded && state && (
          <motion.div
            id="mobile-draft-pass"
            key="mobile-draft-pass"
            initial={reduceMotion ? false : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0, transition: TRANSITION_INSTANT } : { opacity: 0, y: -6, transition: TRANSITION_EXIT }}
            transition={reduceMotion ? TRANSITION_INSTANT : TRANSITION_ENTER}
          >
            <DraftPass catalog={catalog} state={state} reservation={reservation} guestName={guestName} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
