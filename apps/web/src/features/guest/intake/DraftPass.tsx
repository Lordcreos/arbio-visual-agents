import type { GuestCatalog } from '@arbio/contracts';
import { CasePass, PassField, PassHead, PassSegment, Perforation, Stamp } from '../../../components/ui/CasePass';
import { useI18n } from '../../../i18n';
import { labelFor } from '../guest-labels';
import { formatStay, type GuestReservation } from '../StayBand';
import { findCategory, findSubcategory, type IntakeState } from './intake-model';
import { formatAnswer } from './IntakeSteps';

export interface DraftPassProps {
  readonly catalog: GuestCatalog | null;
  readonly state: IntakeState;
  readonly reservation: GuestReservation;
  readonly guestName: string | null;
}

/** The pass while the guest answers: fields fill in; the reference is not issued yet. */
export function DraftPass({ catalog, state, reservation, guestName }: DraftPassProps) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const category = findCategory(catalog, state.category);
  const sub = findSubcategory(catalog, state.category, state.subcategory);
  const answered = (sub?.questions ?? []).filter((question) => state.answers[question.id] !== undefined);
  const hasStatement = Boolean(category);

  return (
    <CasePass label={t('guest.pass.label')}>
      <PassHead title={t('guest.pass.title')} />
      <PassSegment>
        <dl className="grid grid-cols-1 gap-y-4">
          <PassField label={t('guest.pass.guest')} value={guestName} />
          <PassField label={t('guest.pass.stay')} value={formatStay(reservation, locale, t)} mono />
          <PassField label={t('guest.pass.apartment')} value={reservation.unitName} />
        </dl>
      </PassSegment>
      <Perforation />
      <PassSegment>
        <dl className="grid grid-cols-1 gap-y-4">
          <PassField label={t('guest.pass.issue')} value={category ? labelFor(i18n, category.labelKey) : null} />
          <PassField label={t('guest.pass.detail')} value={sub ? labelFor(i18n, sub.labelKey) : null} />
          {answered.map((question) => (
            <PassField
              key={question.id}
              label={labelFor(i18n, question.labelKey) ?? question.id}
              value={formatAnswer(i18n, question, state.answers[question.id])}
            />
          ))}
        </dl>
        {hasStatement && (
          <div className="mt-4">
            <Stamp>{t('guest.pass.statement_stamp')}</Stamp>
          </div>
        )}
      </PassSegment>
      <Perforation />
      <PassSegment>
        <p className="text-xs font-bold tracking-[0.06em] text-text-muted uppercase">{t('guest.pass.reference')}</p>
        <p className="mt-1 font-code text-[15px] text-text-muted">{t('guest.pass.reference_pending')}</p>
      </PassSegment>
    </CasePass>
  );
}

/** One-line stub shown on narrow screens while the guest answers. */
export function PassStub({ reservation }: { readonly reservation: GuestReservation }) {
  const { t, locale } = useI18n();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border-[1.5px] border-dashed border-border-strong bg-surface-raised px-4 py-3">
      <span className="text-base">{t('guest.pass.stub', { unit: reservation.unitName })}</span>
      <span className="font-code text-base tabular-nums">{formatStay(reservation, locale, t)}</span>
    </div>
  );
}
