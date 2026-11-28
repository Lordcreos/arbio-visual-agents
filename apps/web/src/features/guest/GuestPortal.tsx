import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { MotionConfig } from 'motion/react';
import { useAuth } from '../../auth/AuthProvider';
import { Button } from '../../components/ui/Button';
import { OptionPill } from '../../components/ui/OptionPill';
import { StatePanel } from '../../components/ui/StatePanel';
import { useI18n } from '../../i18n';
import { ChevronIcon } from './intake/CategoryIcon';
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
        <div>
          <StatePanel kind="loading" title={t('guest.portal.loading')} />
        </div>
      </MotionConfig>
    );
  }

  if (data.reservations.status === 'error') {
    return (
      <MotionConfig reducedMotion="user">
        <div>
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
        <div>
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

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex flex-col">
        <StayBand guestName={me?.displayName ?? null} reservation={reservation} />

      {(reservations.length > 1 || openCases.length > 0) && (
        <div className="flex flex-col gap-5 pt-6">
          {reservations.length > 1 && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-sm font-bold">{t('guest.portal.choose_stay')}</legend>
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
            <section aria-labelledby="open-cases-title" className="flex flex-col gap-2">
              <h2 id="open-cases-title" className="font-board text-[17px] font-bold tracking-[0.08em] uppercase">
                {t('guest.portal.open_cases_title')}
              </h2>
              <ul className="flex flex-wrap gap-2">
                {openCases.map((c) => (
                  <li key={c.caseId}>
                    <Link
                      to={`/guest/case/${encodeURIComponent(c.caseId)}`}
                      className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border-strong bg-surface-raised px-4 text-sm font-bold hover:bg-surface-sunken"
                    >
                      {t('guest.portal.open_case_link', { ref: c.reference ?? c.caseId.slice(0, 8) })}
                      <ChevronIcon className="size-4" />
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
        guestName={me?.displayName ?? null}
        onSubmitted={(response, channel) => {
          void navigate(`/guest/case/${encodeURIComponent(response.caseId)}${channel === 'voice' ? '?channel=voice' : ''}`);
        }}
      />
      </div>
    </MotionConfig>
  );
}
