import { LifeBuoy, MapPin } from 'lucide-react';
import type { UiLocale } from '@arbio/contracts';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/Button';
import { useI18n } from '../../i18n';
import type { GuestReservationsResponseType } from '../../lib/api-client';
import { formatDate } from '../../lib/format';
import { getHelpCenterCopy, interpolateCopy } from './help-guides';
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

function apartmentPhotoForUnit(unitName: string): string {
  const lower = unitName.toLowerCase();
  if (lower.includes('loft') || lower.includes('attic') || lower.includes('penthouse')) {
    return '/apartments/loft.jpg';
  }
  if (lower.includes('kanal') || lower.includes('canal') || lower.includes('studio')) {
    return '/apartments/canal.jpg';
  }
  return '/apartments/balcony.jpg';
}

function lifecycleLabel(
  lifecycleState: string,
  copy: ReturnType<typeof getHelpCenterCopy>,
): { readonly label: string; readonly live: boolean } {
  if (lifecycleState === 'in_house') {
    return { label: copy.activeStayBadge, live: true };
  }
  if (lifecycleState === 'pre_arrival' || lifecycleState === 'confirmed') {
    return { label: copy.upcomingStayBadge, live: false };
  }
  return { label: copy.completedStayBadge, live: false };
}

export interface StayBandProps {
  readonly guestName: string | null;
  readonly reservation: GuestReservation;
  /** Primary action: opens the interactive Help Assistant. */
  readonly onGetHelp?: () => void;
  /** Secondary calm amber action: opens priority/urgent help directly. */
  readonly onUrgentHelp?: () => void;
  /** Optional count of open cases on this reservation for scannable context. */
  readonly openCaseCount?: number;
  /** Optional anchor fallback when onUrgentHelp is not provided. */
  readonly urgentHref?: string;
}

/**
 * Active Stay Hero Banner (Obsidian Atelier polish) displaying verified residence facts,
 * live stay dates & open cases badges, prominent cobalt "Get help" primary CTA, and calm
 * amber "Urgent or unsafe?" button. Never invents door codes or access credentials.
 */
export function StayBand({
  guestName,
  reservation,
  onGetHelp,
  onUrgentHelp,
  openCaseCount = 0,
  urgentHref = '#urgent-title',
}: StayBandProps) {
  const { t, locale } = useI18n();
  const copy = getHelpCenterCopy(locale);
  const stayDates = formatStay(reservation, locale, t);
  const lifecycle = lifecycleLabel(reservation.lifecycleState, copy);
  const openCasesLabel =
    openCaseCount === 1
      ? copy.openCasesBadgeSingular
      : interpolateCopy(copy.openCasesBadgePlural, { count: openCaseCount });

  return (
    <section
      aria-label={t('guest.pass.stay')}
      className="relative overflow-hidden rounded-2xl border border-border bg-surface-raised py-5 pr-5 pl-6 text-text shadow-raised sm:py-6 sm:pr-7 sm:pl-8"
    >
      {/* Crisp vertical architectural accent bar on the left edge */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-4 left-0 w-[3px] rounded-r-full bg-accent"
      />

      <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between lg:gap-8">
        <div className="flex min-w-0 items-center gap-3.5 sm:gap-4.5">
          <div className="relative size-16 shrink-0 overflow-hidden rounded-xl border border-border/80 bg-surface-sunken shadow-2xs sm:h-[76px] sm:w-[112px] lg:h-[84px] lg:w-[128px]">
            <img
              src={apartmentPhotoForUnit(reservation.unitName)}
              alt=""
              aria-hidden="true"
              loading="eager"
              decoding="async"
              className="size-full object-cover"
            />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            {/* Verified stay metadata & badges */}
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={lifecycle.live ? 'success' : 'default'}
                className="gap-1.5 px-2.5 py-1 font-code text-[11.5px] font-medium tabular-nums"
              >
                {lifecycle.live && (
                  <span className="relative flex size-1.5 shrink-0" aria-hidden="true">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60 motion-reduce:hidden" />
                    <span className="relative inline-flex size-1.5 rounded-full bg-success" />
                  </span>
                )}
                <span>{lifecycle.label}</span>
                <span aria-hidden="true" className="opacity-55">
                  ·
                </span>
                <span>{stayDates}</span>
              </Badge>

              {openCaseCount > 0 && (
                <Badge
                  variant="accent"
                  className="px-2.5 py-1 font-code text-[11.5px] font-semibold tabular-nums"
                >
                  {openCasesLabel}
                </Badge>
              )}

              {guestName && (
                <span className="inline-flex min-w-0 items-center truncate rounded-full border border-border bg-surface-sunken/70 px-2.5 py-0.5 text-[12px] font-medium text-text-muted">
                  {guestName}
                </span>
              )}
            </div>

            {/* Architectural Plus Jakarta Sans residence title + verified city */}
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3.5 gap-y-1">
              <h1 className="font-display text-[26px] leading-[1.1] font-bold tracking-[-0.03em] text-text sm:text-[34px]">
                {reservation.unitName}
              </h1>
              {reservation.city && (
                <span className="inline-flex items-center gap-1.5 text-[14px] font-medium text-text-muted">
                  <MapPin aria-hidden="true" className="size-3.5 shrink-0 text-accent-text" />
                  <span>{reservation.city}</span>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Primary Cobalt & Calm Amber Actions */}
        <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3 lg:shrink-0">
          {onGetHelp && (
            <Button
              variant="primary"
              className="min-h-12 w-full px-5 text-[14.5px] sm:w-auto"
              onClick={onGetHelp}
            >
              <LifeBuoy aria-hidden="true" className="size-4.5 shrink-0" />
              <span>{copy.getHelpCta}</span>
            </Button>
          )}

          {onUrgentHelp ? (
            <Button
              variant="urgent"
              className="min-h-12 w-full px-4 text-[13.5px] sm:w-auto"
              onClick={onUrgentHelp}
            >
              <AlertIcon className="size-4 shrink-0" />
              <span>{t('guest.intake.urgent_title')}</span>
            </Button>
          ) : (
            <a
              href={urgentHref}
              className="inline-flex min-h-12 w-full shrink-0 items-center justify-center gap-2 rounded-xl border border-changed/35 bg-changed-tint px-4 py-2 text-[13.5px] font-semibold tracking-[-0.01em] text-changed-text transition-[border-color,background-color] duration-150 ease-standard hover:border-changed/55 hover:bg-changed/18 motion-reduce:transition-none sm:w-auto"
            >
              <AlertIcon className="size-4 shrink-0" />
              <span>{t('guest.intake.urgent_title')}</span>
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
