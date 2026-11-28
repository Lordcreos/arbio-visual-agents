import type { UiLocale } from '@arbio/contracts';
import { useI18n } from '../../i18n';
import type { GuestReservationsResponseType } from '../../lib/api-client';
import { formatDate } from '../../lib/format';

export type GuestReservation = GuestReservationsResponseType['reservations'][number];

/** Reservation dates are calendar dates (YYYY-MM-DD): format in UTC so they never shift a day. */
export function formatStay(reservation: GuestReservation, locale: UiLocale, t: ReturnType<typeof useI18n>['t']): string {
  return t('guest.portal.dates', {
    from: formatDate(reservation.arrivalDate, locale, { timeZone: 'UTC' }),
    to: formatDate(reservation.departureDate, locale, { timeZone: 'UTC' }),
  });
}

/** Board-coloured band with the verified booking facts (never guest statements). */
export function StayBand({ guestName, reservation }: { readonly guestName: string | null; readonly reservation: GuestReservation }) {
  const { t, locale } = useI18n();
  return (
    <div className="rounded-lg bg-board text-board-text">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 px-5 py-4">
        {guestName && (
          <p className="w-full font-board text-2xl font-bold tracking-[0.06em] uppercase md:w-auto">{guestName}</p>
        )}
        <p className="text-base text-board-text-muted">
          {reservation.unitName}
          {reservation.city ? ` · ${reservation.city}` : ''}
        </p>
        <p className="font-code text-base text-signal tabular-nums">{formatStay(reservation, locale, t)}</p>
      </div>
    </div>
  );
}
