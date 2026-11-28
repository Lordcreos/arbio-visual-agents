import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { GuestCatalog } from '@arbio/contracts';
import { CasePass, PassField, PassHead, PassSegment, Perforation, Stamp } from '../../../components/ui/CasePass';
import { TRANSITION_ENTER, TRANSITION_EXIT, TRANSITION_INSTANT } from '../../../components/ui/motion';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { labelFor } from '../guest-labels';
import { formatStay, type GuestReservation } from '../StayBand';
import { ChevronIcon } from './CategoryIcon';
import { findCategory, findSubcategory, type IntakeState } from './intake-model';
import { formatAnswer } from './IntakeSteps';

export interface DraftPassProps {
  readonly catalog: GuestCatalog | null;
  readonly state: IntakeState;
  readonly reservation: GuestReservation;
  readonly guestName: string | null;
}

/** Calm Apple grouped live summary sheet while the guest answers; fields populate honestly ("—" when empty). */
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

      <PassSegment className="space-y-3.5 py-4">
        <dl className="grid grid-cols-1 gap-4 min-[360px]:grid-cols-2">
          <PassField label={t('guest.pass.guest')} value={guestName} />
          <PassField label={t('guest.pass.stay')} value={stayFormatted} mono />
        </dl>
        <div className="border-t border-border/70 pt-3">
          <dl>
            <PassField
              label={t('guest.pass.apartment')}
              value={reservation.city ? `${reservation.unitName} · ${reservation.city}` : reservation.unitName}
            />
          </dl>
        </div>
      </PassSegment>

      <Perforation />

      <PassSegment className="space-y-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-text-muted">{t('guest.pass.issue')}</span>
          {hasStatement && <Stamp>{t('guest.pass.statement_stamp')}</Stamp>}
        </div>

        <div className="rounded-xl border border-border/75 bg-surface-sunken/65 p-3.5">
          <dl className="grid grid-cols-1 gap-y-3">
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

        <div className="space-y-2">
          <div className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border/75 bg-surface-raised">
            <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-[13px]">
              <span className="font-medium text-text">{t('guest.track.repair')}</span>
              <span className="font-code text-xs text-text-subtle">—</span>
            </div>
            <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-[13px]">
              <span className="font-medium text-text">{t('guest.track.compensation')}</span>
              <span className="font-code text-xs text-text-subtle">—</span>
            </div>
          </div>
          <p className="text-xs leading-snug text-text-muted">{t('guest.track.repair_note')}</p>
        </div>
      </PassSegment>

      <Perforation />

      <PassSegment className="bg-surface-sunken/35 py-4">
        <p className="text-xs font-medium text-text-muted">{t('guest.pass.reference')}</p>
        <p className="mt-1 font-code text-xs text-text-subtle">{t('guest.pass.reference_pending')}</p>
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
 * Compact Apple translucent summary pill shown on narrow viewports (<1100px) so the first
 * viewport stays focused on the question, expanding cleanly on tap to inspect the summary sheet.
 */
export function PassStub({ reservation, catalog = null, state, guestName = null }: PassStubProps) {
  const { t, locale } = useI18n();
  const reduceMotion = useReducedMotion();
  const [expanded, setExpanded] = useState(false);
  const canExpand = Boolean(state);
  const stayFormatted = formatStay(reservation, locale, t);

  return (
    <div className="sticky top-2 z-20 flex flex-col gap-2">
      <div className="apple-glass flex items-center justify-between gap-2 rounded-2xl border border-border/90 px-3.5 py-2 text-text shadow-raised">
        <div className="flex min-w-0 items-center gap-2.5">
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-success" />
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-sm leading-tight font-semibold tracking-[-0.015em] text-text">
              {t('guest.pass.stub', { unit: reservation.unitName })}
            </span>
            <span className="font-code text-xs font-medium text-text-muted tabular-nums">{stayFormatted}</span>
          </div>
        </div>

        {canExpand && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls="mobile-draft-pass"
            aria-label={t(expanded ? 'guest.pass.details_hide' : 'guest.pass.details_show')}
            onClick={() => setExpanded((open) => !open)}
            className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full bg-surface-sunken px-3 py-1.5 text-xs font-semibold text-accent-text transition-colors duration-150 ease-standard hover:bg-border/50 motion-reduce:transition-none"
          >
            <span className="hidden min-[380px]:inline">{t('guest.pass.title')}</span>
            <ChevronIcon
              className={cn(
                'size-4 text-accent-text transition-transform duration-150 ease-standard motion-reduce:transition-none',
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
