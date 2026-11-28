import type { UiLocale } from '@arbio/contracts';
import { useI18n } from '../../i18n';
import type { GuestReservationsResponseType } from '../../lib/api-client';
import { formatDate } from '../../lib/format';
import { AlertIcon } from './intake/CategoryIcon';

export type GuestReservation = GuestReservationsResponseType['reservations'][number];

/** Reservation dates are calendar dates (YYYY-MM-DD): format in UTC so they never shift a day. */
export function formatStay(reservation: GuestReservation, locale: UiLocale, t: ReturnType<typeof useI18n>['t']): string {
  return t('guest.portal.dates', {
    from: formatDate(reservation.arrivalDate, locale, { timeZone: 'UTC' }),
    to: formatDate(reservation.departureDate, locale, { timeZone: 'UTC' }),
  });
}

export interface StayBandProps {
  readonly guestName: string | null;
  readonly reservation: GuestReservation;
  /** Optional anchor link to the calm urgent-escape section on the page. */
  readonly urgentHref?: string;
}

/**
 * Serene Apple translucent/grouped active-stay strip displaying verified booking facts alongside
 * a calm, always-accessible urgent escape pill.
 */
export function StayBand({ guestName, reservation, urgentHref = '#urgent-title' }: StayBandProps) {
  const { t, locale } = useI18n();
  return (
    <section
      aria-label={t('guest.pass.stay')}
      className="flex flex-col gap-3 rounded-2xl border border-border/90 bg-surface-raised px-4 py-3 text-text shadow-raised sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:py-3.5"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-2">
        {guestName && (
          <p className="text-[17px] leading-tight font-semibold tracking-[-0.02em] text-text sm:text-[18px]">
            {guestName}
          </p>
        )}

        <div className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-full border border-border/80 bg-surface-sunken px-3 py-1.5 text-[13px]">
          <span className="relative flex size-2 shrink-0" aria-hidden="true">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-55 motion-reduce:hidden" />
            <span className="relative inline-flex size-2 rounded-full bg-success" />
          </span>
          <span className="truncate font-medium text-text">{reservation.unitName}</span>
          {reservation.city && (
            <>
              <span aria-hidden="true" className="text-text-subtle">
                ·
              </span>
              <span className="text-text-muted">{reservation.city}</span>
            </>
          )}
          <span aria-hidden="true" className="text-text-subtle">
            ·
          </span>
          <span className="font-code text-xs font-medium text-text-muted tabular-nums">
            {formatStay(reservation, locale, t)}
          </span>
        </div>
      </div>

      <a
        href={urgentHref}
        className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 self-start rounded-full border border-alert/25 bg-changed-tint px-3.5 py-2 text-[13px] font-semibold tracking-[-0.01em] text-alert-text transition-colors duration-150 ease-standard hover:border-alert/40 hover:bg-alert/20 motion-reduce:transition-none sm:self-center"
      >
        <AlertIcon className="size-4 shrink-0" />
        <span>{t('guest.intake.urgent_title')}</span>
      </a>
    </section>
  );
}
