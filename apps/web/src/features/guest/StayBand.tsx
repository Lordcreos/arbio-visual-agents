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
 * Active-stay capsule displaying verified booking facts (never guest statements) alongside a calm,
 * always-accessible urgent escape path.
 */
export function StayBand({ guestName, reservation, urgentHref = '#urgent-title' }: StayBandProps) {
  const { t, locale } = useI18n();
  return (
    <section
      aria-label={t('guest.pass.stay')}
      className="flex flex-col gap-3 rounded-lg border border-board-border bg-board px-4 py-3.5 text-board-text shadow-raised sm:flex-row sm:items-center sm:justify-between sm:px-5"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        {guestName && (
          <p className="font-board text-xl leading-none font-bold tracking-[0.06em] text-board-text uppercase sm:text-2xl">
            {guestName}
          </p>
        )}

        <div className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-pill border border-board-border bg-board-raised px-3 py-1.5 text-xs sm:text-sm">
          <span className="relative flex size-2 shrink-0" aria-hidden="true">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60 motion-reduce:hidden" />
            <span className="relative inline-flex size-2 rounded-full bg-success" />
          </span>
          <span className="truncate font-semibold text-board-text">{reservation.unitName}</span>
          {reservation.city && (
            <>
              <span aria-hidden="true" className="text-board-text-muted">
                ·
              </span>
              <span className="text-board-text-muted">{reservation.city}</span>
            </>
          )}
          <span aria-hidden="true" className="text-board-text-muted">
            ·
          </span>
          <span className="font-code text-xs font-semibold text-signal tabular-nums">
            {formatStay(reservation, locale, t)}
          </span>
        </div>
      </div>

      <a
        href={urgentHref}
        className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 self-start rounded-pill border border-board-border bg-board-high px-3.5 py-2 text-xs font-bold tracking-[0.04em] text-board-text uppercase transition-colors duration-[180ms] hover:border-signal hover:text-signal motion-reduce:transition-none sm:self-center"
      >
        <AlertIcon className="size-4 shrink-0 text-signal" />
        <span>{t('guest.intake.urgent_title')}</span>
      </a>
    </section>
  );
}
