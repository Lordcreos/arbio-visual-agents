import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { MotionConfig } from 'motion/react';
import { useAuth } from '../../auth/AuthProvider';
import { Button } from '../../components/ui/Button';
import { OptionPill } from '../../components/ui/OptionPill';
import { StatePanel } from '../../components/ui/StatePanel';
import { useI18n } from '../../i18n';
import { ChevronIcon, TicketIcon } from './intake/CategoryIcon';
import { IntakeFlow } from './intake/IntakeFlow';
import { StayBand, formatStay } from './StayBand';
import { useGuestPortalData } from './use-guest-portal-data';

/** /guest — active reservation, open cases, guided intake (WP-P2). */
export function GuestPortal() {
  const { apiClient, me } = useAuth();
  const { t, tDynamic, locale } = useI18n();
  const navigate = useNavigate();
  const data = useGuestPortalData(apiClient);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (data.reservations.status === 'loading') {
    return (
      <MotionConfig reducedMotion="user">
        <div className="mx-auto w-full max-w-[1160px]">
          <StatePanel kind="loading" title={t('guest.portal.loading')} />
        </div>
      </MotionConfig>
    );
  }

  if (data.reservations.status === 'error') {
    return (
      <MotionConfig reducedMotion="user">
        <div className="mx-auto w-full max-w-[1160px]">
          <StatePanel
            kind="error"
            title={t('guest.portal.error_title')}
            body={tDynamic(data.reservations.errorKey)}
            action={
              <Button variant="secondary" onClick={data.reload}>
                {t('guest.portal.retry')}
              </Button>
            }
          />
        </div>
      </MotionConfig>
    );
  }

  const reservations = data.reservations.data;
  const reservation = reservations.find((r) => r.reservationId === selectedId) ?? reservations[0];

  if (!reservation) {
    return (
      <MotionConfig reducedMotion="user">
        <div className="mx-auto w-full max-w-[1160px]">
          <StatePanel kind="empty" title={t('guest.portal.no_reservation_title')} body={t('guest.portal.no_reservation_body')} />
        </div>
      </MotionConfig>
    );
  }

  const openCases = reservation.openCaseIds.map((caseId) => ({
    caseId,
    reference: data.cases.find((c) => c.id === caseId)?.reference ?? null,
  }));
  const catalog = data.catalog.status === 'ready' ? data.catalog.data : null;

  const guestDisplayName = reservation.guestFirstName ?? me?.displayName ?? null;

  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-5">
        <StayBand guestName={guestDisplayName} reservation={reservation} />

        {(reservations.length > 1 || openCases.length > 0) && (
          <div className="flex flex-col gap-4">
            {reservations.length > 1 && (
              <fieldset className="flex flex-col gap-3 rounded-2xl border border-border/90 bg-surface-raised p-4 shadow-raised sm:p-5">
                <legend className="px-1 text-xs font-semibold text-text-muted">
                  {t('guest.portal.choose_stay')}
                </legend>
                <div className="flex flex-wrap gap-2">
                  {reservations.map((r) => (
                    <OptionPill
                      key={r.reservationId}
                      pressed={r.reservationId === reservation.reservationId}
                      onClick={() => setSelectedId(r.reservationId)}
                    >
                      {r.unitName} · {formatStay(r, locale, t)}
                    </OptionPill>
                  ))}
                </div>
              </fieldset>
            )}
            {openCases.length > 0 && (
              <section
                aria-labelledby="open-cases-title"
                className="flex flex-col gap-3 rounded-2xl border border-border/90 bg-surface-raised p-4 shadow-raised sm:p-5"
              >
                <div className="flex items-center gap-2">
                  <TicketIcon className="size-4 shrink-0 text-accent-text" />
                  <h2 id="open-cases-title" className="text-[15px] font-semibold tracking-[-0.015em] text-text">
                    {t('guest.portal.open_cases_title')}
                  </h2>
                </div>
                <ul className="flex flex-wrap gap-2.5">
                  {openCases.map((c) => (
                    <li key={c.caseId}>
                      <Link
                        to={`/guest/case/${encodeURIComponent(c.caseId)}`}
                        className="group inline-flex min-h-11 items-center gap-2.5 rounded-xl border border-border bg-surface-sunken/75 px-4 py-2 text-sm font-medium text-text transition-colors duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken motion-reduce:transition-none"
                      >
                        <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-success" />
                        <span className="font-code text-[13px] font-medium tabular-nums">
                          {t('guest.portal.open_case_link', { ref: c.reference ?? c.caseId.slice(0, 8) })}
                        </span>
                        <ChevronIcon className="size-4 text-text-muted transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}

        <IntakeFlow
          key={reservation.reservationId}
          api={apiClient}
          catalog={catalog}
          catalogFailed={data.catalog.status === 'error'}
          onRetryCatalog={data.reloadCatalog}
          reservation={reservation}
          guestName={guestDisplayName}
          onSubmitted={(response, channel) => {
            void navigate(`/guest/case/${encodeURIComponent(response.caseId)}${channel === 'voice' ? '?channel=voice' : ''}`);
          }}
        />
      </div>
    </MotionConfig>
  );
}
