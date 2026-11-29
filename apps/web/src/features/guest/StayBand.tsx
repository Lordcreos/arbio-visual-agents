import type { UiLocale } from '@arbio/contracts';
import { Badge } from '../../components/ui/badge';
import { useI18n } from '../../i18n';
import type { GuestReservationsResponseType } from '../../lib/api-client';
import { formatDate } from '../../lib/format';
import { AlertIcon } from './intake/CategoryIcon';

export type GuestReservation = GuestReservationsResponseType['reservations'][number];

/** Reservation dates are calendar dates (YYYY-MM-DD): format in UTC so they never shift a day. */
export function formatStay(
  reservation: GuestReservation,
  locale: UiLocale,
  t: ReturnType<typeof useI18n>['t'],
): string {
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
 * Architectural Active Residence Banner displaying verified stay facts, editorial residence
 * typography, live emerald stay-dates pill, and a calm amber urgent-help escape button.
 */
export function StayBand({ guestName, reservation, urgentHref = '#urgent-title' }: StayBandProps) {
  const { t, locale } = useI18n();
  const stayDates = formatStay(reservation, locale, t);

  return (
    <section
      aria-label={t('guest.pass.stay')}
      className="relative overflow-hidden rounded-2xl border border-border/90 bg-surface-raised py-4 pr-4 pl-5 text-text shadow-raised sm:py-4.5 sm:pr-5 sm:pl-6"
    >
      {/* Warm architectural vertical accent bar on the left edge */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-3 left-0 w-1 rounded-r-full bg-changed"
      />

      <div className="flex flex-col gap-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-5">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            {guestName && (
              <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-text-muted">
                {guestName}
              </span>
            )}
            <Badge variant="success" className="gap-1.5 px-2.5 py-0.5 font-code text-[11.5px] font-medium tabular-nums">
              <span className="relative flex size-1.5 shrink-0" aria-hidden="true">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60 motion-reduce:hidden" />
                <span className="relative inline-flex size-1.5 rounded-full bg-success" />
              </span>
              <span>{stayDates}</span>
            </Badge>
          </div>

          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <p className="font-display text-[24px] leading-[1.12] font-normal tracking-[-0.01em] text-text sm:text-[28px]">
              {reservation.unitName}
            </p>
            {reservation.city && (
              <span className="text-[13.5px] font-medium text-text-muted">
                <span aria-hidden="true" className="mr-2 text-text-subtle">
                  ·
                </span>
                {reservation.city}
              </span>
            )}
          </div>
        </div>

        <a
          href={urgentHref}
          className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 self-start rounded-xl border border-changed/30 bg-changed-tint px-3.5 py-2 text-[13px] font-semibold tracking-[-0.01em] text-changed-text transition-[border-color,background-color] duration-150 ease-standard hover:border-changed/50 hover:bg-changed/18 motion-reduce:transition-none sm:self-center"
        >
          <AlertIcon className="size-4 shrink-0" />
          <span>{t('guest.intake.urgent_title')}</span>
        </a>
      </div>
    </section>
  );
}
